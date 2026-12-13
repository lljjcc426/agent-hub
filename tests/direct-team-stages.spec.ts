import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { parseTeamTemplate, teamPrompt } from '../src/direct-team-template.ts'
import { StageLedger } from '../src/direct-team-stages.ts'
import { delegateTool } from '../src/direct-assistant-tools.ts'
import { checkDecisionTable, checkExamples, checkTaskPlan, SourcePages } from '../src/team-checks.ts'
import { teamValidator } from '../src/team-validators.ts'
import type { WorkItem } from '../src/work.ts'

const stages = [
  {role:'draft',todo:'write',append:true},
  {role:'facts',todo:'collect'},
  {role:'edit',todo:'copy',after:['draft','facts'],append:true},
  {role:'signoff',todo:'release',after:['edit'],requireApproval:true},
]
const template = {
  id:'magazine',name:'Journal',root:{
    id:'lead',description:'editor',instructions:'Prepare a story.',stages,
    todo:stages.map(s=>({id:s.todo,title:s.todo})),
    children:stages.map(s=>({id:s.role,description:s.role,instructions:'Review',todo:[{id:'one',title:'Review'}]})),
  },
}
const parse = (items:unknown) => parseTeamTemplate(JSON.stringify({...template,root:{...template.root,stages:items}}))
it('supports other disciplines and leaves unconfigured teams flexible',()=>{
  expect(teamPrompt(parse(stages).root,undefined)).toContain('team_review')
  expect(teamPrompt(parse(undefined).root,undefined)).toContain('temporary assistants')
  expect(parseTeamTemplate(readFileSync('examples/teams/auto-research.yaml','utf8')).root.stages).toBeUndefined()
  const team=parseTeamTemplate(readFileSync('examples/teams/research-ideation-planning-team.yaml','utf8'))
  expect(team.root.stages?.map(s=>s.role)).toEqual(['research-ideation','research-planning','final-review'])
  expect(team.root.children.flatMap(s=>s.stages??[])).toHaveLength(7)
  const planner=teamPrompt(team.root.children.find(child=>child.id==='research-planning')!,undefined)
  expect(planner).toContain('"validator":"permutation-examples"')
  expect(planner).toContain('never request deletion')
  expect(teamPrompt(parse(stages).root,undefined)).not.toContain('validator')
})
it('keeps the same portable execution instructions for a single experimenter and a team of three',()=>{
  const read=(file:string)=>parseTeamTemplate(readFileSync('examples/teams/'+file+'.yaml','utf8')).root
  const solo=read('research-experiment'), team=read('research-experiment-team')
  expect(solo.children).toHaveLength(0)
  expect(solo.stages).toBeUndefined()
  expect(team.id).toBe(solo.id)
  expect([solo,team,...team.children].map(node=>node.preferredEffort)).toEqual(['medium','medium','high','high'])
  expect(team.children.map(child=>child.id)).toEqual(['research-ideation','research-planning'])
  expect(team.children.flatMap(child=>child.children)).toHaveLength(0)
  expect(team.children[1]!.validator).toBe('task-plan')
  expect(team.stages).toEqual([{role:'research-ideation',todo:'question'},
    {role:'research-planning',todo:'plan',after:['research-ideation'],readInputs:true}])
  expect(team.instructions).toContain('预设角色对应的工作必须执行')
  expect(teamPrompt(team,undefined)).toContain('temporary assistants')
  for (const node of [solo,team,...team.children]) {
    expect(node.instructions).toContain('ask_user')
    expect(node.instructions).not.toMatch(/不派工|不增派|不能用 ask_user/)
  }
  expect(team.todo.find(item=>item.id==='protocol')?.after).toEqual(['plan'])
  // Each lead has different delegation and log selection rules, then shares the protocol.
  const shared=solo.instructions.split('\n\n').slice(1).join('\n\n')
  expect(shared.length).toBeGreaterThan(0)
  expect(team.instructions.endsWith(shared)).toBe(true)
  for(const node of [solo,team,...team.children]){
    expect(node.backendId).toBeUndefined()
    expect(node.model).toBeUndefined()
    expect(node.instructions).not.toMatch(/muse-ember|REG-01|localhost:4393|app:ssh:/)
  }
})

