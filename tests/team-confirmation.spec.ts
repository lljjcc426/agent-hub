import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { reviewInput, StageLedger } from '../src/direct-team-stages.ts'
import { parseTeamTemplate } from '../src/direct-team-template.ts'
import { executionRestriction, experimentMachines, experimentTimeMs, stagePrompt, StageQuestion } from '../src/team-confirmation.ts'
import { taskBinding } from '../src/team-checks.ts'
import type { WorkItem } from '../src/work.ts'
import { harnessQuestion, questionCommand } from '../web/workspace-ui/src/live/request-cards.ts'

it('converts explicit duration units without treating money, work or GPU time as elapsed time',()=>{
  expect(experimentTimeMs(0.12,'秒')).toBe(120)
  expect(experimentTimeMs(3,'minutes')).toBe(180_000)
  expect(experimentTimeMs(1.5,'小时')).toBe(5_400_000)
  expect(experimentTimeMs(0,'ms')).toBe(0)
  for (const unit of ['元','次','卡时','GPU-hours','CPU 秒','人小时','M']) expect(experimentTimeMs(1,unit)).toBeUndefined()
})

const id=randomUUID()
const input={id,decision:'accept' as const,summary:'Plan checked'}
const row={name:'Check',claims:['H'],after:[],inputs:[],output:'Records',accept:'Pass'}
const plan={plan_id:'P',version:'v1',claims:['H'],unit:'hours',budget:2,reserve:0.3,
  tasks:[{...row,id:'a',phase:'prepare',cost:0.1},
    {...row,id:'b',phase:'smoke',cost:0.2,logPath:'b.log'},
    {...row,id:'c',phase:'run',cost:1,logPath:'c.log'}]}
const machines=experimentMachines(true,['check','workspace-read','workspace-write','workspace-shell','command'].map(
  (access,i)=>({connection:'app:ssh:'+i,name:'Lab '+i,access,...(i===3 && {workspace:'ssh:3'})})))
const binding=taskBinding(plan)

it('validates stage configuration and requires one human choice for the current report',()=>{
  const template=readFileSync('examples/teams/research-experiment-team.yaml','utf8')
  for(const bad of [template.replace('readInputs: true','readInputs: false'),
    template.replace('userReview: topic','userReview: experiment'),template.replace('commandLogs: task-plan','commandLogs: explicit')])
    expect(()=>parseTeamTemplate(bad)).toThrow()
  const stages=parseTeamTemplate(template).root.stages!
  const ledger=new StageLedger(stages,()=>({state:'completed',result:{report:'draft'}} as WorkItem))
  ledger.start(stages[0]!.role,id)
  ledger.page(id,0,5)
  const topic={id:'1',label:'First',detail:'Check'}
  const selection={kind:'topic' as const,jobId:id,summary:'First',topic}
  expect(()=>reviewInput.parse({...input,userSelection:selection})).toThrow()
  expect(()=>ledger.review(input)).toThrow(/user/)
  expect(()=>ledger.review(input,undefined,{...selection,jobId:randomUUID()})).toThrow(/user/)
  ledger.review(input,undefined,selection)
  expect(ledger.selection('topic')).toEqual(selection)
  ledger.start(stages[0]!.role,randomUUID())
  expect(ledger.selection('topic')).toBeUndefined()
  expect(()=>ledger.bind({template:stages[1]!.role})).toThrow(/team_review/)
})

