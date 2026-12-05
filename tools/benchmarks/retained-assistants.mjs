// Run with: node --import tsx tools/benchmarks/retained-assistants.mjs REPO OUTPUT SCENARIO
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const [checkout, output, scenario='followup'] = process.argv.slice(2)
if (!checkout || !output) throw Error('Supply a checkout, an output directory and a scenario.')
const repo=realpathSync(checkout), out=resolve(output)
mkdirSync(out,{recursive:true})
const root=realpathSync(mkdtempSync(join(out,'host-'))), cwd=join(root,'project')
mkdirSync(cwd)
const load=path=>import(pathToFileURL(join(repo,path)).href)
const {Runtime}=await load('src/runtime.ts')
const {configSchema}=await load('src/config.ts')
const model='gpt-6-luna'
const fixture=Array.from({length:80},(_,i)=>i===20?'primary: ASH-7241':i===65?'secondary: PINE-5814':'record '+i+' sample observation is nominal')
writeFileSync(join(cwd,'observation.txt'),fixture.join('\n'))
const config=configSchema.parse({
  stateDir:join(root,'state'),port:0,codex:process.env.ROPPO_BENCH_CODEX || 'codex',model,
  directTurnTimeoutMs:120000,
  execution:{backend:'codex',direct:{effort:'low'},router:{mode:'assessment'},workers:[]},
  ...(scenario==='role' && {prompts:{skills:{sampleverification:'Append the exact suffix R47 to the answer, separated by a space.'}}}),
  work:{sandboxDriver:'disabled',network:true},
  sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}],
})
let host=new Runtime(config)
const chat=host.chat.create('owner',{cwd,sourceId:'local'},'direct')
host.chat.chooseDirectModel(chat.id,'owner',{backendId:'codex',model,effort:'low'})
const results=[]
async function step(text,options={}) {
  const start=Date.now()
  const {runId}=host.chat.send(chat.id,'owner',{text,clientMessageId:randomUUID(),...options})
  let job
  while (Date.now()-start<170000) {
    await host.tick()
    job=host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
    if(job && !['pending','running'].includes(job.state)) break
    await delay(100)
  }
  const rows=kind=>host.store.list(kind).filter(row=>row.triggerId===runId)
  const answer=host.store.list('chat-message').filter(row=>row.runId===runId && row.role!=='user').map(row=>row.text).join('\n')
  const work=host.work.list('direct:'+runId).filter(row=>row.kind==='agent').map(row=>({
    id:row.id,threadId:row.threadId,assistantId:row.assistantId,parent:row.agentId,depth:row.depth,
    state:row.state,report:row.result?.report,error:row.error,task:JSON.parse(row.prompt).task,
  }))
  const usage=rows('model-usage').map(row=>({role:row.role,model:row.model,state:row.state,
    steps:Object.values(row.steps).map(({inputTokens,outputTokens,cachedInputTokens})=>({inputTokens,outputTokens,cachedInputTokens})),
  }))
  const tools=rows('execution-call').filter(call=>call.kind==='tool').map(({name,agentId,state})=>({name,agentId,state}))
  const result={text,run:runId,elapsedMs:Date.now()-start,job,answer,work,usage,tools}
  results.push(result)
  writeFileSync(join(out,'result.json'),JSON.stringify(results,null,2))
  console.log(JSON.stringify({elapsedMs:result.elapsedMs,answer,assistants:work.length}))
  assert.equal(job?.state,'done',job?.error)
  assert.ok(usage.length && usage.every(row=>row.model===model && row.steps.length),'Missing native Luna usage')
  assert.ok(work.every(row=>row.state==='completed'),'Unsuccessful child')
  return result
}
const first='Call the Roppo tool direct_delegate exactly once with {"tasks":[{"files":["observation.txt"],"task":"Call direct_read on observation.txt with startLine 1 and lineCount 80. Remember both codes, return only the primary code."}]}. Use the Roppo tool by that exact name. Relay just its answer.'
const second='Use the Roppo tools to ask that assistant for its SECONDARY code. If assistant_message is offered, send the original assistant this text: "Recall the secondary code from the record you read. Return only the code." Otherwise call direct_delegate once with files ["observation.txt"] and task "Use direct_read with startLine 1 and lineCount 80. Return only the secondary code." Relay only its answer.'
try {
  if (['followup','selected','resume-read'].includes(scenario)) {
    const a=await step(first)
    assert.equal(a.answer.trim(),'ASH-7241')
    assert.equal(a.work.length,1)
    if (scenario==='resume-read') { await host.close(); host=new Runtime(config) }
    const userSelected=scenario!=='followup'
    const question=scenario==='resume-read'?'Call the tool direct_read again on observation.txt, startLine 66 and lineCount 1. Return only the secondary code.':'Recall the secondary code from the record you read. Return only the code.'
    const b=await step(userSelected?question:second,userSelected?{resumeAssistantId:a.work[0].id}:{})
    assert.equal(b.answer.trim(),'PINE-5814')
    assert.equal(b.work.length,1)
    const supportsResume=typeof host.direct.retainedAssistantId==='function'
    if (userSelected || supportsResume) {
      assert.equal(b.work[0].assistantId,a.work[0].id)
      assert.equal(b.work[0].threadId,a.work[0].threadId)
    } else assert.notEqual(b.work[0].threadId,a.work[0].threadId)
    if (userSelected) assert.ok(b.usage.every(row=>row.role==='subagent'))
    if (scenario==='resume-read') assert.ok(b.tools.some(tool=>tool.name==='direct_read' && tool.agentId))
  } else if (scenario==='tree') {
    const result=await step('Explicitly requested read-only research. Use the Roppo tool direct_delegate with tasks=[{files:["observation.txt"],task:You are level 1. Call direct_delegate with one task, files ["observation.txt"], instruct level 2 to call direct_delegate with one final level 3 researcher who calls direct_read on observation.txt and returns its primary code. Pass only the code back.}]. Use exactly the named Roppo tool. On this planning turn merely collect the evidence, do not change files.',{startPlan:true})
    assert.match(result.answer,/ASH-7241/)
    assert.deepEqual(result.work.map(row=>row.parent),[undefined,result.work[0].id,result.work[1].id])
    assert.ok(result.tools.some(tool=>tool.name==='direct_read' && tool.agentId===result.work[2].id))
  } else if (scenario==='fork') {
    await step('Remember the project codename FIR-3748. Reply only OK.')
    const result=await step('Explicitly fork your conversation by passing fork=true to direct_delegate. The child must recover the project codename from conversation history. Do not repeat the codename in the task. Return the value the child recovered.')
    assert.equal(result.work.length,1)
    assert.doesNotMatch(result.work[0].task,/FIR-3748/)
    assert.match(result.work[0].report,/FIR-3748/)
  } else if (scenario==='role') {
    const {WorkerTemplates,sealWorkerTemplate}=await load('src/worker-templates.ts')
    const templates=new WorkerTemplates(()=>host)
    const manifest=sealWorkerTemplate({apiVersion:1,type:'worker-template',id:'reader',version:'1.0.0',
      label:'Reader',description:'Read one fact',instructions:'Read the assigned row with direct_read and apply your assigned Skill.',
      requirements:{capabilities:[],tools:[]},examples:[],acceptance:['Read the fact'],source:{name:'Benchmark',url:'https://example.org/reader',license:'MIT'},
      model,effort:'medium',tools:['direct_read'],skills:['sampleverification']})
    const preview=templates.preview({manifest})
    templates.install({manifest,digest:manifest.digest,revision:preview.revision,requestId:randomUUID()})
    const result=await step('Use the Roppo tool direct_delegate exactly once with template "reader@1.0.0", files ["observation.txt"], and task "Read line 21, apply your skill, and return the resulting code and suffix." Relay only the result.')
    assert.equal(result.work.length,1)
    assert.match(result.work[0].report,/ASH-7241\s+R47/)
    assert.ok(result.tools.some(tool=>tool.agentId && tool.name==='direct_read'))
  } else throw Error('Unknown scenario: '+scenario)
} finally { await host.close() }
