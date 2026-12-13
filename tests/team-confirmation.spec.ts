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

const brief={
  question:'请选择交付格式',
  fields:[{id:'format',label:'交付格式',type:'multi' as const,options:[{id:'pdf',label:'PDF'},{id:'html',label:'网页'}]}],
}
const execution={scopeLabel:'工作量',deviceLabel:'目标环境',limitLabel:'用量上限',
  choices:[{id:'verify',label:'验证读数',through:'b'},{id:'finish',label:'完成对比',through:'c'}]}
const ask={question:'下一步做什么？',execution}
const submitted=(values:unknown)=>JSON.stringify({action:'submit',values})
const promptFor=(request=ask)=>stagePrompt(request,'private report',binding,machines)

it('accepts a generic ask object or one JSON encoding, with no scenario names or implicit questions',()=>{
  expect(userReviewTool.modelInputSchema.properties).toMatchObject({ask:{type:'object'}})
  for (const value of [brief,ask])
    expect(reviewInput.parse({...input,ask:JSON.stringify(value)})).toMatchObject({ask:value})
  for (const invalid of ['{}','null','[','topic','experiment',JSON.stringify(JSON.stringify(brief)),{question:'ok',topics:[]}])
    expect(reviewInput.safeParse({...input,ask:invalid}).success).toBe(false)
})

it('binds an optional submission to one reviewed version and preserves plain reviews',async()=>{
  const template=readFileSync('examples/teams/research-experiment-team.yaml','utf8')
  expect(()=>parseTeamTemplate(template.replace('validator: task-plan','validator: plan-summary'))).toThrow()
  const stages=parseTeamTemplate(template).root.stages!
  const load=()=>({state:'completed',result:{report:'draft'}} as WorkItem)
  const ledger=new StageLedger(stages,load)
  ledger.start(stages[0]!.role,id)
  ledger.page(id,0,5)
  const request={...input,ask:brief}
  expect(ledger.confirmation(input)).toBeUndefined()
  expect(ledger.confirmation(request)).toEqual({ask:brief,report:'draft'})
  expect(()=>ledger.review(request)).toThrow(/user/)
  const question=new StageQuestion(id,stagePrompt(brief,'hidden report',undefined,[]))
  const wait=question.wait(new AbortController().signal)
  const card=question.card('run')
  expect(card.request.form.details).toBeUndefined()
  expect(JSON.stringify(card)).not.toContain('hidden report')
  question.answer(submitted({format:['pdf','html']}))
  const outcome=await wait
  if (outcome.action!=='accept') throw Error('expected accept')
  const {selection}=outcome
  expect(selection.summary).toContain('交付格式：PDF、网页')
  expect(()=>reviewInput.parse({...input,userSelection:selection})).toThrow()
  expect(()=>ledger.review(request,undefined,{...selection,jobId:randomUUID()})).toThrow(/user/)
  expect(ledger.review(request,undefined,selection)).toMatchObject({userSelection:{answers:{format:['pdf','html']}}})
  expect(ledger.confirmation(structuredClone(request))).toBeUndefined()
  expect(ledger.review(request).userSelection).toEqual(selection)
  expect(()=>ledger.confirmation({...input,ask:{...brief,question:'Other files?'}})).toThrow(/Already reviewed/)
  expect(ledger.execution()).toBeUndefined()
  ledger.start(stages[0]!.role,randomUUID())
  expect(()=>ledger.bind({template:stages[1]!.role})).toThrow(/team_review/)
  const legacy=new StageLedger([{...stages[0]!,userReview:'topic',append:true}],load)
  legacy.start(stages[0]!.role,id)
  legacy.page(id,0,5)
  expect(legacy.publishesReports).toBe(false)
  expect(legacy.confirmation(input)).toBeUndefined()
  expect(legacy.review(input)).not.toHaveProperty('userSelection')
  expect(()=>legacy.confirmation(request)).toThrow(/Already reviewed/)
})

