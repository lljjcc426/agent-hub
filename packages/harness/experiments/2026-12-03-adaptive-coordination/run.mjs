import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { clearSlots, startMeter } from './meter.mjs'

const [endpoint, baselineArg, outputArg, mode, caseId, selectedArm, selectedRep] = process.argv.slice(2)
if (!endpoint || !baselineArg || !outputArg || (mode && !['--candidate-only','--repeat-trial'].includes(mode)))
  throw Error('Usage: node --import tsx run.mjs ROOT_URL BASE_CHECKOUT OUTPUT_DIR [--candidate-only | --repeat-trial CASE ARM REP]')
const here = dirname(fileURLToPath(import.meta.url))
const current = resolve(here, '../../../..'), baseline = resolve(baselineArg), output = resolve(outputArg)
const plan = JSON.parse(await readFile(join(here, 'plan.json'), 'utf8'))
if (mode === '--repeat-trial' && (!plan.cases.some(c=>c.id===caseId) || !plan.arms.includes(selectedArm) ||
    !Number.isInteger(Number(selectedRep)) || Number(selectedRep)<1 || Number(selectedRep)>plan.repetitions))
  throw Error('Choose a registered trial for the separate output directory')
const upstream = new URL(endpoint)
const git = (cwd, ...args) => execFileSync('git', args, {cwd,encoding:'utf8'}).trim()
const revision = dir => git(dir, 'rev-parse', 'HEAD')
if (revision(baseline) !== plan.base) throw Error('Baseline revision differs from the registered plan')
for (const dir of [baseline,current]) if (git(dir, 'status', '--porcelain', '--', 'src', 'packages/harness/src'))
  throw Error('Commit runtime changes before benchmarking')
const model = 'qwen3-8b', turnTimeoutMs = 240000
const settings = {kind:'openai-chat', model, maxSteps:10, maxToolCalls:20, maxOutputTokens:384,
  chatTokenField:'max_tokens', parameters:{temperature:plan.temperature,seed:plan.seed}, requestTimeoutMs:140000}
const scratch = await realpath(await mkdtemp(join(tmpdir(),'adaptive-study-')))
const stateRoot = process.env.ROPPO_STUDY_STATE_ROOT
  ? await realpath(await mkdtemp(join(process.env.ROPPO_STUDY_STATE_ROOT,'adaptive-state-'))) : scratch
