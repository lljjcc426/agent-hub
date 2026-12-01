import {artifactCatalog} from '../src/artifact-catalog.ts'
import {stableDigest} from '../src/sources.ts'
import * as XLSX from 'xlsx'
import AdmZip from 'adm-zip'
import {backendDefinition} from '../src/backend-config.ts'
import {it,expect,afterEach} from 'vitest'
import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,symlinkSync,readFileSync,appendFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Runtime} from '../src/runtime.ts'
import {serve} from '../src/server.ts'
import {configSchema} from '../src/config.ts'
import type {Model,ModelRequest} from '../src/model.ts'
import type {RouterGoal} from '../src/router-goals.ts'
import type {VerificationRound} from '../src/goal-verification.ts'
import {classifyGoalFailure} from '../src/goal-contract.ts'
import {protocolBytes} from '../src/context-budget.ts'
import {deploymentBlockers,deploymentMaintenance} from '../src/deployment-maintenance.ts'
import {operatorTask} from '../src/operator-workspace.ts'
import {backupState,verifyBackup} from '../src/backup.ts'
import {planHistory} from '../src/history-cleanup.ts'
import {DatabaseSync} from 'node:sqlite'
import {bundledEngineId} from '../src/backends/bundled-opencode.ts'
import {BackendPluginError} from '../src/backends/plugin-contract.ts'
import type {PluginThread,PluginToolEffect} from '../src/backends/plugin-process.ts'
import {CHAT_RESULT_REVIEW_DB_SCHEMA,type Run,type Store} from '../src/store.ts'
import {retainedWebPages} from '../src/backends/opencode-read-recovery.ts'
import {webPageDirectory,webPageFile} from '../src/backends/opencode-web-checkpoint.ts'

const roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true})})
const ready=(summary='All checks passed')=>({state:'ready',summary,reply:summary,question:null,askedBy:null,handbacks:[]})
async function until(f:ReturnType<typeof fixture>,predicate:()=>boolean){for(let i=0;i<1500;i++){await f.h.tick();await new Promise(r=>setTimeout(r,2));if(predicate())return}throw Error('Did not settle: '+JSON.stringify({goals:f.h.store.list('router-goal'),rounds:f.h.store.list('goal-verification'),jobs:f.h.store.db.prepare('SELECT id,state,error FROM jobs').all()}))}
function fixture(worker?:(r:ModelRequest,attempt:number)=>any,verify?:(r:ModelRequest,input:any)=>Promise<any>){
 const root=mkdtempSync(join(tmpdir(),'goal-verify-'));roots.push(root);let now=Date.now(),h!:Runtime,count=0,seq=0
 const calls:ModelRequest[]=[],attempts=new Map<string,number>()
 const config=configSchema.parse({stateDir:join(root,'state'),acceptMode:'auto',work:{sandboxDriver:'disabled'},execution:{router:{mode:'host'},management:{enabled:true,maxWorkers:2},workers:[{id:'one',backend:'codex'},{id:'two',backend:'codex'}]},sources:[{id:'local',kind:'local',cwd:root,workspace:{mode:'source'},allowedActors:['alice']}]})
 const model:Model={async run(r){calls.push(r);const threadId=r.threadId??'native-'+(++count),turnId='turn-'+(++seq);r.onThread?.(threadId);r.onTurn?.(turnId);const input=JSON.parse(r.input);let output:any
  if(input.kind==='goal_verification'){
   if(verify)output=await verify(r,input)
   else{for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},'read-'+e.id);output={checks:input.criteria.map((cr:any)=>({criterionId:cr.id,verdict:'passed',explanation:'Inspected the retained artifact independently',evidenceIds:input.evidence.filter((e:any)=>cr.id==='__goal__'||e.criterionIds.includes(cr.id)).map((e:any)=>e.id)}))}}
  }else if(r.role==='worker'){const key=r.activity!.ticketId!,attempt=(attempts.get(key)??0)+1;attempts.set(key,attempt);output=await worker?.(r,attempt)??ready()}
  else output={reply:''}
  return {threadId,turnId,text:JSON.stringify(output)}
 }}
 const open=()=>{h=new Runtime(config,{model,clock:()=>now});hosts.push(h)};open()
 h.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'org',name:'Team',contextBytes:128000,managers:[JSON.stringify(['local','alice'])],workerIds:['one','two'],sourceIds:['local'],backendIds:['codex']}})
 h.scopes.command({action:'entry.bind',operationId:'entry',expectedRevision:0,scopeId:'team',sourceId:'local',accountNamespace:'local',nativeId:'test',history:'group'})
 const input=h.receive('local','alice',{id:'request',thread:'test',scope:'test',text:'Continuously build, verify and repair the requested deliverable. Never deploy.',addressed:true}) as any
 const context=()=>{const t=h.store.triggers.get(input.triggerId)!;return h.scopes.context(t,'local:test')!}
 const start=(extra:any={})=>h.goals.command({action:'start',operationId:'start',expectedRevision:0,title:'Verified delivery',objective:'Produce a result whose total is 42. Never deploy.',authorizationQuote:'Continuously build, verify and repair',maxReplans:0,criteria:[{id:'sum',description:'result.json total equals 42',check:{kind:'json_equals',path:'result.json',pointer:'/total',expected:42}}],nodes:[{id:'build',title:'Build',instruction:'Produce result.json',workerId:'one',criterionIds:['sum']}],...extra},context()) as RouterGoal
 return {get h(){return h},root,config,calls,attempts,start,context,advance:(ms:number)=>{now+=ms},goal:()=>h.store.list<RouterGoal>('router-goal')[0]!,rounds:()=>h.store.list<VerificationRound>('goal-verification'),restart:async()=>{hosts.splice(hosts.indexOf(h),1);await h.close();open()}}
}

it('repairs a confirmed missing local deliverable on its open ticket and reviews the actual replacement',async()=>{
 const f=fixture((r,attempt)=>{
  if(attempt===2)writeFileSync(join(r.cwd,'answer.txt'),'forty-two')
  return ready('The file is ready')
 })
 f.start({criteria:[{id:'sum',description:'Explain the answer in answer.txt',files:['answer.txt']}]})
 await until(f,()=>f.goal().state==='completed')
 const [missing]=f.rounds().filter(round=>round.state==='failed')
 expect(missing!.threadId).toBeUndefined()
 const absent=missing!.snapshot.evidence.find(e=>e.kind==='file'&&e.key==='answer.txt'&&e.missing)!
 expect(missing!.checks).toMatchObject([{criterionId:'sum',method:'program',verdict:'failed',evidenceIds:[absent.id]}])
 expect([...f.attempts.values()]).toEqual([2])
 expect(f.rounds().filter(round=>round.state==='passed').map(r=>[r.nodeId??'overall',!!r.threadId]).sort()).toEqual([['build',true],['overall',true]])
})

it('still reviews other criteria and partially supplied evidence when a sibling deliverable is absent',async()=>{
 const requests:string[][]=[]
 const f=fixture(r=>{writeFileSync(join(r.cwd,'counts.json'),'{"booked":-3}');return ready()},async(_r,input)=>{
  requests.push(input.criteria.map((cr:any)=>cr.id))
  return {checks:input.criteria.map((cr:any)=>({criterionId:cr.id,verdict:'failed',explanation:'The supplied count is negative.',evidenceIds:cr.requiredEvidenceIds}))}
 })
 const criteria=[{id:'note',description:'Deliver the handover note.',files:['note.md']},
  {id:'count',description:'Report a nonnegative count.',files:['counts.json']},
  {id:'pair',description:'Reconcile the count with the handover note.',files:['counts.json','note.md']}]
 f.start({criteria,nodes:[{id:'build',title:'Build',instruction:'Prepare both files',workerId:'one',criterionIds:criteria.map(c=>c.id)}],maxRepairs:0})
 await until(f,()=>f.rounds().some(round=>round.state==='failed'))
 expect(requests).toEqual([['count','pair']])
 expect(f.rounds().find(r=>r.state==='failed')!.checks.map(c=>[c.criterionId,c.method,c.verdict])).toEqual([
  ['note','program','failed'],['count','agent','failed'],['pair','agent','failed']])
})

it('lets an independent verifier inspect the original request and rejected file read without a Worker transcription',async()=>{
 const original={id:'missing-prerequisite'},reviewed:string[]=[]
 const f=fixture(async r=>{
  const result=await r.onTool!('superagent_artifact_read',original,'original-file-read')
  expect(result.success).toBe(false)
  return ready('Checked the prerequisite')
 },async(r,input)=>{
  const check=(r.schema as any).properties.checks.items
  expect([...check.required].sort()).toEqual(Object.keys(check.properties).sort())
  const receipt=input.evidence.find((e:any)=>e.provider?.tool==='superagent_artifact_read')
  expect(receipt).toBeDefined()
  const page=await r.onTool!('goal_evidence',{id:receipt.id},'read-file-receipt')
  const body=JSON.parse(JSON.parse(page.contentItems[0]!.text!).content)
  expect(body).toMatchObject({tool:'superagent_artifact_read',request:original,result:{success:false}})
  expect(JSON.parse(body.result.contentItems[0].text).code).toBe('artifact_unavailable')
  reviewed.push(receipt.id)
  for(const e of input.evidence)if(e.id!==receipt.id)await r.onTool!('goal_evidence',{id:e.id},'read-'+e.id)
  return {checks:input.criteria.map((cr:any)=>({criterionId:cr.id,verdict:'passed',explanation:'Verified the recorded rejection',evidenceIds:cr.allowedEvidenceIds}))}
 })
 f.start({criteria:[{id:'sum',description:'Verify how the prerequisite read ended'}]})
 await until(f,()=>f.goal().state==='completed')
 expect(reviewed.length).toBeGreaterThan(0)
 const retained=f.rounds().flatMap(r=>r.snapshot.evidence).find(e=>e.provider?.tool==='superagent_artifact_read')!
 const receipt=f.h.store.get<any>('model-tool-receipt',retained.provider!.id)!
 f.h.store.put('model-tool-receipt',receipt.id,{...receipt,observation:{...receipt.observation,args:{id:'changed'}}})
 expect(f.h.verification.current(f.rounds().at(-1)!,f.goal())).toBe(false)
})

it('rejects oversized workbook members even when ZIP sizes understate the actual output',()=>{
 const f=fixture(),file='ledger.xlsx',g=f.start({criteria:[{id:'sum',description:'Read A1',check:{kind:'xlsx_cell_equals',path:file,sheet:'Ledger',cell:'A1',expected:42}}]})
 const book=XLSX.utils.book_new()
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[42]]),'Ledger')
 const workbook=XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:true}) as Buffer
 const observe=(data:Buffer)=>{
  writeFileSync(join(f.root,file),data)
  return JSON.parse(f.h.artifacts.evidence(g,'build','fixture',f.root,file,g.criteria).content).observation
 }
 expect(observe(workbook).cells[0].value).toBe(42)
 const archive=new AdmZip(workbook)
 archive.addFile('padding.bin',Buffer.alloc(65*1024*1024))
 const oversized=archive.toBuffer()
 expect(oversized.length).toBeLessThan(128*1024)
 expect(observe(oversized)).toMatchObject({error:expect.any(String)})
 const forged=Buffer.from(oversized),central=forged.lastIndexOf('padding.bin')-46,local=forged.readUInt32LE(central+42)
 expect(forged.readUInt32LE(central)).toBe(0x02014b50)
 forged.writeUInt32LE(1,central+24);forged.writeUInt32LE(1,local+22)
 expect(observe(forged)).toMatchObject({error:expect.any(String)})
})

