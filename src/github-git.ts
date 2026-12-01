import {execFile} from 'node:child_process'
import {existsSync,lstatSync,mkdtempSync,realpathSync,renameSync,rmSync,statSync} from 'node:fs'
import {devNull,tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {githubRefSchema,githubRepository,githubRepositorySchema} from './github-read.ts'
import {GithubError} from './github-errors.ts'
import type {ToolSpec} from './model.ts'

export const githubGitSchema=z.object({
 action:z.enum(['clone','fetch','push']),repository:githubRepositorySchema,
 directory:z.string().max(100).regex(/^(\.|[a-zA-Z\d_-][a-zA-Z\d._-]{0,99})$/).optional(),
 branch:githubRefSchema.optional(),
}).strict()
export type GithubGitInput=z.output<typeof githubGitSchema>
export const githubGitSpec:ToolSpec={type:'function',name:'github_git',inputSchema:z.toJSONSchema(githubGitSchema,{target:'draft-07'}),
 description:'Use the connected GitHub account for real Git clone, fetch and push operations; managed shell jobs have no GitHub credentials. Clone a GitHub repository into a new task subdirectory, fetch a named branch into the existing repository’s origin tracking ref, or push a committed HEAD to a named branch. Fetch and push require a matching GitHub origin and branch. Set directory to the task-relative folder or ".". Use workspace tools to edit and commit. Push verifies the remote SHA and never force pushes.',
}

// Recognize only standalone clones whose arguments the connector can preserve exactly.
export function parseGithubCloneCommand(command:string):GithubGitInput|undefined{
 const words=command.trim().split(/[ \t]+/)
 if(words[0]==='GIT_TERMINAL_PROMPT=0')words.shift()
 if(words.shift()!=='git'||words.shift()!=='clone')return
 let branch:string|undefined
 if(words[0]==='-b'||words[0]==='--branch'){
  words.shift();branch=words.shift()
  if(!branch||!/^[a-zA-Z0-9._/-]+$/.test(branch))return
 }
 if(words[0]==='--')words.shift()
 const [url,dest,...rest]=words
 const match=url?.match(/^https:\/\/github\.com\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9._-]+)$/)
 if(!match||rest.length)return
 const directory=dest??match[2]!.replace(/\.git$/,'')
 if(directory==='.')return
 const parsed=githubGitSchema.safeParse({action:'clone',repository:match[1]+'/'+match[2],directory,branch})
 return parsed.success?parsed.data:undefined
}

const exec=promisify(execFile)
const cleanEnv={PATH:process.env.PATH,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}
const proxyEnv=()=>Object.fromEntries(['HTTPS_PROXY','https_proxy','ALL_PROXY','all_proxy','NO_PROXY','no_proxy'].flatMap(key=>process.env[key]?[[key,process.env[key]]]:[]))
const basicAuth=(login:string,token:string)=>'Basic '+Buffer.from(login+':'+token).toString('base64')

export async function githubPushAccess(repository:string,login:string,token:string,signal:AbortSignal){
 const url='https://github.com/'+repository+'.git/info/refs?service=git-receive-pack'
 const authorization=basicAuth(login,token),agent='git/2.51.0'
 try{
  const response=await fetch(url,{
   redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)]),headers:{authorization,'user-agent':agent},
  })
  void response.body?.cancel().catch(()=>{})
  const result=pushAccess(response.status,response.headers.get('content-type')??'')
  if(result.status!=='unavailable')return result
 }catch{/* The host may reach GitHub through the HTTPS proxy used by git. */}
 if(signal.aborted)return {status:'unavailable'}
 try{
  const request=exec('curl',['--disable','--silent','--proto','=https','--http1.1','--max-time','10','--config','-',
   '--output',devNull,'--write-out','%{response_code} %{content_type}',url],{signal,timeout:11_000,maxBuffer:1024,encoding:'utf8'})
  const stdin=request.child.stdin
  stdin?.on('error',()=>{})
  stdin?.end('header = "Authorization: '+authorization+'"\nuser-agent = "'+agent+'"\n')
  const [status,contentType='']=(await request).stdout.trim().split(' ',2)
  return pushAccess(Number(status),contentType)
 }catch{return {status:'unavailable'}}
}

function pushAccess(httpStatus:number,contentType:string){
 const status=httpStatus===200&&contentType.includes('application/x-git-receive-pack-advertisement')
  ?'allowed':[401,403,404].includes(httpStatus)?'denied':'unavailable'
 return {status,httpStatus}
}