it('rejects unknown, duplicated, forward, circular and ambiguous stage declarations',()=>{
  for(const items of [
    [{role:'ghost',todo:'write'}],[{role:'draft',todo:'other'}],
    [stages[0],stages[0]],[stages[0],{role:'facts',todo:'write'}],
    [{...stages[0],after:['draft']}],[{...stages[0],after:['facts']},stages[1]],
    [stages[0],{...stages[1],after:['draft','draft']}],
  ]) expect(()=>parse(items)).toThrow(/Stage/)
})
function fixture(){
  const work = new Map<string,WorkItem>()
  const ledger = new StageLedger(stages,id=>work.get(id))
  const submit=(role:string,report='ok',extra:Partial<WorkItem>={})=>{
    const id=randomUUID()
    ledger.checkBatch([role])
    work.set(id,{id,state:'completed',result:{report},...extra} as WorkItem)
    ledger.start(role,id)
    return id
  }
  const accept=(id:string)=>ledger.review({id,decision:'accept',summary:'checked original report'})
  const reviewed=(role:string,report='ok')=>{
    const id=submit(role,report)
    ledger.page(id,0,report.length)
    accept(id)
    return id
  }
  return {ledger,submit,accept,reviewed}
}
it.each([false,true])('keeps a temporary helper on the same Todo separate from the preset role (helper first %s)',first=>{
  const {ledger}=fixture()
  const preset={template:'draft'}, helper={parentTodoId:'write'}
  ledger.bindBatch(first ? [helper,preset] : [preset,helper])
  expect(preset).toMatchObject({parentTodoId:'write',template:'draft'})
  expect(helper).toEqual({parentTodoId:'write'})
  expect(()=>ledger.bindBatch([{template:'draft'},{parentTodoId:'write',todoId:'other'}])).toThrow(/Conflicting/)
  expect(()=>ledger.checkBatch(['draft','draft'])).toThrow(/once/)
})

it('routes unambiguous work, rejects mismatches and waits for actual reads before accepting',()=>{
  const {ledger,submit,accept}=fixture()
  const task={parentTodoId:'write'}
  ledger.bind(task)
  expect(task).toMatchObject({template:'draft'})
  expect(()=>ledger.bind({template:'facts',parentTodoId:'write'})).toThrow()
  expect(()=>ledger.bind({template:'facts'},2)).toThrow()
  expect(()=>ledger.checkBatch(['facts','facts'])).toThrow()
  expect(()=>ledger.bind({template:'edit'})).toThrow(/draft/)
  const id=submit('draft','abcdef')
  ledger.page(id,4,2)
  ledger.page(id,0,3)
  expect(()=>accept(id)).toThrow(/offset 3/)
  ledger.page(id,3,1) // The final two units were already read out of order.
  accept(id)
  expect(()=>ledger.bind({template:'edit'})).toThrow(/facts/)
  const other=submit('facts','bad',{state:'failed'})
  expect(()=>accept(other)).toThrow(/completed/)
})
it('invalidates transitive approvals on revision, preserves independent work and requires explicit signoff',()=>{
  const {ledger,submit,reviewed,accept}=fixture()
  const a=reviewed('draft'), b=reviewed('facts'), edit=reviewed('edit')
  expect(ledger.sources(edit).map(s=>s.id)).toEqual([a,b])
  const rejected=submit('signoff','REVISE')
  ledger.page(rejected,0,6)
  expect(()=>accept(rejected)).toThrow(/APPROVE/)
  ledger.review({id:rejected,decision:'revise',summary:'Correction needed'})
  reviewed('signoff','APPROVE')
  expect(ledger.pending()).toBe(false)
  expect(ledger.accepted()).toEqual([a,edit])
  expect(()=>ledger.checkBatch(['draft','edit'])).toThrow()
  reviewed('draft')
  expect(ledger.pending()).toBe(true)
  expect(ledger.sources(edit)).toEqual([])
  expect(()=>accept(edit)).toThrow(/latest/)
  expect(ledger.status()[1]).toMatchObject({id:b,state:'accept'})
})
it('refuses to replace active work or accept partial and blocked responses',()=>{
  const {ledger,submit,accept}=fixture()
  for(const result of [{report:'ok',partialRecovery:true},{report:'ok',attention:'blocked'},{report:''}]){
    const id=submit('draft','ok',{result})
    ledger.page(id,0,2)
    expect(()=>accept(id)).toThrow()
  }
  submit('draft','ok',{state:'running'})
  expect(()=>ledger.checkBatch(['draft'])).toThrow(/running/)
})