it('offers real command grants only and uses planned costs including reserve, not the ceiling',async()=>{
  expect(machines.map(m=>m.id)).toEqual(['local','app:ssh:3','app:ssh:4'])
  const prompt=stagePrompt('experiment','report',input,binding,machines)
  expect(prompt).toMatchObject({plan:'P / v1',budgets:[{id:'smoke',amount:0.3,tasks:['a','b']},{id:'full',amount:1.6,tasks:['a','b','c']}]})
  const question=new StageQuestion(id,prompt)
  const wait=question.wait(new AbortController().signal)
  const answer={action:'experiment',device:'app:ssh:3',budget:'smoke'}
  for (const invalid of [{...answer,budget:'extra'},{...answer,device:'app:ssh:2'},{...answer,cost:42},{action:'topic',topic:'1'}])
    expect(()=>question.answer(JSON.stringify(invalid))).toThrow()
  const form=harnessQuestion(question.card('run'))
  const command=questionCommand(form,[JSON.stringify(answer)])!
  expect(command).toMatchObject({route:'/harness-cards',body:{id:question.id,kind:'question',runId:'run',answer:JSON.stringify(answer)}})
  question.answer(JSON.stringify(answer))
  const outcome=await wait
  if (outcome.action!=='accept' || outcome.selection.kind!=='experiment') throw Error('expected selection')
  const selection=outcome.selection
  const check=(connection:string,taskId?:string,tool='execute')=>executionRestriction(selection,'connector_tool_call',{connection,tool,taskId})
  expect(check('app:ssh:3',undefined,'ssh_check')).toBeUndefined()
  expect(check('ssh:3','b')).toBeUndefined()
  expect(check('app:ssh:4','b')).toMatch(/device/)
  expect(check('ssh:3')).toMatch(/budget/)
  expect(check('ssh:3','c')).toMatch(/budget/)
  expect(executionRestriction(selection,'workspace_shell',{taskId:'a'})).toMatch(/device/)
  expect(()=>question.answer(JSON.stringify(answer))).toThrow()
})

it('does not grant execution for an unsupported machine, blocked plan, or missing decision',async()=>{
  const prompt=stagePrompt('experiment','report',{...input,devices:['app:ssh:missing']},binding,machines)
  expect(prompt).toMatchObject({devices:[],budgets:[],blocked:expect.any(String)})
  expect(stagePrompt('experiment','report',{...input,blocked:'Plan only'},binding,machines))
    .toMatchObject({budgets:[],blocked:'Plan only'})
  const question=new StageQuestion(id,prompt)
  const controller=new AbortController()
  const wait=question.wait(controller.signal)
  expect(()=>question.answer('yes')).toThrow()
  expect(()=>question.answer(JSON.stringify({action:'experiment',device:'local',budget:'full'}))).toThrow()
  controller.abort(Error('cancelled'))
  await expect(wait).rejects.toThrow('cancelled')
  expect(()=>question.answer(JSON.stringify({action:'stop'}))).toThrow()
})

it('requires distinct topics, ordered phases and local log bindings before opening a choice',()=>{
  const one={label:'one',detail:'details'}
  expect(()=>stagePrompt('topic','report',{...input,topics:[one,one]},undefined,[])).toThrow(/distinct/)
  expect(()=>stagePrompt('experiment','report',input,undefined,machines)).toThrow(/validated/)
  for(const tasks of [plan.tasks.slice(0,-1),[...plan.tasks].reverse(),
    plan.tasks.map(t=>({...t,phase:undefined})),plan.tasks.map(t=>({...t,logPath:undefined}))])
    expect(()=>stagePrompt('experiment','report',input,taskBinding({...plan,tasks}),machines)).toThrow(/phase|logPath/)
})

it('carries the numeric user limit independently of model text across revisions',async()=>{
  const prompt=stagePrompt('experiment','report',input,binding,machines)
  const question=new StageQuestion(id,prompt)
  const wait=question.wait(new AbortController().signal)
  const reply={action:'revise',feedback:'Keep controls',limit:1.7}
  expect(()=>question.answer(JSON.stringify({...reply,limit:-1}))).toThrow()
  question.answer(JSON.stringify(reply))
  const outcome=await wait
  if(outcome.action!=='revise')throw Error('expected revision')
  expect(outcome.feedback).toContain('1.7 hours')
  expect(outcome.limit).toEqual({unit:'hours',amount:1.7})
  for (const candidate of [binding,{...binding,budget:1.7,unit:'days'},{...binding,total:2.1,budget:1.7}])
    expect(()=>stagePrompt('experiment','report',input,candidate,machines,outcome.limit)).toThrow(/budget cap/)
  expect(stagePrompt('experiment','report',input,taskBinding({...plan,budget:1.7}),machines,outcome.limit))
    .toMatchObject({limit:outcome.limit,budgets:[{amount:0.3},{amount:1.6}]})
})