it('accepts a new scope question on the current plan and honors a user withdrawal without reusing the old grant',async()=>{
  const load=()=>({state:'completed',result:{report:'draft'}} as WorkItem)
  const ledger=new StageLedger([{role:'planner',todo:'plan'}],load)
  ledger.start('planner',id)
  ledger.page(id,0,5)
  const request={...input,ask}
  const q=new StageQuestion(id,promptFor())
  const wait=q.wait(new AbortController().signal)
  q.answer(submitted({scope:'verify',device:'local'}))
  const reply=await wait
  if (reply.action!=='accept') throw Error('expected accept')
  ledger.review(request,binding,reply.selection)
  expect(ledger.execution()?.budget.tasks).toEqual(['a','b'])
  expect(ledger.confirmation(request,binding)).toBeUndefined()
  const next={...input,ask:{...ask,question:'Run the comparison too?'}}
  expect(ledger.confirmation(next,binding)?.ask).toEqual(next.ask)
  expect(()=>ledger.review(next,binding)).toThrow(/user/)
  expect(()=>ledger.review({...input,decision:'revise'},binding)).toThrow(/revision/)
  expect(ledger.execution()?.budget.tasks).toEqual(['a','b'])
  expect(ledger.userRevision(id,'Use a smaller sample')).toMatchObject({decision:'revise'})
  expect(ledger.execution()).toBeUndefined()
  expect(ledger.scopedExperiment).toBe(true)
  expect(()=>ledger.confirmation(next,binding)).toThrow(/revision/)
})

it('allows agent-specified ranges and exposes only public device metadata and computed costs',async()=>{
  expect(machines.map(m=>m.id)).toEqual(['local','app:ssh:3','app:ssh:4'])
  const prompt=promptFor({...ask,execution:{...execution,choices:[
    {id:'input',label:'只检查输入',through:'a'},...execution.choices]}})
  expect(prompt.grant?.budgets).toMatchObject([
    {id:'input',amount:0.1,tasks:['a']},{id:'verify',amount:0.3,tasks:['a','b']},{id:'finish',amount:1.6,tasks:['a','b','c']},
  ])
  const question=new StageQuestion(id,prompt)
  const card=question.card('run')
  expect(JSON.stringify(card.request)).not.toMatch(/private report|workspace|P \/ v1|查看完整方案|只跑冒烟|完整实验/)
  const wait=question.wait(new AbortController().signal)
  const values={device:'app:ssh:3',scope:'verify'}
  for (const invalid of [{...values,scope:'extra'},{...values,device:'app:ssh:2'},{...values,cost:42},{topic:'1'}])
    expect(()=>question.answer(submitted(invalid))).toThrow()
  const command=questionCommand(harnessQuestion(card),[submitted(values)])!
  expect(command).toMatchObject({route:'/harness-cards',body:{id:question.id,kind:'question',runId:'run',answer:submitted(values)}})
  question.answer(submitted(values))
  const outcome=await wait
  if (outcome.action!=='accept' || !outcome.selection.execution) throw Error('expected grant')
  const grant=outcome.selection.execution
  const check=(connection:string,taskId?:string,tool='execute')=>executionRestriction(grant,'connector_tool_call',{connection,tool,taskId})
  expect(check('app:ssh:3',undefined,'ssh_check')).toBeUndefined()
  expect(check('ssh:3','b')).toBeUndefined()
  expect(check('app:ssh:4','b')).toMatch(/device/)
  expect(check('ssh:3')).toMatch(/budget/)
  expect(check('ssh:3','c')).toMatch(/budget/)
  expect(executionRestriction(grant,'workspace_shell',{taskId:'a'})).toMatch(/device/)
  expect(()=>question.answer(submitted(values))).toThrow()
})