// Real workbook IO, multi-Worker verification, restart and backup share this budget.
// Preserve every assertion while allowing contention on shared CI runners.
it('hands a large versioned workbook to its dependent Worker and keeps earlier readbacks bound to their bytes',async()=>{
 const file='ledger.xlsx'
 let opened='',wrongTotal=true
 const makeWorkbook=(total:number)=>{
  const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([[20],[22],[total]])
  XLSX.utils.book_append_sheet(book,sheet,'Ledger')
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(Array.from({length:1700},(_,i)=>[String(i).padEnd(120,'x')])),'Details')
  return XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:false}) as Buffer
 }
 const f=fixture(async r=>{
  const ticketId=r.activity!.ticketId!,goal=f.goal(),node=goal.nodes!.find(n=>n.ticketId===ticketId)!
  if(node.id==='make'){
   writeFileSync(join(r.cwd,file),makeWorkbook(wrongTotal?41:42));wrongTotal=false
  }else{
   const dependency=f.rounds().find(round=>round.nodeId==='make'&&round.state==='passed')!
   const ref=dependency.snapshot.evidence.find(e=>e.artifact)!.artifact!
   const missing=await r.onTool!('superagent_artifact_read',{id:'unverified-artifact'},'open-unavailable-version')
   expect(missing).toMatchObject({success:false,contentItems:[{text:expect.stringContaining('artifact_unavailable')}]})
   const result=await r.onTool!('superagent_artifact_read',{id:ref.id},'open-accepted-version')
   const attachment=JSON.parse((result.contentItems[0] as any).text);opened=attachment.sha256
   const book=XLSX.read(readFileSync(attachment.path),{type:'buffer'})
   writeFileSync(join(r.cwd,'review.json'),JSON.stringify({verified:book.Sheets.Ledger!.A3!.v}))
  }
  return ready()
 })
 f.start({criteria:[
  {id:'sum',description:'Verify the original sheet and its total',check:{kind:'xlsx_cell_equals',path:file,sheet:'Ledger',cell:'A3',expected:42,sumRange:'A1:A2'}},
  {id:'review',description:'Check the handed-off workbook',check:{kind:'json_equals',path:'review.json',pointer:'/verified',expected:42}}],
  nodes:[{id:'make',workerId:'one',title:'Ledger',instruction:'Make workbook',criterionIds:['sum']},{id:'check',workerId:'two',title:'Review',instruction:'Check the original passed workbook',dependsOn:['make'],criterionIds:['review']}]})
 await until(f,()=>f.goal().state==='completed')
 const versions=f.h.store.list<import('../src/goal-artifacts.ts').ArtifactVersion>('goal-artifact')
 expect(versions.map(x=>x.version)).toEqual([1,2]);expect(versions[0]!.size).toBeGreaterThan(128*1024)
 expect(operatorTask(f.h,versions[0]!.ticketId)?.artifacts.map(a=>a.sha256)).toEqual(versions.map(a=>a.sha256))
 expect(opened).toBe(versions[1]!.sha256);expect(f.h.artifacts.download(versions[0]!.id).bytes.equals(f.h.artifacts.download(versions[1]!.id).bytes)).toBe(false)
 const first=f.rounds().find(r=>r.state==='failed')!,accepted=f.rounds().find(r=>r.state==='passed'&&r.nodeId==='make')!
 expect(f.h.verification.current(first,f.goal())).toBe(false)
 writeFileSync(join(f.root,file),makeWorkbook(40));expect(f.h.verification.current(accepted,f.goal())).toBe(false)
 await f.restart();expect(f.h.artifacts.download(versions[1]!.id).artifact.sha256).toBe(opened)
 const backup=join(f.root,'artifact-backup');await backupState(f.config,backup)
 expect(verifyBackup(backup).schema).toBe(CHAT_RESULT_REVIEW_DB_SCHEMA)
 const copy=new DatabaseSync(join(backup,'state.sqlite'),{readOnly:true})
 try{
  expect(Buffer.from(copy.prepare('SELECT bytes FROM goal_artifact_bytes WHERE id=?').get(versions[1]!.id)!.bytes as Uint8Array)).toEqual(f.h.artifacts.download(versions[1]!.id).bytes)
 }finally{copy.close()}
 const acceptedGoal=f.goal()
 f.h.store.put('router-goal',acceptedGoal.id,{...acceptedGoal,bindingRevision:acceptedGoal.bindingRevision-1})
 expect(()=>f.h.artifacts.download(versions[1]!.id)).toThrow(/entry or ownership changed/i)
 expect(operatorTask(f.h,versions[0]!.ticketId)?.artifacts).toEqual([])
 f.h.store.put('router-goal',acceptedGoal.id,{...acceptedGoal,contextIds:[...(acceptedGoal.contextIds??[]),'revoked-context']})
 expect(()=>f.h.artifacts.download(versions[1]!.id)).toThrow(/sources changed/i)
 expect(operatorTask(f.h,versions[0]!.ticketId)?.artifacts).toEqual([])
 const cleanup=planHistory(f.h.store,f.config.stateDir,'team','erase-test',Date.now())
 f.h.memory.cleanup.apply(cleanup)
 expect(f.h.store.db.prepare('SELECT count(*) AS n FROM goal_artifact_bytes').get()?.n).toBe(0)
 expect(()=>f.h.artifacts.download(versions[1]!.id)).toThrow()
},30000)

it('saves audited methods, pins the selected version to a scheduled goal and manually runs with a fresh request',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()})
 const original=f.start({maxTurns:9})
 expect(()=>f.h.skills.command({action:'draft',goalId:original.id})).toThrow('passed final acceptance')
 await until(f,()=>f.goal().state==='completed')
 const draft=f.h.skills.command({action:'draft',goalId:original.id}),save=(expectedVersion:number,template:any)=>f.h.skills.command({action:'save',goalId:original.id,expectedVersion,template})
 const v1=save(0,draft.template),ref={id:v1.id,version:1},v2=save(1,{...v1.template,title:'Revised method'})
 expect(v2.version).toBe(2)
 const entry=f.context().route.entryId
 expect(()=>f.h.skills.resolve(ref,'team','another-entry')).toThrow('unavailable')
 expect(f.h.skills.read({id:v1.id,version:1,entryId:entry,scopeId:'team'}).template.title).toBe(original.title)
 const grant=f.h.receive('local','alice',{id:'authorize',thread:'test',scope:'test',addressed:true,text:'Run the ledger method next week and when I explicitly start it.'}) as any
 const anchor=grant.triggerId as string
 const plan={scopeId:'team',operationId:'plan',expectedRevision:0,action:'schedule.put',schedule:{id:'weekly',name:'Ledger',triggerId:anchor,prompt:'Run the ledger method',skill:ref,timing:{kind:'interval',startAt:new Date(Date.now()+3600000).toISOString(),intervalSeconds:3600,timezone:'UTC'},mode:'standalone',notification:'silent'}}
 f.h.proactive.command(plan);await f.restart()
 const run=f.h.proactive.command({scopeId:'team',operationId:'run-once',expectedRevision:1,action:'schedule.run',id:'weekly'}) as any
 await until(f,()=>f.h.store.get<any>('router-schedule-run',run.id)?.state==='completed')
 const result=f.h.goals.get(f.h.store.get<any>('router-schedule-run',run.id).goalId)!
 expect(result.title).toBe(v1.template.title);expect(result.nodes?.[0]?.workerId).toBe('one')
 expect(result.maxTurns).toBe(9);expect(result.contract).toMatchObject({skill:ref,workerIds:['one'],backendIds:['codex']})
 expect(()=>f.h.goals.toolAllowed(result.triggerId,'worker_manage',{action:'assign'})).toThrow('Completed goal only permits inspection')
 expect(f.h.proactive.snapshot('team').acceptedGoals.find(g=>g.id===result.id)?.skill).toEqual(ref)
 const manual=f.h.skills.command({action:'run',skill:{id:v1.id,version:2},triggerId:anchor,authorizationQuote:'when I explicitly start it',operationId:'manual-run'})
 expect(manual.title).toBe('Revised method')
 await until(f,()=>f.h.goals.get(manual.id)?.state==='completed')
 const restored=save(2,v1.template);expect(restored.version).toBe(3)
 expect(f.h.goals.get(result.id)?.title).toBe(v1.template.title)
})