const t = {id:'T07',claims:['H1'],name:'sample',inputs:[],after:[],cost:0.1,output:'samples.json',accept:'100 items'}
const t2={...t,id:'T10',inputs:['T07'],after:['T07'],cost:0.2}
const plan={plan_id:'P',version:'v1',unit:'hours',claims:['H1'],budget:0.4,reserve:0.1,tasks:[t,t2]}
it('checks dependency producers, task identity, coverage and reserve, then binds version to each row',()=>{
  expect(checkTaskPlan(plan).match(/P \/ v1/g)).toHaveLength(2)
  expect(()=>checkTaskPlan({...plan,tasks:[t,{...t2,after:[]}]})).toThrow(/T10 missing dependency T07/)
  expect(()=>checkTaskPlan({...plan,tasks:[t,t]})).toThrow(/Duplicate/)
  expect(()=>checkTaskPlan({...plan,tasks:[t2,t]})).toThrow(/earlier/)
  expect(()=>checkTaskPlan({...plan,claims:['H1','H2']})).toThrow(/H2/)
  expect(()=>checkTaskPlan({...plan,claims:['H2']})).toThrow(/H1/)
  expect(()=>checkTaskPlan({...plan,reserve:0.11})).toThrow(/exceeded/)
  expect(()=>checkTaskPlan({...plan,plan_id:''})).toThrow()
})
it('exposes overlapping or incomplete rules, including a narrow interval crossing zero',()=>{
  const predicates=['CI inside margin','CI crosses zero']
  const yes={when:'00',result:'support'},no={when:'1*',result:'reject'},unknown={when:'*1',result:'uncertain'}
  expect(()=>checkDecisionTable({predicates,rules:[yes,no,unknown]})).toThrow(/Overlapping.*11/)
  expect(()=>checkDecisionTable({predicates,rules:[yes,no]})).toThrow(/Uncovered.*01/)
  expect(checkDecisionTable({predicates,rules:[yes,no,{...unknown,when:'01'}]})).toContain('reject')
})
it('distinguishes reading source indices from writing destinations and rejects malformed JSON',()=>{
  const example={name:'ends',direction:'write',index:[1,6,2,5,3,4],expected:[1,3,5,6,4,2]}
  expect(checkExamples([example])).toContain('1, 3, 5, 6, 4, 2')
  expect(()=>checkExamples([{...example,direction:'read'}])).toThrow(/1,6,2,5,3,4/)
  expect(()=>checkExamples([{...example,index:[1,1]}])).toThrow(/Invalid permutation/)
  const validator=teamValidator('permutation-examples')
  expect(validator.check('no test').error).toContain('fenced')
  expect(validator.check('```json\n[]\n```\n```json\n[]\n```').error).toContain('exactly one')
  expect(validator.check('Body\n```json\n[]\n```').text).toBe('Body\n')
})
it('checks citations only against headers of fetched originals, preserving unknown names',()=>{
  const pages=new SourcePages()
  for(const [id,author,wrong] of [['2410.05983','Bowen Jin','Yu'],['2508.07479','Blerta Veseli','Wu']] as const){
    const url='https://arxiv.org/abs/'+id,title='Paper '+id
    const ref={url,title,author,locator:'§2',finding:'test'}
    expect(()=>pages.check([ref])).toThrow(/web_read/)
    pages.observe(JSON.stringify({pages:[{url,title,paragraphs:[{p:2,text:author},{p:8,text:wrong}]}]}))
    expect(pages.check([ref])).toContain(author)
    expect(()=>pages.check([{...ref,author:wrong}])).toThrow(/Byline/)
    expect(pages.check([{...ref,author:null}])).toContain('未核实')
  }
})

it('matches ordered bylines across paged PDF affiliation marks and excludes title and abstract matches',()=>{
  const pages=new SourcePages()
  const url='https://papers.example/item', title='Li on datasets'
  const read=(p:number,text:string)=>pages.observe(JSON.stringify({pages:[{url,title,paragraphs:[{p,text}]}]}))
  read(1,title)
  read(3,'Abstract — a comparison with John Doe')
  read(2,'Anna Smith¹,²*, Birgit Müller³')
  const ref={url,title,author:'Anna Smith, Birgit Müller',locator:'first page',finding:'one result'}
  expect(pages.check([ref])).toContain('Anna Smith')
  for(const author of ['Li','John Doe','Birgit Müller, Anna Smith','Anna Smith, John Doe'])
    expect(()=>pages.check([{...ref,author}])).toThrow(/Byline/)
})

