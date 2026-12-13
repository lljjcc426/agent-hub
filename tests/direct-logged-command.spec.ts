import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { loggedCommand, type LogAttempt } from '../src/direct-logged-command.ts'
import { parseTeamTemplate } from '../src/direct-team-template.ts'
import { checkTaskPlan, planRemovals, resolveTaskPlan, taskBinding } from '../src/team-checks.ts'

const roots:string[]=[]
function temp() {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'logged shell-')))
  roots.push(dir)
  return dir
}
afterEach(()=>{ for(const dir of roots.splice(0)) rmSync(dir,{recursive:true,force:true}) })
const execute=(cwd:string,argv:string[],logPath?:string)=>{
  const {input}=loggedCommand(cwd,{argv,logPath},'explicit')
  return spawnSync('/bin/sh',['-c',input.command],{cwd,encoding:'utf8'})
}

it('keeps a long logged command attached to its turn for a completion notification',()=>{
  const {input}=loggedCommand(temp(),{argv:['echo','done'],background:true},'explicit')
  expect(input).toMatchObject({background:true,wakeOnCompletion:true})
})

it('preserves literal arguments, stdout, stderr and failure even with a long log and no final newline',()=>{
  const cwd=temp(), log="研究er's result.log", literal="a'b; touch extra | $(touch extra)"
  const result=execute(cwd,[process.execPath,'-e',
    "process.stdout.write('a'.repeat(8000));console.log(process.argv[1]);process.stderr.write('bad');process.exitCode=17",literal],log)
  expect(result.status).toBe(17)
  expect(result.stdout).toContain(literal+'\nbad')
  expect(result.stdout.length).toBeLessThan(4300)
  expect(readFileSync(join(cwd,log),'utf8')).toBe('a'.repeat(8000)+literal+'\nbad')
  expect(existsSync(join(cwd,'extra'))).toBe(false)
  expect(execute(cwd,[process.execPath,'-e','process.exit(29)']).status).toBe(29)
  expect(execute(cwd,[process.execPath,'-e','process.kill(process.pid,"SIGTERM")'],'signal.log').status).toBe(143)
})

it('fails before starting when the log exists or its parent is missing or linked',()=>{
  const cwd=temp(), other=temp()
  writeFileSync(join(cwd,'old.log'),'original')
  symlinkSync(other,join(cwd,'linked'))
  symlinkSync('old.log',join(cwd,'alias.log'))
  for(const log of ['old.log','alias.log','missing/run.log','linked/run.log']){
    const result=execute(cwd,[process.execPath,'-e','require("node:fs").writeFileSync("started","1")'],log)
    expect(result.status).not.toBe(0)
    expect(existsSync(join(cwd,'started'))).toBe(false)
  }
  expect(readFileSync(join(cwd,'old.log'),'utf8')).toBe('original')
  expect(existsSync(join(other,'run.log'))).toBe(false)
})

const row={id:'run',name:'Run',claims:['C'],inputs:[],after:[],output:'raw.csv',accept:'complete',cost:1,logPath:'logs/{version}/run.log'}
const data={plan_id:'P',version:'v1',unit:'hours',claims:['C'],budget:2,reserve:0,tasks:[row]}
it('keeps retry logs separate from other task paths and binds redeliveries to the original attempt',()=>{
  const cwd=temp()
  const binding=taskBinding({...data,tasks:[row,{...row,id:'other',logPath:'logs/{version}/RUN.ATTEMPT-2.log'}]})
  const attempts=new Map<string,LogAttempt>()
  const call=(callId:string,finished=true,taskId='run')=>loggedCommand(cwd,{taskId,argv:['true']},'task-plan',binding,
    {callId,attempts,finished:()=>finished}).info.logPath!
  const requested='logs/v1/run.log'
  attempts.set('a',{requested,path:call('a'),jobId:'first'})
  expect(()=>call('b',false)).toThrow(/job_control.*first/)
  expect(()=>call('a',true,'other')).toThrow(/different log path/)
  attempts.set('b',{requested,path:call('b'),jobId:'second'})
  expect(call('a')).toBe('logs/v1/run.log')
  expect(call('b')).toBe('logs/v1/run.attempt-3.log')
  expect(call('c')).toBe('logs/v1/run.attempt-4.log')
})

it('uses only an accepted task plan and an unambiguous log path',()=>{
  const cwd=temp(), binding=taskBinding(data), argv=['python3','study.py']
  const args={argv,taskId:'run'}
  expect(loggedCommand(cwd,args,'task-plan',binding).info).toEqual({taskId:'run',logPath:'logs/v1/run.log'})
  expect(()=>loggedCommand(cwd,args,'task-plan')).toThrow(/accept/)
  const missing=taskBinding({...data,tasks:[{...row,logPath:undefined}]})
  expect(()=>loggedCommand(cwd,args,'task-plan',missing)).toThrow(/logPath/)
  const partial=taskBinding({...data,tasks:[{...row,id:'pilot',phase:'smoke'},{...row,phase:'run',logPath:undefined}]})
  expect(loggedCommand(cwd,{...args,taskId:'pilot'},'task-plan',partial).info.logPath).toBe('logs/v1/run.log')
  expect(()=>loggedCommand(cwd,args,'task-plan',partial)).toThrow(/logPath/)
  expect(()=>loggedCommand(cwd,{...args,taskId:'unknown'},'task-plan',binding)).toThrow(/Unknown/)
  expect(()=>loggedCommand(cwd,{...args,logPath:'override.log'},'task-plan',binding)).toThrow()
  for(const invalid of [{command:'true'},{argv:['sh','-c','false; echo ok']},{argv:['/bin/bash','-lc','false | cat']},
    {argv:['']},{argv:['-c']},{argv:['a\0b']},...['../x.log','/tmp/x.log','a/../x.log','x.txt','a\\x.log'].map(logPath=>({argv,logPath}))])
    expect(()=>loggedCommand(cwd,invalid,'explicit')).toThrow()
  const solo=readFileSync('examples/teams/research-experiment.yaml','utf8')
  expect(()=>parseTeamTemplate(solo.replace('commandLogs: explicit','commandLogs: task-plan'))).toThrow(/task-plan/)
})

it('renders the same version as the executor, detects collisions and flags path changes on revision',()=>{
  const base={id:randomUUID(),binding:taskBinding(data)}
  const patch={base:base.id,version:'v2',updates:[]}
  const updated=resolveTaskPlan(patch,base)
  expect(checkTaskPlan(updated)).toContain('logs/v2/run.log')
  expect(loggedCommand(temp(),{taskId:'run',argv:['true']},'task-plan',taskBinding(updated)).info.logPath).toBe('logs/v2/run.log')
  expect(()=>checkTaskPlan({...updated,tasks:[row,{...row,id:'verify',logPath:'logs/V2/RUN.log'}]})).toThrow(/Duplicate logPath/)
  expect(()=>checkTaskPlan({...updated,tasks:[{...row,output:'raw.csv, wrong.log'}]})).toThrow(/only in logPath/)
  const edited=taskBinding({...data,tasks:[{...row,logPath:'logs/v1/new.log'}]})
  expect(planRemovals(base.binding,edited)).toContain('run logPath')
  expect(()=>resolveTaskPlan(patch,{...base,binding:edited})).toThrow(/logPath/)
})