it('intercepts a false ready report, repairs the same task, and publishes only independently accepted evidence',async()=>{
 const f=fixture((r,n)=>{writeFileSync(join(r.cwd,'result.json'),JSON.stringify({total:n===1?41:42}));return ready(n===1?'Everything is correct: total is 42':'Corrected total is 42')});f.start()
 await until(f,()=>f.rounds().some(r=>r.state==='failed'))
 expect(f.h.store.tickets.list()[0]!.ended).toBeUndefined();expect(f.h.store.deliveries().some(d=>d.text.includes('Everything is correct'))).toBe(false)
 await until(f,()=>f.goal().state==='completed')
 expect(f.h.store.tickets.list()).toHaveLength(1);expect([...f.attempts.values()]).toEqual([2]);expect(f.h.store.list('goal-repair')).toHaveLength(1)
 expect(f.rounds().filter(r=>r.state==='passed')).toHaveLength(2)
 const verifier=f.calls.filter(r=>JSON.parse(r.input).kind==='goal_verification');expect(verifier).toHaveLength(1);expect(verifier[0]!.threadId).toBeUndefined();expect(verifier[0]!.tools!.map(t=>t.name)).toEqual(['goal_evidence'])
})
it('exposes scoped host publication receipts to independent acceptance without trusting tool completion or another task',async()=>{
 const seen:any[]=[]
 const f=fixture(r=>{
  const id=r.activity!.ticketId!;writeFileSync(join(r.cwd,'result.json'),'{"total":42}')
  f.h.store.put('pr-delivery',id+':superagent/owned',{phase:'draft',ticketId:id,sourceId:'local',repository:'owner/repo',number:7,url:'https://github.com/owner/repo/pull/7',sha:'a'.repeat(40),draft:true,confirmedAt:42,secret:'must never be exposed'})
  f.h.store.put('pr-delivery','other:superagent/foreign',{phase:'draft',number:999})
  return ready()
 },async(r,input)=>{
  for(const e of input.evidence){const value:any=await r.onTool!('goal_evidence',{id:e.id},e.id);if(e.kind==='execution'){const envelope=JSON.parse(value.contentItems[0].text);seen.push(JSON.parse(envelope.content))}}
  return {checks:input.criteria.map((cr:any)=>({criterionId:cr.id,verdict:'passed',explanation:'Read the provider receipt retained by the host',evidenceIds:input.evidence.filter((e:any)=>cr.id==='__goal__'||e.criterionIds.includes(cr.id)).map((e:any)=>e.id)}))}
 })
 f.start();await until(f,()=>f.goal().state==='completed')
 expect(seen.length).toBeGreaterThan(0);expect(JSON.stringify(seen)).not.toContain('must never be exposed');expect(JSON.stringify(seen)).not.toContain('999')
 expect(seen[0].repositoryPublications).toEqual([expect.objectContaining({phase:'draft',number:7,head:'a'.repeat(40),draft:true,confirmedAt:42})])
})
it('does not verify or automatically repair unknown repository effects, even after the run becomes idle',()=>{
 const f=fixture(),id='retained-task';f.h.store.put('run',id,{phase:'idle'})
 f.h.store.put('pr-delivery','other:branch',{phase:'uncertain'});expect(f.h.goals.effectsSettled(id)).toBe(true)
 for(const phase of ['pushing','creating','uncertain']){f.h.store.put('pr-delivery',id+':branch',{phase});expect(f.h.goals.effectsSettled(id)).toBe(false)}
 f.h.store.put('pr-delivery',id+':branch',{phase:'draft'});expect(f.h.goals.effectsSettled(id)).toBe(true)
 f.h.store.put('merge-grant','repo:1',{ticketId:id});f.h.store.put('merge-attempt','repo:1',{id:'repo:1',phase:'uncertain'});expect(f.h.goals.effectsSettled(id)).toBe(false)
 f.h.store.put('merge-attempt','repo:1',{id:'repo:1',phase:'merged'});f.h.store.put('review-action','review',{ticketId:id,phase:'pending'});expect(f.h.goals.effectsSettled(id)).toBe(false)
})
it('recovers a failed acceptance and automatic repair across a runtime restart without duplicate effects',async()=>{
 const f=fixture((r,n)=>{writeFileSync(join(r.cwd,'result.json'),JSON.stringify({total:n===1?0:42}));return ready()});f.start()
 await until(f,()=>f.rounds().some(r=>r.state==='failed'));const ticket=f.h.store.tickets.list()[0]!.id
 await f.restart();await until(f,()=>f.goal().state==='completed')
 expect(f.h.store.tickets.list().map(t=>t.id)).toEqual([ticket]);expect(f.h.store.list('goal-repair')).toHaveLength(1)
 expect(f.rounds().filter(r=>r.state==='failed')).toHaveLength(1)
})
it.each(['repair-note','parent','foreign'])('rejects a %s handback without inventing an uncertain execution outcome or accepting the delivery',async reference=>{
 const f=fixture((r,n)=>{
  writeFileSync(join(r.cwd,'result.json'),JSON.stringify({total:n===1?0:42}))
  if(n===1)return ready()
  const input=JSON.parse(r.input),task=f.h.store.tickets.get(r.activity!.ticketId!)!
  const id=reference==='repair-note'?input.inputs[0].id:reference==='parent'?task.origin.triggerId:'router-context:another-task'
  return {...ready('Cannot finish the requested integration in this node'),handbacks:[{triggerId:id,reason:'Router must arrange an integration step'}]}
 });const original=f.start()
 await until(f,()=>f.goal().state==='held')
 const task=f.h.store.tickets.list()[0]!,run=f.h.store.get<any>('run',task.id)
 expect(run.phase).toBe('idle');expect(run.error).toBeUndefined()
 expect(task.assignments.at(-1)?.report).toMatchObject({state:'blocked',summary:expect.stringContaining('Worker handback rejected')})
 expect(task.undelivered).toHaveLength(0);expect(task.ended).toBeUndefined()
 expect(f.goal().nodes![0]?.failure?.kind).toBe('quality');expect(f.goal().contract).toEqual(original.contract)
 expect(f.h.store.list('router-handback')).toHaveLength(0);expect(f.h.store.list('goal-release')).toHaveLength(0)
 expect(f.h.store.list<any>('transcript').some(t=>t.text.includes('Router must arrange an integration step'))).toBe(true)
 await f.restart();expect(f.h.store.get<any>('run',task.id).phase).toBe('idle')
})
it('rechecks changed artifacts instead of accepting a verifier result for an older version',async()=>{
 let release!:()=>void,entered=false,first=true
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  if(first){first=false;entered=true;await new Promise<void>(resolve=>{release=resolve})}
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Snapshot checked',evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 });f.start();await until(f,()=>entered);writeFileSync(join(f.root,'result.json'),'{"total":0}');release()
 await until(f,()=>f.rounds().some(r=>r.state==='stale'))
 expect(f.goal().state).not.toBe('completed');expect(f.h.store.tickets.list()[0]!.ended).toBeUndefined()
})
it('keeps a delayed sorting verdict from releasing a replacement contract with room filtering',async()=>{
 const path='agenda-output.json',sorted={default:['09:00 Red','10:00 Blue']}
 const complete={...sorted,room:['10:00 Blue'],unknown:[],fresh:['08:00 Blue']}
 const criteria=Object.entries(complete).map(([id,expected])=>({id,description:'Check the '+id+' agenda',check:{kind:'json_equals',path,pointer:'/'+id,expected}}))
 const objective='Sort the meeting agenda by time'
 const node=(ids:string[])=>[{id:'agenda',title:'Agenda',instruction:'Produce the requested agenda outputs',workerId:'one',criterionIds:ids}]
 let release!:()=>void,oldVerdictReady=false,oldVerdictReturned=false
 const delayed=new Promise<void>(resolve=>{release=resolve})
 const f=fixture((r,attempt)=>{
  // Both tickets initially deliver the sorting-only version in this shared workspace.
  writeFileSync(join(r.cwd,path),JSON.stringify(attempt===1?sorted:complete))
  return ready(attempt===1?'Sorted the agenda':'Sorted and filtered the agenda')
 },async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},'read-'+e.id)
  const verdict={checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Checked the captured agenda outputs',evidenceIds:c.allowedEvidenceIds}))}
  if(input.objective===objective&&input.stage.kind==='overall'){oldVerdictReady=true;await delayed;oldVerdictReturned=true}
  return verdict
 })
 const first=f.start({objective,criteria:criteria.slice(0,1),nodes:node(['default'])})
 await until(f,()=>oldVerdictReady)
 const original=f.h.goals.get(first.id)!,oldRound=f.rounds().find(r=>r.goalId===first.id&&!r.nodeId)!
 let next:RouterGoal
 try{
  expect(oldRound.state).toBe('running')
  expect(f.rounds().find(r=>r.goalId===first.id&&r.nodeId)?.checks).toMatchObject([{criterionId:'default',verdict:'passed'}])
  const text='Keep the agenda sorted and add a room filter. Verify a matching room, an unknown room and a fresh schedule.'
  const message=f.h.receive('local','alice',{id:'add-room',thread:'test',scope:'test',text,addressed:true}) as {triggerId:string}
  const scoped=f.h.scopes.context(f.h.store.triggers.get(message.triggerId)!,'local:test')!
  next=f.h.goals.command({action:'start',operationId:'filter-agenda',expectedRevision:0,supersedes:{goalId:first.id,expectedRevision:original.revision},
   objective:text,authorizationQuote:text,criteria,nodes:node(criteria.map(c=>c.id))},scoped) as RouterGoal
 }finally{release()}
 await until(f,()=>oldVerdictReturned&&f.h.goals.get(next.id)?.state==='completed')
 expect(f.h.goals.get(first.id)).toMatchObject({state:'cancelled',supersededBy:next.id})
 expect(f.h.store.get<VerificationRound>('goal-verification',oldRound.id)?.state).toBe('stale')
 const rounds=f.rounds().filter(r=>r.goalId===next.id),failed=rounds.find(r=>r.state==='failed')!,accepted=rounds.find(r=>r.state==='passed'&&!r.nodeId)!
 expect(failed.checks.filter(c=>c.verdict==='passed').map(c=>c.criterionId)).toEqual(['default'])
 expect(failed.checks.filter(c=>c.verdict==='failed').map(c=>c.criterionId)).toEqual(['room','unknown','fresh'])
 expect(accepted.checks.filter(c=>c.method==='program'&&c.verdict==='passed').map(c=>c.criterionId)).toEqual(criteria.map(c=>c.id))
 expect(accepted.snapshot.contract).not.toBe(oldRound.snapshot.contract)
 expect(accepted.snapshot.evidence.find(e=>e.key===path)?.content).toBe(JSON.stringify(complete))
 expect(f.h.store.list<{goalId:string}>('goal-release').map(r=>r.goalId)).toEqual([next.id])
})
it('rejects a verifier verdict which cites evidence it never read',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),JSON.stringify({total:42,padding:'x'.repeat(40000)}));return ready()},async(_r,input)=>{expect(input.inlineEvidence.some((e:any)=>e.id===input.evidence.find((e:any)=>e.kind==='file').id)).toBe(false);return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Trust me',evidenceIds:input.evidence.map((e:any)=>e.id)}))}});f.start()
 await until(f,()=>f.goal().state==='held');expect(f.rounds().some(r=>r.error?.includes('did not inspect'))).toBe(true);expect(f.h.store.list('goal-release')).toHaveLength(0)
})
it('holds unresolved work after the configured repair limit',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":0}');return ready('All correct')});f.start({maxRepairs:1})
 await until(f,()=>f.goal().state==='held');expect([...f.attempts.values()]).toEqual([2]);expect(f.goal().reason).toContain('allowance');expect(f.h.store.list('goal-release')).toHaveLength(0)
})
it('checks declared dependencies and lets independent work proceed while another node waits',async()=>{
 const order:string[]=[],f=fixture(r=>{const text=r.input;const stage=text.includes('NODE_A')?'a':text.includes('NODE_B')?'b':'c';order.push(stage);writeFileSync(join(r.cwd,stage+'.txt'),stage);return ready(stage)})
 f.start({criteria:['a','b','c'].map(id=>({id,description:id,check:{kind:'text_contains',path:id+'.txt',text:id}})),nodes:[{id:'a',title:'A',instruction:'NODE_A',workerId:'one',criterionIds:['a']},{id:'b',title:'B',instruction:'NODE_B',workerId:'two',criterionIds:['b']},{id:'c',title:'C',instruction:'NODE_C',workerId:'one',dependsOn:['a','b'],criterionIds:['c']}]})
 await until(f,()=>f.goal().state==='completed');expect(order.slice(0,2).sort()).toEqual(['a','b']);expect(order[2]).toBe('c');expect(f.goal().taskIds).toHaveLength(3)
})
it('rejects missing dependencies, cycles, uncovered criteria and out-of-scope Workers before dispatch',()=>{
 for(const nodes of [[{id:'a',dependsOn:['missing'],workerId:'one',criterionIds:['sum']}],[{id:'a',dependsOn:['b'],workerId:'one',criterionIds:['sum']},{id:'b',dependsOn:['a'],workerId:'two',criterionIds:['sum']}],[{id:'a',dependsOn:[],workerId:'one',criterionIds:['other']}],[{id:'a',dependsOn:[],workerId:'outside',criterionIds:['sum']}]] ){
  const f=fixture();expect(()=>f.start({nodes:nodes.map(n=>({...n,title:n.id,instruction:'Work'}))})).toThrow();expect(f.h.store.tickets.list()).toHaveLength(0)
 }
})
it('rejects unusable evidence paths before committing a plan and still checks symlinks at read time',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'private.txt'),'secret');symlinkSync('private.txt',join(r.cwd,'alias.txt'));return ready()})
 for(const path of ['../outside.txt',join(f.root,'report.txt')]){
  expect(()=>f.start({criteria:[{id:'sum',description:'Evidence',check:{kind:'file_exists',path}}]})).toThrow(/relative to the task workspace/)
 }
 expect(f.h.store.tickets.list()).toHaveLength(0)
 expect(f.h.store.list('router-goal')).toHaveLength(0)
 const planned=f.start({title:undefined,criteria:[{id:'sum',description:'Evidence',check:{kind:'file_exists',path:'alias.txt'}}]})
 expect(planned.title).toBe(planned.objective)
 await until(f,()=>f.goal().state==='held')
 expect(f.rounds()).toHaveLength(0);expect(f.goal().reason).toMatch(/symlink/)
})

it('dispatches an explicit resume of a settled blocked Worker with the human clarification, once',async()=>{
 const f=fixture((r,n)=>{
  if(n===1)return {...ready(),state:'blocked',summary:'Need to identify the requested worksheet',question:'Which worksheet?',reply:''}
  expect(r.input).toContain('Use the new worksheet')
  writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()
 });f.start()
 await until(f,()=>f.goal().state==='held')
 const g=f.goal(),message=f.h.receive('local','alice',{id:'clarification',thread:'test',scope:'test',text:'Use the new worksheet and continue',addressed:true}) as any
 const ctx=f.h.scopes.context(f.h.store.triggers.get(message.triggerId)!,'local:test')!
 const command={action:'resume',id:g.id,expectedRevision:g.revision,operationId:'resume-once'}
 f.h.goals.command(command,ctx);f.h.goals.command(command,ctx)
 await until(f,()=>f.goal().state==='completed')
 expect(f.goal().taskIds).toEqual(g.taskIds)
 expect([...f.attempts.values()]).toEqual([2])
})

function recordInterruptedRead(store:Store,stateDir:string,run:Run,urls?:string[]){
 const turnId=run.turnId!,threadId=run.threadId!,nativeId='ses_interrupted'
 const folder=randomUUID(),identity=stableDigest('opencode config'),digest=stableDigest('opencode package')
 const result={success:true,contentItems:[{type:'inputText' as const,text:'read result'}]}
 const status={id:'number:2',name:'superagent_status',args:{message:'Reading the repository'},result}
 const calls=urls?[status]:[status,
  {id:'web-call',name:'opencode/webfetch_batch',args:{},result:{success:true}},
  {id:'number:3',name:'superagent_read',args:{resource:'catalog'},result},
  {id:'number:4',name:'superagent_read',args:{resource:'github/directory/',limit:20}},
 ]
 const effectIds=calls.filter(call=>!call.name.startsWith('opencode/')).map(call=>{
  const id=stableDigest([threadId,turnId,call.id]),fingerprint=stableDigest([call.name,call.args])
  const receipt:PluginToolEffect=call.result?{fingerprint,state:'complete',result}:{fingerprint,state:'running',failure:{operation:'tool',reason:'exception'}}
  store.put('backend-plugin-tool',id,receipt)
  return id
 })
 const thread:PluginThread={id:threadId,backendId:'codex',pluginId:'opencode-cli',digest,stateVersion:1,nativeId,cwd:realpathSync(run.cwd),
  identity,state:'failed',effectIds,turnId,lastFailure:{code:urls?'process_failed':'outcome_unknown',at:Date.now()}}
 store.put('backend-plugin-thread',threadId,thread)
 store.put('backend-binding',threadId,{id:'codex',harness:bundledEngineId,harnessDigest:digest})
 const data=join(stateDir,'backend-plugin-data','codex',identity,'threads',stableDigest(threadId))
 const journalRoot=join(data,'sessions',folder),sessionPath=join(journalRoot,'session.json'),operations=join(journalRoot,turnId+'.operations')
 mkdirSync(journalRoot,{recursive:true})
 mkdirSync(join(data,'index'))
 const key=createHash('sha256').update(nativeId).digest('hex')
 writeFileSync(join(data,'index',key+'.json'),JSON.stringify({id:nativeId,folder}))
 writeFileSync(sessionPath,JSON.stringify({format:1,cwd:thread.cwd,folder,nativeId,turns:[{id:turnId,state:urls?'running':'interrupted',tools:calls}]}))
 writeFileSync(join(journalRoot,turnId+'.ready'),'ready')
 writeFileSync(operations,JSON.stringify({id:'web-call',tool:'webfetch_batch',urls})+'\n')
 return {thread,effectId:effectIds.at(-1)!,journalRoot,sessionPath,operations}
}

function githubReadRecoveryFixture(mode:'requested'|'held'|'new'){
 let initial:{run:Run;evidence:ReturnType<typeof recordInterruptedRead>}|undefined
 const f:ReturnType<typeof fixture>=fixture((request,attempt)=>{
  request.onBackend?.('codex')
  if(attempt===1){
   request.onTurn?.(randomUUID())
   writeFileSync(join(request.cwd,'checkpoint.txt'),'retained artifact')
   if(mode==='new'){
    const run=f.h.store.get<Run>('run',request.activity!.ticketId!)!
    initial={run,evidence:recordInterruptedRead(f.h.store,f.config.stateDir,run)}
   }
   throw new BackendPluginError('outcome_unknown','codex')
  }
  expect(request.threadId).toBeUndefined()
  expect(request.input).toContain('Use github_read')
  if(mode==='requested')expect(request.input).toContain('Continue the repository research')
  expect(readFileSync(join(request.cwd,'checkpoint.txt'),'utf8')).toBe('retained artifact')
  writeFileSync(join(request.cwd,'result.json'),'{"total":42}')
  return ready()
 })
 return {f,initial:()=>initial!}
}