it('rechecks appended reports on a lead revision and drops affected child reports when replacing one',()=>{
  const {ledger,reviewed,accept}=fixture()
  const draft=reviewed('draft')
  const facts=reviewed('facts')
  const copy=reviewed('edit')
  reviewed('signoff','APPROVE')
  expect(ledger.reopenAttachments()).toEqual([draft,copy])
  expect(ledger.pending()).toBe(true)
  expect(ledger.accepted()).toEqual([])
  expect(ledger.status()[1]).toMatchObject({id:facts,state:'accept'})
  ledger.page(copy,0,2)
  expect(()=>accept(copy)).toThrow(/draft/)
  const revised=reviewed('draft','changed')
  expect(()=>accept(copy)).toThrow(/latest/)
  expect(ledger.status().map(s=>s.state)).toEqual(['accept','accept','ready','waiting'])
  expect(ledger.accepted()).toEqual([revised])
})

it('rejects a new plan version with an old task list even if the prose announces an erratum',()=>{
  const json=(value:unknown)=>'\n```json\n'+JSON.stringify(value)+'\n```'
  const original={...plan,version:'v1.0'}
  const header={plan_id:plan.plan_id,version:'v1.1',claims:plan.claims,unit:plan.unit,budget:plan.budget,total:0.4}
  const tasks=teamValidator('task-plan')
  const leader=teamValidator('plan-summary')
  const old=tasks.check(json(original)).binding!
  expect(leader.check('Erratum overrides all rows.'+json(header),[old]).error).toMatch(/version/)
  expect(leader.check(json(header),[]).error).toMatch(/exactly one accepted/)
  const current=tasks.check(json({...original,version:header.version})).binding!
  expect(leader.check(json(header),[current]).text).toContain('v1.1')
  for(const change of [{plan_id:'P2'},{unit:'days'},{budget:1},{claims:['H2']}]){
    expect(leader.check(json({...header,...change}),[current]).error).toMatch(/Conflict/)
  }
  const team=JSON.parse(JSON.stringify(template))
  team.root.children[0].validator='plan-summary'
  expect(()=>parseTeamTemplate(JSON.stringify(team))).toThrow(/appended task-plan/)
})

it('uses a leading BibTeX first author only for the matching full title',()=>{
  const pages=new SourcePages()
  const url='https://papers.example/entry',title='A Study of QA'
  const ref={url,title,author:null,locator:'p.1',finding:'scope'}
  const read=(heading:string,author:string)=>pages.observe(JSON.stringify({pages:[{
    url,title,paragraphs:[{p:1,text:'@article{smith,'},{p:2,text:'title = "'+heading+'",'},
      {p:3,text:'author = "'+author+' and'},{p:4,text:'Jones, John"'}],
  }]}))
  read('A Study of {QA}','Smith, Anna')
  expect(pages.check([ref])).toContain('Anna Smith（BibTeX）')
  expect(pages.check([{...ref,author:'Anna Smith'}])).toContain('Anna Smith')
  expect(()=>pages.check([{...ref,author:'John Jones'}])).toThrow(/first author/)
  read('Related Work','Smith, Anna')
  expect(pages.check([ref])).toContain('未核实')
  read(title,'Smith, Jr., John')
  expect(pages.check([ref])).toContain('未核实')
})

it('applies the same relative positions to each rule’s actual input order',()=>{
  const base={name:'rotate',direction:'write',index:[3,1,2],expected:[2,3,1]}
  const report=checkExamples([{...base,input:['a','b','c']},{...base,input:['b','c','a']}])
  expect(report).toContain('2, 3, 1 | b, c, a |')
  expect(report).toContain('2, 3, 1 | c, a, b |')
  for (const input of [['a','b'],['a','b','b']])
    expect(()=>checkExamples([{...base,input}])).toThrow(/distinct input/)
})

