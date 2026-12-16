import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, realpathSync } from 'node:fs'
import { cp, link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL:'C',
  GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_ATTR_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:'Harness', GIT_AUTHOR_EMAIL:'workspace@localhost', GIT_COMMITTER_NAME:'Harness',
  GIT_COMMITTER_EMAIL:'workspace@localhost', GIT_TERMINAL_PROMPT:'0', GIT_NO_REPLACE_OBJECTS:'1',
  GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z', GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z' }
async function git(cwd:string, args:string[], signal?:AbortSignal, extra:NodeJS.ProcessEnv={}) {
  return (await execute('git',['-c','core.hooksPath=/dev/null','-c','init.templateDir=','-c','core.fsmonitor=false',
    '-c','gc.auto=0','-c','commit.gpgSign=false',...args],
    {cwd,signal,env:{...env,...extra},encoding:'utf8',maxBuffer:16*1024*1024})).stdout
}
export const workspaceKey=(value:string)=>createHash('sha256').update(value).digest('hex')
export interface WorkspaceVersion { id:string; head:string|null; index:string; tree:string; commit:string; intent?:string; git:boolean; emptyDirs:string[] }
export type WorkspaceCopy=(source:string, emptyDestination:string, signal:AbortSignal)=>Promise<void>
const versionRef='refs/harness/visible'
const isId=(id:string)=>/^[a-f0-9]{64}$/.test(id)
const clone=(from:string,to:string)=>cp(from,to,{recursive:true,mode:constants.COPYFILE_FICLONE,errorOnExist:true,force:false,verbatimSymlinks:true})
async function emptyDirs(root:string,relative='',result:string[]=[]):Promise<string[]> {
  const entries=(await readdir(join(root,relative),{withFileTypes:true})).filter(e=>e.name!=='.git')
  if(relative && !entries.length)result.push(relative)
  for(const entry of entries)if(entry.isDirectory())await emptyDirs(root,join(relative,entry.name),result)
  return result
}
export function workspaceGitPath(state:string,cwd:string) {
  return cwd.startsWith(join(state,'workspace-integrations')+'/') ? cwd+'.git' : join(state,'workspace-git',workspaceKey(cwd))
}
/** Only the trusted capture callback reads live repository metadata. All other Git
 * processes operate on sanitized repos, never a project's mutable config or hooks. */