async function interruptedGithubGoal(mode:'requested'|'held'='requested'){
 const {f}=githubReadRecoveryFixture(mode)
 f.start()
 await until(f,()=>f.goal().state==='held'&&f.h.activeExecutions===0)
 const goal=f.goal(),ticketId=goal.taskIds[0]!,store=f.h.store
 const ticket=store.tickets.get(ticketId)!,run=store.get<Run>('run',ticketId)!
 expect(run.phase).toBe('uncertain')
 expect(ticket.undelivered).toEqual([])
 const evidence=recordInterruptedRead(store,f.config.stateDir,run)
 let context:ReturnType<typeof f.context>|undefined
 const resume=()=>{
  if(!context){
   const message=f.h.receive('local','alice',{id:'continue-research',thread:'test',scope:'test',text:'Continue the repository research',addressed:true}) as {triggerId:string}
   context=f.h.scopes.context(store.triggers.get(message.triggerId)!,'local:test')!
  }
  return f.h.goals.command({action:'resume',id:goal.id,expectedRevision:goal.revision,operationId:'continue-github-read'},context)
 }
 return {f,store,goal,ticket,run,...evidence,resume}
}

it('reconciles a proven interrupted GitHub read and resumes the original goal in a fresh session',async()=>{
 const {f,store,goal,ticket,run,thread,effectId,sessionPath,resume}=await interruptedGithubGoal()
 const journal=readFileSync(sessionPath,'utf8')
 expect(resume().state).toBe('active')
 expect(resume().revision).toBe(goal.revision+1)
 await until(f,()=>f.goal().state==='completed')
 const continued=store.tickets.get(ticket.id)!,restarted=store.get<Run>('run',ticket.id)!
 expect(f.goal().taskIds).toEqual([ticket.id])
 expect(f.goal().contract).toEqual(goal.contract)
 expect(continued.mandate).toEqual(ticket.mandate)
 expect(continued.assignments).toHaveLength(2)
 expect(continued.assignments[0]).toMatchObject({id:run.assignmentId,endedReason:'retried',report:{state:'blocked'}})
 expect(restarted.cwd).toBe(run.cwd)
 expect(restarted.threadId).not.toBe(run.threadId)
 expect([...f.attempts.values()]).toEqual([2])
 expect(store.get('backend-plugin-tool',effectId)).toMatchObject({state:'complete',result:{success:false},
  failure:{operation:'tool',reason:'exception'},reconciliation:{reason:'interrupted_github_read_failed',ticketId:ticket.id,threadId:thread.id,turnId:run.turnId}})
 expect(store.get('backend-plugin-thread',thread.id)).toEqual(thread)
 expect(readFileSync(sessionPath,'utf8')).toBe(journal)
})

it('repairs a newly interrupted read before asking for user input and completes the same goal',async()=>{
 const {f,initial}=githubReadRecoveryFixture('new'),goal=f.start()
 await until(f,()=>f.goal().state==='completed')
 const {run,evidence}=initial(),ticket=f.h.store.tickets.get(run.ticketId)!
 expect(f.goal()).toMatchObject({id:goal.id,triggerId:goal.triggerId,contract:goal.contract,taskIds:[run.ticketId],
  nodes:[expect.objectContaining({recoveries:1,state:'passed'})]})
 expect(ticket.assignments).toHaveLength(2)
 expect(f.h.store.get('backend-plugin-tool',evidence.effectId)).toMatchObject({state:'complete',result:{success:false},
  reconciliation:{mode:'automatic',triggerId:goal.triggerId}})
 expect(f.h.store.deliveries().some(d=>d.text.includes('Execution could not be confirmed'))).toBe(false)
})

it('recovers a retained held read across a restart without new user input or duplicate assignments',async()=>{
 const {f,goal,ticket,run,effectId}=await interruptedGithubGoal('held')
 await f.restart()
 await until(f,()=>f.goal().state==='completed')
 const continued=f.h.store.tickets.get(ticket.id)!
 expect(f.goal()).toMatchObject({id:goal.id,triggerId:goal.triggerId,contract:goal.contract,taskIds:[ticket.id]})
 expect(continued.mandate).toEqual(ticket.mandate)
 expect(continued.assignments).toHaveLength(2)
 expect(f.h.store.get<Run>('run',ticket.id)).toMatchObject({cwd:run.cwd})
 expect(f.h.store.get('backend-plugin-tool',effectId)).toMatchObject({state:'complete',reconciliation:{mode:'automatic',triggerId:goal.triggerId}})
 expect([...f.attempts.values()]).toEqual([2])
})

it.each([false,true])('recovers batch checkpoints for the original task when effects are accounted for (native write: %s)',async pendingWrite=>{
 const urls=['https://example.org/one','https://example.org/two']
 const readyPage={url:urls[0]!,startedAt:1,endedAt:2,sourceBytes:120,excerpts:['Retained evidence from the completed page.']}
 let previous:ReturnType<typeof recordInterruptedRead>|undefined
 const f:ReturnType<typeof fixture>=fixture((request,attempt)=>{
  request.onBackend?.('codex')
  const ticketId=request.activity!.ticketId!
  if(attempt===1){
   request.onTurn?.(randomUUID())
   const run=f.h.store.get<Run>('run',ticketId)!
   previous=recordInterruptedRead(f.h.store,f.config.stateDir,run,urls)
   const directory=webPageDirectory(previous.journalRoot,run.turnId!)
   mkdirSync(directory)
   writeFileSync(webPageFile(directory,readyPage.url),JSON.stringify(readyPage))
   if(pendingWrite)appendFileSync(previous.operations,JSON.stringify({id:'started-write',tool:'bash'})+'\n')
   throw new BackendPluginError('process_failed','codex')
  }
  expect(pendingWrite).toBe(false)
  expect(request.threadId).toBeUndefined()
  const {thread}=previous!
  expect(request.webFetchReplay).toEqual({threadId:thread.id,turnId:thread.turnId,callId:'web-call'})
  for(const url of urls)expect(request.input).toContain(url)
  const owner={ticketId,cwd:thread.cwd,backendId:thread.backendId,identity:thread.identity}
  expect(retainedWebPages(f.h.store,f.config.stateDir,request.webFetchReplay!,owner)).toEqual([readyPage])
  expect(retainedWebPages(f.h.store,f.config.stateDir,request.webFetchReplay!,{...owner,ticketId:'different-task'})).toEqual([])
  writeFileSync(join(request.cwd,'result.json'),'{"total":42}')
  return ready()
 })
 f.start()
 await until(f,()=>f.goal().state===(pendingWrite?'held':'completed'))
 expect([...f.attempts.values()]).toEqual([pendingWrite?1:2])
 const ticketId=f.goal().taskIds[0]!
 expect(f.h.store.tickets.get(ticketId)?.assignments).toHaveLength(pendingWrite?1:2)
 expect(f.h.store.get<Run>('run',ticketId)?.webFetchReplay).toBeUndefined()
})

it('restores two unfinished batches and retries a second interruption on the same task',async()=>{
 const first=['https://example.org/one','https://example.org/two']
 const second=['https://example.org/three','https://example.org/four']
 const saved={url:first[0]!,startedAt:1,endedAt:2,sourceBytes:160,excerpts:['Evidence saved before the first interruption.']}
 const f:ReturnType<typeof fixture>=fixture(async(request,attempt)=>{
  const ticketId=request.activity!.ticketId!
  request.onBackend?.('codex')
  if(attempt===3){
   const replay=request.webFetchReplay!
   expect(replay.callIds).toEqual(['web-call','second-batch'])
   expect(replay.previous).toHaveLength(1)
   const thread=f.h.store.get<PluginThread>('backend-plugin-thread',replay.threadId)!
   expect(retainedWebPages(f.h.store,f.config.stateDir,replay,{ticketId,cwd:thread.cwd,backendId:thread.backendId,identity:thread.identity})).toEqual([saved])
   writeFileSync(join(request.cwd,'result.json'),'{"total":42}')
   return ready()
  }
  request.onTurn?.(randomUUID())
  const run=f.h.store.get<Run>('run',ticketId)!,record=recordInterruptedRead(f.h.store,f.config.stateDir,run,first)
  if(attempt===1){
   const dir=webPageDirectory(record.journalRoot,run.turnId!)
   mkdirSync(dir);writeFileSync(webPageFile(dir,saved.url),JSON.stringify(saved))
  }else expect(request.webFetchReplay?.callIds).toEqual(['web-call','second-batch'])
  appendFileSync(record.operations,JSON.stringify({id:'second-batch',tool:'webfetch_batch',urls:second})+'\n')
  throw new BackendPluginError('process_failed','codex')
 })
 const goal=f.start()
 await until(f,()=>f.goal().state==='completed')
 expect(f.goal().id).toBe(goal.id)
 expect(f.goal().nodes![0]!.recoveries).toBe(2)
 expect(f.h.store.tickets.get(f.goal().taskIds[0]!)?.assignments).toHaveLength(3)
})

it.each(['uncertain repository effect','explicit pause','operator disabled automatic recovery'] as const)('honors %s during automatic read recovery',async blocker=>{
 const {f,store,goal,ticket,run,effectId}=await interruptedGithubGoal('held')
 if(blocker==='uncertain repository effect')store.put('pr-delivery',ticket.id+':1',{phase:'uncertain'})
 if(blocker==='explicit pause')f.h.goals.command({action:'pause',id:goal.id,expectedRevision:goal.revision,operationId:'pause-held-read'},f.context())
 if(blocker==='operator disabled automatic recovery')f.h.config.work.autoRecover=false
 f.advance(60_000)
 await f.h.tick()
 expect(f.goal().state).toBe(blocker==='explicit pause'?'paused':'held')
 expect(store.get('backend-plugin-tool',effectId)).toMatchObject({state:'running'})
 expect(store.get('run',ticket.id)).toEqual(run)
 expect(store.tickets.get(ticket.id)?.assignments).toEqual(ticket.assignments)
})

it.each(['native write','receipt mismatch','active writer','uncertain repository effect'] as const)('holds GitHub recovery with %s',async blocker=>{
 const {f,store,goal,ticket,run,effectId,journalRoot,operations,resume}=await interruptedGithubGoal()
 if(blocker==='native write')appendFileSync(operations,JSON.stringify({id:'unreturned-call',tool:'bash'})+'\n')
 if(blocker==='receipt mismatch')store.put('backend-plugin-tool',effectId,{...store.get<PluginToolEffect>('backend-plugin-tool',effectId),fingerprint:stableDigest('different arguments')})
 if(blocker==='active writer')writeFileSync(join(journalRoot,'writer.lock'),String(process.pid))
 if(blocker==='uncertain repository effect')store.put('pr-delivery',ticket.id+':1',{phase:'uncertain'})
 const receipt=store.get('backend-plugin-tool',effectId)
 expect(()=>resume()).toThrow('Reconcile the current task or its effects before resuming')
 expect(store.get('backend-plugin-tool',effectId)).toEqual(receipt)
 expect(store.get('run',ticket.id)).toEqual(run)
 expect(store.tickets.get(ticket.id)?.assignments).toEqual(ticket.assignments)
 expect(f.goal()).toEqual(goal)
})

it.each(['ready','blocked'] as const)('processes a same-entry follow-up before releasing an obsolete %s report',async state=>{
 let release!:()=>void,entered=false
 const f=fixture(async(r,attempt)=>{
  if(attempt===1){entered=true;await new Promise<void>(done=>{release=done});return {...ready('outdated answer'),state}}
  expect(r.input).toContain('Use the new measurement')
  writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready('verified the new measurement')
 },async(r,input)=>{
  const followups=input.evidence.find((e:any)=>e.key==='admitted-followups');expect(followups).toBeDefined()
  const page:any=await r.onTool!('goal_evidence',{id:followups.id},'read-human-followups')
  expect(JSON.parse(page.contentItems[0].text).content).toContain('Use the new measurement')
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},'read-'+e.id)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Checked the result against the admitted human clarification',evidenceIds:c.allowedEvidenceIds}))}
 });f.start()
 await until(f,()=>entered)
 const id=f.goal().taskIds[0]!,message=f.h.receive('local','alice',{id:'new-evidence',thread:'test',scope:'test',text:'Use the new measurement',addressed:true}) as any
 const trigger=f.h.store.triggers.get(message.triggerId)!,scoped=f.h.scopes.context(trigger,'local:test')!
 await f.h.manager.call({action:'send',ticketId:id,text:trigger.text,requestId:'forward-evidence',revision:f.h.settings.current().revision},{discussion:'local:test',trigger,scoped})
 release()
 await until(f,()=>f.goal().state==='completed')
 expect(f.h.store.list<any>('goal-delivery').map(d=>d.reply)).toEqual(['verified the new measurement'])
 expect([...f.attempts.values()]).toEqual([2])
})
it('classifies recoverable provider faults separately from uncertain effects and environment problems',()=>{
 expect(classifyGoalFailure('HTTP 503 temporarily unavailable',1000,0)).toMatchObject({kind:'transient',retryAt:121000})
 expect(classifyGoalFailure('HTTP 429 quota exceeded',1000,0)).toMatchObject({kind:'quota',retryAt:1801000})
 expect(classifyGoalFailure('Execution uncertain after HTTP 503',1000,0).kind).toBe('uncertain')
 expect(classifyGoalFailure('Invalid credentials',1000,0).kind).toBe('environment')
})
it('automatically retries a settled transient failure after its durable recovery time',async()=>{
 const f=fixture((r,n)=>{if(n===1)return {...ready(),state:'blocked',summary:'HTTP 503 temporarily unavailable; no action performed',reply:''};writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()});f.start()
 await until(f,()=>!!f.goal().nodes![0]!.retryAt);const ticket=f.goal().taskIds[0]
 await f.restart();f.advance(121000);await until(f,()=>f.goal().state==='completed')
 expect(f.goal().taskIds).toEqual([ticket]);expect(f.goal().nodes![0]!.recoveries).toBe(1)
})
it('does not retry an uncertain outcome as a transient provider failure',async()=>{
 const f=fixture(()=>({...ready(),state:'blocked',summary:'Execution uncertain after HTTP 503',reply:''}));f.start();await until(f,()=>f.goal().state==='held')
 f.advance(99999999);for(let i=0;i<4;i++)await f.h.tick();expect([...f.attempts.values()]).toEqual([1]);expect(f.goal().nodes![0]!.failure?.kind).toBe('uncertain')
})
it('keeps paused acceptance results unpublished until an explicit resume',async()=>{
 let release!:()=>void,entered=false
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id);entered=true;await new Promise<void>(resolve=>{release=resolve});return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Checked',evidenceIds:input.evidence.map((e:any)=>e.id)}))}})
 f.start();await until(f,()=>entered);let g=f.goal();f.h.goals.command({action:'pause',id:g.id,operationId:'pause',expectedRevision:g.revision},f.context());release()
 await until(f,()=>f.rounds().some(r=>!r.nodeId&&r.state==='passed'));expect(f.h.store.list('goal-release')).toHaveLength(0)
 g=f.goal();f.h.goals.command({action:'resume',id:g.id,operationId:'resume',expectedRevision:g.revision},f.context());await until(f,()=>f.goal().state==='completed')
})