it('detects the same reserve included in both a task and the extra allowance even below the cap',()=>{
  const json=(data:unknown)=>'\n```json\n'+JSON.stringify(data)+'\n```'
  const header={plan_id:'Review',version:'v1',claims:['H1'],unit:'hours',budget:24}
  const tasks=[{...t,cost:17.13},{...t2,name:'Contingency',cost:2.55}]
  const report=(reserve:number)=>teamValidator('task-plan').check(json({...header,tasks,reserve}))
  const leader=teamValidator('plan-summary')
  const declared=json({...header,total:19.68})
  expect(report(2.55).binding?.total).toBe(22.23)
  expect(leader.check(declared,[report(2.55).binding!]).error).toMatch(/total/)
  expect(leader.check(declared,[report(0).binding!]).text).toContain('19.68 hours')
})

it('allows independent extra readers without duplicating a preset role',()=>{
  const schema=(team:boolean|'staged')=>delegateTool([],true,undefined,false,false,true,team).modelInputSchema.properties
  expect(schema(false)).toHaveProperty('readers')
  expect(schema(true)).toHaveProperty('readers')
  expect(schema('staged')).toHaveProperty('readers')
  const {ledger}=fixture()
  expect(ledger.bind({},2)).toBeUndefined()
  expect(ledger.pending()).toBe(false)
  expect(()=>ledger.bind({template:'draft'},2)).toThrow(/without readers/)
})

const wrapped=(value:unknown)=>'\n```json\n'+JSON.stringify(value)+'\n```'
it('materializes only the requested fields against the immediately preceding version',()=>{
  const validator=teamValidator('task-plan')
  const initial={...plan,tasks:[{...t,output:'files/{version}/audit.md'},t2]}
  const base={id:randomUUID(),binding:validator.check(wrapped(initial)).binding!}
  const request={base:base.id,version:'v2',updates:[{id:'T10',accept:'dual signoff'}]}
  const updated=validator.check(wrapped(request),[],base)
  expect(updated.text).toContain('files/v2/audit.md')
  expect(updated.binding!.plan.tasks).toEqual([initial.tasks[0],{...t2,accept:'dual signoff'}])
  expect(base.binding.plan).toEqual(initial)
  expect(validator.check(wrapped({...request,updates:[]}),[],base).binding!.plan.tasks).toEqual(initial.tasks)
  expect(validator.check(wrapped(request)).error).toMatch(/base/)
  expect(validator.check(wrapped({...request,base:randomUUID()}),[],base).error).toMatch(/Stale/)
  for(const updates of [
    [{id:'T07'},{id:'T07'}],[{id:'extra'}],[{id:'T10',after:[]}],
    [{id:'T07',after:['T10']}],[{id:'T07',cost:3}],[{id:'T10',rogue:1}],[{id:'T10',claims:['X']}],
  ]) expect(validator.check(wrapped({...request,updates}),[],base).error).toBeTruthy()
  const literal={id:base.id,binding:validator.check(wrapped({...plan,tasks:[{...t,output:'data/v1/raw'},t2]})).binding!}
  expect(validator.check(wrapped(request),[],literal).error).toMatch(/output/)
  const distinct={id:base.id,binding:validator.check(wrapped({...plan,tasks:[{...t,output:'tools/v10/{version}/raw'},t2]})).binding!}
  expect(validator.check(wrapped(request),[],distinct).text).toContain('tools/v10/v2/raw')
})

it('keeps the last approved direct inputs across invalidation, even after an intervening rejected draft',()=>{
  const {ledger,submit,reviewed}=fixture()
  const validator=teamValidator('task-plan')
  const intermediate={...t,id:'T08',inputs:['T07'],after:['T07'],cost:0}
  const audit={...t2,id:'T09',inputs:['T07','T08'],after:['T07','T08']}
  const old=validator.check(wrapped({...plan,tasks:[t,intermediate,audit]})).binding!
  const changed=validator.check(wrapped({...plan,version:'v2',tasks:[t,intermediate,{...audit,inputs:['T08'],after:['T08']}]})).binding!
  const stage=()=>{
    const id=submit('edit')
    ledger.page(id,0,2)
    return {id,decision:'accept' as const,summary:'Verified the submitted report.'}
  }
  reviewed('draft')
  reviewed('facts')
  const first=stage()
  ledger.review(first,old)
  ledger.reopenAttachments()
  reviewed('draft','Updated story')
  const draft=stage()
  expect(ledger.previousJob(draft.id)).toBe(first.id)
  expect(()=>ledger.review(draft,changed)).toThrow(/T09 inputs T07.*T09 after T07/)
  expect(ledger.accepted()).not.toContain(draft.id)
  ledger.review({...draft,decision:'revise'},changed)
  const replacement=stage()
  expect(ledger.previousJob(replacement.id)).toBe(draft.id)
  expect(()=>ledger.review({...replacement,confirmChange:{from:draft.id,reason:'wrong source'}},changed)).toThrow(/T09/)
  ledger.review({...replacement,confirmChange:{from:first.id,reason:'Producer T08 now embeds the signed audit.'}},changed)
  expect(ledger.accepted()).toContain(replacement.id)
})

