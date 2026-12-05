import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { hostPrivateFiles } from './private-files.ts'
import { sandboxCommand, type OsSandboxDriver as SandboxDriver } from '#roppo-harness'
export { sandboxCommand, sandboxEnvironment, networkEnvironment, type CommandSpec, type OsSandboxDriver as SandboxDriver } from '#roppo-harness'
export function startSandboxRunner(specPath:string,interactive=false){
 const runner=fileURLToPath(new URL('./work-runner.ts',import.meta.url))
 const loader=fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs',import.meta.url))
 return spawn(process.execPath,['--import',loader,runner,specPath],{detached:process.platform!=='win32',stdio:interactive?['ignore','ignore','ignore','ipc']:'ignore',shell:false})
}
/** Windows does not deliver POSIX signals to the runner. Terminate the owned process tree. */
export function stopWindowsProcessTree(pid:number) {
 const taskkill=join(process.env.SystemRoot??'C:\\Windows','System32','taskkill.exe')
 spawnSync(taskkill,['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true,timeout:2000})
}
/** Check actual namespace/process startup, rather than just finding bwrap on PATH. */
export async function probeSandbox(driver:SandboxDriver,codex:string){
 if(driver==='disabled')return {driver,commandsEnabled:false,verified:false}
 const root=mkdtempSync(join(tmpdir(),'agenthub-sandbox-probe-')),cwd=join(root,'files'),scratch=join(root,'tmp')
 mkdirSync(cwd);mkdirSync(scratch)
 try{
  const launch=sandboxCommand({sandboxDriver:driver,codex,cwd,scratch,privatePaths:hostPrivateFiles(),sandbox:'read-only',network:false,command:process.platform==='win32'?'echo agenthub-sandbox-probe':'printf agenthub-sandbox-probe'})
  const env=Object.fromEntries(['PATH','USER','LOGNAME','LANG','LC_ALL','SYSTEMROOT','SystemRoot'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]!]))
  Object.assign(env,{HOME:scratch,TMPDIR:scratch,TMP:scratch,TEMP:scratch})
  // A diagnostic must not wait indefinitely for a child that ignores SIGTERM.
  // execFile completes after child close, before the temporary tree is removed.
  const result=await promisify(execFile)(launch.command,launch.args,{cwd,env,timeout:10000,killSignal:'SIGKILL',maxBuffer:64000,encoding:'utf8'})
  if(result.stdout.trim()!=='agenthub-sandbox-probe')throw Error('Unexpected sandbox probe output')
  return {driver,commandsEnabled:true,verified:true,platform:process.platform}
 }catch(error:any){
  const stderr=String(error.stderr??'')
  if(driver==='bubblewrap'&&/namespace|mount proc|Operation not permitted/.test(stderr))throw Error('Bubblewrap startup denied by namespace/proc policy. Check the Linux host or outer container policy; see docs/LINUX.md. No unrestricted fallback was used.')
  throw Error('Sandbox process probe failed ('+driver+'): '+String(error.code??error.message).slice(0,160))
 }finally{rmSync(root,{recursive:true,force:true})}
}