it('requires a passed semantic verdict to inspect every declared artifact, not just the report',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":0}');return ready('Total 42')},async(r,input)=>{
  const report=input.evidence.find((e:any)=>e.kind==='report');await r.onTool!('goal_evidence',{id:report.id},'read-report')
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Trusted report',evidenceIds:[report.id]}))}
 });f.start({criteria:[{id:'sum',description:'The total is 42',files:['result.json']}]});await until(f,()=>f.goal().state==='held')
 expect(f.rounds().some(r=>r.error?.includes('skipped required artifact'))).toBe(true);expect(f.h.store.list('goal-release')).toHaveLength(0)
})
it('retries an errored final verifier after explicit resume',async()=>{
 let broken=true
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  if(broken)throw Error('Malformed verifier response')
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Checked after recovery',evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 });f.start();await until(f,()=>f.goal().state==='held');broken=false
 const g=f.goal();f.h.goals.command({action:'resume',id:g.id,operationId:'resume-error',expectedRevision:g.revision},f.context())
 await until(f,()=>f.goal().state==='completed');expect(f.rounds().find(r=>!r.nodeId)?.attempts).toBe(2)
})
it('refreshes an accepted dependent after overall acceptance sends its prerequisite back for repair',async()=>{
 let finalChecks=0
 const f=fixture((r,n)=>{const key=r.input.includes('NODE_A')?'a':'b';writeFileSync(join(r.cwd,key+'.txt'),key+'-'+n);return ready(key)},async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  const firstFinal=input.criteria.some((c:any)=>c.id==='__goal__')&&++finalChecks===1
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:firstFinal?'failed':'passed',explanation:firstFinal?'Upstream integration requires repair':'Checked refreshed outputs',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 });f.start({criteria:[{id:'a',description:'A integrates correctly with B',files:['a.txt']},{id:'b',description:'B',check:{kind:'text_contains',path:'b.txt',text:'b'}}],nodes:[{id:'a',title:'A',instruction:'NODE_A',workerId:'one',criterionIds:['a']},{id:'b',title:'B',instruction:'NODE_B',workerId:'two',dependsOn:['a'],criterionIds:['b']}]})
 await until(f,()=>f.goal().state==='completed')
 expect(f.goal().nodes!.map(n=>n.repairs)).toEqual([1,1]);expect([...f.attempts.values()]).toEqual([2,2]);expect(readFileSync(join(f.root,'b.txt'),'utf8')).toBe('b-2')
 expect(f.rounds().some(r=>!r.nodeId&&r.state==='failed'&&r.checks.some(c=>c.criterionId==='a'&&c.verdict==='failed'))).toBe(true)
})
it('holds legacy ended tasks which have no retained acceptance proposal instead of waiting forever',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()});f.start()
 await until(f,()=>f.h.store.list('goal-delivery').length>0)
 const ticket=f.goal().taskIds[0]!,proposal=f.h.store.get<any>('goal-delivery',ticket)!
 f.h.acceptGoalDelivery(proposal);f.h.store.db.prepare("DELETE FROM records WHERE kind='goal-delivery' AND id=?").run(ticket)
 await until(f,()=>f.goal().state==='held');expect(f.goal().reason).toContain('Legacy task ended')
})

it('tracks source documents through dependent tasks and verifier sessions so revocation invalidates both',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,r.input.includes('NODE_B')?'b.txt':'a.txt'),'evidence');return ready()})
 const doc=f.h.knowledge.command({action:'put',operationId:'doc',expectedRevision:0,kind:'document',title:'Requirement',content:'Retain evidence for review'},f.context())
 f.start({criteria:[{id:'a',description:'A',documents:[doc.id],check:{kind:'file_exists',path:'a.txt'}},{id:'b',description:'B',check:{kind:'file_exists',path:'b.txt'}}],nodes:[{id:'a',title:'A',instruction:'NODE_A',workerId:'one',criterionIds:['a']},{id:'b',title:'B',instruction:'NODE_B',workerId:'two',dependsOn:['a'],criterionIds:['b']}]})
 await until(f,()=>f.goal().state==='completed')
 const child=f.h.store.get<any>('task-context',f.goal().nodes![1]!.ticketId!)!.manifest
 const verification=f.calls.find(r=>JSON.parse(r.input).kind==='goal_verification')!,manifest=f.h.store.get<any>('context-manifest',verification.contextId!)!
 expect(child.knowledge).toContainEqual({documentId:doc.id,revision:1});expect(manifest.knowledge).toContainEqual({documentId:doc.id,revision:1})
 f.h.knowledge.command({action:'delete',id:doc.id,operationId:'delete',expectedRevision:1},f.context())
 expect(()=>f.h.memory.validate(child)).toThrow();expect(()=>f.h.memory.validate(manifest)).toThrow()
})
it('recovers a transient final verification failure with durable backoff after restart',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()})
 f.h.runGoalVerifier=async()=>{throw Error('HTTP 503 temporarily unavailable after backend retries')}
 f.start();await until(f,()=>!!f.goal().recovery?.retryAt);expect(f.h.store.list('goal-release')).toHaveLength(0)
 await f.restart();f.advance(121000);await until(f,()=>f.goal().state==='completed');expect(f.rounds().find(r=>!r.nodeId)?.attempts).toBe(2)
})

it('exposes host command receipts and launch restrictions to the independent final verifier',async()=>{
 const jobId='12345678-1234-1234-1234-123456789abc',command='node -e "if (21*2!==42) process.exit(1)"'
 let inspected=false
 const f=fixture(r=>{
  writeFileSync(join(r.cwd,'result.json'),'{"total":42}')
  const task=f.h.store.tickets.get(r.activity!.ticketId!)!,assignmentId=task.assignments.at(-1)!.id
  f.h.store.put('work',jobId,{id:jobId,ticketId:task.id,assignmentId,cwd:r.cwd,sandbox:'workspace-write',depth:0,kind:'shell',command,state:'completed',exitCode:0,notify:'collected',createdAt:1,endedAt:2})
  writeFileSync(join(f.h.work.directory,jobId+'.spec.json'),JSON.stringify({id:jobId,cwd:r.cwd,command,sandboxDriver:'seatbelt',sandbox:'workspace-write',network:false,privateState:'must-not-be-exposed'}))
  writeFileSync(join(f.h.work.directory,jobId+'.output'),'calculation verified: 42\n')
  f.h.store.put('tool-receipt','provider-pr',{id:'provider-pr',ticketId:task.id,connection:'github',tool:'create_pull_request',state:'complete',result:{content:[{type:'text',text:'{\"url\":\"https://example.test/pr/1\"}'}]}})
  return ready()
 },async(r,input)=>{
  for(const e of input.evidence){const result=await r.onTool!('goal_evidence',{id:e.id},e.id);if(e.kind==='execution'){
   const envelope=JSON.parse((result as any).contentItems[0].text),ledger=JSON.parse(envelope.content)
   expect(ledger.jobs[0]).toMatchObject({command,exitCode:0,recordedPolicy:{network:false,sandboxDriver:'seatbelt'}})
   expect(ledger.jobs[0].output).toMatchObject({text:'calculation verified: 42\n',complete:true,hash:expect.any(String)})
   expect(ledger.externalTools[0]).toMatchObject({id:'provider-pr',tool:'create_pull_request',resultComplete:true,result:{content:[{type:'text',text:expect.stringContaining('https://example.test/pr/1')}]}})
   expect(envelope.content).not.toContain('must-not-be-exposed');inspected=true
  }}
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Checked host receipts and artifact',evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 });f.start();await until(f,()=>f.goal().state==='completed');expect(inspected).toBe(true)
})
it('marks truncated command output incomplete and never follows an output symlink',()=>{
 const f=fixture(),id='12345678-1234-1234-1234-123456789abc'
 f.h.store.put('work',id,{id,ticketId:'bounded-output',kind:'shell',state:'completed',createdAt:1})
 const log=join(f.h.work.directory,id+'.output')
 writeFileSync(log,'a'.repeat(8001));let ledger=JSON.parse((f.h.verification as any).execution('bounded-output'))
 expect(ledger.jobs[0].output.complete).toBe(false);expect(ledger.jobs[0].output.text).toHaveLength(8000)
 rmSync(log);const secret=join(f.root,'private');writeFileSync(secret,'DO-NOT-READ-OTHER-FILE');symlinkSync(secret,log)
 ledger=JSON.parse((f.h.verification as any).execution('bounded-output'))
 expect(ledger.jobs[0].output.complete).toBe(false);expect(JSON.stringify(ledger)).not.toContain('DO-NOT-READ-OTHER-FILE')
})
it('omits quarantined execution history from a rebuilt task evidence ledger',()=>{
 const f=fixture(),ticket='quarantined-task'
 f.h.store.put('task-continuation',ticket,{ticketId:ticket,priorJobs:['old-job']})
 f.h.store.put('work','old-job',{id:'old-job',ticketId:ticket,command:'OLD_PRIVATE_COMMAND',kind:'shell',state:'completed'})
 const ledger=JSON.parse((f.h.verification as any).execution(ticket))
 expect(ledger.complete).toBe(false);expect(ledger.jobs).toEqual([]);expect(JSON.stringify(ledger)).not.toContain('OLD_PRIVATE_COMMAND')
})
it('redacts invalid goal node instructions and refuses to reuse them under fresh authority',()=>{
 const f=fixture(),doc=f.h.knowledge.command({action:'put',operationId:'doc',expectedRevision:0,kind:'document',title:'Private input',content:'Private source detail'},f.context())
 const packet=f.h.memory.build(f.context(),{request:'Continue'},'test');packet.manifest.knowledge=[{documentId:doc.id,revision:1}];f.h.store.put('context-manifest',packet.manifest.id,packet.manifest)
 const g=f.start({nodes:[{id:'build',title:'Derived task',instruction:'Private source detail',workerId:'one',criterionIds:['sum']}]});f.h.store.put('router-goal',g.id,{...g,contextIds:[packet.manifest.id]})
 f.h.knowledge.command({action:'delete',id:doc.id,operationId:'delete',expectedRevision:1},f.context())
 expect(f.h.goals.list(f.context())[0]?.nodes).toBeUndefined()
 expect(()=>f.h.goals.command({action:'resume',id:g.id,operationId:'resume',expectedRevision:g.revision,title:'Fresh task',objective:'Fresh objective',criteria:[{id:'sum',description:'New requirement'}],authorizationQuote:'Continuously build'},f.context())).toThrow('new explicitly authorized goal')
})
it('automatically rechecks an invalid verifier protocol without rerunning the Worker or relaxing criteria',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  const checks=input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Inspected',evidenceIds:input.evidence.map((e:any)=>e.id)}))
  return {checks:++tries===1?[...checks,{...checks[0],criterionId:'extra'}]:checks}
 });f.start();await until(f,()=>f.goal().state==='completed')
 expect(tries).toBe(2);expect([...f.attempts.values()]).toEqual([1]);expect(f.h.store.list('goal-repair')).toHaveLength(0)
 expect(f.rounds().find(r=>!r.nodeId)?.attempts).toBe(2);expect(f.h.store.list('goal-release')).toHaveLength(1)
})
it('delivers complete Unicode evidence in pages below the native and API tool receipt limit',async()=>{
 const content='引号"\\\n😀'.repeat(20000);let pages=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.txt'),content);return ready()},async(r,input)=>{
  for(const e of input.evidence){let offset:number|null=0,joined='';do{
   const result=await r.onTool!('goal_evidence',{id:e.id,offset},e.id+':'+offset)
   expect(protocolBytes(result)).toBeLessThanOrEqual(r.contextBudget!.toolReserveBytes)
   const page=JSON.parse((result as any).contentItems[0].text);joined+=page.content;offset=page.nextOffset;if(e.key==='result.txt')pages++
  }while(offset!==null);if(e.key==='result.txt')expect(joined).toBe(content)}
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Read all pages',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 });f.start({criteria:[{id:'sum',description:'Inspect all Unicode content',files:['result.txt']}]});await until(f,()=>f.goal().state==='completed');expect(pages).toBeGreaterThan(10)
})
it('resumes acceptance of retained evidence above 512 KiB without repeating the Worker',async()=>{
 const path='large-report.txt'
 const content='Verified line of evidence.\n'.repeat(24_000)
 const f=fixture(r=>{
  writeFileSync(join(r.cwd,path),'x'.repeat(2*1024*1024))
  return ready('The report is retained for acceptance.')
 },async(r,input)=>{
  for(const e of input.evidence){
   let offset:number|null=0,assembled=''
   do{
    const result=await r.onTool!('goal_evidence',{id:e.id,offset},e.id+':'+offset)
    expect(protocolBytes(result)).toBeLessThanOrEqual(r.contextBudget!.toolReserveBytes)
    const page=JSON.parse((result as any).contentItems[0].text)
    assembled+=page.content
    offset=page.nextOffset
   }while(offset!==null)
   if(e.key===path)expect(assembled).toBe(content)
  }
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Read the complete retained record',evidenceIds:c.allowedEvidenceIds}))}
 })
 const original=f.start({criteria:[{id:'sum',description:'Inspect the retained report',files:[path]}]})
 await until(f,()=>f.goal().state==='held')
 expect(f.goal().reason).toContain('Acceptance evidence exceeds 2 MiB')
 expect(f.rounds()).toEqual([])
 const [ticketId]=f.goal().taskIds
 const delivery=f.h.store.get('goal-delivery',ticketId!)
 expect(delivery).toBeDefined()
 const held=f.goal()
 expect(f.h.goals.acceptanceStatus(held)).toMatchObject({state:'held',reason:'size',revision:held.revision})
 expect(f.h.goals.retryAcceptance(held.id,held.revision)).toMatchObject({state:'held',
  overflow:{bytes:expect.any(Number),limitBytes:2*1024*1024,largest:{key:path}}})
 expect(f.goal()).toMatchObject({state:'held',revision:held.revision})
 expect(f.rounds()).toEqual([])
 expect(()=>f.h.goals.toolAllowed(held.triggerId,'router_goal',{action:'inspect',id:held.id})).not.toThrow()
 expect(()=>f.h.goals.toolAllowed(held.triggerId,'worker_manage',{action:'send',ticketId})).toThrow('no longer accepts work')
 expect(deploymentBlockers(f.h.store,f.h.activeExecutions)).toEqual([])
 f.h.store.put('work','unfinished-effect',{id:'unfinished-effect',ticketId,state:'interrupted'})
 expect(deploymentBlockers(f.h.store)).toContainEqual({kind:'goals',count:1})
 f.h.store.db.prepare("DELETE FROM records WHERE kind='work' AND id='unfinished-effect'").run()
 const operationId=randomUUID()
 await expect(deploymentMaintenance(f.h,{action:'prepare',operationId,expectedRevision:f.h.settings.current().revision})).resolves.toMatchObject({state:'prepared'})
 writeFileSync(join(f.root,path),content)
 expect(Buffer.byteLength(JSON.stringify(f.h.verification.failureEvidence(f.goal())))).toBeGreaterThan(512*1024)
 await f.restart()
 expect(f.goal()).toMatchObject({state:'held',revision:held.revision})
 expect(f.h.store.get('goal-delivery',ticketId!)).toEqual(delivery)
 await expect(deploymentMaintenance(f.h,{action:'finish',operationId})).resolves.toMatchObject({resumed:true})
 const queued=f.h.goals.retryAcceptance(held.id,held.revision)
 expect(queued).toMatchObject({state:'queued',roundId:expect.any(String)})
 expect(f.h.goals.retryAcceptance(held.id,held.revision)).toEqual(queued)
 expect(f.rounds()).toHaveLength(1)
 expect(f.goal().triggerId).toBe(held.triggerId)
 await until(f,()=>f.goal().state==='completed')
 expect(f.goal().taskIds).toEqual([ticketId])
 expect(f.goal().contract).toEqual(original.contract)
 expect(f.h.store.get('goal-delivery',ticketId!)).toEqual(delivery)
 expect([...f.attempts.values()]).toEqual([1])
 expect(f.rounds().map(round=>round.state)).toEqual(['passed','passed'])
},20_000)
it('rejects skipped or partial evidence pages without publishing or repeating the Worker',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.txt'),'large evidence '.repeat(4000));return ready()},async(r,input)=>{
  for(const e of input.evidence){const result:any=await r.onTool!('goal_evidence',{id:e.id},e.id),page=JSON.parse(result.contentItems[0].text)
   if(page.nextOffset!==null)await expect(r.onTool!('goal_evidence',{id:e.id,offset:page.totalCharacters},'skip')).rejects.toThrow('without gaps')
  }
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Only the first page',evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 });f.start({criteria:[{id:'sum',description:'Read the full file',files:['result.txt']}]});await until(f,()=>f.goal().state==='held')
 expect(f.h.store.list('goal-release')).toHaveLength(0);expect([...f.attempts.values()]).toEqual([1]);expect(f.rounds()[0]?.attempts).toBe(3)
})