function gitPermissionError(error:unknown){
 const {stderr}=(error??{}) as {stderr?:string}
 if(!stderr)return
 if(/requested URL returned error: 403|write access to repository not granted/i.test(stderr))return new GithubError('access_denied',undefined,403)
 if(/requested URL returned error: 401|authentication failed/i.test(stderr))return new GithubError('auth_required',undefined,401)
}
// Keep only classified causes. Raw Git diagnostics can contain headers or credentials.
function cloneError(error:unknown,attempt:number){
 const denied=gitPermissionError(error)
 const {stderr='',code}=(error??{}) as {stderr?:string;code?:string}
 let reason:GithubError['code']='git_clone_failed'
 if(denied)reason=denied.code
 else if(/certificate (?:problem|verification failed)|server certificate verification failed|SSL certificate problem|unable to get local issuer certificate/i.test(stderr))reason='git_certificate_error'
 else if(/SSL_connect: SSL_ERROR_SYSCALL|connection reset during TLS handshake|TLS connect error.*(?:reset|EOF)/i.test(stderr))reason='git_tls_interrupted'
 else if(/early EOF|unexpected disconnect|recv failure: connection reset|connection timed out|operation timed out|requested URL returned error: 50[234]/i.test(stderr))reason='git_transfer_interrupted'
 else if(/remote branch .+ not found|repository .+ not found|repository not found/i.test(stderr))reason='not_found'
 else if(code==='ENOSPC'||code==='EACCES'||/no space left on device|permission denied|read-only file system/i.test(stderr))reason='git_clone_storage'
 return new GithubError(reason,undefined,denied?.httpStatus,attempt)
}

async function git(cwd:string,args:string[],signal?:AbortSignal,secret?:string){
 const security=['-c','core.hooksPath=/dev/null','-c','protocol.allow=never','-c','protocol.https.allow=always','-c','http.followRedirects=false','-c','http.version=HTTP/1.1','-c','http.lowSpeedLimit=1024','-c','http.lowSpeedTime=15','-c','credential.helper=']
 const auth=secret?['--config-env=http.https://github.com/.extraHeader=ROPPO_GITHUB_GIT_HEADER']:[]
 return (await exec('git',[...security,...auth,...args],{cwd,env:{...cleanEnv,...(secret?{...proxyEnv(),ROPPO_GITHUB_GIT_HEADER:secret}:{})},
  timeout:55_000,maxBuffer:1_000_000,signal,encoding:'utf8'})).stdout.trim()
}
function remoteRepo(url:string){
 if(!/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i.test(url))return
 return githubRepository(url.replace(/^(git@github\.com:|ssh:\/\/git@github\.com\/)/i,''))
}
export type GitRevision={cwd:string;branch?:string;sha?:string}
export async function githubGitRevision(root:string,input:GithubGitInput,signal?:AbortSignal):Promise<GitRevision>{
 const repository=githubRepository(input.repository)!,directory=input.directory??(input.action==='clone'?repository.split('/')[1]:'.')!
 const base=realpathSync(root),requested=join(base,directory)
 if(input.action==='clone'){
  if(directory==='.'||existsSync(requested))throw new GithubError('conflict')
  return {cwd:requested}
 }
 if(!input.branch||input.branch.startsWith('refs/')||!existsSync(requested))throw new GithubError('invalid_request')
 try{
  const cwd=realpathSync(requested)
  if(cwd!==resolve(requested)||!statSync(cwd).isDirectory())throw new GithubError('access_denied')
  const [top,origin,sha]=await Promise.all([
   git(cwd,['rev-parse','--show-toplevel'],signal),git(cwd,['remote','get-url','origin'],signal),
   git(cwd,['rev-parse','--verify','HEAD^{commit}'],signal),
  ])
  if(realpathSync(top)!==cwd||remoteRepo(origin)!==repository||!(/^[a-f0-9]{40,64}$/).test(sha))throw new GithubError('access_denied')
  await git(cwd,['check-ref-format','refs/heads/'+input.branch],signal)
  return {cwd,branch:input.branch,sha}
 }catch(error){
  signal?.throwIfAborted()
  throw error instanceof GithubError?error:new GithubError('invalid_request')
 }
}

