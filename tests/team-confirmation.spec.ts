import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { reviewInput, StageLedger, userReviewTool } from '../src/direct-team-stages.ts'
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

it('accepts one JSON-encoded list from a provider and validates each entry',()=>{
  const topics=[{label:'Accuracy',detail:'Compare absolute errors'}]
  const devices=['local']
  expect(userReviewTool.modelInputSchema.properties).toMatchObject({topics:{type:'array'},devices:{type:'array'}})
  expect(reviewInput.parse({...input,topics:JSON.stringify(topics),devices:JSON.stringify(devices)}))
    .toMatchObject({topics,devices})
  for(const bad of ['{}','null','[','[]','[{"label":"missing detail"}]',JSON.stringify(JSON.stringify(topics))])
    expect(reviewInput.safeParse({...input,topics:bad}).success).toBe(false)
  expect(reviewInput.safeParse({...input,devices:'[1]'}).success).toBe(false)
})

it('allows ordinary reviews and binds an optional card only to the requested version',()=>{
  const template=readFileSync('examples/teams/research-experiment-team.yaml','utf8')
  expect(()=>parseTeamTemplate(template.replace('validator: task-plan','validator: plan-summary'))).toThrow()
  const stages=parseTeamTemplate(template).root.stages!
  const ledger=new StageLedger(stages,()=>({state:'completed',result:{report:'draft'}} as WorkItem))
  ledger.start(stages[0]!.role,id)
  ledger.page(id,0,5)
  const topic={id:'1',label:'First',detail:'Check'}
  const selection={kind:'topic' as const,jobId:id,summary:'First',topic}
  expect(()=>reviewInput.parse({...input,userSelection:selection})).toThrow()
  const request={...input,ask:'topic' as const}
  expect(ledger.confirmation(input)).toBeUndefined()
  expect(ledger.confirmation(request)).toEqual({kind:'topic',report:'draft'})
  expect(()=>ledger.review(request)).toThrow(/user/)
  expect(()=>ledger.review(request,undefined,{...selection,jobId:randomUUID()})).toThrow(/user/)
  ledger.review(request,undefined,selection)
  expect(ledger.selection('topic')).toEqual(selection)
  ledger.start(stages[0]!.role,randomUUID())
  expect(ledger.selection('topic')).toBeUndefined()
  expect(()=>ledger.bind({template:stages[1]!.role})).toThrow(/team_review/)
  const legacy=new StageLedger([{...stages[0]!,userReview:'topic',append:true}],()=>({state:'completed',result:{report:'draft'}} as WorkItem))
  legacy.start(stages[0]!.role,id)
  legacy.page(id,0,5)
  expect(legacy.publishesReports).toBe(false)
  expect(legacy.confirmation(input)).toBeUndefined()
  expect(legacy.review(input)).not.toHaveProperty('userSelection')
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

it('does not grant execution for an unsupported machine or missing decision',async()=>{
  const prompt=stagePrompt('experiment','report',{...input,devices:['app:ssh:missing']},binding,machines)
  expect(prompt).toMatchObject({devices:[],budgets:[],blocked:expect.any(String)})
  const question=new StageQuestion(id,prompt)
  const controller=new AbortController()
  const wait=question.wait(controller.signal)
  expect(()=>question.answer('yes')).toThrow()
  expect(()=>question.answer(JSON.stringify({action:'experiment',device:'local',budget:'full'}))).toThrow()
  controller.abort(Error('cancelled'))
  await expect(wait).rejects.toThrow('cancelled')
  expect(()=>question.answer(JSON.stringify({action:'stop'}))).toThrow()
})

it('shows limitations without disabling otherwise valid choices and checks device per budget',async()=>{
  const prompt=stagePrompt('experiment','report',{...input,blocked:'Missing production data'},binding,machines)
  expect(prompt).toMatchObject({budgets:[{id:'smoke'},{id:'full'}],blocked:'Missing production data'})
  const question=new StageQuestion(id,prompt)
  const wait=question.wait(new AbortController().signal)
  question.answer(JSON.stringify({action:'experiment',device:'local',budget:'smoke'}))
  expect(await wait).toMatchObject({action:'accept',selection:{budget:{tasks:['a','b']}}})
  const partial=taskBinding({...plan,tasks:plan.tasks.map(t=>t.phase==='run'?{...t,logPath:undefined}:t)})
  const local=machines.slice(0,1)
  expect(stagePrompt('experiment','report',input,partial,local)).toMatchObject({budgets:[{id:'smoke'}]})
  expect(stagePrompt('experiment','report',input,taskBinding({...plan,tasks:plan.tasks.slice(0,-1)}),local))
    .toMatchObject({budgets:[{id:'smoke'}]})
  const mixed=stagePrompt('experiment','report',input,partial,machines)
  expect(mixed).toMatchObject({budgets:[{id:'smoke'},{id:'full',devices:['app:ssh:3','app:ssh:4']}]})
  const both=new StageQuestion(id,mixed)
  const choice=both.wait(new AbortController().signal)
  expect(()=>both.answer(JSON.stringify({action:'experiment',device:'local',budget:'full'}))).toThrow()
  both.answer(JSON.stringify({action:'experiment',device:'app:ssh:3',budget:'full'}))
  expect(await choice).toMatchObject({action:'accept',selection:{budget:{id:'full'}}})
})

it('requires distinct topics and ordered phases before opening a structured choice',()=>{
  const one={label:'one',detail:'details'}
  expect(()=>stagePrompt('topic','report',{...input,topics:[one,one]},undefined,[])).toThrow(/distinct/)
  expect(()=>stagePrompt('experiment','report',input,undefined,machines)).toThrow(/validated/)
  for(const tasks of [[...plan.tasks].reverse(),plan.tasks.map(t=>({...t,phase:undefined}))])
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