it('retries a truncated overall evidence review without repeating work or changing acceptance',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  for(const e of input.evidence){let offset:number|null=0;do{const result:any=await r.onTool!('goal_evidence',{id:e.id,offset},e.id+':'+offset);offset=JSON.parse(result.contentItems[0]!.text!).nextOffset}while(offset!==null)}
  const truncated=++tries===1
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:truncated?'insufficient':'passed',explanation:truncated?'Combined evidence output was truncated':'Inspected complete evidence',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 const original=f.start();await until(f,()=>f.goal().state==='completed')
 expect(tries).toBe(2);expect([...f.attempts.values()]).toEqual([1]);expect(f.h.store.list('goal-repair')).toHaveLength(0)
 expect(f.goal().contract).toEqual(original.contract);expect(f.rounds().find(r=>!r.nodeId)?.attempts).toBe(2)
 expect(f.h.store.list<any>('goal-verification-attempt').some(a=>a.state==='errored'&&a.checks.some((c:any)=>c.verdict==='insufficient'))).toBe(true)
 expect(f.h.goals.command({action:'inspect',id:f.goal().id},f.context()).attempts).toHaveLength(1)
})

it('corrects document citation mistakes with scoped short references without repeating the Worker',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'guide.md'),'Verified guide');return ready('Guide saved at guide.md')},async(_r,input)=>{
  tries++
  expect(input.evidence.map((e:any)=>e.id)).toEqual(input.evidence.map((_:any,i:number)=>'e'+(i+1)))
  const file=input.evidence.find((e:any)=>e.kind==='file')
  for(const criterion of input.criteria)expect(criterion.allowedEvidenceIds).toEqual(input.evidence.filter((e:any)=>criterion.id==='__goal__'||e.criterionIds.includes(criterion.id)).map((e:any)=>e.id))
  if(tries===2)expect(input.previousResponseError).toContain('Verifier cited evidence it did not inspect for this criterion')
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Inspected the supplied original evidence',evidenceIds:tries===1&&c.id==='reply'?[file.id]:c.allowedEvidenceIds}))}
 })
 const original=f.start({criteria:[{id:'doc',description:'The complete guide',files:['guide.md']},{id:'reply',description:'Reply with its location'}],nodes:[{id:'build',title:'Guide',instruction:'Write a guide and provide its location',workerId:'one',criterionIds:['doc','reply']}]})
 await until(f,()=>f.goal().state==='completed')
 expect(tries).toBe(3);expect([...f.attempts.values()]).toEqual([1]);expect(f.h.store.list('goal-repair')).toHaveLength(0)
 expect(f.goal().contract).toEqual(original.contract)
 expect(f.rounds().every(r=>r.snapshot.evidence.every(e=>e.id.startsWith('evidence-'))&&r.checks.every(c=>c.evidenceIds.every(id=>id.startsWith('evidence-'))))).toBe(true)
 expect(f.h.store.list('goal-verification-attempt')).toHaveLength(1)
})

it('retains PNG bytes and scopes actual browser capture receipts to the reviewed task',async()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQ0AAAAASUVORK5CYII=','base64')
 const f=fixture(r=>{
  writeFileSync(join(r.cwd,'page.png'),png)
  for(const ticketId of [r.activity!.ticketId!,'another-task'])f.h.store.put('browser-receipt',ticketId,{id:ticketId,state:'complete',result:{id:'session',url:'https://example.com',title:'Example Domain',screenshot:{ticketId,sha256:'observed-capture-hash'}}})
  return ready()
 },async(_r,input)=>{
  const file=input.evidence.find((e:any)=>e.kind==='file'),execution=input.inlineEvidence.find((e:any)=>e.id===input.evidence.find((e:any)=>e.kind==='execution').id)
  const ledger=execution.content?JSON.parse(execution.content):execution.execution
  expect(JSON.stringify(ledger)).toContain('observed-capture-hash');expect(JSON.stringify(ledger)).not.toContain('another-task')
  expect(file.artifact.mime).toBe('image/png')
  expect(f.h.artifacts.download(file.artifact.id).bytes).toEqual(png)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Capture receipt and versioned file retained; no visual quality claim',evidenceIds:c.allowedEvidenceIds}))}
 })
 f.start({criteria:[{id:'sum',description:'Deliver a real captured PNG',files:['page.png']}]})
 await until(f,()=>f.goal().state==='completed')
})

it('retains insufficient verification after bounded retries instead of releasing or looping',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  tries++;for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'insufficient',explanation:'The evidence output was truncated',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 f.start({maxRepairs:0,criteria:[{id:'sum',description:'Review the result',files:['result.json']}]})
 await until(f,()=>f.goal().state==='held')
 expect(tries).toBe(3);expect(f.rounds()[0]).toMatchObject({state:'insufficient',attempts:3})
 expect(f.h.store.list('goal-verification-attempt')).toHaveLength(2);expect(f.h.store.list('goal-release')).toHaveLength(0)
 expect([...f.attempts.values()]).toEqual([1])
})

it('retries an incomplete evidence read before repairing or replanning the work',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'full evidence '.repeat(3000));return ready()},async(r,input)=>{
  tries++
  const evidence=input.evidence.filter((e:any)=>tries!==1||e.kind!=='file')
  for(const e of evidence){let offset:number|null=0;do{const result=await r.onTool!('goal_evidence',{id:e.id,offset},e.id+':'+offset);offset=JSON.parse(result.contentItems[0]!.text!).nextOffset}while(offset!==null)}
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:tries===1?'insufficient':'passed',explanation:tries===1?'Fallback file was not inspected':'All evidence inspected',evidenceIds:evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 const original=f.start({maxRepairs:0,criteria:[{id:'sum',description:'Inspect the artifact and execution',files:['result.json']}]})
 await until(f,()=>f.goal().state==='completed')
 expect(tries).toBe(3);expect(f.rounds().find(r=>r.nodeId)?.attempts).toBe(2)
 expect([...f.attempts.values()]).toEqual([1]);expect(f.h.store.list('goal-repair')).toHaveLength(0);expect(f.goal().contract).toEqual(original.contract)
})

it('does not retry genuine insufficient evidence after all available evidence was read',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'inconclusive');return ready()},async(r,input)=>{
  tries++;for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'insufficient',explanation:'The inspected artifact does not establish the claim',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 f.start({maxRepairs:0,criteria:[{id:'sum',description:'Evidence proves the claim',files:['result.json']}]})
 await until(f,()=>f.goal().state==='held')
 expect(tries).toBe(1);expect(f.rounds()[0]).toMatchObject({state:'insufficient',attempts:1});expect(f.h.store.list('goal-release')).toHaveLength(0)
})

