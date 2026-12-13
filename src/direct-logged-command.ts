import { basename } from 'node:path'
import { realpathSync } from 'node:fs'
import { z } from 'zod'
import { shellInput } from '#roppo-harness'
import { commandLogPath, resolvedLogPath, type ReportBinding } from './team-checks.ts'
import { spec } from './direct-assistant-tools.ts'

const program = z.array(z.string().max(24000).refine(arg=>!arg.includes('\0'))).min(1).max(512)
  .describe('One program and literal arguments, e.g. ["python3","study/run.py"]. No shell command strings, pipes or redirections.')
const single = shellInput.pick({yieldMs:true,outputMode:true,background:true}).extend({
  argv:program,
  logPath:commandLogPath.optional().describe('New relative .log file for merged stdout and stderr. Omit for setup and packaging.'),
})
const planned = single.omit({logPath:true}).extend({
  taskId:z.string().min(1).max(80).describe('Task ID from the accepted task-plan. The host supplies that task’s logPath.'),
})
export function loggedShellTool(mode:'explicit'|'task-plan') {
  return spec('workspace_shell',
    'Execute one local program with literal argv and preserve its exit code. A log is created exclusively, before execution. ' +
    'Print results to stdout/stderr, never open the same log in your program. For a retry within scope use the same task or log name. The receipt gives the actual new logPath. ' +
    'Use background:true for long jobs to wake on completion, or job_control for unfinished jobs. ' +
    (mode==='explicit'?'Pass logPath for runs.':'Supply taskId for every invocation. Do not pass logPath.'),
    mode==='explicit'?single:planned)
}

const quote = (value:string) => "'" + value.replaceAll("'", "'\\''") + "'"

// Run under the same workspace shell approval and OS sandbox as any other command.
// Open relative to the verified parent. No pipeline, tee or follow-up command owns
// the exit code. In particular, a log that cannot be created must prevent startup.
const record = `
const fs=require('node:fs'),p=require('node:path'),os=require('node:os')
const [root,log,program,...args]=process.argv.slice(1)
const parent=p.resolve(p.dirname(log))
if(fs.realpathSync('.')!==root) throw Error('Workspace changed')
process.chdir(parent)
if(fs.realpathSync('.')!==parent) throw Error('Log directory changed or linked')
const fd=fs.openSync(p.basename(log),'wx+',0o600)
try{
  const result=require('node:child_process').spawnSync(program,args,{cwd:root,stdio:['ignore',fd,fd]})
  process.exitCode=result.status ?? (result.signal ? 128+(os.constants.signals[result.signal]||0) : 1)
  if(result.error) throw result.error
  const size=fs.fstatSync(fd).size
  const bytes=Buffer.alloc(Math.min(4096,size))
  const count=fs.readSync(fd,bytes,0,bytes.length,size-bytes.length)
  if(size>bytes.length) console.log('Last 4096 bytes of '+log+':')
  process.stdout.write(bytes.subarray(0,count))
}finally{fs.closeSync(fd)}
`

// Keep a redelivered tool call bound to its original command. Only a new call
// may use a new log, and never take the path reserved for a different task.
export type LogAttempt = {requested:string; path:string; jobId:string}
type LogHistory = {callId:string; attempts:ReadonlyMap<string,LogAttempt>; finished:(jobId:string)=>boolean}
function attemptLog(path:string, history:LogHistory, binding?:ReportBinding) {
  const previous=history.attempts.get(history.callId)
  if (previous) {
    if (previous.requested!==path) throw Error('Shell call identity was reused with a different log path')
    return previous.path
  }
  const key=(name:string)=>name.normalize('NFC').toLowerCase()
  const requested=key(path), used=new Set<string>()
  let last:LogAttempt|undefined
  for (const item of history.attempts.values()) {
    used.add(key(item.path))
    if (key(item.requested)===requested || key(item.path)===requested) last=item
  }
  if (!last) return path
  if (!history.finished(last.jobId)) throw Error('Check the existing job with job_control before retrying: '+last.jobId)
  if (binding) for (const task of binding.plan.tasks)
    if (task.logPath) used.add(key(resolvedLogPath(task.logPath,binding.version)))
  for (let attempt=2; ; attempt++) {
    const next=path.slice(0,-4)+'.attempt-'+attempt+'.log'
    if (!used.has(key(next))) return commandLogPath.parse(next)
  }
}

export function loggedCommand(cwd:string,args:unknown,mode:'explicit'|'task-plan',binding?:ReportBinding,history?:LogHistory) {
  const input=mode==='explicit'?single.parse(args):planned.parse(args)
  const {argv,yieldMs,outputMode}=input
  const executable=argv[0]!
  if (!executable.trim() || executable.startsWith('-') ||
      (/^(?:ba|da|k|z|a)?sh$|^fish$/i.test(basename(executable)) && argv.slice(1).some(a=>/^-[a-z]*c/.test(a))))
    throw Error('Run a program or script directly. Shell command strings cannot preserve a single exit code.')
  let logPath:string|undefined
  if ('taskId' in input) {
    if (!binding) throw Error('Read and accept the task-plan before executing its commands.')
    if (!binding.plan.tasks.some(t=>t.logPath)) throw Error('The local task-plan must specify logPath for recorded runs.')
    const row=binding.plan.tasks.find(t=>t.id===input.taskId)
    if (!row) throw Error('Unknown taskId in accepted task-plan: '+input.taskId)
    if (row.logPath) logPath=resolvedLogPath(row.logPath,binding.version)
    else if (row.phase==='smoke' || row.phase==='run' || row.phase==='verify')
      throw Error('This local experiment task needs its own logPath: '+input.taskId)
  } else logPath=input.logPath
  const requested=logPath
  if (logPath && history) logPath=attemptLog(logPath,history,binding)
  const words=logPath?[process.execPath,'-e',record,'--',realpathSync(cwd),logPath,...argv]:argv
  const command='exec '+words.map(quote).join(' ')
  const info={...('taskId' in input && {taskId:input.taskId}),...(logPath && {logPath})}
  return {input:{command,yieldMs,outputMode,...(input.background && {background:true,wakeOnCompletion:true})},info,requested,display:argv.map(quote).join(' ')}
}