it('disallows removed tasks, claims and relaxed ceilings without an explicit review',()=>{
  const {ledger,submit}=fixture()
  const validator=teamValidator('task-plan')
  const version=(data:unknown)=>validator.check(wrapped(data)).binding!
  const input=()=>{
    const id=submit('draft')
    ledger.page(id,0,2)
    return {id,decision:'accept' as const,summary:'Review'}
  }
  ledger.review(input(),version({...plan,claims:['H1','H2'],tasks:[{...t,claims:['H1','H2'],isReserve:true},t2]}))
  expect(()=>ledger.review(input(),version({...plan,unit:'days',budget:2,tasks:[t]})))
    .toThrow(/unit.*budget increase.*reserve designation.*claims H2.*task T10/)
  expect(ledger.accepted()).toEqual([])
})

it('computes capacity from the execution allotment only and tolerates unknown per-unit estimates',()=>{
  const leader=teamValidator('plan-summary',true)
  const rows=[{...t,cost:15},{...t2,cost:4,isReserve:true}]
  const header={plan_id:'P',version:'v1',unit:'hours',claims:['H1'],budget:24}
  const list=teamValidator('task-plan').check(wrapped({...header,reserve:5,tasks:rows})).binding!
  const check=(capacity?:unknown)=>leader.check(wrapped({...header,total:24,capacity}),[list])
  expect(check().error).toMatch(/capacity/)
  expect(check([]).error).toMatch(/omit perItem only/)
  expect(check({notApplicable:'  '}).error).toBeTruthy()
  expect(check({notApplicable:'Single proof'}).text).toContain('Single proof')
  expect(teamValidator('plan-summary').check(wrapped({...header,total:24}),[list]).error).toBeUndefined()
  expect(check([{task:'T07',amount:15}]).text).toContain('待测')
  expect(check([{task:'T07',amount:15,perItem:0.01}]).text).toContain('| 1500 |')
  expect(check([{task:'T07',amount:0.3,perItem:0.1}]).text).toContain('| 3 |')
  expect(check([{task:'T07',amount:5e-6,perItem:1e-6}]).text).toContain('| 5 |')
  for (const capacity of [
    [{task:'T07',amount:22}],[{task:'T10',amount:4}],[{task:'bad',amount:1}],
    [{task:'T07',amount:9},{task:'T07',amount:9}],[{task:'T07',amount:15,perItem:0}],
    [{task:'T07',amount:1,perItem:1e-100}],
  ]) expect(check(capacity).error).toBeTruthy()
  expect(()=>parseTeamTemplate(JSON.stringify({...template,root:{...template.root,requireCapacity:true}}))).toThrow(/plan-summary/)
})

it('returns every unread input at its first gap and starts over on the next activation',()=>{
  const list=stages.map(s=>s.role==='edit'?{...s,readInputs:true}:s)
  const ledger=new StageLedger(list,id=>({id,state:'completed',result:{report:'ABC'}} as WorkItem))
  const ids=[randomUUID(),randomUUID()]
  ids.forEach((id,i)=>{
    ledger.start(list[i]!.role,id)
    ledger.page(id,0,3)
    ledger.review({id,decision:'accept',summary:'done'})
  })
  const id=randomUUID()
  ledger.start('edit',id)
  ledger.inputPage(id,ids[0]!,0,1)
  ledger.inputPage(id,ids[0]!,2,1)
  expect(ledger.requiredReads(id)).toEqual(ids.map((job,i)=>({resource:'job/'+job+'/report',offset:1-i})))
  for(const key of ids) expect(ledger.missingInput(id)).toContain(key)
  for(const key of ids) ledger.inputPage(id,key,0,3)
  expect(ledger.missingInput(id)).toBeUndefined()
  const second=randomUUID()
  ledger.start('edit',second)
  expect(ledger.requiredReads(second)).toHaveLength(2)
})