it('does not hide a failed criterion when another has unread evidence',async()=>{
 let tries=0
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'wrong');return ready()},async(r,input)=>{
  tries++;const evidence=input.evidence.filter((e:any)=>e.kind!=='execution')
  for(const e of evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:c.id==='first'?'failed':'insufficient',explanation:'The result is incorrect or evidence was not read',evidenceIds:evidence.filter((e:any)=>e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 f.start({maxRepairs:0,criteria:[{id:'first',description:'First claim',files:['result.json']},{id:'second',description:'Second claim',files:['result.json']}],nodes:[{id:'build',title:'Build',instruction:'Produce result',workerId:'one',criterionIds:['first','second']}]})
 await until(f,()=>f.goal().state==='held')
 expect(tries).toBe(1);expect(f.rounds()[0]).toMatchObject({state:'failed',attempts:1});expect(f.h.store.list('goal-release')).toHaveLength(0)
})

it('resumes an interrupted read-only verification after restart without spending another attempt',async()=>{
 let tries=0,interrupted=false
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(r,input)=>{
  tries++
  if(tries===2){interrupted=true;await new Promise<void>((_resolve,reject)=>r.signal!.addEventListener('abort',()=>reject(Error('Host stopped')),{once:true}))}
  for(const e of input.evidence){let offset:number|null=0;do{const result:any=await r.onTool!('goal_evidence',{id:e.id,offset},e.id+':'+offset);offset=JSON.parse(result.contentItems[0]!.text!).nextOffset}while(offset!==null)}
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:tries===1?'insufficient':'passed',explanation:tries===1?'Combined evidence output was truncated':'Inspected every page',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 f.start();await until(f,()=>interrupted)
 expect(f.h.store.list('goal-verification-attempt')).toHaveLength(1)
 await f.restart();await until(f,()=>f.goal().state==='completed')
 expect(tries).toBe(3);expect(f.rounds().find(r=>!r.nodeId)?.attempts).toBe(2)
 expect(f.h.store.list('goal-verification-attempt')).toHaveLength(1);expect([...f.attempts.values()]).toEqual([1]);expect(f.h.store.list('goal-release')).toHaveLength(1)
})


it('accepts a complete inline original without redundant page calls and still requires exact evidence citations',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{"total":42}');return ready()},async(_r,input)=>{
  expect(input.inlineEvidence.find((e:any)=>e.id===input.evidence.find((e:any)=>e.kind==='file').id).content).toBe('{"total":42}')
  expect(input.inlineEvidence.length).toBe(input.evidence.length)
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'Inspected the full original snapshots in the input',evidenceIds:input.evidence.filter((e:any)=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:any)=>e.id)}))}
 })
 const original=f.start();await until(f,()=>f.goal().state==='completed')
 expect(f.goal().contract).toEqual(original.contract);expect(f.calls.filter(r=>JSON.parse(r.input).kind==='goal_verification')).toHaveLength(1)
 expect(f.h.activity.list().filter(c=>c.name==='goal_evidence')).toHaveLength(0)
})


it('limits inline evidence by the selected API backend wire budget as well as its scope',()=>{
 const f=fixture(),goal=f.start()
 f.h.config.backends.small=backendDefinition.parse({kind:'openai-responses',baseUrl:'http://127.0.0.1:9/v1',model:'fixture',maxContextBytes:32768})
 f.h.config.execution.router!.backend='small'
 expect(f.h.goalEvidenceBudget(goal)).toBe(32768)
 f.h.config.execution.router!.backend='codex'
 expect(f.h.goalEvidenceBudget(goal)).toBe(128000)
})

it('accepts absolute, lowercase and uppercase addresses against a real xlsx',async()=>{
 const f=fixture(async r=>{
  const book=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[null,null],[null,1],[null,2],[null,3],[null,6]]),'Sheet1')
  writeFileSync(join(r.cwd,'addresses.xlsx'),XLSX.write(book,{type:'buffer',bookType:'xlsx'}))
  return ready()
 })
 const criteria=['$B$5','b5','B5'].map((cell,i)=>({id:`c${i}`,description:'check workbook',check:{kind:'xlsx_cell_equals',path:'addresses.xlsx',sheet:'Sheet1',cell,expected:6,sumRange:['$B$2:$B$4','b2:b4','B2:B4'][i]}}))
 f.start({criteria,nodes:[{id:'build',title:'Build',instruction:'Create workbook',workerId:'one',criterionIds:criteria.map(c=>c.id)}]})
 await until(f,()=>f.goal().state==='completed')
 expect(f.rounds().some(r=>r.state==='passed')).toBe(true)
})

it('bounds provider payload evidence without treating omitted or uncertain results as successful effects',()=>{
 const f=fixture(),ticketId='provider-evidence'
 for(const [id,value] of Object.entries({large:{state:'complete',result:{text:'L'.repeat(130*1024)}},small:{state:'complete',result:{isError:true,content:[{type:'text',text:'permission denied'}]}},uncertain:{state:'uncertain'},foreign:{state:'complete',result:{text:'other-task-secret'}}}))f.h.store.put('tool-receipt',id,{id,ticketId:id==='foreign'?'other':ticketId,connection:'api',tool:'write',...value})
 const ledger=JSON.parse((f.h.verification as any).execution(ticketId))
 expect(ledger.externalTools).toHaveLength(3)
 expect(ledger.externalTools[0]).toMatchObject({resultComplete:false,resultBytes:expect.any(Number),resultHash:expect.any(String)})
 expect(ledger.externalTools[0]).not.toHaveProperty('result')
 expect(ledger.externalTools[1]).toMatchObject({resultComplete:true,result:{isError:true}})
 expect(ledger.externalTools[2]).toMatchObject({state:'uncertain',resultComplete:false})
 expect(JSON.stringify(ledger)).not.toContain('other-task-secret')
})

it('retains task-owned browser action results for acceptance without inferring ownership of old receipts',()=>{
 const f=fixture(),ticketId='browser-evidence'
 for(const [id,value] of Object.entries({large:{state:'complete',result:{snapshot:'L'.repeat(130*1024)}},small:{state:'complete',result:{url:'https://www.iana.org/help/example-domains',title:'Example Domains',snapshot:'- heading "Example Domains"'}},uncertain:{state:'uncertain'},foreign:{state:'complete',result:{snapshot:'other-task-secret'}}}))f.h.store.put('browser-receipt',id,{id,ticketId:id==='foreign'?'other':ticketId,assignmentId:'assignment',action:'navigate',...value})
 f.h.store.put('browser-receipt','legacy',{id:'legacy',state:'complete',result:{snapshot:'unowned-result'}})
 const ledger=JSON.parse((f.h.verification as any).execution(ticketId))
 expect(ledger.browserActions).toHaveLength(3)
 expect(ledger.browserActions[0]).toMatchObject({resultComplete:false,resultBytes:expect.any(Number),resultHash:expect.any(String)})
 expect(ledger.browserActions[0]).not.toHaveProperty('result')
 expect(ledger.browserActions[1]).toMatchObject({action:'navigate',resultComplete:true,result:{title:'Example Domains'}})
 expect(ledger.browserActions[2]).toMatchObject({state:'uncertain',resultComplete:false})
 expect(JSON.stringify(ledger)).not.toMatch(/other-task-secret|unowned-result/)
})

it('validates parameterized method trials, preserves old versions and fences retired versions across restart',async()=>{
 const f=fixture(r=>{writeFileSync(join(r.cwd,'result.json'),'{}');return ready()})
 const g=f.start({criteria:[{id:'sum',description:'Result exists',files:['result.json'],check:{kind:'file_exists',path:'result.json'}}]})
 await until(f,()=>f.goal().state==='completed')
 const draft=f.h.skills.command({action:'draft',goalId:g.id}),v1=f.h.skills.command({action:'save',goalId:g.id,expectedVersion:0,template:draft.template})
 const template={...draft.template,title:'Generate {{filename}}',nodes:draft.template.nodes.map((n:any)=>({...n,instruction:n.instruction+' Name: {{filename}}'}))},parameters=[{name:'filename',label:'文件名称'}]
 const v2=f.h.skills.command({action:'save',goalId:g.id,expectedVersion:1,template,parameters}),c=f.context()
 expect(f.h.skills.status(v2).state).toBe('candidate');expect(f.h.skills.status(v1).state).toBe('active')
 expect(()=>f.h.skills.reusable(v2,c.route.scopeId,c.route.entryId,c)).toThrow('accepted')
 expect(()=>f.h.skills.execute(v2,c,'missing',c.trigger.text)).toThrow('inputs')
 const run=f.h.skills.execute(v2,c,'trial',c.trigger.text,{filename:'日报'});expect(run.title).toBe('Generate 日报')
 await until(f,()=>f.h.goals.get(run.id)?.state==='completed');expect(f.h.skills.status(v2)).toMatchObject({state:'active',passed:1})
 expect(()=>f.h.skills.command({action:'save',goalId:g.id,expectedVersion:2,template:{...template,nodes:template.nodes.map((n:any)=>({...n,workerId:'{{filename}}'}))},parameters})).toThrow('Placeholders')
 f.h.skills.command({action:'retire',skill:{id:v2.id,version:2},scopeId:c.route.scopeId,entryId:c.route.entryId,expectedRevision:0})
 await f.restart();expect(f.h.skills.status(v2).state).toBe('retired');expect(()=>f.h.skills.execute(v2,f.context(),'after-retirement',f.context().trigger.text,{filename:'日报'})).toThrow('retired')
 expect(f.h.skills.resolve(v1,c.route.scopeId,c.route.entryId).template).toEqual(v1.template)
 const restored=f.h.skills.command({action:'save',goalId:g.id,expectedVersion:2,template:v1.template});expect(restored.version).toBe(3);expect(f.h.skills.status(restored).state).toBe('candidate')
 expect(()=>f.h.skills.command({action:'save',goalId:g.id,expectedVersion:1,template:v1.template})).toThrow('changed')
})


it('keeps retained artifact references fixed across workspace changes and reports retention without publication claims',async()=>{
 const f=fixture(),g=f.start(),path='report.pdf'
 writeFileSync(join(f.root,path),'first retained PDF')
 const first=f.h.artifacts.evidence(g,'build','fixture',f.root,path,[]).artifact!
 writeFileSync(join(f.root,path),'second retained PDF')
 const second=f.h.artifacts.evidence(g,'build','fixture',f.root,path,[]).artifact!
 const describe=()=>f.h.artifacts.describe(first.id)
 const before=f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n
 expect(describe()).toMatchObject({schema:1,kind:'goal-artifact',id:first.id,version:1,sha256:first.sha256,name:path,category:'document',visibility:'operator_workspace',retention:'subject_to_history_cleanup',availability:'retained',publication:'not_tracked',downloadPath:'/goal-artifacts/'+first.id})
 expect(f.h.artifacts.describe(second.id).version).toBe(2)
 expect(JSON.stringify(describe())).not.toContain(f.root)
 expect(f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n).toBe(before)
 rmSync(join(f.root,path));expect(f.h.artifacts.download(first.id).bytes.toString()).toBe('first retained PDF')
 await f.restart();expect(describe().sha256).toBe(first.sha256)
 f.h.store.db.prepare('DELETE FROM goal_artifact_bytes WHERE id=?').run(first.id)
 expect(describe()).toMatchObject({availability:'unavailable',downloadPath:null})
 expect(()=>f.h.artifacts.download(first.id)).toThrow(/unavailable/)
})

it('protects fixed-version metadata on the real HTTP route and rechecks current goal authority',async()=>{
 const f=fixture(),g=f.start();writeFileSync(join(f.root,'item.png'),'png fixture')
 const a=f.h.artifacts.evidence(g,'build','fixture',f.root,'item.png',[]).artifact!
 f.h.config.port=0
 const http=await serve(f.h),url=http.url+'/goal-artifact-versions/'+a.id,headers={authorization:'Bearer '+readFileSync(http.tokenPath,'utf8').trim()}
 try{
  expect((await fetch(url)).status).toBe(401)
  const response=await fetch(url,{headers});expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.json()).toMatchObject({id:a.id,sha256:a.sha256,category:'image'})
  expect((await fetch(url,{headers,method:'POST'})).status).toBe(405)
  expect((await fetch(http.url+'/goal-artifact-versions/missing',{headers})).status).toBe(404)
  f.h.store.put('router-goal',g.id,{...g,bindingRevision:g.bindingRevision-1})
  const denied=await fetch(url,{headers});expect(denied.status).toBe(404);expect(await denied.json()).toEqual({code:'artifact_unavailable'})
  f.h.store.put('router-goal',g.id,{...g,contextIds:[...(g.contextIds??[]),'revoked-context']})
  expect((await fetch(url,{headers})).status).toBe(404)
  f.h.store.put('router-goal',g.id,g)
  const entry=f.h.scopes.binding(g.entryId)
  const originalBinding=f.h.scopes.binding.bind(f.h.scopes)
  f.h.scopes.binding=(id:string)=>id===g.entryId?{...entry,privateActor:'private-user'}:originalBinding(id)
  expect((await fetch(url,{headers})).status).toBe(404)
  f.h.scopes.binding=originalBinding
  const cleanup=planHistory(f.h.store,f.config.stateDir,'team','artifact-erase',Date.now());f.h.memory.cleanup.apply(cleanup)
  expect((await fetch(url,{headers})).status).toBe(404)
 }finally{http.server.closeAllConnections();await new Promise<void>(r=>http.server.close(()=>r()))}
})


it('does not reconcile a pending revocation ledger when reading artifact metadata over HTTP',async()=>{
 const f=fixture(),packet=f.h.memory.build(f.context(),{request:'Continue'},'test'),g=f.start()
 f.h.store.put('router-goal',g.id,{...g,contextIds:[packet.manifest.id]})
 writeFileSync(join(f.root,'readonly.pdf'),'retained bytes')
 const a=f.h.artifacts.evidence(g,'build','fixture',f.root,'readonly.pdf',[]).artifact!
 f.h.config.port=0
 const http=await serve(f.h),url=http.url+'/goal-artifact-versions/'+a.id,headers={connection:'close',authorization:'Bearer '+readFileSync(http.tokenPath,'utf8').trim()}
 try{
  expect((await fetch(url,{headers})).status).toBe(200)
  const body={seq:1,previous:'',tenantId:'org',scopeId:'team',action:'forget',generation:0,id:'absent-fact',at:Date.now()}
  const ledger=join(f.config.stateDir,'memory-revocations.jsonl')
  appendFileSync(ledger,JSON.stringify({...body,hash:stableDigest(body)})+'\n')
  const before=f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n,bytes=readFileSync(ledger,'utf8')
  const response=await fetch(url,{headers})
  expect(f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n).toBe(before)
  expect(f.h.store.get('memory-revocation-head','current')).toBeUndefined()
  expect(response.status).toBe(404);expect(await response.json()).toEqual({code:'artifact_unavailable'})
  expect(readFileSync(ledger,'utf8')).toBe(bytes)
 }finally{http.server.closeAllConnections();await new Promise<void>(r=>http.server.close(()=>r()))}
})