it('never grants execution for missing or cancelled choices',async()=>{
  const prompt=stagePrompt({...ask,execution:{...execution,devices:['app:ssh:missing']}},'draft',binding,machines)
  expect(prompt).toMatchObject({grant:{devices:[],budgets:[]},form:{unavailable:expect.any(String)}})
  const question=new StageQuestion(id,prompt)
  const controller=new AbortController()
  const wait=question.wait(controller.signal)
  expect(()=>question.answer('yes')).toThrow()
  expect(()=>question.answer(submitted({scope:'finish',device:'local'}))).toThrow()
  controller.abort(Error('cancelled'))
  await expect(wait).rejects.toThrow('cancelled')
  expect(()=>question.answer(JSON.stringify({action:'stop'}))).toThrow()
})

it('retains valid choices independently of limitations and checks each combination',async()=>{
  const partial=taskBinding({...plan,tasks:plan.tasks.map(t=>t.phase==='run'?{...t,logPath:undefined}:t)})
  const prompt=stagePrompt({...ask,description:'Missing production data'},'draft',partial,machines)
  expect(prompt.form.description).toContain('Missing production data')
  expect(prompt.grant?.budgets).toMatchObject([{id:'verify'},{id:'finish',devices:['app:ssh:3','app:ssh:4']}])
  expect(stagePrompt(ask,'draft',partial,machines.slice(0,1)).grant?.budgets).toMatchObject([{id:'verify'}])
  const question=new StageQuestion(id,prompt)
  const wait=question.wait(new AbortController().signal)
  expect(()=>question.answer(submitted({scope:'finish',device:'local'}))).toThrow()
  question.answer(submitted({scope:'verify',device:'local'}))
  expect(await wait).toMatchObject({action:'accept',selection:{execution:{budget:{tasks:['a','b']}}}})
})

it('keeps devices with identical names distinct without changing the other labels',()=>{
  const same=machines.map(m=>m.id==='local'?m:{...m,label:'Lab'})
  const prompt=stagePrompt(ask,'draft',binding,same)
  const labels=prompt.form.fields.find(f=>f.id==='device')?.options?.map(o=>o.label)
  expect(labels).toEqual(['本机 CPU','Lab (app:ssh:3)','Lab (app:ssh:4)'])
})

it('validates option identities, phase order and task references',()=>{
  const option={id:'a',label:'A'}
  expect(()=>stagePrompt({...brief,fields:[{...brief.fields[0]!,options:[option,option]}]},'draft',undefined,[])).toThrow(/distinct/)
  expect(()=>stagePrompt(ask,'draft',undefined,machines)).toThrow(/validated/)
  for (const tasks of [[...plan.tasks].reverse(),plan.tasks.map(t=>({...t,phase:undefined}))])
    expect(()=>stagePrompt(ask,'draft',taskBinding({...plan,tasks}),machines)).toThrow(/phase/)
  expect(()=>promptFor({...ask,execution:{...execution,choices:[{...option,through:'missing'}]}})).toThrow(/task IDs/)
  expect(()=>stagePrompt({...ask,fields:[{id:'device',label:'fake',type:'text'}]},'draft',binding,machines)).toThrow(/scope/)
})

it('carries the numeric limit independently across revisions',async()=>{
  const question=new StageQuestion(id,promptFor())
  const wait=question.wait(new AbortController().signal)
  const revise=(limit:number)=>JSON.stringify({action:'revise',values:{feedback:'Keep controls',limit}})
  expect(()=>question.answer(revise(-1))).toThrow()
  question.answer(revise(1.7))
  const outcome=await wait
  if(outcome.action!=='revise')throw Error('expected revision')
  expect(outcome.feedback).toContain('1.7 hours')
  expect(outcome.limit).toEqual({unit:'hours',amount:1.7})
  for (const candidate of [binding,{...binding,budget:1.7,unit:'days'},{...binding,total:2.1,budget:1.7}])
    expect(()=>stagePrompt(ask,'draft',candidate,machines,outcome.limit)).toThrow(/budget cap/)
  expect(stagePrompt(ask,'draft',taskBinding({...plan,budget:1.7}),machines,outcome.limit).form.description).toContain('1.7 hours')
})
