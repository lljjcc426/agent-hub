import {execFile} from 'node:child_process'
import {promisify} from 'node:util'


const exec=promisify(execFile)

// Ask gh for the login it already stores on the deployment host. Tokens
// injected for other processes must not select a different GitHub account.
export async function githubCliToken(account:string|undefined,signal?:AbortSignal){
 const env={...process.env,GH_PROMPT_DISABLED:'1'}
 for(const key of ['GH_TOKEN','GITHUB_TOKEN','GH_HOST','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN']){
  delete (env as NodeJS.ProcessEnv)[key]
 }
 try{
  const {stdout}=await exec('gh',['auth','token','--hostname','github.com',...(account?['--user',account]:[])],{
   env,signal,timeout:5000,maxBuffer:4096,encoding:'utf8',
  })
  const token=stdout.trim()
  if(!/^[a-zA-Z\d_]{1,500}$/.test(token))throw Error('GitHub CLI authentication is required for the benchmark')
  return token
 }catch(error){
  signal?.throwIfAborted()
  if((error as NodeJS.ErrnoException)?.code==='ENOENT')throw Error('GitHub CLI is unavailable for the benchmark')
  throw Error('GitHub CLI authentication is required for the benchmark')
 }
}