it('enumerates only current operator artifact versions without side effects and enforces HTTP authority',async()=>{
 const f=fixture(),g=f.start();writeFileSync(join(f.root,'catalog.pdf'),'first')
 const first=f.h.artifacts.evidence(g,'build','fixture',f.root,'catalog.pdf',[]).artifact!
 writeFileSync(join(f.root,'catalog.pdf'),'second')
 const second=f.h.artifacts.evidence(g,'build','fixture',f.root,'catalog.pdf',[]).artifact!
 f.h.store.put('asset','private-upload',{kind:'chat-upload',id:'private-upload',name:'PRIVATE',state:'ready'})
 const before=f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n
 const catalog=artifactCatalog(f.h)
 expect(catalog.items.map(i=>i.reference.id).sort()).toEqual([first.id,second.id].sort())
 expect(JSON.stringify(catalog)).not.toContain('PRIVATE');expect(JSON.stringify(catalog)).not.toContain(f.root)
 expect(f.h.store.db.prepare('SELECT total_changes() AS n').get()!.n).toBe(before)
 f.h.config.port=0;const http=await serve(f.h),headers={connection:'close',authorization:'Bearer '+readFileSync(http.tokenPath,'utf8').trim()}
 try{
  expect((await fetch(http.url+'/artifact-catalog')).status).toBe(401)
  expect((await fetch(http.url+'/artifact-catalog?cursor=invalid',{headers})).status).toBe(400)
  expect((await fetch(http.url+'/artifact-catalog?extra=x',{headers})).status).toBe(400)
  const response=await fetch(http.url+'/artifact-catalog',{headers});expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store');expect(await response.json()).toEqual(catalog)
  expect((await fetch(http.url+'/artifact-catalog',{headers,method:'POST'})).status).toBe(405)
  f.h.store.put('router-goal',g.id,{...g,bindingRevision:g.bindingRevision-1});expect(artifactCatalog(f.h).items).toEqual([])
  f.h.store.put('router-goal',g.id,g)
  const binding=f.h.scopes.binding.bind(f.h.scopes);f.h.scopes.binding=(id:string)=>({...binding(id),privateActor:'private'})
  expect(artifactCatalog(f.h).items).toEqual([]);f.h.scopes.binding=binding
  f.h.memory.cleanup.apply(planHistory(f.h.store,f.config.stateDir,'team','catalog-erase',Date.now()));expect(artifactCatalog(f.h).items).toEqual([])
 }finally{http.server.closeAllConnections();await new Promise<void>(r=>http.server.close(()=>r()))}
})

it.each([[false,false],[false,true],[true,false],[true,true]])('repairs the CI owner with a heading-only check %s and reversed nodes %s',async(semantic,reversed)=>{
 const f=fixture((r,attempt)=>{
  const n=f.goal().nodes!.find(n=>n.ticketId===r.activity?.ticketId)!
  writeFileSync(join(r.cwd,n.id+'.md'),'## Report'+(n.id==='pr'&&attempt>1?' checked pinned CI':''))
  return ready(n.id+' report')
 },async(r,input)=>{
  for(const item of input.evidence)await r.onTool!('goal_evidence',{id:item.id},item.id)
  let evidence='';try{evidence=readFileSync(join(f.root,'pr.md'),'utf8')}catch{}
  return {checks:input.criteria.map((c:{id:string})=>({
   criterionId:c.id,verdict:['ci','__goal__'].includes(c.id)&&!evidence.includes('checked pinned CI')?'insufficient':'passed',
   explanation:'The PR requires pinned CI evidence. The branch inventory is independent.',
   evidenceIds:input.evidence.filter((e:{criterionIds:string[]})=>c.id==='__goal__'||e.criterionIds.includes(c.id)).map((e:{id:string})=>e.id)
  }))}
 })
 const nodes=[{id:'pr',title:'PR',instruction:'Verify the PR CI',workerId:'one',criterionIds:['ci']},{id:'branches',title:'Branches',instruction:'Inventory the branches',workerId:'two',criterionIds:['inventory']}]
 f.start({maxRepairs:1,maxReplans:0,nodes:reversed?nodes.reverse():nodes,
  criteria:[{id:'ci',description:'Use the matching CI result',files:['pr.md'],...(semantic?{}:{check:{kind:'text_contains',path:'pr.md',text:'## Report'}})},
   {id:'inventory',description:'Inventory report',check:{kind:'text_contains',path:'branches.md',text:'## Report'}}]})
 await until(f,()=>['held','completed'].includes(f.goal().state))
 const g=f.goal(),pr=g.nodes!.find(n=>n.id==='pr')!,branch=g.nodes!.find(n=>n.id==='branches')!
 expect([g.state,f.attempts.get(pr.ticketId!),f.attempts.get(branch.ticketId!)]).toEqual(['completed',2,1])
})

it('requires a read and cited provider result for the requested repository and commit',async()=>{
 const commit='a'.repeat(40),previous='b'.repeat(40),inspected:string[]=[]
 const f=fixture(async(r,attempt)=>{
  await r.onTool!('github_read',{action:'checks',repository:'example/repo',ref:attempt===1?previous:commit},'inspect-ci')
  return ready('Reviewed CI')
 },async(r,input)=>{
  for(const e of input.evidence){
   const result=await r.onTool!('goal_evidence',{id:e.id},e.id)
   if(e.kind==='provider'){
    const body=JSON.parse(JSON.parse(result.contentItems[0]!.text!).content)
    expect(JSON.parse(body.result.contentItems[0].text).results[0].data.runs[0].conclusion).toBe('failure')
    inspected.push(e.provider.commit)
   }
  }
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:'passed',explanation:'CI checked',evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 })
 f.h.config.work.network=true
 f.h.github.read=async(raw)=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify({repository:'example/repo',ref:(raw as {ref:string}).ref,results:[{target:'check_runs',ok:true,data:{total:1,runs:[{name:'tests',status:'completed',conclusion:'failure'}]}}]})}]})
 f.start({criteria:[{id:'ci',description:'Inspect CI at the fixed head',githubEvidence:{repository:'example/repo',commit}}],
  nodes:[{id:'pr',title:'PR',instruction:'Review CI',workerId:'one',criterionIds:['ci']}]})
 await until(f,()=>f.goal().state==='completed'||f.goal().state==='held')
 expect(f.goal().state).toBe('completed')
 expect(f.goal().nodes![0]!.repairs).toBe(1)
 expect(inspected).toContain(previous);expect(inspected).toContain(commit)
 const round=f.rounds().find(r=>!r.nodeId&&r.state==='passed')!
 const source=round.snapshot.evidence.find(e=>e.provider?.commit===commit)!.provider!
 f.h.store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(source.kind,source.id)
 expect(f.h.verification.current(round,f.goal())).toBe(false)
})

it.each([false,true])('routes an overall-only gap to every named independent owner (reversed %s)',async reversed=>{
 const f=fixture((r,attempt)=>{const id=f.goal().nodes!.find(n=>n.ticketId===r.activity!.ticketId)!.id;writeFileSync(join(r.cwd,id+'.md'),'report '+attempt);return ready()},async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  const missing=readFileSync(join(f.root,'pr.md'),'utf8')==='report 1'
  return {checks:input.criteria.map((c:any)=>({criterionId:c.id,verdict:missing?'insufficient':'passed',explanation:'The PR and CI claims need supporting results.',
   ...(missing?{repairCriterionIds:['pr','ci']}:{}),evidenceIds:input.evidence.map((e:any)=>e.id)}))}
 })
 const ids=['pr','ci','branches'];if(reversed)ids.reverse()
 f.start({criteria:ids.map(id=>({id,description:id,check:{kind:'file_exists',path:id+'.md'}})),
  nodes:ids.map((id,i)=>({id,title:id,instruction:'Record '+id,workerId:i%2?'two':'one',criterionIds:[id]})),maxRepairs:1,maxReplans:0})
 await until(f,()=>f.goal().state==='completed')
 expect(Object.fromEntries(f.goal().nodes!.map(n=>[n.id,n.repairs]))).toEqual({pr:1,ci:1,branches:0})
})

it('reuses an accepted dependent result when repair leaves its declared input unchanged',async()=>{
 let overall=0
 const f=fixture(r=>{
  const n=f.goal().nodes!.find(node=>node.ticketId===r.activity!.ticketId)!
  writeFileSync(join(r.cwd,n.id+'.txt'),'retained')
  return ready(n.id)
 },async(r,input)=>{
  for(const e of input.evidence)await r.onTool!('goal_evidence',{id:e.id},e.id)
  const first=++overall===1
  return {checks:[{criterionId:'__goal__',verdict:first?'insufficient':'passed',explanation:first?'Check the upstream delivery.':'Upstream evidence confirmed.',
   ...(first?{repairCriterionIds:['a']}:{}),evidenceIds:input.evidence.map((e:any)=>e.id)}]}
 })
 f.start({criteria:['a','b'].map(id=>({id,description:id,check:{kind:'file_exists',path:id+'.txt'}})),
  nodes:[{id:'a',title:'A',instruction:'Record A',workerId:'one',criterionIds:['a']},{id:'b',title:'B',instruction:'Record B',dependsOn:['a'],workerId:'two',criterionIds:['b']}]})
 await until(f,()=>f.goal().state==='completed')
 expect(f.goal().nodes!.map(n=>f.attempts.get(n.ticketId!))).toEqual([2,1])
})

it.each(['default','summary','full','no-reader','missing-tail'])('returns scoped test output with the requested presentation (%s)',async mode=>{
 const id='12345678-1234-1234-1234-123456789abc',command=mode==='summary'?'python3 check_results.py':'python3 -m unittest -v'
 const output='supplementary test output\n'.repeat(1600)+'\x1b[31mFAIL: test_sum (Suite)\x1b[0m\nRan 35 tests in 0.123s\n\nFAILED (failures=1, skipped=2)\n'
 const f=fixture(async r=>{
  writeFileSync(join(r.cwd,'result.json'),'{"total":42}')
  const ticketId=r.activity!.ticketId!,assignmentId=f.h.store.tickets.get(ticketId)!.assignments.at(-1)!.id
  const item={id,ticketId,assignmentId,cwd:r.cwd,sandbox:'read-only' as const,depth:0,kind:'shell' as const,command,state:'failed' as const,exitCode:1,notify:'collected' as const,createdAt:1,endedAt:2}
  f.h.store.put('work',id,item)
  writeFileSync(join(f.h.work.directory,id+'.output'),output)
  f.h.work.shell=async()=>f.h.work.view(item)
  if(mode==='missing-tail')f.h.work.outputTail=()=>{throw Object.assign(Error('Log archived'),{code:'ENOENT'})}
  if(mode==='no-reader'){
   const run=f.h.store.get<Run>('run',ticketId)!
   f.h.store.put('run',ticketId,{...run,agentOptions:{...run.agentOptions,tools:['superagent_shell']}})
  }
  const tool=await r.onTool!('superagent_shell',{command,requestId:'tests',...(['summary','full'].includes(mode)?{outputMode:mode}:{})},'tests')
  expect(tool.success).toBe(false)
  const preview=JSON.parse(tool.contentItems[0]!.text!)
  if(['no-reader','full','missing-tail'].includes(mode)){
   expect(preview).toMatchObject({output:output.slice(0,32000),nextOffset:32000})
   expect(preview).not.toHaveProperty('outputTail')
   return ready()
  }
  expect(preview).toMatchObject({id,exitCode:1,nextOffset:2048,outputCharacters:output.length,reportedTests:{total:35,failures:1,skipped:2}})
  expect(preview.reportedFailures).toEqual(['FAIL: test_sum (Suite)'])
  expect(preview.output).toBe(output.slice(0,2048))
  expect(preview.outputTail).toEqual({offset:output.length-2048,text:output.slice(-2048)})
  const page=await r.onTool!('superagent_job',{id,action:'read',offset:2048,limit:65},'read-raw-page')
  expect(JSON.parse(page.contentItems[0]!.text!)).toMatchObject({output:output.slice(2048,2113),nextOffset:2113})
  const index=await r.onTool!('superagent_read',{resource:'job-index'},'read-job-index')
  expect(JSON.parse(index.contentItems[0]!.text!).items).toContainEqual(expect.objectContaining({id,exitCode:1}))
  const read=await r.onTool!('superagent_job',{id,action:'read',limit:100000},'read-full-test-output')
  expect(JSON.parse(read.contentItems[0]!.text!)).toMatchObject({command,output,nextOffset:null})
  return ready()
 })
 f.start()
 await until(f,()=>['held','completed'].includes(f.goal().state))
 expect(f.goal().state,f.goal().reason).toBe('completed')
})
