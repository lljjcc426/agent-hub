// Fixed parent for isolating delivery timing. Both assistants use the real backend.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { clearSlots, startMeter } from './meter.mjs'

const [endpoint,baseline,output] = process.argv.slice(2)
if (!output) throw Error('Usage: node --import tsx wake-probe.mjs ROOT_URL BASE_CHECKOUT OUTPUT_DIR')
const primary = resolve(dirname(fileURLToPath(import.meta.url)),'../../../..')
const fixtures = {'pickup.txt':'Pickup status: BLOCKED. The signed pickup record is missing.',
  'serial.txt':'Signed serial register. Active item code ZX-204.'}
const tasks = [
  {task:'Inspect pickup.txt. For a BLOCKED status, return only a JSON object with report, attention set to blocked, and evidence with path and an exact quote from the file.',files:['pickup.txt']},
  {task:'Read serial.txt and return the active item code.',files:['serial.txt']},
]
const upstream = new URL(endpoint), meter = await startMeter(upstream)
const delay = ms => new Promise(resolve => setTimeout(resolve,ms))
const scratch = await realpath(await mkdtemp(join(tmpdir(),'wake-proof-')))
const storeRoot = process.env.ROPPO_STUDY_STATE_ROOT
  ? await realpath(await mkdtemp(join(process.env.ROPPO_STUDY_STATE_ROOT,'wake-state-'))) : scratch
try {
  await mkdir(output,{recursive:true})
  for (const [arm,checkout] of [['legacy',resolve(baseline)],['adaptive',primary]]) {
    const {Runtime} = await import(pathToFileURL(join(checkout,'src/runtime.ts')).href)
    const {configSchema} = await import(pathToFileURL(join(checkout,'src/config.ts')).href)
    const project = join(scratch,'project'), stateDir=join(storeRoot,'state')
    await mkdir(project)
    for (const [path,text] of Object.entries(fixtures)) await writeFile(join(project,path),text)
    await clearSlots(upstream)
    meter.entries.length=0
    const config=configSchema.parse({stateDir,port:0,turnTimeoutMs:240000,work:{sandboxDriver:'disabled',network:false},
      backends:{qwen:{kind:'openai-chat',baseUrl:meter.baseUrl,model:'qwen3-8b',maxSteps:8,maxToolCalls:16,maxOutputTokens:384,
        chatTokenField:'max_tokens',parameters:{temperature:0,seed:42},requestTimeoutMs:140000}},
      execution:{backend:'qwen',workers:[],...(arm==='adaptive' && {direct:{assistantScheduling:'adaptive'}})},
      sources:[{id:'local',kind:'local',cwd:project,allowedActors:['operator'],sandbox:'read-only',workspace:{mode:'source'}}]})
    const runtime=new Runtime(config), chat=runtime.chat.create('owner',undefined,'direct')
    const native=runtime.model.run.bind(runtime.model)
    const events=[], turns=[], start=performance.now()
    const record=(type, detail) => events.push({type,ms:Math.round(performance.now()-start),...detail})
    let unblock, calls=0
    const fastSettled = new Promise(resolve=>{unblock=resolve})
    runtime.model.run=async request => {
      if (request.role==='subagent') {
        const input=JSON.parse(request.input)
        const slow=input.files[0].path==='serial.txt'
        if (slow) { await fastSettled; await delay(1500); record('slow-provider-start') }
        try {
          const result=await native(request)
          record(slow?'slow-provider-answer':'fast-provider-answer',{answer:result.text})
          return result
        } finally { if (!slow) unblock() }
      }
      const threadId=request.threadId??randomUUID(), turnId=randomUUID()
      request.onThread?.(threadId)
      request.onTurn?.(turnId)
      if (++calls===1) {
        const receipt=await request.onTool('direct_delegate',{tasks},randomUUID())
        if (!receipt.success) throw Error(receipt.contentItems[0].text)
        const rows=JSON.parse(receipt.contentItems[0].text)
        record('first-parent-delivery',{states:rows.map(r=>r.state)})
        turns.push(rows)
      } else {
        turns.push(JSON.parse(request.input).completed)
        record('remaining-parent-delivery')
      }
      return {threadId,turnId,text:'Acknowledged reports'}
    }
    try {
      const id=runtime.chat.send(chat.id,'owner',{text:'Independently verify the pickup status and serial.',allowSubagents:true,clientMessageId:randomUUID()}).runId
      let state
      do {
        await runtime.tick()
        state=runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+id)
        if (performance.now()-start>245000) throw Error('Probe timed out')
        if (!state || ['running','pending'].includes(state.state)) await delay(60)
      } while (!state || ['running','pending'].includes(state.state))
      const jobs=runtime.work.list('direct:'+id).filter(j=>j.kind==='agent').map(j=>({state:j.state,result:j.result,error:j.error}))
      const result={arm,revision:execFileSync('git',['rev-parse','HEAD'],{cwd:checkout,encoding:'utf8'}).trim(),
        model:'qwen3-8b',parent:'scripted',slowStartDelayAfterFastAnswerMs:1500,fixtures,tasks,events,turns,jobs,
        state,requests:meter.entries,earlierThanSlowAnswer:events.find(e=>e.type==='first-parent-delivery')?.ms<events.find(e=>e.type==='slow-provider-answer')?.ms}
      await writeFile(join(output,arm+'.json'),JSON.stringify(result,null,2).replaceAll(scratch,'<fixture>').replaceAll(storeRoot,'<fixture-state>')+'\n',{flag:'wx'})
      console.log(arm,state,result.earlierThanSlowAnswer,events.map(e=>[e.type,e.ms]))
    } finally { unblock(); await runtime.close(); await rm(project,{recursive:true,force:true}); await rm(stateDir,{recursive:true,force:true}) }
  }
} finally {
  await meter.close()
  await rm(scratch,{recursive:true,force:true})
  if (storeRoot!==scratch) await rm(storeRoot,{recursive:true,force:true})
}