export class WorkspaceGit {
  readonly versions:string
  constructor(readonly state:string, private copy:WorkspaceCopy,session:string) {this.versions=join(state,'workspace-versions',workspaceKey(session))}
  async version(id:string):Promise<WorkspaceVersion>{
    if(!isId(id))throw Error('Invalid workspace checkpoint')
    return JSON.parse(await readFile(join(this.versions,id,'version.json'),'utf8'))
  }
  async inherit(from:WorkspaceGit,id:string){
    const version=await from.version(id)
    await mkdir(this.versions,{recursive:true,mode:0o700})
    const target=join(this.versions,id)
    if(!existsSync(target)){
      const area=await mkdtemp(join(this.versions,'.inherit-'))
      try{
        await clone(join(from.versions,id),join(area,'version'))
        try{await rename(join(area,'version'),target)}catch(error){if(!existsSync(target))throw error}
      }finally{await rm(area,{recursive:true,force:true})}
    }
    return version
  }
  repo(version:WorkspaceVersion) {return join(this.versions,version.id,'repo')}
  async changes(base:string,submitted:WorkspaceVersion,signal:AbortSignal) {
    const before=await this.version(base)
    const result=await git(this.state,['--git-dir='+this.repo(submitted),'diff','--no-renames','--no-ext-diff',
      '--no-textconv','--name-status','-z',before.tree,submitted.tree,'--'],signal,
      {GIT_ALTERNATE_OBJECT_DIRECTORIES:join(this.repo(before),'objects')})
    const fields=result.split('\0')
    const files:{path:string;status:string}[]=[]
    for(let i=0;i+1<fields.length;i+=2)files.push({path:fields[i+1]!,status:fields[i]!})
    return files
  }
  private async shareObjects(repo:string){
    // Only sealed versions hardlink objects. Editable checkouts always get independent
    // files (copy-on-write where available), so a task cannot corrupt another version.
    const objects=join(repo,'objects'),pool=join(this.versions,'object-pool')
    for(const dir of await readdir(objects)){
      if(dir!=='pack' && !/^[0-9a-f]{2}$/.test(dir))continue
      await mkdir(join(pool,dir),{recursive:true,mode:0o700})
      for(const name of await readdir(join(objects,dir))){
        const file=join(objects,dir,name),shared=join(pool,dir,name)
        try{await link(file,shared)}catch(error){
          const code=(error as NodeJS.ErrnoException).code
          if(code==='EPERM'||code==='ENOTSUP')return
          if(code!=='EEXIST')throw error
          const temp=file+'.'+randomUUID()
          try{await link(shared,temp)}catch(error){
            if(['EMLINK','EPERM','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??''))continue
            throw error
          }
          await rename(temp,file)
        }
      }
    }
  }
  async capture(source:string|null,signal:AbortSignal):Promise<WorkspaceVersion>{
    await mkdir(this.versions,{recursive:true,mode:0o700})
    const temp=await mkdtemp(join(this.versions,'.capture-'))
    const files=join(temp,'files')
    try {
      await mkdir(files)
      if(source!==null)await this.copy(source,files,signal)
      signal.throwIfAborted()
      const hasGit=existsSync(join(files,'.git'))
      if(!hasGit)await git(files,['init','-q'],signal)
      const rawAttributes=join(files,'.git','info','attributes')
      await mkdir(dirname(rawAttributes),{recursive:true})
      await writeFile(rawAttributes,'* -text -crlf -ident -filter -working-tree-encoding !eol\n')
      const head=(await git(files,['rev-parse','--verify','--quiet','HEAD'],signal).catch(error=>{
        if(error.code!==1)throw error
        return ''
      })).trim()||null
      const index=(await git(files,['write-tree'],signal)).trim()
      // A clean copy of the index is retained by its own ref; add never touches the source.
      await git(files,['add','-A','-f','--','.'],signal)
      const tree=(await git(files,['write-tree'],signal)).trim()
      const commit=(await git(files,['commit-tree',tree,'-m','Visible workspace'],signal)).trim()
      await git(files,['update-ref',versionRef,commit],signal)
      await git(files,['update-ref','refs/harness/index',index],signal)
      const dirs=hasGit?[]:(await emptyDirs(files)).sort()
      const intentFile=join(files,'.git','info','workspace-intent')
      const intent=existsSync(intentFile)?createHash('sha256').update(await readFile(intentFile)).digest('hex'):undefined
      const id=workspaceKey(JSON.stringify([hasGit,head,index,tree,dirs,...(intent?[intent]:[])]))
      if(existsSync(join(this.versions,id,'version.json')))return this.version(id)
      const record:WorkspaceVersion={id,head,index,tree,commit,intent,git:hasGit,emptyDirs:dirs}
      const repo=join(temp,'repo')
      await rename(join(files,'.git'),repo)
      await rm(files,{recursive:true,force:true})
      await rm(join(repo,'index'),{force:true})
      await git(temp,['--git-dir='+repo,'config','core.bare','true'],signal)
      await this.shareObjects(repo)
      await writeFile(join(temp,'version.json'),JSON.stringify(record),{mode:0o600})
      try {await rename(temp,join(this.versions,id))} catch(error){if(!existsSync(join(this.versions,id,'version.json')))throw error}
      return record
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  async checkout(version:WorkspaceVersion,cwd:string,signal:AbortSignal){
    signal.throwIfAborted()
    await mkdir(dirname(cwd),{recursive:true,mode:0o700})
    if(existsSync(cwd) && (realpathSync(cwd)!==cwd || (await readdir(cwd)).length))throw Error('Workspace destination is occupied')
    if(!version.git) {
      await mkdir(cwd,{recursive:true,mode:0o700})
      await this.writeTree(this.repo(version),cwd,version.tree,signal)
      for(const dir of version.emptyDirs)await mkdir(join(cwd,dir),{recursive:true})
      return
    }
    // Git resolves this checkout's index and refs in a private repository.
    // Command permissions remain the host runner's responsibility.
    const common=workspaceGitPath(this.state,cwd)
    await mkdir(dirname(common),{recursive:true,mode:0o700})
    await clone(this.repo(version),common)
    // A repository without a first commit has no branch reflogs yet. Create
    // their parent before a sandbox mounts just the private heads directory.
    await mkdir(join(common,'logs','refs','heads'),{recursive:true})
    await git(this.state,['--git-dir='+common,'worktree','add','--quiet','--detach','--no-checkout',cwd,version.head??version.commit],signal)
    await git(cwd,['read-tree','--reset','-u',version.tree],signal)
    await git(cwd,['read-tree',version.index],signal)
    if(version.intent)await git(cwd,['--literal-pathspecs','add','-N','--pathspec-from-file='+join(common,'info','workspace-intent'),'--pathspec-file-nul'],signal)
    await rm(join(common,'info','attributes'),{force:true})
    if(!version.head)await git(cwd,['symbolic-ref','HEAD','refs/heads/workspace-unborn'],signal)
  }
  async readonlyCheckout(version:WorkspaceVersion,cwd:string,signal:AbortSignal){
    await this.writeTree(this.repo(version),cwd,version.tree,signal)
    for(const dir of version.emptyDirs)await mkdir(join(cwd,dir),{recursive:true})
    if(version.git){
      const local=join(cwd,'.git')
      await clone(this.repo(version),local)
      await git(cwd,['--git-dir='+local,'config','core.bare','false'],signal)
      await git(cwd,['read-tree',version.index],signal)
      if(version.intent)await git(cwd,['--literal-pathspecs','add','-N','--pathspec-from-file='+join(local,'info','workspace-intent'),'--pathspec-file-nul'],signal)
    }
  }
  async writeTree(repo:string,cwd:string,tree:string,signal:AbortSignal) {
    const temp=await mkdtemp(join(tmpdir(),'roppo-workspace-index-'))
    const index=join(temp,'index')
    try {
      await git(cwd,['read-tree','--reset','-u',tree],signal,{GIT_DIR:repo,GIT_WORK_TREE:cwd,GIT_INDEX_FILE:index})
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  async merge(base:WorkspaceVersion,target:WorkspaceVersion,change:WorkspaceVersion,area:string,signal:AbortSignal){
    const repo=join(area,'repo')
    await clone(this.repo(target),repo)
    const run=(args:string[])=>git(area,['--git-dir='+repo,...args],signal)
    for(const version of [base,change])await run(['-c','protocol.file.allow=always','fetch','-q','--no-tags',this.repo(version),versionRef])
    const anchored=async(version:WorkspaceVersion)=>(await run(['commit-tree',version.tree,'-p',base.commit,'-m','Workspace delta'])).trim()
    const ours=await anchored(target),theirs=await anchored(change)
    try {
      const output=await run(['merge-tree','--write-tree','--name-only','-z',ours,theirs])
      return {repo,tree:output.split('\0')[0]!,conflicted:false,conflicts:[] as string[]}
    }catch(error){
      const e=error as {code?:number;stdout?:string}
      if(e.code!==1)throw error
      const [tree,...conflicts]=(e.stdout??'').split('\0\0')[0]!.split('\0')
      return {repo,tree:tree!,conflicted:true,conflicts}
    }
  }
  async verifiedTree(repo:string,before:string,merged:string,checked:WorkspaceVersion,signal:AbortSignal){
    if(checked.tree===merged)return true
    const run=(args:string[])=>git(dirname(repo),['--git-dir='+repo,...args],signal)
    await run(['-c','protocol.file.allow=always','fetch','-q','--no-tags',this.repo(checked),versionRef])
    // Build output may add files. Changes to candidate inputs or resurrection of a
    // deliberately removed file would mean the test exercised different code.
    if(await run(['diff','--no-renames','--name-only','-z','--diff-filter=DMT',merged,checked.tree]))return false
    const removed=new Set((await run(['diff','--no-renames','--name-only','-z','--diff-filter=D',before,merged])).split('\0').filter(Boolean))
    return !(await run(['diff','--no-renames','--name-only','-z','--diff-filter=A',merged,checked.tree])).split('\0').some(path=>removed.has(path))
  }
  async publish(repo:string,cwd:string,before:string,after:string,guard:()=>void|Promise<void>,signal:AbortSignal){
    if(before===after){await guard();return}
    const patch=join(dirname(repo),'publish.patch')
    await git(dirname(repo),['--git-dir='+repo,'diff','--binary','--full-index','--no-ext-diff','--no-textconv',
      '--no-renames','--output='+patch,before,after,'--'],signal)
    const settings={GIT_DIR:repo,GIT_WORK_TREE:cwd}
    await git(cwd,['apply','--check','--binary',patch],signal,settings)
    await guard()
    // Once publication starts, caller cancellation must not interrupt the filesystem write.
    await git(cwd,['apply','--binary','--whitespace=nowarn',patch],undefined,settings)
  }
}