const project = join(scratch,'project'), stateDir = join(stateRoot,'state')
const meter = await startMeter(upstream)
const parse = text => { try { return JSON.parse(text) } catch { return text } }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function trajectory(runtime, id) {
  const thread = id && runtime.store.get('backend-thread',id)
  return (thread?.messages ?? []).filter(m => m.role === 'assistant').map(m => ({
    text:m.content,
    calls:(m.tool_calls ?? []).map(c => {
      const result = thread.effects[c.id]?.result
      return { name:c.function.name, args:parse(c.function.arguments), ok:result?.success ?? null,
        receipt:parse(result?.contentItems[0]?.text ?? null) }
    })
  }))
}
async function trial(fixture, arm, repetition) {
  const checkout = arm === 'adaptive' ? current : baseline
  const { Runtime } = await import(pathToFileURL(join(checkout,'src/runtime.ts')).href)
  const { configSchema } = await import(pathToFileURL(join(checkout,'src/config.ts')).href)
  await mkdir(project)
  for (const [path, text] of Object.entries(fixture.files)) await writeFile(join(project,path),text)
  const slots = await clearSlots(upstream)
  meter.entries.length = 0
  const config = configSchema.parse({stateDir, port:0, turnTimeoutMs, work:{sandboxDriver:'disabled',network:false},
    backends:{localqwen:{...settings,baseUrl:meter.baseUrl}},
    execution:{backend:'localqwen',router:{mode:'client'},workers:[],...(arm === 'adaptive' && {direct:{assistantScheduling:'adaptive'}})},
    sources:[{id:'local',kind:'local',cwd:project,allowedActors:['operator'],sandbox:'read-only',workspace:{mode:'source'}}]})
  const runtime = new Runtime(config)
  const chat = runtime.chat.create('owner',undefined,'direct')
  const text = arm === 'fixed' ? plan.fixedInstruction+'\n'+fixture.task : fixture.task
  const start = performance.now()
  let state, error, runId
  try {
    runId = runtime.chat.send(chat.id,'owner',{text,allowSubagents:arm !== 'single',clientMessageId:randomUUID()}).runId
    for (;;) {
      await runtime.tick()
      const row = runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
      if (row && !['pending','running'].includes(row.state)) { state=row.state; error=row.error; break }
      if (performance.now()-start > turnTimeoutMs+5000) throw Error('Timed out awaiting Direct job')
      await delay(60)
    }
  } catch (cause) { error = String(cause.message ?? cause) }
  const elapsedMs = Math.round(performance.now()-start)
  try {
    const jobs = runtime.work.list('direct:'+runId).filter(j => j.kind==='agent')
    const root = runtime.store.get('chat-conversation',chat.id)
    const messages = runtime.chat.view(chat.id,'owner').messages.filter(m => m.role === 'assistant')
    const answer = messages.at(-1)?.text ?? ''
    const fields = answer.trim().split('|').map(s => s.trim().toUpperCase())
    const exact = state === 'done' && !error && fields.length === fixture.answer.length && fields.every((s,i) => s===fixture.answer[i].toUpperCase())
    return {case:fixture.id,group:fixture.group,arm,repetition,revision:revision(checkout),model,settings,turnTimeoutMs,
      slots,node:process.version,elapsedMs,state,error,answer,exact,coordinator:trajectory(runtime,root?.directSession?.threadId),
      assistants:jobs.map(j => ({id:j.id,state:j.state,files:JSON.parse(j.prompt).materials.map(f => f.path),result:j.result,
        error:j.error,steps:trajectory(runtime,j.threadId)})),
      ledger:runtime.store.list('model-usage').map(r => ({role:r.role,agent:r.agentId,attempts:r.attempts,state:r.state,steps:Object.values(r.steps)})),
      requests:structuredClone(meter.entries)}
  } finally {
    await runtime.close()
    await rm(project,{recursive:true,force:true})
    await rm(stateDir,{recursive:true,force:true})
  }
}
try {
  await mkdir(output,{recursive:true})
  for (let rep=1; rep<=plan.repetitions; rep++) {
    for (const [i,fixture] of plan.cases.entries()) {
      const offset = (i + (rep-1)*2) % plan.arms.length
      for (const arm of [...plan.arms.slice(offset), ...plan.arms.slice(0,offset)]) {
        if (mode === '--candidate-only' && arm !== 'adaptive') continue
        if (mode === '--repeat-trial' && (fixture.id !== caseId || arm !== selectedArm || rep !== Number(selectedRep))) continue
        const file=join(output,fixture.id+'-'+arm+'-'+rep+'.json')
        if (await access(file).then(()=>true,()=>false)) {
          const prior=JSON.parse(await readFile(file,'utf8'))
          if (prior.revision!==revision(arm==='adaptive'?current:baseline) || prior.case!==fixture.id || prior.arm!==arm || prior.repetition!==rep)
            throw Error('Unexpected existing result '+file)
          continue
        }
        const result=await trial(fixture,arm,rep)
        await writeFile(file,JSON.stringify(result,null,2).replaceAll(scratch,'<fixture>').replaceAll(stateRoot,'<fixture-state>')+'\n',{flag:'wx'})
        console.log(JSON.stringify({case:fixture.id,arm,rep,exact:result.exact,requests:result.requests.length,
          children:result.assistants.length,ms:result.elapsedMs,error:result.error}))
      }
    }
  }
} finally {
  await meter.close()
  await rm(scratch,{recursive:true,force:true})
  if (stateRoot !== scratch) await rm(stateRoot,{recursive:true,force:true})
}
