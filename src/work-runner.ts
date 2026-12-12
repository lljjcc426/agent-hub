import {terminalCommand,writeCommandInput} from '#roppo-harness/terminal'
import {spawn} from 'node:child_process'
import {readFileSync,writeFileSync,renameSync,openSync,writeSync,closeSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {latexCommand} from './latex-command.ts'
import {hostShellCommand,sandboxCommand,sandboxEnvironment} from '#roppo-harness'
import {directSandboxCommand,directSandboxTempRoot} from './direct-sandbox.ts'
import {stopWindowsProcessTree} from './sandbox.ts'
import {beginWorkPatch} from './work-patch-capture.ts'
import {prepareGitHome} from './git-identity.ts'
const spec=JSON.parse(readFileSync(process.argv[2]!,'utf8'))
const output=openSync(join(spec.directory,spec.id+'.output'),'a',0o600)
let bytes=0,droppedBytes=0,stopping=false,killTimer:ReturnType<typeof setTimeout>|undefined
const scratch=mkdtempSync(join(spec.commandSandbox ? directSandboxTempRoot() : tmpdir(),'roppo-job-'))
let launch:ReturnType<typeof sandboxCommand>
function publishResult(exitCode:number|null,signal:NodeJS.Signals|null,error?:string) {
 const destination=join(spec.directory,spec.id+'.result.json'),temporary=destination+'.new'
 writeFileSync(temporary,JSON.stringify({id:spec.id,exitCode,signal,endedAt:Date.now(),bytes,droppedBytes,...(error?{error}:{})}),{mode:0o600})
 renameSync(temporary,destination)
}
try{
 if(spec.gitProfile)prepareGitHome(scratch,spec.gitProfile)
 launch=spec.latex ? latexCommand({...spec,scratch})
  : spec.commandSandbox ? directSandboxCommand({...spec,scratch,interactive:spec.inputMode==='terminal'})
  : spec.hostExecution ? hostShellCommand(spec.command) : sandboxCommand({...spec,scratch})
}catch(error){
 closeSync(output);rmSync(scratch,{recursive:true,force:true})
 publishResult(null,null,String(error))
 process.exit(1)
}
const env=sandboxEnvironment(scratch,launch.developerBin,!spec.commandSandbox && spec.network,spec.hostExecution ? spec.cwd : undefined)
if(spec.latex)Object.assign(env,{ROPPO_LATEX_INPUT:spec.latex.entry,ROPPO_LATEX_ACCOUNT_CACHE:spec.latex.accountCache,
 ROPPO_LATEX_OFFLINE:spec.network?'0':'1'})
const captures=(spec.patchRoots??[]).map(({root,index}:{root:string;index:number})=>({index,capture:beginWorkPatch({...spec,cwd:root})}))
const run=terminalCommand(launch.command,launch.args,spec.inputMode)
// A reviewed command's own budget survives a foreground/background transition.
const expired='Command time limit reached'
if(spec.commandDeadline!==undefined && Date.now()>=spec.commandDeadline){
 closeSync(output);rmSync(scratch,{recursive:true,force:true})
 for(const {capture} of captures)capture?.discard()
 publishResult(124,null,expired)
 process.exit(1)
}
const child=spawn(run.command,run.args,{cwd:spec.cwd,env,stdio:[spec.inputMode?'pipe':'ignore','pipe','pipe'],shell:false})
child.stdin?.on('error',()=>{})
if(spec.inputMode){
 let queue=Promise.resolve(),closed=false
 process.on('message',(message: {request:string;text:string;eof:boolean})=>{
  queue=queue.then(async()=>{
   try{
    if(closed)throw Error('stdin_closed: Input has ended.')
    if(message.eof)closed=true
    await writeCommandInput(child.stdin,spec.inputMode,message.text,message.eof)
    process.send?.({request:message.request,accepted:true})
   }catch(error){process.send?.({request:message.request,error:error instanceof Error?error.message:'Input failed'})}
  })
 })
}

const append=(chunk:Buffer)=>{const count=Math.min(chunk.length,Math.max(0,spec.maxOutputBytes-bytes));if(count)writeSync(output,chunk.subarray(0,count));bytes+=count;droppedBytes+=chunk.length-count}
child.stdout!.on('data',append);child.stderr!.on('data',append)
const stop=()=>{
 if(stopping)return;stopping=true
 if(process.platform==='win32'){
  if(child.pid)stopWindowsProcessTree(child.pid)
  return
 }
 try{process.kill(-process.pid,'SIGTERM')}catch{}
 killTimer=setTimeout(()=>{try{process.kill(-process.pid,'SIGKILL')}catch{}},2000)
}
process.on('SIGTERM',stop);process.on('SIGINT',stop)
const monitor=setInterval(()=>{try{process.kill(spec.hostPid,0);if(readFileSync(spec.hostLock,'utf8').trim()!==String(spec.hostPid))stop()}catch{stop()}},300)
let failure:string|undefined
let commandTimer:ReturnType<typeof setTimeout>|undefined
function armDeadline() {
 if(spec.commandDeadline===undefined || stopping)return
 const remaining=spec.commandDeadline-Date.now()
 if(remaining<=0){failure=expired;stop();return}
 commandTimer=setTimeout(armDeadline,Math.min(remaining,2_147_483_647)).unref()
}
armDeadline()
child.once('error',error=>{failure=String(error)})
child.once('close',(exitCode,signal)=>{
 if(commandTimer)clearTimeout(commandTimer)
 if(process.connected)process.disconnect?.();clearInterval(monitor);if(killTimer)clearTimeout(killTimer);closeSync(output);rmSync(scratch,{recursive:true,force:true})
 for(const {index,capture} of captures){
  if(stopping){capture?.discard();continue}
  capture?.finish(join(spec.directory,spec.id+'.'+index+'.patch'))
 }
 publishResult(failure===expired?124:exitCode,signal,failure)
})