export async function githubGit(input:GithubGitInput,revision:GitRevision,login:string,token:string,check:()=>void,signal?:AbortSignal){
 const repository=githubRepository(input.repository)!,remote='https://github.com/'+repository+'.git'
 const secret='Authorization: '+basicAuth(login,token)
 const scratch=mkdtempSync(join(tmpdir(),'roppo-github-'))
 try{
  if(input.action==='clone'){
   // Intermittent proxy outages can span several consecutive five-second handshakes.
   const retryDelays=[500,1000,2000,4000,8000]
   const retryUntil=performance.now()+60_000
   const interruptions:GithubError['code'][]=[]
   for(let attempt=1;;attempt++){
    signal?.throwIfAborted();check()
    if(lstatSync(revision.cwd,{throwIfNoEntry:false}))throw new GithubError('conflict')
    const staged=mkdtempSync(join(dirname(revision.cwd),'.roppo-github-'))
    try{
     try{
      await git(scratch,['clone','--template=','--no-recurse-submodules',...(input.branch?['--branch',input.branch]:[]),'--',remote,staged],signal,secret)
     }catch(error){
      signal?.throwIfAborted()
      throw cloneError(error,attempt)
     }
     const sha=await git(staged,['rev-parse','--verify','HEAD^{commit}'],signal)
     signal?.throwIfAborted();check()
     if(lstatSync(revision.cwd,{throwIfNoEntry:false}))throw new GithubError('conflict')
     renameSync(staged,revision.cwd)
     return {status:'complete',repository,directory:input.directory??repository.split('/')[1],sha,attempts:attempt,
      ...(interruptions.length?{recoveredFrom:interruptions}:{})}
    }catch(error){
     signal?.throwIfAborted()
     if(!(error instanceof GithubError)||!['git_tls_interrupted','git_transfer_interrupted'].includes(error.code)||attempt>retryDelays.length||
      performance.now()+retryDelays[attempt-1]!>=retryUntil)throw error
     interruptions.push(error.code)
    }finally{rmSync(staged,{recursive:true,force:true})}
    // This approval covers the same clone. Never retry a push or publish a partial checkout.
    await delay(retryDelays[attempt-1],undefined,{signal})
   }
  }
  const sha=revision.sha!,branch=revision.branch!,ref='refs/heads/'+branch
  // Read the worktree's Git objects without a credential. Only the fresh bare
  // repository, with no user/repository config, can perform network operations.
  await git(scratch,['init','--bare','--template='],signal)
  if(input.action==='fetch'){
   check()
   try{await git(scratch,['fetch','--no-tags','--no-recurse-submodules','--',remote,ref+':'+ref],signal,secret)}
   catch(error){signal?.throwIfAborted();throw gitPermissionError(error)??new GithubError('unavailable')}
   const fetched=await git(scratch,['rev-parse','--verify',ref+'^{commit}'],signal)
   check()
   const worktree=await githubGitRevision(dirname(revision.cwd),{...input,directory:basename(revision.cwd)},signal)
   if(worktree.cwd!==revision.cwd)throw new GithubError('conflict')
   check()
   await git(revision.cwd,['-c','protocol.file.allow=always','fetch','--no-tags','--no-recurse-submodules','--',
    pathToFileURL(scratch).href,'+'+ref+':refs/remotes/origin/'+branch],signal)
   check()
   return {status:'complete',repository,branch,sha:fetched}
  }
  // A previous attempt can have reached GitHub before its acknowledgement.
  // Observe the target before sending, even when this activation has a new ID.
  check()
  let remoteHead:string
  try{remoteHead=await git(scratch,['ls-remote','--refs','--',remote,ref],signal,secret)}
  catch(error){signal?.throwIfAborted();throw gitPermissionError(error)??new GithubError('unavailable')}
  check()
  if(remoteHead===sha+'\t'+ref)return {status:'complete',repository,branch,sha,url:'https://github.com/'+repository+'/commit/'+sha}
  await git(scratch,['-c','protocol.file.allow=always','fetch','--no-tags','--no-recurse-submodules','--',pathToFileURL(revision.cwd).href,sha],signal)
  check()
  try{await git(scratch,['push','--porcelain','--',remote,sha+':'+ref],signal,secret)}
  catch(error){const denied=gitPermissionError(error);if(denied)throw denied}
  if(!signal?.aborted){
   try{
    check()
    const head=await git(scratch,['ls-remote','--refs','--',remote,ref],signal,secret)
    check()
    if(head===sha+'\t'+ref)return {status:'complete',repository,branch,sha,url:'https://github.com/'+repository+'/commit/'+sha}
   }catch{/* The caller retains an uncertain receipt. */}
  }
  return {status:'uncertain',repository,branch,sha,message:'Read the remote branch before retrying this push.'}
 }finally{rmSync(scratch,{recursive:true,force:true})}
}
