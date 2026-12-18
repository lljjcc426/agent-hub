import {connectFixtureGithub,seedGithubGrant} from './fixtures/github-oauth.ts'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { bindCommunication } from './fixtures/communication-login.ts'
import { SlackLiveSearch } from '../src/connected-apps/slack-live-search.ts'
import { Store } from '../src/store.ts'
import { backupState, restoreState } from '../src/backup.ts'
import { webhookProtocol } from '../src/webhook-schema.ts'
import { join } from 'node:path'
import * as workerPrograms from '../src/code-mode.ts'
import * as workerCatalog from '../src/progressive-tools.ts'
import { afterEach, expect, it, vi } from 'vitest'
import { Runtime } from '../src/runtime.ts'
import { StageLedger } from '../src/direct-team-stages.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { ApiNetworkFailure } from '../src/backends/api-failure.ts'
import { permissionCard } from '../src/chat-permissions.ts'
import { planChatHistory } from '../src/history-cleanup.ts'
import { historyReferences } from '../src/history-backup.ts'
import { fileDigest, listPage, listInput, searchFiles, searchInput } from '../src/direct-files.ts'
import { readWorkbenchFile } from '../src/chat-workbench-files.ts'
import { parseArgs } from '../src/terminal/main.ts'
import { AssistantPatches } from '../src/direct-proposals.ts'
import { assistantReport, needsParent } from '../src/direct-coordination.ts'
import { changeChatPersonalization } from '../src/chat-personalization.ts'
import { roppoAppearances, roppoAppearanceForId } from '../src/roppo-palette.ts'
import { roppoReadOnly, roppoTurnTool } from '../src/chat-roppos.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})
function fixture(
  perform?: (request: ModelRequest) => Promise<string>,
  extra: Record<string, unknown> | ((cwd: string) => Record<string, unknown>) = {},
  selectedProject=false
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-direct-test-'))),
    cwd = join(root, 'project')
  mkdirSync(cwd)
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const config = configSchema.parse({
    stateDir: join(root, 'state'),
    port: 0,
    execution: { router: { mode: 'assessment' }, workers: [] },
    work: { sandboxDriver: 'disabled', network: true },
    sources: [
      {
        id: 'local',
        kind: 'local',
        cwd,
        allowedActors: ['operator'],
        sandbox: 'workspace-write',
        workspace: { mode: 'source' }
      }
    ],
    ...(typeof extra === 'function' ? extra(cwd) : extra)
  })
  const calls: ModelRequest[] = []
  const model = perform
    ? {
        async run(r: ModelRequest) {
          calls.push(r)
          const threadId = r.threadId ?? randomUUID()
          r.onThread?.(threadId)
          return { threadId, turnId: randomUUID(), text: await perform(r) }
        }
      }
    : undefined
  const h = new Runtime(config, { model })
  let closed = false
  const close = async () => { if (!closed) { closed = true; await h.close() } }
  cleanup.push(close)
  const c = h.chat.create('owner', selectedProject?{cwd,sourceId:'local'}:undefined, 'direct')
  const send = (text: string, allowSubagents?: true, clientMessageId = randomUUID()) =>
    h.chat.send(c.id, 'owner', { text, allowSubagents, clientMessageId }).runId
  const state = (id: string) =>
    h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + id)
  async function wait(condition: () => boolean, timeoutMs = 8000) {
    const deadline = performance.now() + timeoutMs
    do {
      await h.tick()
      if (condition()) return
      await new Promise((r) => setTimeout(r, 8))
    } while (performance.now() < deadline)
    throw Error(
      `Timed out waiting for direct turn after ${timeoutMs}ms (${calls.length} model calls): ` +
        JSON.stringify(h.store.db.prepare('SELECT kind,state,error FROM jobs').all())
    )
  }
  const settle = async (id: string, timeoutMs?: number) => {
    await wait(() => !['running', 'pending', 'background'].includes(String(state(id)?.state)), timeoutMs)
    expect(state(id),String(state(id)?.error??'')).toMatchObject({ state: 'done' })
  }
  return { h, c, source:cwd, get cwd(){const path=h.direct.workspaces.manager.path(c.id);return existsSync(path)?path:cwd}, calls, send, settle, wait, state, close }
}
function projectFixture(perform?: Parameters<typeof fixture>[0], extra?: Parameters<typeof fixture>[1]) {
  return fixture(perform,extra,true)
}
it('uses the current operator rules and owner reply preferences in ordinary chat', async () => {
  const f = fixture(async () => 'ready')
  changeChatPersonalization(f.h.store, 'owner', {action:'save',revision:0,preferences:{
    name:'小林',purpose:'general',appearance:'clay',style:'detailed',
  }})
  f.h.updateSettings(0,{prompts:{...f.h.config.prompts,shared:'Prefer examples that can be tested.'}})
  await f.settle(f.send('Hello'))
  expect(JSON.parse(f.calls.at(-1)!.input).replyPreferences).toMatchObject({
    preferredName:'小林',replyStyle:expect.stringContaining('reasoning clearly'),
  })
  expect(f.calls.at(-1)!.instructions).toContain('Prefer examples that can be tested.')
  const other=f.h.chat.create('other',undefined,'direct')
  const run=f.h.chat.send(other.id,'other',{text:'Hello',clientMessageId:randomUUID()}).runId
  await f.settle(run)
  expect(JSON.parse(f.calls.at(-1)!.input)).not.toHaveProperty('replyPreferences')
})
it('opens current workspace file references and resolves the selected project path against its chat copy',async()=>{
  const f=projectFixture(async()=> 'ready')
  writeFileSync(join(f.source,'review.ts'),'original\n')
  await f.settle(f.send('prepare this workspace'))
  writeFileSync(join(f.cwd,'review.ts'),'chat copy\n')
  const read=async(path:string)=>readWorkbenchFile(await f.h.chat.workbenchFile(f.c.id,'owner',path))
  expect(await read(join(f.cwd,'review.ts'))).toMatchObject({text:'chat copy\n'})
  expect(await read(join(f.source,'review.ts'))).toMatchObject({text:'chat copy\n'})
  await expect(read(join(f.source,'..','state','state.sqlite'))).rejects.toThrow('This workspace file is unavailable')
})
it('stops by client message ID before or after acceptance and preserves an already finished reply',async()=>{
  const f=fixture(async()=>'answer')
  const first={text:'do not dispatch',clientMessageId:randomUUID()}
  await expect(f.h.chat.cancelMessage(f.c.id,'another owner',first.clientMessageId)).rejects.toThrow()
  await f.h.chat.cancelMessage(f.c.id,'owner',first.clientMessageId)
  expect(()=>f.h.chat.send(f.c.id,'owner',first)).toThrow('stopped before')
  const second={text:'stop after acceptance',clientMessageId:randomUUID()}
  const accepted=f.h.chat.send(f.c.id,'owner',second)
  await f.h.chat.cancelMessage(f.c.id,'owner',second.clientMessageId)
  await f.h.chat.cancel(f.c.id,'owner',accepted.runId)
  expect(f.state(accepted.runId)?.state).toBe('cancelled')
  const done=f.send('finish')
  await f.settle(done)
  expect(await f.h.chat.cancel(f.c.id,'owner',done)).toEqual({cancelled:false})
  expect(f.state(done)?.state).toBe('done')
})
async function use(r: ModelRequest, name: string, args: unknown) {
  const result = await r.onTool!(name, args, randomUUID())
  if (!result.success) throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}


it('distinguishes shared Word copies in otherwise identical delegations and replays retries', async () => {
  const {createSharedWord}=await import('../src/connected-apps/shared-word.ts')
  const seen:string[]=[]
  const f=fixture(async r=>{
    if(r.role==='subagent'){seen.push(JSON.parse(r.input).sharedWord);return 'ok'}
    const assign=async(sharedWord:string)=>(await use(r,'direct_delegate',{tasks:[{task:'Proofread this document',sharedWord}]}))[0].id
    const id=await assign(one)
    expect(await assign(one)).toBe(id)
    expect(await assign(two)).not.toBe(id)
    return 'ok'
  },{officeCliPath:process.execPath})
  const one=await createSharedWord(f.h,f.c.id,'one.docx',Buffer.from('one'),()=>{})
  const two=await createSharedWord(f.h,f.c.id,'two.docx',Buffer.from('two'),()=>{})
  await f.settle(f.send('proofread both',true))
  expect(seen.sort()).toEqual([one,two].sort())
})

it('replays a legacy dependent shared Word batch and invalidates its downstream work on a different copy',async()=>{
  const {createSharedWord}=await import('../src/connected-apps/shared-word.ts')
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'ok'
    const assign=async(sharedWord?:string)=>use(r,'direct_delegate',{tasks:[
      {key:'prepare',task:'prepare',files:[]},
      {key:'read',task:'proofread',after:['prepare'],files:[],sharedWord},
      {key:'review',task:'review',after:['read'],files:[]},
    ]})
    // Old batches keyed the same way as file-only work, with the copy
    // present in the captured prompt but absent from all three request ids.
    const original=await assign()
    const id=original[1].id
    const work=f.h.store.get<{prompt:string}>('work',id)!
    const prompt=work.prompt.replace('"materials":','"sharedWord":'+JSON.stringify(one)+',"materials":')
    f.h.store.put('work',id,{...work,prompt})
    const replay=await assign(one)
    expect(replay.map((job:{id:string})=>job.id)).toEqual(original.map((job:{id:string})=>job.id))
    const changed=await assign(two)
    expect(changed[0].id).toBe(original[0].id)
    expect(changed[1].id).not.toBe(original[1].id)
    expect(changed[2].id).not.toBe(original[2].id)
    return 'ok'
  },{officeCliPath:process.execPath})
  const one=await createSharedWord(f.h,f.c.id,'one.docx',Buffer.from('one'),()=>{})
  const two=await createSharedWord(f.h,f.c.id,'two.docx',Buffer.from('two'),()=>{})
  await f.settle(f.send('review the new copy',true))
})

it('hands an interrupted report and remaining budget to a replacement with matching grants only', async () => {
  let origin='', resource=''
  const f=fixture(async r=>{
    const {task,priorReports,workBudget}=JSON.parse(r.input)
    if(task==='first reader'){
      expect(workBudget).toEqual({limit:12,remaining:12})
      const checkpoint=await use(r,'report_checkpoint',{report:'Finding from a primary source',sources:['paper section 4'],unresolved:'Check the comparator'})
      resource=checkpoint.resource
      throw new ApiNetworkFailure('connection_timeout')
    }
    if(task==='replacement'){
      expect(priorReports[0]).toMatchObject({resource,partial:true})
      expect(workBudget.limit).toBe(12)
      expect(workBudget.remaining).toBeLessThan(12)
      const page=await use(r,'resource_read',{resource})
      expect(page.text).toContain('paper section 4')
      return 'Comparator checked, using the prior evidence.'
    }
    if(task==='other issue'){
      expect(priorReports).toBeUndefined()
      await expect(use(r,'resource_read',{resource})).rejects.toThrow(/grant|outside/i)
      return 'Independent'
    }
    const [first]=await use(r,'direct_delegate',{tasks:[{task:'first reader',files:[],workKey:'comparison',stepBudget:12}]})
    origin=first.id
    expect(first.state).toBe('failed')
    expect(first.result).toMatchObject({partialRecovery:true})
    expect(first.result.report).toContain('paper section 4')
    const [second]=await use(r,'direct_delegate',{tasks:[{task:'replacement',files:[],continueFrom:origin}]})
    expect(second.state).toBe('completed')
    const [other]=await use(r,'direct_delegate',{tasks:[{task:'other issue',files:[]}]})
    expect(other.state).toBe('completed')
    return 'Comparative report delivered'
  })
  await f.settle(f.send('Verify source handoff',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Comparative report delivered')
})

it('opens complete checkpoint pages after a short handoff acknowledgement',async()=>{
  const full='Original evidence and source paragraphs. '.repeat(67)+'Exact end.'
  let resource=''
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(input.task==='write evidence'){
      const saved=await use(r,'report_checkpoint',{report:full,sources:['section 4']})
      resource=saved.resource
      expect((await use(r,'resource_read',{resource,limit:100})).text).toBe(full.slice(0,100))
      return 'Report ready at '+resource
    }
    if(input.task==='review evidence'){
      expect(input.priorReports[0].summary).toContain('Original evidence')
      let offset:number|null=0,text=''
      while(offset!==null){
        const page=await use(r,'resource_read',{resource,offset,limit:630})
        text+=page.text;offset=page.nextOffset
      }
      expect(text).toContain(full);expect(text).toContain('section 4')
      return 'Checked exact end'
    }
    const [first]=await use(r,'direct_delegate',{tasks:[{task:'write evidence',files:[],stepBudget:40}]})
    expect(first.result.partial).toBe(true)
    expect(first.result.reportCharacters).toBeGreaterThan(full.length)
    const page=await use(r,'job_control',{action:'read',id:first.id,limit:512,offset:0})
    expect(page.result).toMatchObject({format:'json',nextOffset:512})
    const [second]=await use(r,'direct_delegate',{tasks:[{task:'review evidence',files:[],continueFrom:first.id}]})
    expect(second.state).toBe('completed')
    return 'Complete handoff'
  })
  await f.settle(f.send('Check full checkpoint access',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Complete handoff')
})

it('holds a follow-up allowance and reuses a Todo even when its replacement chooses a narrower work key',async()=>{
  let firstId=''
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(input.task==='first pass'){
      expect(input.workBudget).toEqual({limit:7,remaining:7,availableNow:4,reservedForHandoff:3})
      await use(r,'report_checkpoint',{report:'Original source at paragraph 7',unresolved:'Does it cover B?'})
      await use(r,'assistant_progress',{title:'Final comparison'})
      expect((await r.onTool!('assistant_progress',{title:'More searching'},randomUUID())).success).toBe(false)
      return 'Original source at paragraph 7. B is unresolved.'
    }
    if(input.task==='second pass'){
      expect(input.workBudget).toEqual({limit:7,remaining:3})
      expect(input.priorReports[0].resource).toBe('job/'+firstId+'/report')
      expect((await use(r,'resource_read',{resource:input.priorReports[0].resource})).text).toContain('paragraph 7')
      expect((await r.onTool!('assistant_progress',{title:'Try more work'},randomUUID())).success).toBe(false)
      return 'B checked against paragraph 7'
    }
    await use(r,'todo_write',{items:[{id:'comparison',title:'Compare evidence'}]})
    const [first]=await use(r,'direct_delegate',{tasks:[{task:'first pass',files:[],todoId:'comparison',workKey:'research',stepBudget:7,reserveForHandoff:3}]})
    firstId=first.id
    expect(first.handoff).toEqual({resource:'job/'+first.id+'/report',remainingSteps:3})
    const correction=await r.onTool!('assistant_message',{id:first.id,message:'Try to spend the reserved steps on an initial correction'},randomUUID())
    expect(correction.success).toBe(false)
    expect(correction.contentItems[0]?.text).toContain('No steps are available')
    const [second]=await use(r,'direct_delegate',{tasks:[{task:'second pass',files:[],todoId:'comparison',workKey:'research-narrower',stepBudget:32}]})
    expect(second.result.report).toContain('B checked')
    expect(second.handoff.remainingSteps).toBe(0)
    const exhausted=await r.onTool!('direct_delegate',{tasks:[{task:'third pass',files:[],continueFrom:second.id}]},randomUUID())
    expect(exhausted.success).toBe(false)
    expect(exhausted.contentItems[0]?.text).toContain('job/'+second.id+'/report')
    return 'Finished from existing evidence'
  })
  const run=f.send('Research and independent follow-up',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(2)
})

it('delivers a saved peer index once at the next existing tool call and keeps unrelated work private', async()=>{
  const firstReady=gateForSibling(),saved=gateForSibling()
  const f=fixture(async r=>{
    const {task}=JSON.parse(r.input)
    if(task==='peer writer'){
      await firstReady.promise
      await use(r,'report_checkpoint',{report:'Prior comparison',sources:['section 4']})
      saved.resolve()
      return 'Prior comparison, section 4'
    }
    if(task==='peer reader'){
      firstReady.resolve()
      await saved.promise
      const pages=await r.onTool!('resource_read',{resource:'work/reports'},randomUUID())
      expect(pages.success).toBe(true)
      const entry=JSON.parse(pages.contentItems[0]!.text!).reports[0]
      expect(entry.summary).toContain('Prior comparison')
      expect(pages.contentItems.some(v=>v.text?.includes('Updated teammate report index'))).toBe(true)
      const full=await use(r,'resource_read',{resource:entry.resource})
      expect(full.text).toContain('section 4')
      return 'Independent check'
    }
    const jobs=await use(r,'direct_delegate',{tasks:[{task:'peer writer',files:[],workKey:'shared-issue'},{task:'peer reader',files:[],workKey:'shared-issue'}]})
    expect(jobs.map((j:any)=>j.state)).toEqual(['completed','completed'])
    return 'Both reports delivered'
  })
  await f.settle(f.send('Verify shared report notifications',true))
})

it.each([true, false])('keeps parallel Todos advisory when delegation is available=%s', async available => {
  const f = fixture(async request => {
    expect(request.role).not.toBe('subagent')
    expect(request.tools?.some(t => t.name === 'direct_delegate')).toBe(available)
    const plan = {items: [
      {id:'prepare', title:'Prepare'},
      {id:'a', title:'Check A', after:['prepare']},
      {id:'b', title:'Check B', after:['prepare']},
      {id:'merge', title:'Merge checks', after:['a','b']},
    ]}
    const first = await request.onTool!('todo_write', plan, 'create-plan')
    expect(first.success).toBe(true)
    const initial = JSON.parse(first.contentItems[0]!.text!)
    expect(initial.ready).toEqual(['prepare'])
    expect(initial.hint).toBeUndefined()
    const replay = await request.onTool!('todo_write', plan, 'create-plan')
    expect(replay.success).toBe(true)
    expect(JSON.parse(replay.contentItems[0]!.text!).revision).toBe(initial.revision)
    expect((await request.onTool!('todo_write',{remove:['merge']},'create-plan')).success).toBe(false)
    const ready = await use(request,'todo_write',{updates:[{id:'prepare',status:'completed'}]})
    expect(ready.ready).toEqual(['a','b'])
    if (available) expect(ready.hint).toMatch(/delegat|assistant/i)
    else expect(ready.hint).toBeUndefined()
    const pending = await use(request,'todo_read',{filter:'ready'})
    expect(pending.items).toMatchObject([{id:'a',after:['prepare']},{id:'b',after:['prepare']}])
    const invalid = await request.onTool!('todo_write',{updates:[
      {id:'a',status:'completed'},{id:'merge',status:'running'},
    ]},randomUUID())
    expect(invalid.success).toBe(false)
    expect(await use(request,'todo_read',{since:ready.revision})).toMatchObject({revision:ready.revision,items:[]})
    await use(request,'todo_write',{updates:[{id:'a',status:'completed'}]})
    expect((await use(request,'todo_read',{since:ready.revision})).items).toMatchObject([{id:'a',status:'completed'}])
    expect((await use(request,'todo_write',{updates:[{id:'b',status:'completed'}]})).ready).toEqual(['merge'])
    await use(request,'todo_write',{updates:[{id:'merge',status:'completed'}]})
    return 'All checks done by the lead'
  }, available ? {} : {execution:{workers:[],direct:{tools:['todo_write','todo_read']}}})
  const run = f.send('Check A and B, then merge')
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(0)
  const plans = f.h.chat.view(f.c.id,'owner').publicPlans
  expect(plans).toMatchObject([{runId:run,todo:true,live:false,steps:[
    {id:'prepare',state:'completed',after:[]},
    {id:'a',state:'completed',after:['prepare']},
    {id:'b',state:'completed',after:['prepare']},
    {id:'merge',state:'completed',after:['a','b']},
  ]}])
})

it('links a delegated Todo to its real task, keeps child Todos private and requires lead confirmation', async () => {
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      const write = request.tools?.find(tool => tool.name==='todo_write')
      const status = {enum:['pending','running','completed','blocked']}
      expect(write?.inputSchema).toMatchObject({
        additionalProperties:false,
        properties:{
          items:{items:{required:['id','title'],properties:{status,after:{type:'array'}}}},
          updates:{items:{required:['id'],properties:{status,after:{type:'array'}}}},
          remove:{type:'array'},
          revision:{type:'integer'},
        },
      })
      expect(write?.description).toContain('Add new IDs with items')
      expect(write?.description).toContain('Edit existing IDs with updates')
      expect(write?.description).toContain('running while working')
      expect(request.tools?.find(tool => tool.name==='todo_read')?.description).toContain('tool_describe')
      expect((await use(request,'todo_read',{})).items).toEqual([])
      const added = await use(request,'todo_write',{items:[{id:'a',title:'Private verification'}]})
      expect(added.ready).toEqual(['a'])
      const invalid = await request.onTool!('todo_write',{updates:[{id:'a',status:'in_progress'}]},randomUUID())
      expect(invalid.success).toBe(false)
      await use(request,'todo_write',{revision:added.revision,updates:[{id:'a',status:'completed'}]})
      expect((await use(request,'todo_read',{id:'a'})).items).toMatchObject([{title:'Private verification',status:'completed'}])
      return 'Verified A'
    }
    await use(request,'todo_write',{items:[
      {id:'a',title:'Check A',status:'running'},
      {id:'b',title:'Check B',after:[],status:'running'},
    ]})
    const [job] = await use(request,'direct_delegate',{tasks:[{todoId:'a',task:'Independently verify A',files:[]}]})
    expect(job).toMatchObject({state:'completed',result:{report:'Verified A'}})
    expect((await use(request,'todo_read',{id:'a'})).items).toMatchObject([{title:'Check A',status:'running'}])
    expect(f.h.chat.view(f.c.id,'owner').publicPlans).toMatchObject([{todo:true,live:true,steps:[
      {id:'a',state:'running',assistantId:job.id},{id:'b',state:'running'},
    ]}])
    await use(request,'todo_write',{updates:[{id:'a',status:'completed'},{id:'b',status:'completed'}]})
    return 'Lead reviewed A and checked B'
  })
  const run = f.send('Share the work')
  await f.settle(run)
  const jobs = f.h.work.list('direct:'+run)
  expect(jobs).toHaveLength(1)
  const plans = f.h.chat.view(f.c.id,'owner').publicPlans
  expect(plans).toMatchObject([{live:false,steps:[
    {id:'a',state:'completed',assistantId:jobs[0]!.id},{id:'b',state:'completed'},
  ]}])
  expect(f.h.chat.view(f.c.id,'owner').assistants[0]!.todo).toBeUndefined()
  expect(plans[0]!.steps[1]!.assistantId).toBeUndefined()
  const cleanup = planChatHistory(f.h.store,f.h.config.stateDir,'scope','op',Date.now(),[f.c.id])
  expect(cleanup.records.filter(([kind]) => kind==='direct-todo')).toHaveLength(2)
  expect(cleanup.records.some(([kind]) => kind==='direct-todo-write')).toBe(true)
})

it('keeps all assistants on a shared Todo and runs unlinked work even with a stale Todo ID', async () => {
  const f = fixture(async request => {
    if (request.role === 'subagent') return JSON.parse(request.input).task
    await use(request,'todo_write',{items:[{id:'a',title:'Check A'},{id:'b',title:'Check B',after:[]}]})
    const jobs = await use(request,'direct_delegate',{tasks:[
      {todoId:'missing',task:'Another independent check',files:[]},
      {todoId:'b',task:'Check B',files:[]},
      {todoId:'b',task:'Verify B separately',files:[]},
    ]})
    expect(jobs).toMatchObject([
      {state:'completed',result:{report:'Another independent check'}},
      {state:'completed',result:{report:'Check B'}},
      {state:'completed',result:{report:'Verify B separately'}},
    ])
    const [plan] = f.h.chat.view(f.c.id,'owner').publicPlans
    expect(plan!.steps[0]!.assistantId).toBeUndefined()
    expect(plan!.steps[1]).toMatchObject({id:'b',state:'pending',assistantIds:[jobs[1].id,jobs[2].id]})
    return 'Reviewed all three reports'
  })
  const run = f.send('Check both items')
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(3)
})

it('allows serial work and nested agents to delegate independently of checklist readiness', async () => {
  const f = fixture(async request => {
    const {task} = JSON.parse(request.input)
    if (task === 'second opinion') return 'Checked independently'
    await use(request,'todo_write',{items:[{id:'draft',title:'Draft'},{id:'review',title:'Review',after:['draft']}]})
    const [job] = await use(request,'direct_delegate',{tasks:[{
      task:task ? 'second opinion' : 'check assumptions',files:[],todoId:'draft',
    }]})
    expect(job.state).toBe('completed')
    expect((await use(request,'todo_read',{filter:'ready'})).items.map((item:{id:string})=>item.id)).toEqual(['draft'])
    return 'Reviewed'
  })
  const run = f.send('Check the assumptions')
  await f.settle(run)
  expect(f.h.work.list('direct:'+run).filter(job=>job.state==='completed')).toHaveLength(2)
  expect(f.h.chat.view(f.c.id,'owner').publicPlans).toHaveLength(1)
})

it('applies a late team wake to the newest revision without changing an earlier transcript snapshot', async () => {
  const {activateTeamTodos, directTodoCall, directTodoPlans} = await import('../src/direct-todos.ts')
  const f=fixture(), store=f.h.store
  const first={assignmentId:'initial'}, second={assignmentId:'later'}
  const head=activateTeamTodos(store,first,f.c.id)
  directTodoCall(store,first,'todo_write',{items:[{id:'a',title:'Draft'}]},'start',true,head)
  expect(activateTeamTodos(store,second,f.c.id)).toBe(head)
  directTodoCall(store,second,'todo_write',{updates:[{id:'a',title:'Revised'}]},'edit',true,head)
  expect(()=>directTodoCall(store,first,'todo_write',{revision:1,updates:[{id:'a',status:'completed'}]},'stale',true,head)).toThrow(/stale/i)
  directTodoCall(store,first,'todo_write',{updates:[{id:'a',status:'completed'}]},'finish',true,head)
  expect(directTodoCall(store,second,'todo_read',{},'get',true,head)).toMatchObject({
    revision:3,items:[{id:'a',title:'Revised',status:'completed'}],
  })
  expect(directTodoPlans(store,new Set(['later']),new Set())[0]!.steps).toMatchObject([{title:'Revised',state:'pending'}])
})

const researchTeam = JSON.stringify({
  id:'research', name:'Research team',
  root:{
    id:'lead', description:'Coordinate research', instructions:'Integrate the findings.',
    todo:[{id:'work',title:'Initial scope'}],
    children:[{
      id:'researcher', description:'Explore a topic', instructions:'Compare the sources.',
      todo:[{id:'work',title:'Initial search'}], tools:['direct_read'],
      children:[{
        id:'reader', description:'Inspect one paper', instructions:'Check the methods.',
        todo:[{id:'work',title:'Initial reading'}],
      }],
    }],
  },
})

it('gives each recursive team instance its own editable Todo and only advertises direct children', async () => {
  const f = fixture(async req => {
    const {task} = JSON.parse(req.input)
    const prompt = req.instructions
    expect((await use(req,'todo_read',{})).items).toEqual([])
    if (req.role !== 'subagent') {
      expect(prompt).toContain('Initial scope')
      expect(prompt).toContain('Integrate the findings.')
      expect(prompt).toContain('Explore a topic')
      expect(prompt + req.input).not.toMatch(/Initial search|Initial reading|Inspect one paper|Check the methods/)
      await use(req,'todo_write',{items:[{id:'work',title:'Review both topics',status:'blocked'}]})
      const jobs = await use(req,'direct_delegate',{tasks:[
        {template:'researcher',task:'Study A',files:[],parentTodoId:'work'},
        {template:'researcher',task:'Study B',files:[],todoId:'work'},
      ]})
      expect(jobs).toMatchObject([{state:'completed',result:{report:'Study A'}},{state:'completed',result:{report:'Study B'}}])
      expect((await use(req,'todo_read',{})).items).toMatchObject([{title:'Review both topics',status:'blocked'}])
      return 'Received both reports'
    }
    if (task.startsWith('Read ')) {
      expect(prompt).toContain('Initial reading')
      expect(prompt).toContain('Check the methods.')
      expect(prompt).not.toMatch(/Initial scope|Initial search/)
      await use(req,'todo_write',{items:[{id:'work',title:task,status:'completed'}]})
      return task
    }
    expect(prompt).toContain('Initial search')
    expect(prompt).toContain('Compare the sources.')
    expect(prompt).toContain('Inspect one paper')
    expect(prompt).not.toMatch(/Initial scope|Initial reading/)
    // Suggested tools on a role do not narrow the host's existing grants.
    expect(req.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['todo_write','direct_delegate','assistant_message']))
    await use(req,'todo_write',{items:[{id:'work',title:task,status:'blocked'}]})
    const [reader] = await use(req,'assistant_message',{id:'reader',message:'Read '+task,parentTodoId:'work'})
    expect(reader).toMatchObject({state:'completed',result:{report:'Read '+task}})
    expect((await use(req,'todo_read',{})).items).toMatchObject([{title:task,status:'blocked'}])
    return task
  })
  const run = f.h.chat.send(f.c.id,'owner',{teamTemplate:researchTeam,text:'Compare',clientMessageId:randomUUID()}).runId
  await f.settle(run)
  const view = f.h.chat.view(f.c.id,'owner')
  expect(view.conversation.team).toEqual({id:'research',name:'Research team'})
  expect(view.publicPlans).toMatchObject([{steps:[{title:'Review both topics',state:'blocked'}]}])
  expect(view.assistants).toHaveLength(4)
  for (const topic of ['Study A','Study B']) {
    const parent = view.assistants.find(a => a.task===topic)!
    const reader = view.assistants.find(a => a.parentTaskId===parent.id)!
    expect(view.publicPlans[0]!.steps[0]!.assistantIds).toContain(parent.id)
    expect(parent.todo?.steps).toMatchObject([{title:topic,state:'blocked',assistantId:reader.id}])
    expect(reader.todo?.steps).toMatchObject([{title:'Read '+topic,state:'completed'}])
  }
})

it('creates fresh instances for identical team assignments but resumes only the addressed member', async () => {
  let started = 0
  const f = fixture(async req => {
    if (req.role === 'subagent') {
      const board = await use(req,'todo_read',{})
      if (JSON.parse(req.input).followup) return board.items[0].title
      expect(board.items).toEqual([])
      const title = 'Instance '+(++started)
      await use(req,'todo_write',{items:[{id:'work',title}]})
      return title
    }
    const task = {template:'researcher',task:'Check the evidence',files:[]}
    const [first] = await use(req,'direct_delegate',{tasks:[task]})
    const [second] = await use(req,'direct_delegate',{tasks:[task]})
    expect(first.id).not.toBe(second.id)
    const contact = async (id:string) => (await use(req,'assistant_message',{id,message:'Check the evidence'}))[0]
    const standby = await contact('researcher')
    expect(standby.result.report).toBe('Instance 3')
    expect(await contact(first.id)).toMatchObject({assistantId:first.id,result:{report:'Instance 1'}})
    expect(await contact('researcher')).toMatchObject({assistantId:standby.assistantId ?? standby.id,result:{report:'Instance 3'}})
    return 'Checked'
  })
  await f.settle(f.h.chat.send(f.c.id,'owner',{text:'Check',teamTemplate:researchTeam,clientMessageId:randomUUID()}).runId)
  expect(started).toBe(3)
  expect(f.calls).toHaveLength(6)
})

it('wakes a standby role before planning and preserves both edited Todos across a host restart', async () => {
  let identity = ''
  const f = fixture(async req => {
    if (req.role === 'subagent') {
      await use(req,'todo_write',{items:[{id:'work',title:'Revised search',status:'running'}]})
      return 'Started'
    }
    await use(req,'assistant_message',{list:true})
    expect(f.h.direct.workspaces.manager.get(f.c.id)).toBeUndefined()
    const [job] = await use(req,'assistant_message',{id:'researcher',message:'Begin immediately'})
    expect(f.h.direct.workspaces.manager.get(f.c.id)?.cwd).toBe(f.cwd)
    expect(job.state).toBe('completed')
    identity = job.assistantId ?? job.id
    await use(req,'todo_write',{items:[{id:'work',title:'Revised scope',status:'blocked'}]})
    return 'Review later'
  })
  const input = {teamTemplate:researchTeam,text:'Begin',clientMessageId:randomUUID()}
  const first = f.h.chat.send(f.c.id,'owner',input)
  expect(f.h.chat.send(f.c.id,'owner',input).runId).toBe(first.runId)
  await f.settle(first.runId)
  expect(f.calls).toHaveLength(2)
  await f.close()
  const next = new Runtime(f.h.config,{model:{async run(req: ModelRequest) {
    const threadId = req.threadId ?? randomUUID()
    req.onThread?.(threadId)
    const child = req.role==='subagent'
    expect(req.instructions).toContain(child ? 'Compare the sources.' : 'Integrate the findings.')
    expect(req.instructions).toContain('todo_read')
    expect(req.instructions + req.input).not.toMatch(/Initial scope|Initial search/)
    expect((await use(req,'todo_read',{})).items).toMatchObject([{
      title:child ? 'Revised search' : 'Revised scope',status:child ? 'running' : 'blocked',
    }])
    if (!child) {
      const [job] = await use(req,'assistant_message',{id:'researcher',message:'Finish',parentTodoId:'work'})
      expect(job).toMatchObject({assistantId:identity,state:'completed',result:{report:'Checked'}})
      expect((await use(req,'todo_read',{})).items[0].status).toBe('blocked')
    }
    await use(req,'todo_write',{updates:[{id:'work',status:'completed'}]})
    return {threadId,turnId:randomUUID(),text:child ? 'Checked' : 'Reviewed'}
  }}})
  try {
    const followup = next.chat.send(f.c.id,'owner',{text:'Continue',clientMessageId:randomUUID()}).runId
    await vi.waitFor(async () => {
      await next.tick()
      const job = next.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+followup)
      expect(job,String(job?.error ?? '')).toMatchObject({state:'done'})
    },{timeout:5000})
    const view = next.chat.view(f.c.id,'owner')
    expect(view.assistants).toHaveLength(1)
    expect(view.assistants[0]!.todo?.steps).toMatchObject([{title:'Revised search',state:'completed'}])
    expect(view.publicPlans.find(plan => plan.runId===first.runId)?.steps).toMatchObject([
      {title:'Revised scope',state:'blocked'},
    ])
    expect(next.direct.assistants(first.runId)[0]!.todo?.steps).toMatchObject([{title:'Revised search',state:'running'}])
    expect(view.publicPlans.find(plan => plan.runId===followup)?.steps).toMatchObject([
      {title:'Revised scope',state:'completed',assistantId:view.assistants[0]!.id},
    ])
  } finally { await next.close() }
})

it('lets a team fork an ad hoc assistant without inheriting the parent checklist or waiting for initialization', async () => {
  const f = fixture(async req => {
    if (req.role === 'subagent') {
      expect(req.forkFromThreadId).toBeTruthy()
      expect(req.instructions).toContain('todo_write')
      expect(req.instructions).not.toContain('Initial scope')
      expect((await use(req,'todo_read',{})).items).toEqual([])
      await use(req,'todo_write',{items:[{id:'work',title:'Independent check',status:'completed'}]})
      return 'Done'
    }
    const [job] = await use(req,'direct_delegate',{tasks:[{task:'Check',fork:true,files:[],parentTodoId:'missing'}]})
    expect(job).toMatchObject({state:'completed',result:{report:'Done'}})
    expect((await use(req,'todo_read',{})).items).toEqual([])
    return 'Accepted'
  })
  await f.settle(f.h.chat.send(f.c.id,'owner',{teamTemplate:researchTeam,text:'Fork',clientMessageId:randomUUID()}).runId)
  expect(f.calls).toHaveLength(2)
  expect(f.h.chat.view(f.c.id,'owner').publicPlans).toEqual([])
})

it('uses the configured quick model only for independent, unbound assistants', async () => {
  const f=fixture(async req=>{
    if(req.role==='subagent')return 'Checked'
    const [standalone]=await use(req,'direct_delegate',{tasks:[{task:'Check',files:[]}]})
    expect(standalone.state).toBe('completed')
    const [fork]=await use(req,'direct_delegate',{tasks:[{task:'Continue',fork:true,files:[]}]})
    expect(fork.state).toBe('completed')
    return 'Finished'
  },{model:'main-model',models:{subagent:'quick-model'}})
  await f.settle(f.send('Delegate',true))
  const children=f.calls.filter(call=>call.role==='subagent')
  expect(children).toHaveLength(2)
  expect(children[0]?.model).toBe('quick-model')
  expect(children[1]?.forkFromThreadId).toBeTruthy()
  expect(children[1]?.model).toBe(f.calls[0]?.model)
})

it('uses each activated team role’s model, effort and skills while keeping suggested tools optional', async () => {
  const template=JSON.parse(researchTeam)
  Object.assign(template.root,{model:'lead-model',effort:'low',skills:['lead'],tools:['direct_read']})
  Object.assign(template.root.children[0],{model:'research-model',effort:'medium',skills:['research']})
  const f=fixture(async req=>{
    const child=req.role==='subagent'
    expect(req.model).toBe(child?'research-model':'lead-model')
    expect(req.options?.effort).toBe(child?'medium':'low')
    expect(req.instructions).toContain(child?'Check sources carefully.':'Summarize your work.')
    expect(req.instructions).not.toContain(child?'Summarize your work.':'Check sources carefully.')
    expect(req.tools?.some(tool=>tool.name==='direct_delegate')).toBe(true)
    if(!child){
      const [result]=await use(req,'assistant_message',{id:'researcher',message:'Use the research skill'})
      expect(result,result.error).toMatchObject({state:'completed'})
    }
    return 'OK'
  },{models:{subagent:'quick-model'},prompts:{skills:{lead:'Summarize your work.',research:'Check sources carefully.'}}})
  await f.settle(f.h.chat.send(f.c.id,'owner',{teamTemplate:JSON.stringify(template),text:'Research',clientMessageId:randomUUID()}).runId)
  expect(f.calls).toHaveLength(2)
})

it('binds a valid template only once and isolates the same role and Todo IDs in different conversations', async () => {
  const f = fixture(async req => {
    const {message,task} = JSON.parse(req.input)
    const title = task ?? message
    expect((await use(req,'todo_read',{})).items).toEqual([])
    await use(req,'todo_write',{items:[{id:'work',title}]})
    if (req.role !== 'subagent') {
      const [result] = await use(req,'assistant_message',{id:'researcher',message:'Child '+title})
      expect(result).toMatchObject({state:'completed',result:{report:'Child '+title}})
    }
    return title
  })
  const send = (id:string,text:string,teamTemplate=researchTeam) =>
    f.h.chat.send(id,'owner',{text,teamTemplate,clientMessageId:randomUUID()}).runId
  expect(() => send(f.c.id,'Invalid','{id: broken}')).toThrow()
  expect(f.h.chat.view(f.c.id,'owner').messages).toHaveLength(0)
  const other = f.h.chat.create('owner',undefined,'direct')
  await f.settle(send(f.c.id,'One'))
  expect(() => send(f.c.id,'Replace')).toThrow()
  await f.settle(send(other.id,'Two'))
  for (const [id,title] of [[f.c.id,'One'],[other.id,'Two']] as const) {
    const view = f.h.chat.view(id,'owner')
    expect(view.publicPlans).toMatchObject([{steps:[{title}]}])
    expect(view.assistants[0]!.todo?.steps).toMatchObject([{title:'Child '+title}])
  }
  const plan = planChatHistory(f.h.store,f.h.config.stateDir,'scope','op',Date.now(),[f.c.id])
  expect(plan.records.filter(([kind]) => kind==='direct-team-template')).toEqual([['direct-team-template',f.c.id]])
  expect(plan.records.filter(([kind]) => kind==='direct-team-todo')).toHaveLength(2)
})

it('retains interrupted Todo progress after restart without leaking it into the next turn', async () => {
  const f = fixture(async request => {
    await use(request,'todo_write',{items:[
      {id:'first',title:'Collect',status:'completed'},
      {id:'second',title:'Review',status:'running'},
    ]})
    if (!request.signal!.aborted)
      await new Promise<void>(resolve => request.signal!.addEventListener('abort',() => resolve(),{once:true}))
    return 'late reply'
  })
  const run = f.send('Start work')
  await f.wait(() => f.h.chat.view(f.c.id,'owner').publicPlans.some(p => p.live))
  await f.h.chat.cancel(f.c.id,'owner',run)
  await f.close()
  const next = new Runtime(f.h.config,{model:{async run(request: ModelRequest) {
    expect((await use(request,'todo_read',{})).items).toEqual([])
    await use(request,'todo_write',{items:[{id:'first',title:'Another task',status:'completed'}]})
    return {threadId:request.threadId ?? randomUUID(),turnId:randomUUID(),text:'Done'}
  }}})
  try {
    const before = next.chat.view(f.c.id,'owner').publicPlans
    expect(before).toMatchObject([{runId:run,live:false,steps:[
      {id:'first',state:'completed'},{id:'second',state:'running'},
    ]}])
    expect(() => next.chat.view(f.c.id,'another owner')).toThrow()
    const followup = next.chat.send(f.c.id,'owner',{text:'New task',clientMessageId:randomUUID()}).runId
    await vi.waitFor(async () => {
      await next.tick()
      expect(next.chat.view(f.c.id,'owner').messages.some(m => m.runId===followup && m.text==='Done')).toBe(true)
    },{timeout:5000})
    const plans = next.chat.view(f.c.id,'owner').publicPlans
    expect(plans).toHaveLength(2)
    expect(plans.find(p => p.runId===run)).toEqual(before[0])
    expect(plans.find(p => p.runId===followup)).toMatchObject({steps:[{id:'first',title:'Another task'}]})
  } finally { await next.close() }
})

it('routes approved local desktop input to Cua Driver and withholds it from other turns',async()=>{
  const f=fixture(async request=>{
    if(JSON.parse(request.input).message==='Remote turn'){
      expect(request.tools?.some(tool=>tool.name==='desktop_control')).toBe(false)
      return 'No desktop grant.'
    }
    expect(request.tools?.some(tool=>tool.name==='desktop_control')).toBe(true)
    await use(request,'desktop_control',{action:'click',arguments:{pid:123,window_id:456,x:25,y:30},requestId:'click-fixture'})
    return 'Cua Driver click completed.'
  })
  vi.spyOn(f.h.desktop.runtime,'access').mockResolvedValue({state:'ready',accessibility:true,screenRecording:true})
  const native=vi.spyOn(f.h.desktop,'call').mockResolvedValue({
    success:true,contentItems:[{type:'inputText',text:JSON.stringify({provider:'cua-driver'})}],
  })
  await f.settle(f.send('Remote turn'))
  f.h.chat.setApprovalMode('owner','ask')
  const {runId}=f.h.chat.send(f.c.id,'owner',{text:'Local click',clientMessageId:randomUUID(),localUi:true})
  const pending=()=>f.h.permissions.forChat(f.c.id).find(action=>action.tool==='desktop_control'&&action.phase==='pending')
  await f.wait(()=>!!pending())
  expect(native).not.toHaveBeenCalled()
  expect(pending()?.facts).toMatchObject({action:'click',pid:'123',window_id:'456'})
  await f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(runId)
  expect(native).toHaveBeenCalledTimes(1)
  expect(native.mock.calls[0]![1]).toMatchObject({action:'click',arguments:{pid:123,window_id:456,x:25,y:30}})
})

it('shares workspace images and current browser captures in ordinary Chat exactly once',async()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE9sAAAAASUVORK5CYII=','base64')
  let legacyId:string
  const f=fixture(async request=>{
    const id=request.activity!.triggerId!
    const owner={ticketId:'direct:'+id,assignmentId:id,cwd:request.cwd,sandbox:'read-only' as const,depth:0}
    const screenshot=f.h.browser.saveCapture(owner,'image/png',png)
    const {explicitChat,...olderCapture}=f.h.browser.saveCapture(owner,'image/png',png)
    legacyId=olderCapture.id
    f.h.store.put('asset',legacyId,olderCapture)
    expect(screenshot.runId).toBe(id)
    const send=(args:unknown)=>request.onTool!('chat_send_images',args,randomUUID())
    const args={requestId:'example',images:['figure.png',screenshot.resource],caption:'Two views'}
    expect((await send({...args,images:['figure.png','missing.png']})).success).toBe(false)
    expect(f.h.store.list('chat-delivery')).toHaveLength(0)
    const image=await send(args)
    expect(image.success,image.contentItems[0]?.text).toBe(true)
    expect(await send(args)).toEqual(image)
    expect((await send({...args,caption:'Different message'})).success).toBe(false)
    expect(f.h.chat.hasVisibleAnswer(id)).toBe(false)
    return 'Image delivery complete.'
  })
  const cwd=await f.h.chat.prepareWorkbench(f.c.id,'owner')
  writeFileSync(join(cwd,'figure.png'),png)
  const run=f.send('Send these pictures.')
  await f.settle(run)
  const view=f.h.chat.view(f.c.id,'owner')
  const published=view.messages.filter(message=>message.imageShare)
  expect(view.processImages).toContainEqual(expect.objectContaining({runId:run,id:legacyId!,name:'screenshot.png'}))
  expect(view.messages.filter(message=>!message.imageShare).flatMap(message=>message.attachments??[])).toEqual([])
  expect(published).toMatchObject([{runId:run,text:'Two views',attachments:[
    {name:'figure.png',mimeType:'image/png'}, {name:'screenshot.png',mimeType:'image/png'}
  ]}])
  expect(Buffer.from(f.h.chat.delivery(f.c.id,'owner',published[0]!.attachments![0]!.id).bytes)).toEqual(png)
  const screenshot=f.h.browser.screenshot('owner',published[0]!.attachments![1]!.id)
  expect(readFileSync(screenshot.path)).toEqual(png)
})

it('retains connector images in their tool process without adding them to the reply',async()=>{
  const f=fixture(async request=>{
    const result=await request.onTool!('connector_tool_call',{
      connection:'docs',tool:'image',arguments:{text:'Preview'},requestId:randomUUID()
    },randomUUID())
    expect(result.success,result.contentItems[0]?.text).toBe(true)
    expect(result.contentItems.some(item=>item.type==='inputImage')).toBe(true)
    return 'Reviewed the image'
  },cwd=>{
    const config=mcpSettings(cwd,['image'])
    config.toolConnections.docs.allowedTools.push('image')
    return config
  })
  await f.settle(f.send('Review the connector image'))
  const view=f.h.chat.view(f.c.id,'owner')
  const images=view.calls.flatMap(call=>call.analysisImages??[])
  expect(images).toMatchObject([{mimeType:'image/png',name:'工具图片-1.png'}])
  expect(f.h.chat.processImage(f.c.id,'owner',images[0]!.id)?.mime).toBe('image/png')
  const other=f.h.chat.create('owner',undefined,'direct')
  expect(f.h.chat.processImage(other.id,'owner',images[0]!.id)).toBeUndefined()
  expect(view.messages.flatMap(message=>message.attachments??[])).toEqual([])
  f.h.chat.delete(f.c.id,'owner')
  expect(()=>f.h.chat.processImage(f.c.id,'owner',images[0]!.id)).toThrow('Conversation not found.')
})

it.runIf(Boolean(process.env.ROPPO_TEST_WORD_BINARY))(
  'reads a sent Word document by attachment ID through paged Office reads',async()=>{
    const binary=process.env.ROPPO_TEST_WORD_BINARY!,id=randomUUID()
    const f=fixture(async request=>{
      const first=await use(request,'direct_attachment',{id})
      expect(first).toMatchObject({attachmentId:id,name:'example.docx',nextOffset:16})
      expect(JSON.stringify(first.blocks)).toContain('First Word marker')
      const rest=await use(request,'direct_attachment',{id,offset:first.nextOffset})
      expect(JSON.stringify(rest.blocks)).toContain('Last Word marker')
      return 'Read the uploaded document.'
    },{officeCliPath:binary})
    const path=join(f.source,'example.docx')
    const office=(args:string[])=>execFileSync(binary,args,{env:{...process.env,OFFICECLI_SKIP_UPDATE:'1'},stdio:'pipe'})
    office(['create',path])
    for (const text of ['First Word marker',...Array.from({length:15},(_,i)=>'Paragraph '+i),'Last Word marker'])
      office(['add',path,'/body','--type','paragraph','--prop','text='+text])
    office(['close',path])
    await f.h.chat.uploads.upload(f.c.id,'owner',id,{name:'example.docx',mimeType:'application/octet-stream'},(async function*(){yield readFileSync(path)})())
    await f.settle(f.h.chat.send(f.c.id,'owner',{text:'Read this Word file.',attachments:[id],clientMessageId:randomUUID()}).runId)
  },20000,
)

it('exchanges a question at the depth limit and projects team progress without a parent relay',async()=>{
  const asked=gateForSibling(), calls:string[]=[], seen:string[]=[]
  let cursor=0
  const f=fixture(async req=>{
    const body=JSON.parse(req.input)
    if(req.role!=='subagent'){
      const jobs=await use(req,'direct_delegate',{tasks:[
        {title:'Client',task:'client',files:[]},{title:'API',task:'api',files:[]},
      ]})
      expect(jobs.find((j:any)=>j.result.report==='confirmed Q17')).toBeTruthy()
      const board=await use(req,'team_status',{})
      expect(board.members.map((m:any)=>m.name).sort()).toEqual(['API','Client'])
      expect(JSON.stringify(board)).not.toContain('private Q17')
      expect(board.members.find((m:any)=>m.name==='API').blocked).toBeUndefined()
      cursor=board.cursor
      expect(await use(req,'team_status',{since:cursor})).toEqual({cursor,members:[]})
      return 'accepted'
    }
    expect(req.tools!.map(t=>t.name)).not.toContain('direct_delegate')
    expect(req.tools!.map(t=>t.name)).toContain('assistant_message')
    if(body.source==='peer_agent'){
      const m=body.messages[0];seen.push(m.text)
      if(m.replyRequested){
        const args={scope:'peer',id:m.from,message:'private Q17',replyTo:m.id}
        await use(req,'assistant_message',args)
        return 'API delivered'
      }
      return 'confirmed Q17'
    }
    if(body.task==='api'){await use(req,'assistant_progress',{title:'Waiting for Client',blocked:true});await asked.promise;return 'API ready'}
    const peers=await use(req,'assistant_message',{scope:'peer',list:true})
    expect(peers.peers.map((p:any)=>p.name)).toEqual(['API'])
    const args={scope:'peer',id:peers.peers[0].id,message:'which code?',question:true}
    const send=async()=>{const res=await req.onTool!('assistant_message',args,'one-peer-call');expect(res.success).toBe(true);return JSON.parse(res.contentItems[0]!.text!)}
    const first=await send();expect(await send()).toEqual(first)
    calls.push(first.id);asked.resolve()
    return 'client pending'
  },{execution:{router:{mode:'assessment'},workers:[],direct:{assistantMaxDepth:1}}})
  const run=f.send('exchange');await f.settle(run)
  const saved=f.h.store.get<any>('direct-team',run)!.team
  expect(calls).toHaveLength(1);expect(seen).toEqual(['which code?','private Q17'])
  expect(saved.letters.map((l:any)=>l.state)).toEqual(['entered','entered'])
  expect(saved.letters[0].answered).toBe(true)
  const [client, api] = f.h.chat.view(f.c.id,'owner').assistants
  expect(client!.peerEvents).toEqual([{id:calls[0],sequence:0,sourceActivation:client!.id,senderName:'Client',to:api!.id,recipientName:'API',targetActivation:api!.id,
    sentAt:expect.any(Number),deliveredAt:expect.any(Number),kind:'question',state:'entered'}])
  expect(api!.peerEvents?.[0]).toMatchObject({sequence:1,to:client!.id,kind:'reply',state:'entered'})
  expect(JSON.stringify(api!.peerEvents)).not.toContain('private Q17')
  // Before addressing metadata was recorded the order and direction were known, but the send time was not.
  const record = f.h.store.get<any>('direct-team',run)!
  for (const letter of record.team.letters) { delete letter.sentAt; delete letter.deliveredAt; delete letter.targetActivation }
  f.h.store.put('direct-team',run,record)
  expect(f.h.direct.assistants(run)[0]!.peerEvents).toEqual([{
    id:calls[0],sequence:0,sourceActivation:client!.id,senderName:'Client',to:api!.id,recipientName:'API',kind:'question',state:'entered',
  }])
})

it('rejects peer text with incompatible file grants even if the recipient ID is known',async()=>{
  let denied=false
  const f=projectFixture(async req=>{
    const body=JSON.parse(req.input)
    if(req.role!=='subagent'){await use(req,'direct_delegate',{tasks:[
      {task:'private',files:['secret.txt']},{task:'public',files:[]},
    ]});return 'done'}
    if(body.task==='private'){
      const res=await req.onTool!('assistant_message',{scope:'peer',id:body.peers[0].id,message:'forbidden'},'denied')
      denied=!res.success && res.contentItems[0]!.text!.includes('grants')
    }
    return 'done'
  })
  writeFileSync(join(f.source,'secret.txt'),'private')
  const run=f.send('test grants');await f.settle(run)
  expect(denied).toBe(true)
  expect(f.h.store.get<any>('direct-team',run)!.team.letters).toEqual([])
})


it('wakes an idle teammate under its original parent and combines questions into one exchange',async()=>{
  let api='',client='',wakeCount=0,mainTurns=0
  const f=fixture(async req=>{
    const payload=JSON.parse(req.input), m=payload.messages?.[0]
    if(req.role!=='subagent'){
      mainTurns++
      api=(await use(req,'direct_delegate',{tasks:[{title:'API',task:'ready',files:[]}]}))[0].id
      const result=await use(req,'direct_delegate',{tasks:[{title:'Client',task:'ask',files:[]}]})
      expect(result.find((r:any)=>r.id===client)?.result.report).toBe('received V42')
      return 'done'
    }
    if(m?.replyRequested){
      wakeCount++
      await use(req,'assistant_message',{scope:'peer',id:m.from,replyTo:m.id,message:'V42'})
      return 'replied'
    }
    if(m)return 'received '+m.text
    if(payload.task==='ready')return 'idle'
    const receipt=await use(req,'assistant_message',{scope:'peer',id:api,question:true,message:'version?'})
    const board=f.h.direct.peers.room(Array.from(f.h.work.list())[0]!.assignmentId)
    client=board.member(api) ? board.roster(api)[0]!.id : ''
    expect(receipt.state).toBe('queued')
    return 'waiting'
  })
  const run=f.send('wake only the peer');await f.settle(run)
  expect(wakeCount).toBe(1)
  expect(mainTurns).toBe(1)
  const work=f.h.work.list('direct:'+run)
  const resumed=work.find(w=>w.assistantId===api)!
  expect(resumed.agentId).toBeUndefined()
  expect(resumed.threadId).toBe(work.find(w=>w.id===api)!.threadId)
  const peerEvents=f.h.direct.assistants(run).flatMap(row=>row.peerEvents??[])
  expect(peerEvents.find(e=>e.kind==='question')?.targetActivation).toBe(resumed.id)
  expect(peerEvents.find(e=>e.kind==='reply')?.sourceActivation).toBe(resumed.id)
})

it('restores an unread informational message from disk only for the explicitly resumed assistant',async()=>{
  let target='',delivered=0
  const f=fixture(async req=>{
    const body=JSON.parse(req.input)
    if(req.role==='subagent'){
      if(body.task==='inform')await use(req,'assistant_message',{id:target,message:'handoff K92'})
      return 'ok'
    }
    target=(await use(req,'direct_delegate',{tasks:[{task:'ready',files:[],title:'Reader'}]}))[0].id
    await use(req,'direct_delegate',{tasks:[{task:'inform',files:[]}]})
    return 'done'
  })
  const run=f.send('retain');await f.settle(run)
  expect(f.h.direct.peers.room(run).pending(target)).toHaveLength(1)
  const config=f.h.config;await f.close()
  const host=new Runtime(config,{model:{async run(req){
    const body=JSON.parse(req.input)
    if(body.messages?.length){
      expect(body.source).toBe('peer_agent');expect(body.messages.map((m:any)=>m.text)).toEqual(['handoff K92']);delivered++
    }
    const threadId=req.threadId??randomUUID();req.onThread?.(threadId);req.onTurn?.('resumed')
    return {threadId,turnId:'resumed',text:'received'}
  }}})
  try{
    for(let i=0;i<2;i++){
      const id=host.chat.send(f.c.id,'owner',{clientMessageId:randomUUID(),text:'continue',resumeAssistantId:target}).runId
      await vi.waitFor(async()=>{await host.tick();expect(host.store.db.prepare('select state from jobs where id=?').get('direct:'+id)?.state).toBe('done')})
      const [resumed]=host.direct.assistants(id)
      if(i===0)expect(resumed!.peerEvents).toMatchObject([{targetActivation:resumed!.id,kind:'message',state:'entered'}])
      else expect(resumed!.peerEvents).toBeUndefined()
    }
    expect(delivered).toBe(1)
    expect(host.direct.peers.room(run).pending(target)).toEqual([])
  }finally{await host.close()}
})

it('matches personal SSH devices by name, purpose and tag and drops revoked access within a turn', async () => {
  const f = fixture(async request => {
    const input = JSON.parse(request.input)
    expect(input.remoteDevices).toEqual([{
      name: '实验机', purpose: '跑评测', tags: ['A100'], connection, access: 'check',
    }])
    expect(request.input).not.toContain('hidden-alias')
    expect(request.input).not.toContain('offline-machine')
    expect(request.instructions).toContain('ssh_check')
    for (const query of ['实验机', '评测', 'A100']) {
      const hits = await use(request, 'connector_tool_search', { query })
      expect(hits[0]).toMatchObject({ connection, tools: [{ name: 'ssh_check' }], device: input.remoteDevices[0] })
    }
    const denied = await request.onTool!('connector_tool_call', {
      connection, tool: 'ssh_exec', requestId: 'not-granted', arguments: { command: 'pwd' },
    }, randomUUID())
    expect(denied.success).toBe(false)
    await f.h.devices.update('owner', { action: 'toggle', version: saved.version, id, enabled: false })
    const again = await request.onTool!('connector_tool_search', { query: 'A100' }, randomUUID())
    if (again.success) expect(JSON.parse(again.contentItems[0]!.text!)).toEqual([])
    const revoked = await request.onTool!('connector_tool_call', {
      connection, tool: 'ssh_check', requestId: 'revoked', arguments: {},
    }, randomUUID())
    expect(revoked.success).toBe(false)
    return 'No access.'
  })
  const device = { hostAlias: 'hidden-alias', directory: '/project', label: '实验机', purpose: '跑评测',
    tags: ['A100'], enabled: true, checkOnly: true }
  const first = await f.h.devices.update('owner', { action: 'save', version: f.h.devices.inventory('owner').version, device })
  const saved = await f.h.devices.update('owner', { action: 'save', version: first.version, device: { ...device, label: 'offline-machine', enabled: false } })
  const id = first.devices[0]!.id
  const connection = 'app:ssh:' + id
  await f.settle(f.send('检查评测设备'))
  expect(f.h.store.list('tool-receipt')).toHaveLength(0)
})

it('limits SSH discovery to the chat owner and requires approval before executing a command', async () => {
  const connection = 'app:ssh:devbox'
  const f = fixture(async request => {
    const catalog = await use(request, 'connector_tool_search', { query: 'ssh' })
    expect(catalog).toEqual(expect.arrayContaining([
      expect.objectContaining({ connection, tools: [{ name: 'ssh_exec' }] }),
    ]))
    expect(catalog).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ connection: 'app:ssh:other' }),
    ]))
    const result = await request.onTool!('connector_tool_call', {
      connection, tool: 'ssh_exec', requestId: 'remote-command', arguments: { command: 'printf approved' },
    }, randomUUID())
    expect(result.success).toBe(false)
    return 'Command denied.'
  }, {
    sshTargets: {
      devbox: { owner: 'owner', hostAlias: 'dev-alias', directory: '/srv/project' },
      other: { owner: 'another-owner', hostAlias: 'other-alias', directory: '/srv/project' },
    },
  })
  f.h.chat.setApprovalMode('owner', 'ask')
  const run = f.send('Run the remote command')
  const pending = () => f.h.permissions.forChat(f.c.id).find(action => action.phase === 'pending')
  await f.wait(() => !!pending())
  expect(pending()?.facts).toMatchObject({ connection, host: 'dev-alias', directory: '/srv/project' })
  expect(f.h.store.list('tool-receipt')).toHaveLength(0)
  f.h.chat.answerApproval(f.c.id, 'owner', pending()!.id, 'decline')
  await f.settle(run)
  expect(f.h.store.list('tool-receipt')).toHaveLength(0)
})

it('discovers a managed SSH workspace without a pinned release or a remote request', async () => {
  const f = fixture(async request => {
    const catalog = await use(request, 'connector_tool_search', { query: 'workspace_info' })
    expect(catalog).toEqual([
      expect.objectContaining({ connection: 'ssh:devbox', tools: [{ name: 'workspace_info' }] }),
    ])
    return 'Found the configured workspace.'
  }, {
    sshTargets: {
      devbox: { owner: 'owner', hostAlias: 'dev-fixture.invalid', directory: '/srv/project', workspace: {} },
      other: { owner: 'someone-else', hostAlias: 'other-fixture.invalid', directory: '/srv/project', workspace: {} },
    },
  })
  await f.settle(f.send('Discover the remote workspace'))
})


it('assembles two assistant chapters and builds a downloadable Chinese paper with the installed offline bundle', async()=>{
  const chapters:Record<string,string>={
    '方法.tex':String.raw`\section{研究方法}\begin{equation}\label{eq:energy}E=mc^2\end{equation}`,
    '结果.tex':String.raw`\section{研究结果}见公式~\ref{eq:energy} 和文献~\cite{study}。`,
  }
  const created=new Set<string>()
  let url='', digest='', builds=0
  const f=fixture(async r=>{
    const request=JSON.parse(r.input)
    const create=(path:string,text:string)=>use(r,'file_patch',{path,revision:'new',edits:[{oldText:'',newText:text}]})
    if (request.task in chapters) {
      expect(r.tools!.some(t=>t.name==='latex_build')).toBe(false)
      await create(request.task,chapters[request.task]!)
      created.add(request.task)
      return 'Chapter ready'
    }
    if(request.message==='compile'){
      const jobs=await use(r,'direct_delegate',{tasks:Object.keys(chapters).map(path=>({
        task:path,files:[],createFiles:[path],proposeEdits:true,
      }))})
      for(const job of jobs)await use(r,'apply_artifact',{id:job.result.artifacts[0].id})
      await create('main.tex',String.raw`\documentclass[fontset=fandol]{ctexart}
\usepackage{amsmath}
\begin{document}
\input{方法}\input{结果}
\bibliographystyle{plain}\bibliography{refs}
\end{document}`)
      await create('refs.bib','@article{study,author={Ada Example},title={Research Evidence},journal={Research},year={2025}}')
    }
    const compile=async()=>{
      expect((await use(r,'tool_search',{query:'latex_build'})).map((tool:{name:string})=>tool.name)).toContain('latex_build')
      let job=await use(r,'tool_write',{name:'latex_build',args:{entry:'main.tex'}})
      while(job.state==='starting'||job.state==='running')job=await use(r,'job_control',{action:'wait',id:job.id})
      expect(job.exitCode,job.output).toBe(0)
      return job
    }
    let job=await compile()
    if(request.message==='compile'){
      const entry=await use(r,'direct_read',{path:'main.tex'})
      await use(r,'file_patch',{path:'main.tex',revision:entry.revision,edits:[{oldText:'\\input{方法}',newText:'引言。\\input{方法}'}]})
      const updated=await compile()
      expect(updated.id).not.toBe(job.id)
      job=updated
    }
    const pdf=JSON.parse(job.output)
    expect(pdf).toMatchObject({path:'main.pdf',pages:1})
    expect(pdf.unresolvedReferences).toBeUndefined()
    const delivery=await use(r,'direct_deliver',{path:pdf.path})
    url=delivery.url; digest=delivery.sha256; builds++
    return 'PDF delivered'
  })
  f.h.chat.setApprovalMode('owner','full')
  // The first turn starts two assistants and invokes the real compiler twice.
  await f.settle(f.send('compile',true),20000)
  f.h.config.work.network=false
  await f.settle(f.send('compile again'),20000)
  expect(created.size).toBe(2)
  expect(builds).toBe(2)
  const {bytes,item}=f.h.chat.delivery(f.c.id,'owner',url.split('/').at(-1)!)
  expect(item.mime).toBe('application/pdf')
  const pdfBytes=Buffer.from(bytes)
  expect(pdfBytes.subarray(0,5).toString()).toBe('%PDF-')
  expect(fileDigest(pdfBytes)).toBe(digest)
},60_000)


it.runIf(process.platform==='darwin' || process.platform==='linux')('compiles an approved offline paper and preserves its PDF after a failed rebuild',async()=>{
  const entry='paper name.tex'
  let fail=false, output=''
  const f=projectFixture(async r=>{
    const receipt=await r.onTool!('tool_write',{name:'latex_build',args:{entry}},randomUUID())
    let job=JSON.parse(receipt.contentItems[0]!.text!)
    while(job.state==='starting'||job.state==='running')job=await use(r,'job_control',{id:job.id,action:'wait'})
    expect(job.exitCode,job.output).toBe(fail ? 1 : 0)
    output=job.output
    return 'checked'
  },{work:{sandboxDriver:'disabled',network:false}})
  const approve=async()=>{
    await f.wait(()=>f.h.permissions.forChat(f.c.id).some(a=>a.phase==='pending'))
    const card=f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending')!
    expect(card.facts.command).toContain('latex_build')
    f.h.chat.answerApproval(f.c.id,'owner',card.id,'accept')
  }
  writeFileSync(join(f.cwd,entry),'\\documentclass[fontset=fandol]{ctexart}\\begin{document}中文公式 $E=mc^2$。\\end{document}')
  const first=f.send('build')
  await approve(); await f.settle(first)
  expect(JSON.parse(output)).toMatchObject({pages:1,path:'paper name.pdf'})
  const pdf=readFileSync(join(f.cwd,'paper name.pdf'))
  writeFileSync(join(f.cwd,entry),'\\documentclass{article}\\begin{document}\\MissingControlSequence\\end{document}')
  fail=true
  const second=f.send('rebuild')
  await approve(); await f.settle(second)
  expect(output).toContain('paper name.build.log')
  expect(readFileSync(join(f.cwd,'paper name.pdf'))).toEqual(pdf)
},60_000)

it('runs three Direct assistant layers in normal and plan turns with downward-only file grants', async()=>{
  const f=projectFixture(async req=>{
    const data=JSON.parse(req.input)
    const level=Number((data.task ?? '0'))
    expect(req.tools?.some(t=>t.name==='direct_delegate')).toBe(level<3)
    if(level===3){
      expect((await req.onTool!('direct_delegate',{tasks:[{task:'4'}]},'too-deep')).success).toBe(false)
      expect((await req.onTool!('file_patch',{},'write')).success).toBe(false)
      return (await use(req,'direct_read',{path:'fact.txt'})).text.trim()
    }
    if(level===1){
      expect((await req.onTool!('direct_delegate',{tasks:[{task:'escalate',files:['secret.txt']}]},'overgrant')).success).toBe(false)
    }
    const rows=await use(req,'direct_delegate',{tasks:[{task:String(level+1),files:['fact.txt']}]})
    return rows[0].result.report
  })
  writeFileSync(join(f.source,'fact.txt'),'AC-73\n')
  for(const plan of [false,true]){
    const run=f.h.chat.send(f.c.id,'owner',{text:'research',startPlan:plan||undefined,clientMessageId:randomUUID()}).runId
    await f.settle(run)
    const jobs=f.h.work.list('direct:'+run).filter(j=>j.kind==='agent')
    expect(jobs.map(j=>j.depth)).toEqual([0,1,2])
    expect(jobs.map(j=>j.agentId)).toEqual([undefined,jobs[0]!.id,jobs[1]!.id])
    const lanes = f.h.chat.view(f.c.id,'owner').assistants
    expect(lanes.map(j=>j.delegationDepth)).toEqual([1,2,3])
    expect(lanes.map(j=>j.parentTaskId)).toEqual([run,jobs[0]!.id,jobs[1]!.id])
    expect(jobs.map(j=>j.result)).toEqual(Array(3).fill(expect.objectContaining({report:'AC-73'})))
  }
})

it('resumes the same child thread across turns without replaying materials and keeps each result',async()=>{
  let id='',phase=0,thread=''
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      if(!phase){expect(req.threadId).toBeUndefined();return 'first'}
      expect(req.threadId).toBe(thread)
      expect(req.archiveOnComplete).toBeFalsy()
      expect(req.input).toContain('second question')
      return 'second'
    }
    if(!phase) id=(await use(req,'direct_delegate',{tasks:[{task:'first question',files:[]}]}))[0].id
    else{
      const answer=await use(req,'assistant_message',{id,message:'second question'})
      expect(answer[0].assistantId).toBe(id)
      expect(answer[0].result.report).toBe('second')
    }
    return 'OK'
  })
  await f.settle(f.send('ask'))
  thread=f.h.store.get<import('../src/work.ts').WorkItem>('work',id)!.threadId!
  phase=1
  await f.settle(f.send('continue'))
  expect(f.h.store.get<import('../src/work.ts').WorkItem>('work',id)?.result).toMatchObject({report:'first'})
  const latest=f.h.work.list().findLast(j=>j.assistantId===id)!
  expect(latest.id).not.toBe(id)
  expect(latest.threadId).toBe(thread)
})

it('expands the installed role at dispatch and enforces the role tool grant in the dispatcher',async()=>{
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      expect(req.model).toBe('review-model')
      expect(req.options?.effort).toBe('low')
      expect(req.tools?.map(tool=>tool.name)).toEqual(['direct_read','tool_result'])
      expect(req.instructions).toContain('Review exactly the selected facts.')
      expect((await req.onTool!('direct_delegate',{tasks:[{task:'x',files:[]}]},'forged')).success).toBe(false)
      return 'role ok'
    }
    const result=await use(req,'direct_delegate',{tasks:[{template:'audit@1.0.0',task:'inspect',files:[]}]})
    expect(result[0],result[0].error).toMatchObject({state:'completed'})
    return result[0].result.report
  },{prompts:{skills:{audit:'Review exactly the selected facts.'}}})
  const {sealWorkerTemplate}=await import('../src/worker-templates.ts')
  const manifest=sealWorkerTemplate({apiVersion:1,type:'worker-template',id:'audit',version:'1.0.0',label:'Audit',
    description:'Audit facts',instructions:'Inspect.',requirements:{capabilities:[],tools:[]},examples:[],acceptance:['accurate'],
    source:{name:'local',url:'https://example.org/audit',license:'MIT'},model:'review-model',effort:'low',tools:['direct_read'],skills:['audit']})
  f.h.store.put('worker-template','audit@1.0.0',{manifest,installedAt:new Date().toISOString()})
  await f.settle(f.send('role'))
})

it('forks the active parent thread explicitly and closes recursive forks',async()=>{
  let parent=''
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      expect(req.forkFromThreadId).toBe(parent)
      expect(req.threadId).toBeUndefined()
      const denied=await req.onTool!('direct_delegate',{tasks:[{task:'again',files:[],fork:true}]},'again')
      expect(denied.success).toBe(false)
      return 'fork ok'
    }
    parent=f.h.store.get<import('../src/chat.ts').ChatConversation>('chat-conversation',f.c.id)!.directSession!.threadId!
    const a=await use(req,'direct_delegate',{tasks:[{task:'read prior turn',files:[],fork:true}]})
    return a[0].result.report
  })
  await f.settle(f.send('fork'))
})

it('keeps a stopped assistant across a host restart and resumes only when its owner selects it',async()=>{
  let agentId='',originalThread=''
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      await new Promise<void>((_,reject)=>req.signal!.addEventListener('abort',()=>reject(Error('stopped')),{once:true}))
    }else if(JSON.parse(req.input).message==='start'){
      await use(req,'direct_delegate',{tasks:[{task:'wait',files:[]}]})
    }else{
      const result=await req.onTool!('assistant_message',{id:agentId,message:'silently restart'},randomUUID())
      expect(result.success).toBe(false)
      expect(result.contentItems[0]?.text).toMatch(/only the user|Unknown assistant/)
    }
    return 'done'
  })
  const run=f.send('start')
  await f.wait(()=>!!f.h.work.list('direct:'+run).find(j=>j.kind==='agent')?.threadId)
  const child=f.h.work.list('direct:'+run).find(j=>j.kind==='agent')!
  agentId=child.id
  originalThread=child.threadId!
  await f.h.chat.stopAssistant(f.c.id,'owner',run,agentId)
  await f.settle(run)
  await f.settle(f.send('let a model try'))
  const other=f.h.chat.create('owner',undefined,'direct')
  await f.settle(f.h.chat.send(other.id,'owner',{text:'other session',clientMessageId:randomUUID()}).runId)
  const config=f.h.config
  await f.close()
  let continuations=0
  const h=new Runtime(config,{model:{async run(req){
    expect(req.role).toBe('subagent')
    expect(req.threadId).toBe(originalThread)
    expect(req.resumeArchived).toBe(true)
    continuations++
    return {threadId:originalThread,turnId:randomUUID(),text:'user resumed the stopped investigation'}
  }}})
  cleanup.push(()=>h.close())
  const input={text:'resume now',clientMessageId:randomUUID(),resumeAssistantId:agentId}
  const next=h.chat.send(f.c.id,'owner',input).runId
  expect(h.chat.send(f.c.id,'owner',input).duplicate).toBe(true)
  await vi.waitFor(async()=>{
    await h.tick()
    expect(h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('user resumed the stopped investigation')
  },{timeout:10000})
  expect(continuations).toBe(1)
  expect(h.work.list('direct:'+run).find(j=>j.id===agentId)).toMatchObject({userStopped:true,state:'cancelled'})
  expect(h.work.list('direct:'+next)).toMatchObject([{assistantId:agentId,threadId:originalThread}])
})

it('applies one shared turn budget atomically across all delegation levels',async()=>{
  const f=fixture(async req=>{
    const input=JSON.parse(req.input)
    if(input.task==='leaf')return 'leaf done'
    if(input.task==='parent'){
      const rejected=await req.onTool!('direct_delegate',{tasks:[{task:'too many one',files:[]},{task:'too many two',files:[]}]},randomUUID())
      expect(rejected.success).toBe(false)
      expect(rejected.contentItems[0]?.text).toMatch(/shared assistant task budget/)
    }
    const [child]=await use(req,'direct_delegate',{tasks:[{task:input.task?'leaf':'parent',files:[]}]})
    return child.result.report
  },{execution:{direct:{assistantMaxTasks:2},workers:[]}})
  const run=f.send('limited turn')
  await f.settle(run)
  expect(f.h.work.countAgents('direct:'+run)).toBe(2)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('leaf done')
})

it('steers a running child exactly once when a tool delivery is retried',async()=>{
  const ready=gateForSibling(),finish=gateForSibling()
  const received:string[]=[]
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      req.onActive?.({async interrupt(){},async steer(text){received.push(text)}})
      ready.resolve()
      await finish.promise
      return 'received'
    }
    if(JSON.parse(req.input).completed)return 'collected'
    const [job]=await use(req,'direct_delegate',{background:true,tasks:[{task:'wait for feedback',files:[]}]})
    await ready.promise
    try {
      for(let i=0;i<2;i++){
        const delivered=await req.onTool!('assistant_message',{id:job.id,message:'check the second section'},'same-delivery')
        expect(delivered.success).toBe(true)
      }
    }finally{finish.resolve()}
    await vi.waitFor(()=>expect(f.h.work.list().find(j=>j.id===job.id)?.state).toBe('completed'))
    const late=await req.onTool!('assistant_message',{id:job.id,message:'check the second section'},'same-delivery')
    expect(late.success).toBe(true)
    expect(JSON.parse(late.contentItems[0]!.text!)).toMatchObject({delivered:true,state:'completed'})
    return 'done'
  })
  await f.settle(f.send('deliver twice with one operation key'))
  expect(received).toEqual(['check the second section'])
  expect(f.h.work.list().filter(j=>j.kind==='agent')).toHaveLength(1)
})

it('retains the original delegation depth when the user directly selects a third-level child',async()=>{
  let deepest=''
  const f=fixture(async req=>{
    const input=JSON.parse(req.input)
    if(input.followup){
      expect(req.tools?.some(tool=>tool.name==='direct_delegate')).toBe(false)
      return 'still at maximum depth'
    }
    const level=Number(input.task ?? 0)
    if(level===3)return 'found'
    const [child]=await use(req,'direct_delegate',{tasks:[{task:String(level+1),files:[]}]})
    if(level===2)deepest=child.id
    return child.result.report
  })
  await f.settle(f.send('nested'))
  const other=f.h.chat.create('owner',undefined,'direct')
  expect(()=>f.h.chat.send(other.id,'owner',{text:'test',clientMessageId:randomUUID(),resumeAssistantId:deepest})).toThrow('Assistant not found')
  await f.settle(f.h.chat.send(f.c.id,'owner',{text:'continue',clientMessageId:randomUUID(),resumeAssistantId:deepest}).runId)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('still at maximum depth')
})

it('joins nested background children and delivers their reports to the spawning assistant',async()=>{
  let leafFinished=false
  const f=fixture(async req=>{
    const input=JSON.parse(req.input)
    if(req.role!=='subagent'){
      const [parent]=await use(req,'direct_delegate',{tasks:[{task:'parent',files:[]}]})
      return parent.result.report
    }
    if(input.completed){
      expect(leafFinished).toBe(true)
      expect(JSON.stringify(input.completed)).toContain('leaf evidence')
      return 'verified by original parent'
    }
    if(input.task==='parent'){
      const [job]=await use(req,'direct_delegate',{background:true,tasks:[{task:'leaf',files:[]}]})
      expect(['starting','running']).toContain(job.state)
      return 'parent first answer'
    }
    await new Promise(done=>setTimeout(done,70))
    leafFinished=true
    return 'leaf evidence'
  })
  await f.settle(f.send('background'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified by original parent')
})

it.runIf(process.platform==='darwin')('checks out staged and unstaged parent edits for a grandchild and integrates through both owners',async()=>{
  const f=projectFixture(async req=>{
    const {task}=JSON.parse(req.input)
    if(task==='leaf'){
      const shell=await use(req,'workspace_shell',{command:"test \"$(git show :shared)\" = staged && test \"$(cat shared)\" = unstaged && cp shared nested.txt"})
      expect(shell.exitCode,shell.output).toBe(0)
      return 'nested output'
    }
    if(task==='parent'){
      const schema=JSON.stringify(req.tools?.find(t=>t.name==='direct_delegate')?.inputSchema)
      for(const field of ['createFiles','inputs','snapshotOnly','after'])expect(schema).toContain('"'+field+'"')
      expect(schema).toContain('"localFileAccess"')
      expect(schema).not.toContain('workspaceTask')
    }
    const setup=await use(req,'workspace_shell',{command:task==='parent'
      ? 'test "$(git show :shared)" = staged && echo unstaged > shared'
      : 'echo staged > shared && git add shared && echo root-working > shared'})
    expect(setup.exitCode,setup.output).toBe(0)
    const [child]=await use(req,'direct_delegate',{tasks:[{task:task?'leaf':'parent'}]})
    expect(child.state,child.error).toBe('completed')
    const id=child.result.workspace.changeSetId
    expect((await use(req,'job_control',{action:'recover',id})).status).toBe('submitted')
    const command=task?'test -f nested.txt && test "$(git show :shared)" = staged':'test -f nested.txt && test "$(cat shared)" = unstaged'
    const result=await use(req,'job_control',{action:'integrate',id,testCommand:command})
    expect(result.status).toBe('integrated')
    return 'integrated'
  })
  execFileSync('git',['init','-q'],{cwd:f.source})
  writeFileSync(join(f.source,'shared'),'base\n')
  execFileSync('git',['add','shared'],{cwd:f.source})
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.org','commit','-qm','initial'],{cwd:f.source})
  f.h.chat.setApprovalMode('owner','full')
  const run=f.send('integrate tree')
  await vi.waitFor(async()=>{
    await f.h.tick()
    expect(f.state(run),String(f.state(run)?.error ?? '')).toMatchObject({state:'done'})
  },{timeout:90000})
  expect(readFileSync(join(f.cwd,'nested.txt'),'utf8')).toBe('unstaged\n')
  expect(readFileSync(join(f.source,'shared'),'utf8')).toBe('base\n')
  expect(existsSync(join(f.source,'nested.txt'))).toBe(false)
},100000)

const adaptive = { execution: { direct: { assistantScheduling: 'adaptive' }, workers: [] } }
function gateForSibling() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it('keeps Code Mode background jobs and their dependents alive after the program returns', async () => {
  const returned = gateForSibling()
  const completed: string[] = []
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      const {task} = JSON.parse(request.input)
      await returned.promise
      await use(request,'todo_write',{items:[{id:'check',title:'Check persistence after launch'}]})
      await use(request,'report_checkpoint',{report:task+' saved evidence'})
      completed.push(task)
      return task+' complete'
    }
    const pending = await use(request,'code_mode',{source:`return await tools.direct_delegate({
      background:true,tasks:[{key:"first",task:"first",files:[]},{after:["first"],task:"second",files:[]}]
    });`})
    const jobs = JSON.parse(pending.contentItems[0].text)
    expect(jobs).toHaveLength(2)
    returned.resolve()
    for (const job of jobs) {
      expect((await use(request,'job_control',{action:'wait',id:job.id})).state).toBe('completed')
    }
    return 'Background jobs completed'
  })
  await f.settle(f.send('Verify Code Mode delegate lifecycle',true))
  expect(completed).toEqual(['first','second'])
})

it('can stop an admitted Code Mode assistant explicitly while retaining its saved evidence', async () => {
  const returned=gateForSibling(), checkpointed=gateForSibling()
  let agentId=''
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      await returned.promise
      await use(request,'report_checkpoint',{report:'Evidence located before cancellation',sources:['paper section 4']})
      checkpointed.resolve()
      await new Promise<void>((_,reject)=>{
        const signal=request.signal!
        if(signal.aborted)reject(signal.reason)
        else signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
      })
      return 'Should stop'
    }
    const result=await use(request,'code_mode',{source:`return await tools.direct_delegate({
      background:true,tasks:[{task:"save evidence and wait",files:[]}]
    });`})
    const [job]=JSON.parse(result.contentItems[0].text)
    agentId=job.id
    returned.resolve()
    const stopped=await use(request,'job_control',{id:agentId,action:'wait'})
    expect(stopped.state).toBe('cancelled')
    return 'Assistant stopped'
  })
  const run=f.send('Verify explicit stop after background admission',true)
  await f.wait(()=>!!agentId)
  await checkpointed.promise
  await f.h.chat.stopAssistant(f.c.id,'owner',run,agentId)
  await f.settle(run)
  expect(f.h.store.get<any>('work',agentId)).toMatchObject({state:'cancelled',userStopped:true,
    reportCheckpoints:[{report:'Evidence located before cancellation',sources:['paper section 4']}],
  })
})

it('offers assistants by default and permits a single answer on adaptive turns', async () => {
  const f = fixture(async request => {
    const {allowSubagents} = JSON.parse(request.input)
    expect(allowSubagents).toBe(true)
    expect(request.tools?.some(tool => tool.name === 'direct_delegate')).toBe(true)
    expect(request.instructions).toContain('independently verifiable')
    return 'LB-417'
  }, adaptive)
  for (const allow of [undefined, true] as const) {
    const clientMessageId=randomUUID(),text='Locker LB-417 was assigned. Which locker?'
    const run = f.send(text, allow, clientMessageId)
    expect(f.h.chat.send(f.c.id,'owner',{text,clientMessageId})).toEqual({runId:run,duplicate:true})
    await f.settle(run)
    expect(f.h.work.list('direct:'+run)).toHaveLength(0)
  }
  expect(f.calls).toHaveLength(2)
})

it('reads the ordinary chat window and each assistant from its own model call', async () => {
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      request.onUsage?.({id:'child',inputTokens:25,contextWindowTokens:1024})
      return 'Child checked'
    }
    request.onUsage?.({id:'first',inputTokens:23,cachedInputTokens:0})
    await use(request,'direct_delegate',{tasks:[{task:'Check independently',files:[]}]})
    request.onModel?.('provider-resolved-model-name')
    request.onUsage?.({id:'last',inputTokens:120,cachedInputTokens:30,contextWindowTokens:8192})
    return 'Both done'
  })
  const run = f.send('Ask an assistant')
  await f.settle(run)
  const root = f.h.chat.contextUsage(f.c.id, 'owner')
  expect(root).toMatchObject({inputTokens:120,cachedInputTokens:30,capacity:8192,previous:false,composition:{tools:expect.any(Number)}})
  const child = f.h.chat.teamContext(f.c.id, 'owner').find(row => row.role === 'subagent')
  expect(child).toMatchObject({agentId:f.h.direct.assistants(run)[0]!.id,inputTokens:25,cachedInputTokens:null,capacity:1024,composition:{system:expect.any(Number)}})
  const other = f.h.chat.create('owner',undefined,'direct')
  expect(f.h.chat.contextUsage(other.id,'owner')).toMatchObject({inputTokens:null,cachedInputTokens:null,composition:null})
  expect(f.h.chat.teamContext(other.id,'owner')).toHaveLength(0)
  expect(() => f.h.chat.contextUsage(other.id,'owner',root.activity!)).toThrow('Context record not found')
})

it('sums each model step once per timeline, keeping latest windows and missing cache telemetry separate', async () => {
  const f = fixture(async request => {
    if (JSON.parse(request.input).message === 'Next run') {
      request.onUsage?.({id:'first',inputTokens:90,outputTokens:9})
      return 'Another result'
    }
    if (request.role === 'subagent') {
      request.onUsage?.({id:'child',inputTokens:100,cachedInputTokens:20,outputTokens:7})
      return 'Reviewed'
    }
    request.onUsage?.({id:'first',inputTokens:200,cachedInputTokens:50})
    request.onUsage?.({id:'first',inputTokens:200,cachedInputTokens:50,outputTokens:10})
    await use(request,'direct_delegate',{tasks:[{task:'Review',files:[]}]})
    request.onUsage?.({id:'last',inputTokens:700,cachedInputTokens:630,outputTokens:13})
    return 'Done'
  })
  const run = f.send('Ask a reviewer')
  await f.settle(run)
  const stats = f.h.chat.timelineContext(f.c.id,'owner',run)
  expect(stats).toMatchObject({totalTokens:1030,cachePercent:70,uncachedInputTokens:300,partial:false})
  expect(stats.windows.map(w => w.inputTokens).sort((a,b) => a! - b!)).toEqual([100,700])
  const next = f.send('Next run')
  await f.settle(next)
  expect(f.h.chat.timelineContext(f.c.id,'owner',next)).toMatchObject({
    totalTokens:99, cachePercent:null, uncachedInputTokens:null, partial:false,
    windows:[{role:'direct',inputTokens:90}],
  })
  expect(f.h.chat.timelineContext(f.c.id,'owner',run)).toEqual(stats)
  expect(f.h.chat.timelineContext(f.c.id,'owner','another-run')).toMatchObject({windows:[],totalTokens:null,cachePercent:null})
  expect(() => f.h.chat.timelineContext(f.c.id,'someone-else',run)).toThrow(/not found/i)
})

it('publishes fresh child context revisions before the team finishes and scopes readings to the selected run', async () => {
  const next=gateForSibling(), finish=gateForSibling()
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      request.onUsage?.({id:'initial',inputTokens:128,contextWindowTokens:1024})
      await next.promise
      request.onUsage?.({id:'later',inputTokens:256,cachedInputTokens:64,contextWindowTokens:1024})
      await finish.promise
      return 'checked'
    }
    await use(request,'direct_delegate',{tasks:[{task:'Watch live context',files:[]}]})
    return 'done'
  })
  const {h,c}=f,run=f.send('Watch the team')
  const call=()=>h.chat.view(c.id,'owner').calls.find(row=>row.runId===run&&row.kind==='subagent')
  try {
    await f.wait(()=>call()?.usageRevision===1)
    const revision=h.chat.revision(c.id,'owner')
    expect(h.chat.teamContext(c.id,'owner',run)[0]).toMatchObject({state:'running',inputTokens:128,capacity:1024})
    expect(h.chat.teamContext(c.id,'owner','other-run')).toEqual([])
    next.resolve()
    await f.wait(()=>call()?.usageRevision===2)
    expect(h.chat.revision(c.id,'owner')).toBeGreaterThan(revision)
    expect(h.chat.teamContext(c.id,'owner',run)[0]).toMatchObject({state:'running',inputTokens:256,cachedInputTokens:64,capacity:1024})
  } finally {next.resolve();finish.resolve()}
  await f.settle(run)
})

it('keeps the measured context visible while a follow-up awaits its first model usage report', async () => {
  const gate=gateForSibling()
  const f=fixture(async request=>{
    const followup=!!request.threadId
    if(followup)await gate.promise
    request.onUsage?.({id:'usage',inputTokens:followup?180:120,cachedInputTokens:30,contextWindowTokens:8192})
    return 'Done'
  })
  await f.settle(f.send('First question'))
  const first=f.h.chat.contextUsage(f.c.id,'owner')
  expect(first.inputTokens).toBe(120)
  const followup=f.send('Follow-up question')
  try {
    await f.wait(()=>f.calls.length===2)
    // The current call already has its input composition but no model measurement.
    const activity=f.h.chat.view(f.c.id,'owner').calls.find(call=>call.kind==='direct'&&call.runId===followup)!.id
    expect(f.h.chat.contextUsage(f.c.id,'owner',activity)).toMatchObject({inputTokens:null,composition:{conversation:expect.any(Number)}})
    expect(f.h.chat.contextUsage(f.c.id,'owner')).toEqual({...first,previous:true})
  } finally {gate.resolve()}
  await f.settle(followup)
  expect(f.h.chat.contextUsage(f.c.id,'owner')).toMatchObject({inputTokens:180,capacity:8192,previous:false})
})

it('updates effort for the next Direct message without changing the model or native thread', async () => {
  const f=fixture(async()=> 'Done')
  const {h,c}=f
  const model='explicit-model'
  const setup=h.chat.chooseDirectModel(c.id,'owner',{backendId:'codex',model,effort:'low'})
  expect(setup).toMatchObject({id:c.id,model,effort:'low'})
  const first=f.send('First question')
  expect(h.chat.chooseDirectModel(c.id,'owner',{backendId:'codex',effort:'high'})).toMatchObject({id:c.id,model,effort:'high'})
  const second=f.send('Second question')
  await f.settle(first)
  await f.settle(second)
  expect(f.calls.map(call=>call.options?.effort)).toEqual(['low','high'])
  expect(f.calls[0]?.model).toBe(model)
  expect(f.calls[1]?.threadId).toBeTruthy()
  expect(h.chat.chooseDirectModel(c.id,'owner',{backendId:'codex',effort:null})).toMatchObject({id:c.id,model,effort:null})
  await f.settle(f.send('Third question'))
  expect(f.calls[2]).toMatchObject({threadId:f.calls[1]?.threadId,options:{effort:null}})
  expect(h.settings.current().config.execution.router?.effort).toBeUndefined()
})

it('explains how to delegate without files in the tool description and missing-file response', async () => {
  const f = fixture(async request => {
    if (request.role === 'subagent') return 'Ready'
    const tool = request.tools?.find(tool => tool.name === 'direct_delegate')
    expect(tool?.description).toContain('"inputs": [], "snapshotOnly": true')
    const args = (files: string[]) => ({ tasks: [{ task: 'Confirm readiness', files }] })
    const rejected = await request.onTool!('direct_delegate', args(['missing.txt']), randomUUID())
    expect(rejected.success).toBe(false)
    expect(rejected.contentItems[0]?.text).toMatch(/This workspace file is unavailable\..*"inputs": \[\], "snapshotOnly": true/)
    const [assistant] = await use(request, 'direct_delegate', args([]))
    expect(assistant.result.report).toBe('Ready')
    return 'Done'
  })
  const run = f.send('Start an assistant', true)
  await f.settle(run)
  expect(f.h.work.list('direct:' + run)).toHaveLength(1)
})

it('delivers ordinary siblings once, and certifies exact quotes against their granted original snapshots', async () => {
  const gate = gateForSibling()
  const contents = 'Signed: Inez approved 12 percent.'
  let delivered = false
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      const input = JSON.parse(r.input)
      if (input.task === 'second') { await gate.promise; return 'second normal result' }
      expect(input.files).toEqual([{path:'signed.txt',revision:fileDigest(contents),text:contents}])
      return JSON.stringify({report:'12 percent',evidence:[
        {path:'signed.txt',quote:'Inez approved 12 percent.'}, {path:'signed.txt',quote:'45 percent'},
        {path:'different.txt',quote:'Inez approved 12 percent.'}]})
    }
    const [first, second] = await use(r,'direct_delegate',{tasks:[{task:'first',files:['signed.txt']},{task:'second',files:[]}]})
    delivered = true
    expect(first.result.evidence).toEqual([{path:'signed.txt',revision:fileDigest(contents),quote:'Inez approved 12 percent.'}])
    expect(second.result.report).toBe('second normal result')
    return 'final'
  }, adaptive)
  writeFileSync(join(f.cwd,'signed.txt'),contents)
  const run = f.send('Check the sources', true)
  try {
    await f.wait(() => f.h.work.list('direct:'+run).some(j => j.state === 'completed'))
    expect(delivered).toBe(false)
    writeFileSync(join(f.cwd,'signed.txt'),'Changed after capture')
  } finally { gate.resolve() }
  await f.settle(run)
  expect(f.calls.filter(r => r.role !== 'subagent')).toHaveLength(1)
})

it('runs eight assistants in one batch and rejects a ninth while they are active',async()=>{
  const finish=gateForSibling()
  const running=new Set<string>()
  const f=fixture(async request=>{
    const input=JSON.parse(request.input)
    if(request.role==='subagent'){
      running.add(input.task)
      await finish.promise
      return input.task
    }
    if(input.completed)return 'All eight completed'
    const tasks=Array.from({length:9},(_,i)=>({task:'assistant '+(i+1),files:[]}))
    const schema=request.tools!.find(tool=>tool.name==='direct_delegate')!.inputSchema as any
    expect(schema.properties.tasks.maxItems).toBe(8)
    expect((await request.onTool!('direct_delegate',{tasks,background:true},randomUUID())).success).toBe(false)
    expect(f.h.work.list('direct:'+request.activity!.triggerId)).toHaveLength(0)
    const accepted=await use(request,'direct_delegate',{tasks:tasks.slice(0,8),background:true})
    expect(accepted).toHaveLength(8)
    await expect(use(request,'direct_delegate',{tasks:tasks.slice(8),background:true})).rejects.toThrow('concurrency limit')
    expect(f.h.work.list('direct:'+request.activity!.triggerId)).toHaveLength(8)
    return 'Eight started'
  })
  const run=f.send('Start eight independent background assistants',true)
  try{
    await f.wait(()=>running.size===8)
    expect(f.h.work.list('direct:'+run).filter(job=>job.state==='running')).toHaveLength(8)
  }finally{finish.resolve()}
  await f.settle(run)
  expect(f.h.work.list('direct:'+run).filter(job=>job.state==='completed')).toHaveLength(8)
})
it('admits a Direct batch in full, including a replayed child when the remaining slots are limited', async () => {
  const gate = gateForSibling(), started: string[] = []
  const f = fixture(async r => {
    const input = JSON.parse(r.input)
    if (r.role === 'subagent') {
      started.push(input.task)
      await gate.promise
      return input.task
    }
    if (input.completed) return 'finished'
    const dispatch = (...names: string[]) => use(r, 'direct_delegate', {
      tasks: names.map(task => ({task, files: []})), background: true,
    })
    try {
      const [held] = await dispatch('held')
      await expect(dispatch('extra', 'overflow')).rejects.toThrow('concurrency limit')
      expect(f.h.work.list('direct:' + r.activity!.triggerId).map(job => job.id)).toEqual([held.id])
      const mixed = await dispatch('held', 'accepted')
      expect(mixed.map((job: {id:string}) => job.id)).toEqual([held.id, expect.any(String)])
    } finally { gate.resolve() }
    return 'joining'
  }, { work: { maxAgents: 2 } })
  const id = f.send('Check batch admission', true)
  try { await f.settle(id) } finally { gate.resolve() }
  expect(started.sort()).toEqual(['accepted', 'held'])
})

it.each(['conflict','blocked','dependency','failure'])('returns %s before a slow sibling, retaining both accepted parent replies', async reason => {
  const gate = gateForSibling()
  let firstDelivery = false, slowId = ''
  const f = fixture(async r => {
    const input = JSON.parse(r.input)
    if (r.role === 'subagent') {
      if (input.task === 'slow') { await gate.promise; return 'late evidence' }
      if (reason === 'failure') throw Error('source offline')
      return JSON.stringify({report:'parent action needed',attention:reason})
    }
    if (!input.completed) {
      const [fast,slow] = await use(r,'direct_delegate',{tasks:[{task:'fast',files:[]},{task:'slow',files:[]}]})
      if (reason === 'failure') expect(fast).toMatchObject({state:'failed',error:expect.stringContaining('source offline')})
      else expect(fast.result.attention).toBe(reason)
      expect(slow).toMatchObject({pending:true,state:'running'})
      slowId = slow.id
      firstDelivery = true
      return 'interim only'
    }
    expect(input.completed).toHaveLength(1)
    expect(input.completed[0]).toMatchObject({id:slowId,result:{report:'late evidence'}})
    return 'final with late evidence'
  }, adaptive)
  const run = f.send('Check both assignments', true)
  try {
    await f.wait(() => firstDelivery)
    await f.wait(()=>f.h.chat.view(f.c.id,'owner').messages.some(m=>m.role==='assistant'&&m.status==='complete'))
    expect(f.h.chat.view(f.c.id,'owner').messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual(['interim only'])
    expect(f.state(run)?.state).toBe('running')
    expect(f.h.store.get<any>('chat-run',run).directCheckpoint.effect).toBe('direct_delegate')
  } finally { gate.resolve() }
  await f.settle(run)
  expect(f.h.chat.view(f.c.id,'owner').messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['interim only','final with late evidence'])
  expect(f.calls.filter(r => r.role !== 'subagent')).toHaveLength(2)
})

it('delivers a complete background group while an unrelated group is pending', async () => {
  const gate = gateForSibling()
  let notified = false, slowId = ''
  const f = fixture(async r => {
    const input = JSON.parse(r.input)
    if (r.role === 'subagent') {
      if (input.task === 'slow') await gate.promise
      return input.task
    }
    if (!input.completed) {
      const [slow] = await use(r,'direct_delegate',{tasks:[{task:'slow',files:[]}],background:true})
      slowId = slow.id
      await use(r,'direct_delegate',{tasks:[{task:'A',files:[]},{task:'B',files:[]}],background:true})
      return 'waiting'
    }
    if (input.pendingAssistants) {
      expect(input.pendingAssistants).toEqual([slowId])
      expect(input.completed.map((j: {result:{report:string}}) => j.result.report)).toEqual(['A','B'])
      notified = true
      return 'interim'
    }
    expect(input.completed.map((j: {id:string}) => j.id)).toEqual([slowId])
    return 'done'
  }, adaptive)
  const run = f.send('Independent batches', true)
  try { await f.wait(() => notified) } finally { gate.resolve() }
  await f.settle(run)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('done')
})

it('preserves unstructured reports and rejects quotes from proposed or unassigned versions', () => {
  const files = [{path:'draft',revision:'new',text:'hello'}]
  expect(assistantReport('normal report',files)).toEqual({report:'normal report'})
  expect(assistantReport('{"unexpected":1}',files)).toEqual({report:'{"unexpected":1}'})
  expect(assistantReport('{"report":"one","evidence":[{"path":"draft","quote":"hello"}]}',files)).toEqual({report:'one'})
  expect(needsParent({state:'completed',result:{report:'contains the word conflict'}})).toBe(false)
})

it('forwards an older background conflict while the parent is waiting on a different batch', async () => {
  const startConflict = gateForSibling(), finishSlow = gateForSibling()
  let parentSawConflict = false, conflictId = '', slowId = ''
  const f = fixture(async r => {
    const input = JSON.parse(r.input)
    if (r.role === 'subagent') {
      if (input.task === 'earlier') {
        await startConflict.promise
        return JSON.stringify({report:'source has conflicting versions',attention:'conflict'})
      }
      startConflict.resolve()
      await finishSlow.promise
      return 'later job completed'
    }
    if (input.completed) {
      expect(input.completed.map((j: {id:string}) => j.id)).toEqual([slowId])
      return 'final'
    }
    const [earlier] = await use(r,'direct_delegate',{background:true,tasks:[{task:'earlier',files:[]}]})
    conflictId = earlier.id
    const [slow, conflict] = await use(r,'direct_delegate',{tasks:[{task:'later',files:[]}]})
    expect(slow.pending).toBe(true)
    slowId = slow.id
    expect(conflict).toMatchObject({id:conflictId,fromBackground:true,result:{attention:'conflict'}})
    parentSawConflict = true
    return 'await remaining work'
  }, adaptive)
  const run=f.send('Two overlapping batches',true)
  try {
    await f.wait(() => f.h.work.list('direct:'+run).some(j => j.id===conflictId && j.state==='completed'))
    await new Promise(resolve => setImmediate(resolve))
    expect(parentSawConflict).toBe(true)
  } finally { startConflict.resolve(); finishSlow.resolve() }
  await f.settle(run)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('final')
})
it.skipIf(process.platform !== 'darwin')('reads the selected terminal and opens an agent PTY through direct tool dispatch', async () => {
  const f = fixture(async r => {
    const terminal = (input: unknown) => use(r, 'workspace_terminal', input)
    const visible = await terminal({action:'read'})
    expect(visible.text).toContain('DIRECT=221')
    const session = await terminal({action:'open',label:'tests'})
    const result = await terminal({action:'run',sessionId:session.id,command:'printf "done" > direct-result'})
    expect(result.id).toBe(session.id)
    return 'Finished.'
  })
  f.h.chat.setApprovalMode('owner','full')
  const scope = await f.h.chat.prepareTerminal(f.c.id,'owner')
  const user = f.h.terminals.open(scope,'user',randomUUID())
  f.h.terminals.write(scope,user.id,'echo DIRECT=$((13*17))\r',randomUUID())
  await f.wait(() => f.h.terminals.list(scope).sessions.length===1)
  await expect.poll(async()=>await f.h.terminals.agent(scope,{action:'read'})).toMatchObject({text:expect.stringContaining('DIRECT=221')})
  await f.settle(f.send('Read the terminal and run a check in your own terminal'))
  await expect.poll(()=>existsSync(join(f.cwd,'direct-result'))).toBe(true)
  expect(f.h.terminals.list(scope).selectedId).toBe(user.id)
})

it.skipIf(process.platform === 'win32')('prepares one managed workspace when the terminal opens before the first direct turn', async () => {
  const f=projectFixture(async r=>{
    const file=await use(r,'direct_read',{path:'prepared.txt'})
    expect(file.text).toContain('prepared once')
    return 'Workspace checked.'
  }, cwd=>({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',
    workspace:{mode:'directory',prepare:{command:'/bin/sh',args:['-c','echo "prepared once" >> prepared.txt']}}}]}))
  const [one,two]=await Promise.all([f.h.chat.prepareTerminal(f.c.id,'owner'),f.h.chat.prepareTerminal(f.c.id,'owner')])
  expect(one.cwd).toBe(two.cwd)
  expect(one.cwd).not.toBe(f.source)
  expect(f.h.chat.workbenchRoot(f.c.id,'owner')).toBe(one.cwd)
  expect(readFileSync(join(one.cwd,'prepared.txt'),'utf8')).toBe('prepared once\n')
  await f.settle(f.send('Read the prepared file'))
  expect(f.h.chat.workbenchRoot(f.c.id,'owner')).toBe(one.cwd)
})

it.skipIf(process.platform !== 'darwin')('honors a denied terminal command without touching the user session or the filesystem', async () => {
  let dispatched = true
  const f = fixture(async r => {
    const opened=await use(r,'workspace_terminal',{action:'open',label:'review'})
    const result=await r.onTool!('workspace_terminal',{action:'run',sessionId:opened.id,command:'touch must-not-exist'},randomUUID())
    dispatched=result.success
    return 'Checked permission.'
  })
  const run=f.send('Use a separate review terminal')
  const next=()=>f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending')
  await f.wait(()=>next()?.facts.action==='open')
  expect(f.h.terminals.list(f.h.chat.terminalScope(f.c.id,'owner')).sessions).toHaveLength(0)
  f.h.chat.answerApproval(f.c.id,'owner',next()!.id,'accept')
  await f.wait(()=>next()?.facts.action==='run')
  expect(next()!.facts.command).toBe('touch must-not-exist')
  f.h.chat.answerApproval(f.c.id,'owner',next()!.id,'decline')
  await f.settle(run)
  expect(dispatched).toBe(false)
  expect(existsSync(join(f.cwd,'must-not-exist'))).toBe(false)
})

it('runs independent of the Router and Worker pool, preserves its model session, and fences cleanup', async () => {
  const f = fixture(async (r) => {
    expect(r.tools?.some((t) => t.name === 'direct_delegate')).toBe(true)
    expect(JSON.stringify(r.tools?.find(t => t.name === 'job_control')?.inputSchema)).toContain('"report"')
    expect((await r.onTool!('job_control', { action: 'report', id: 'foreign' }, randomUUID())).success).toBe(false)
    return 'Answer ' + JSON.parse(r.input).message
  })
  expect(f.h.chat.readiness().ready).toBe(false)
  expect(f.h.chat.readiness('direct').ready).toBe(true)
  const settings = f.h.settings.current()
  expect(f.h.chat.directModels(undefined, 'owner').map(choice => choice.backend)).toContain('codex')
  const chosen = f.h.chat.chooseDirectModel(undefined, 'owner', { backendId: 'codex', model: 'only-this-thread' })
  expect(chosen).toMatchObject({executionMode: 'direct', model: 'only-this-thread'})
  expect(f.h.chat.view(f.c.id, 'owner').readiness.model).not.toBe('only-this-thread')
  expect(f.h.settings.current()).toEqual(settings)
  const id = randomUUID(),
    a = f.send('first', undefined, id),
    b = f.send('second')
  expect(f.send('first', undefined, id)).toBe(a)
  expect(f.send('first', true, id)).toBe(a)
  expect(() => f.send('Changed text', true, id)).toThrow('identity')
  await f.settle(a)
  await f.settle(b)
  expect(f.calls).toHaveLength(2)
  expect(f.calls[1]!.threadId).toBeTruthy()
  const view = f.h.chat.view(f.c.id, 'owner')
  expect(view.messages.filter((m) => m.role === 'assistant').map((m) => m.text)).toEqual([
    'Answer first',
    'Answer second'
  ])
  expect(view.run?.state).toBe('completed')
  expect(view.workers).toHaveLength(0)
  expect(f.h.store.tickets.list()).toHaveLength(0)
  f.h.chat.react(f.c.id, 'owner', { messageId: view.messages.at(-1)!.id, emoji: '👍', active: true })
  expect(f.h.store.list('chat-pending-reactions')).toHaveLength(0)
  expect(f.h.store.list('worker-assignment')).toHaveLength(0)
  expect(f.h.store.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='router'").get()?.n).toBe(0)
  expect(
    planChatHistory(f.h.store, f.h.config.stateDir, 'scope', 'op', Date.now(), [f.c.id]).sessions
  ).toContainEqual({ threadId: f.calls[1]!.threadId, cwd: f.calls[1]!.cwd })
  expect(f.h.store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(26)
})
it('gives parallel assistants snapshots of uncommitted files and returns revision-bound proposals', async () => {
  const f = projectFixture(async (r) => {
    if (r.role === 'subagent') {
      expect(r.tools?.map((t) => t.name)).not.toContain('workspace_shell')
      expect(r.instructions).toContain('temporary assistant')
      expect(r.instructions).not.toMatch(/chat_status_update|Lifecycle states|multi-agent workspace/)
      const file = await use(r, 'direct_read', { path: 'dirty.txt' })
      expect(file.text).toBe('uncommitted')
      if (r.tools?.some((t) => t.name === 'direct_propose'))
        await use(r, 'direct_propose', {
          path: 'dirty.txt',
          revision: file.revision,
          oldText: 'uncommitted',
          newText: 'suggested'
        })
      return 'reviewed ' + file.revision
    }
    const input = {
      tasks: [
        { task: 'propose', files: ['dirty.txt'], proposeEdits: true },
        { task: 'review', files: ['dirty.txt'] }
      ]
    }
    const jobs = await use(r, 'direct_delegate', input)
    expect(jobs.every((j: { state: string }) => j.state === 'completed')).toBe(true)
    expect(jobs[0].result.proposedEdits[0].revision).toBe(fileDigest('uncommitted'))
    expect(jobs[1].result).toMatchObject({ report: 'reviewed ' + fileDigest('uncommitted'),
      proposedEdits: [{path:'dirty.txt',revision:fileDigest('uncommitted'),newText:'suggested'}],
      workspace: { taskId:jobs[1].id } })
    expect(readFileSync(join(f.cwd,'dirty.txt'),'utf8')).toBe('uncommitted')
    expect((await use(r, 'direct_delegate', input)).map((j: { id: string }) => j.id)).toEqual(
      jobs.map((j: { id: string }) => j.id)
    )
    writeFileSync(join(f.cwd, 'dirty.txt'), 'newer version')
    if (r.tools?.some((t) => t.name === 'direct_edit'))
      expect((await r.onTool!('direct_edit', jobs[0].result.proposedEdits[0], randomUUID())).success).toBe(
        false
      )
    return 'review delivered'
  })
  writeFileSync(join(f.cwd, 'dirty.txt'), 'uncommitted')
  await f.settle(f.send('ask two assistants', true))
  expect(f.calls.filter((r) => r.role === 'subagent')).toHaveLength(2)
  expect(f.h.work.list()).toHaveLength(2)
  expect(readFileSync(join(f.cwd, 'dirty.txt'), 'utf8')).toBe('newer version')
})
it('delivers a batch of long report previews inline with sources and seekable section offsets', async () => {
  const report = '结论🍊'.repeat(165) + '\n## 复核依据\n' + '记录'.repeat(700)
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      await use(request, 'report_checkpoint', {report:'核对过原文', sources:['paper#p3'], unresolved:'时间范围'})
      return report
    }
    const jobs = await use(request,'direct_delegate',{tasks:['甲','乙','丙'].map(task=>({task,files:[]}))})
    expect(jobs).toHaveLength(3)
    for (const job of jobs) {
      expect(job.result.lastCheckpoint).toEqual({sources:['paper#p3'],unresolved:'时间范围'})
      const [section] = job.result.sections
      expect(section.title).toBe('复核依据')
      const page = await use(request,'job_control',{action:'report',id:job.id,offset:section.offset,limit:12})
      expect(page.result.text).toMatch(/^## 复核依据/)
    }
    return 'Checked'
  })
  await f.settle(f.send('Compare the reports',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Checked')
})

it('searches only the assigned snapshot and pages a long assistant report through its original job', async () => {
  const report = 'Finding: timeout is configured here. ' + '观察🍊'.repeat(800) + ' END'
  let originalId: string
  const f = projectFixture(async (r) => {
    if (r.role === 'subagent') {
      const hit = await use(r, 'direct_search', { path: 'config', query: 'timeout', limit: 1 })
      expect(hit.matches).toEqual([{ line: 2, text: 'timeout = 2' }])
      expect(hit.revision).toBe(fileDigest('first\ntimeout = 2\ntimeout = 3'))
      const tail = await use(r, 'direct_search', { path: 'config', query: 'timeout', lineOffset: hit.nextLineOffset })
      expect(tail.matches).toEqual([{ line: 3, text: 'timeout = 3' }])
      const refused = await r.onTool!('direct_search', { path: 'secret', query: 'owner' }, randomUUID())
      expect(refused.success).toBe(false)
      return report
    }
    if (JSON.parse(r.input).message === 'another turn') {
      await expect(use(r, 'job_control', { action: 'report', id: originalId, offset: -7 })).rejects.toThrow('outside')
      return 'verified ownership'
    }
    const [job] = await use(r, 'direct_delegate', { tasks: [{ task: 'review', files: ['config'] }] })
    originalId = job.id
    expect(job.result.partial).toBe(true)
    expect(job.result.report).toMatch(/^Finding:/)
    expect(JSON.stringify(job)).not.toContain(' END')
    const chars = Array.from(report)
    expect(job.result.reportCharacters).toBe(chars.length)
    expect(job.result.nextReportOffset).toBe(Array.from(job.result.report).length)
    const page = (offset: number, limit: number) =>
      use(r, 'job_control', { action: 'report', id: job.id, offset, limit }).then(receipt => receipt.result)
    const cursor = job.result.nextReportOffset
    expect((await page(cursor, 5)).text).toBe(chars.slice(cursor, cursor + 5).join(''))
    expect(await page(-7, 7)).toEqual({ text: '观察🍊 END', characters: chars.length, offset: chars.length - 7, nextOffset: null })
    expect((await page(-chars.length - 1, 10_000)).nextOffset).toBe(2048)
    expect((await page(chars.length, 1)).text).toBe('')
    await expect(page(chars.length + 1, 1)).rejects.toThrow('beyond the end')
    let json = '', offset = 0
    for (;;) {
      const next = await use(r, job.result.readResult.tool, { ...job.result.readResult.arguments, offset, limit: 377 })
      expect(next.result.format).toBe('json')
      json += next.result.text
      if (next.result.nextOffset === null) break
      expect(next.result.nextOffset).toBeGreaterThan(offset)
      offset = next.result.nextOffset
    }
    expect(JSON.parse(json)).toEqual({ report, proposedEdits: [], workspace:expect.objectContaining({taskId:job.id}) })
    return 'review complete'
  })
  writeFileSync(join(f.cwd, 'config'), 'first\ntimeout = 2\ntimeout = 3')
  writeFileSync(join(f.cwd, 'secret'), 'owner')
  await f.settle(f.send('review the timeout', true))
  expect(f.calls.filter(request => request.role === 'subagent')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('review complete')
  await f.settle(f.send('another turn', true))
})

it.each([false, true])('pages a saved grandchild report without another activation (planning=%s)', async startPlan => {
  const report = 'Research findings\n' + '证据🍊"\n'.repeat(1600) + '## Evidence\nOriginal citation and conclusion'
  let grandchildResource = ''
  const f = fixture(async request => {
    const { task } = JSON.parse(request.input)
    if (task === 'read the evidence') return report
    if (task === 'coordinate research') {
      expect(request.tools?.find(tool => tool.name === 'resource_read')?.inputSchema.required).toContain('resource')
      expect(request.tools?.some(tool => tool.name === 'job_control')).toBe(false)
      const [job] = startPlan
        ? await use(request, 'direct_delegate', { tasks: [{ task: 'read the evidence', files: [] }] })
        : await use(request, 'assistant_message', { id: 'reader', message: 'read the evidence' })
      expect(job.result).toMatchObject({ partial: true, report: Array.from(report).slice(0, 400).join('') })
      expect(JSON.stringify(job)).not.toContain('Original citation and conclusion')
      const { tool, arguments: args } = job.result.readResult
      grandchildResource = 'job/' + job.id + '/report'
      expect({ tool, arguments: args }).toEqual({ tool: 'resource_read', arguments: { resource: grandchildResource } })
      expect(job.result.nextReportOffset).toBe(job.result.report.length)
      expect(job.result.reportCharacters).toBe(report.length)
      const [section] = job.result.sections
      expect(section).toEqual({title:'Evidence',offset:report.indexOf('## Evidence')})
      const evidence = await use(request, tool, { ...args, offset: section.offset, limit: 30 })
      expect(evidence.text).toMatch(/^## Evidence/)

      let original = '', offset: number | null = 0
      while (offset !== null) {
        const page = await use(request, tool, { ...args, offset, limit: 10000 })
        expect(page.offset).toBe(offset)
        expect(page.nextOffset === null || page.nextOffset > offset).toBe(true)
        original += page.text
        offset = page.nextOffset
      }
      expect(original).toBe(report)
      return startPlan ? report : 'Integrated the original report'
    }
    const [job] = await use(request, 'direct_delegate', { tasks: [{
      task: 'coordinate research', files: [], ...(!startPlan && { template: 'researcher' })
    }] })
    if (startPlan) {
      expect(job.result.readResult.tool).toBe('resource_read')
      const lastPage = await use(request, 'resource_read', { ...job.result.readResult.arguments, offset: report.length - 30 })
      expect(lastPage.text).toBe(report.slice(-30))
    } else expect(job.result.report).toBe('Integrated the original report')
    await expect(use(request, 'resource_read', { resource: grandchildResource })).rejects.toThrow('outside')
    return 'Research complete'
  })
  const { runId } = f.h.chat.send(f.c.id, 'owner', {
    text: 'Assess the research evidence', teamTemplate: startPlan ? undefined : researchTeam,
    startPlan: startPlan || undefined, clientMessageId: randomUUID()
  })
  await f.settle(runId)
  expect(f.h.work.list('direct:' + runId)).toHaveLength(2)
  expect(f.calls).toHaveLength(3)
})

it('returns completed sibling reports when an idle research child times out', async () => {
  const f=fixture(async request=>{
    const {task}=JSON.parse(request.input)
    if(task==='stalled')return new Promise<string>((_,reject)=>{
      request.signal!.addEventListener('abort',()=>reject(request.signal!.reason),{once:true})
    })
    if(task==='evidence')return 'verified source'
    if(task==='coordinate'){
      const jobs=await use(request,'direct_delegate',{tasks:[
        {task:'stalled',files:[]},{task:'evidence',files:[]},
      ]})
      expect(jobs).toMatchObject([
        {state:'failed',error:expect.stringContaining('assistant_no_progress_timeout')},
        {state:'completed',result:{report:'verified source'}},
      ])
      return 'partial synthesis with verified source'
    }
    const [job]=await use(request,'direct_delegate',{tasks:[{task:'coordinate',files:[]}]})
    return job.result.report
  },{execution:{workers:[],direct:{assistantIdleTimeoutMs:150}}})
  await f.settle(f.send('Use available evidence'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('partial synthesis with verified source')
  expect(f.calls).toHaveLength(4)
})

it('preserves completed reports when the coordinator and root both exhaust inference retries', async () => {
  const original='Source-backed report\n'+'完整段落\n'.repeat(950)+'Verified citation at the end.'
  const f=fixture(async request=>{
    const {task}=JSON.parse(request.input)
    if(task==='source')return original
    if(task==='coordinate'){
      await use(request,'direct_delegate',{tasks:[{task:'source',files:[]}]})
      throw new ApiNetworkFailure('connection_timeout','inference')
    }
    const [job]=await use(request,'direct_delegate',{tasks:[{task:'coordinate',files:[]}]})
    expect(job).toMatchObject({state:'failed',result:{partialRecovery:true,attention:'blocked',partial:true}})
    const report=await use(request,'job_control',{id:job.id,action:'report',offset:-30})
    expect(report.result.text).toContain('Verified citation at the end.')
    throw new ApiNetworkFailure('connection_network_failed','inference')
  })
  const run=f.send('Review and summarize')
  await f.wait(()=>f.state(run)?.state==='failed' && !!f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text.includes('Partial results'))
  const message=f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text
  expect(message).toContain('Partial results')
  expect(message).toContain(original)
  expect(f.h.work.list('direct:'+run).filter(job=>job.kind==='agent')).toHaveLength(2)
  expect(f.calls).toHaveLength(3)
})

it('consumes a completed background report without an extra parent turn', async () => {
  const f = fixture(async r => {
    if (r.role === 'subagent') return 'BG-OK'
    const [job] = await use(r, 'direct_delegate', { background: true, tasks: [{ task: 'check', files: [] }] })
    await f.wait(() => f.h.work.list().some(item => item.id === job.id && item.state === 'completed'))
    const read = await use(r, 'job_control', { action: 'report', id: job.id, offset: -2 })
    return read.result.text
  })
  await f.settle(f.send('check in background', true))
  expect(f.calls).toHaveLength(2)
  expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('OK')
})
it.runIf(process.platform === 'darwin')(
  'holds a real sandbox mutation for approval, delivers immutable bytes and cancels a pending approval',
  async () => {
    const f = projectFixture(async (r) => {
      if (JSON.parse(r.input).message === 'stop')
        await use(r, 'workspace_shell', { command: 'touch forbidden' })
      else {
        const file = await use(r, 'direct_read', { path: 'value.txt' })
        const result = await use(r, 'direct_edit', {
          path: 'value.txt',
          revision: file.revision,
          oldText: 'old',
          newText: 'new'
        })
        expect(result.exitCode).toBe(0)
        const delivery = await use(r, 'direct_deliver', { path: 'value.txt' })
        expect(delivery.sha256).toBe(fileDigest('new'))
      }
      return 'complete'
    })
    writeFileSync(join(f.cwd, 'value.txt'), 'old')
    const run = f.send('edit'),
      pending = () => f.h.permissions.forChat(f.c.id).find((a) => a.phase === 'pending')
    await f.wait(() => !!pending())
    expect(readFileSync(join(f.cwd, 'value.txt'), 'utf8')).toBe('old')
    expect(f.h.chat.view(f.c.id, 'owner').run?.state).toBe('waiting')
    f.h.chat.answerApproval(f.c.id, 'owner', pending()!.id, 'accept')
    await f.settle(run)
    const view = f.h.chat.view(f.c.id, 'owner'),
      file = view.deliveries[0]!
    const patch = view.messages.flatMap((m) => m.fileChanges ?? []).find((p) => p.path === 'value.txt')!
    expect(f.h.chat.workerPatch(f.c.id, 'owner', patch.id!).text).toContain('+new')
    const current = await f.h.chat.workbenchFile(f.c.id, 'owner', 'value.txt', patch.id)
    await current.handle.close()
    writeFileSync(join(f.cwd, 'value.txt'), 'changed')
    expect(Buffer.from(f.h.chat.delivery(f.c.id, 'owner', file.id).bytes).toString()).toBe('new')
    const stop = f.send('stop')
    await f.wait(() => !!pending())
    await f.h.chat.cancel(f.c.id, 'owner', stop)
    expect(f.state(stop)?.state).toBe('cancelled')
    expect(existsSync(join(f.cwd, 'forbidden'))).toBe(false)
  }
)
it.each(['openai-chat', 'openai-responses', 'anthropic'] as const)(
  'sends host tools and free text over the retained %s protocol',
  async (kind) => {
    const bodies: any[] = []
    const server = createServer(async (req, res) => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      bodies.push(body)
      const first = bodies.length === 1,
        calling = bodies.length <= 3,
        id = first ? 'call-read' : 'call-artifact-' + bodies.length,
        name = first ? 'direct_read' : 'read_artifact',
        input = first ? { path: 'sample.txt' } : bodies.length === 2
          ? { id: '00000000-0000-4000-8000-000000000000.1' } : { ids: [42] },
        text = 'Observed sample'
      let reply
      if (kind === 'openai-chat') {
        const message = calling
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(input) } }]
            }
          : { role: 'assistant', content: text }
        reply = { choices: [{ finish_reason: calling ? 'tool_calls' : 'stop', message }] }
      } else if (kind === 'openai-responses') {
        reply = {
          status: 'completed',
          output: [
            calling
              ? { type: 'function_call', call_id: id, name, arguments: JSON.stringify(input) }
              : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
          ]
        }
      } else {
        reply = {
          stop_reason: calling ? 'tool_use' : 'end_turn',
          content: [calling ? { type: 'tool_use', id, name, input } : { type: 'text', text }]
        }
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(reply))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    cleanup.push(
      () =>
        new Promise<void>((r) => {
          server.closeAllConnections()
          server.close(() => r())
        })
    )
    const port = (server.address() as { port: number }).port
    const f = projectFixture(undefined, {
      backends: { localapi: { kind, baseUrl: 'http://127.0.0.1:' + port + '/v1', model: 'fixture', defaults: { prompt: 'SHARED_PERSONA_CANARY' } } },
      execution: { backend: 'localapi', direct: { prompt: 'DIRECT_PROFILE_CANARY' }, router: { mode: 'client', prompt: 'TEAM_ROUTER_CANARY' }, workers: [] }
    })
    writeFileSync(join(f.cwd, 'sample.txt'), 'actual file body')
    await f.settle(f.send('inspect sample', true))
    expect(bodies).toHaveLength(4)
    expect(JSON.stringify(bodies[3].messages ?? bodies[3].input)).toContain('invalid_arguments: /ids/0 must be string')
    expect(JSON.stringify(bodies[0].tools)).toContain('read_artifact')
    expect(JSON.stringify(bodies[2].messages ?? bodies[2].input)).toContain('Use a proposal ID returned in this run')
    expect(bodies[0].response_format).toBeUndefined()
    for (const body of bodies) {
      const instructions = body.instructions ?? body.system ?? body.messages[0].content
      expect(instructions).toContain('general-purpose assistant')
      expect(instructions).toContain('DIRECT_PROFILE_CANARY')
      expect(instructions).not.toMatch(/SHARED_PERSONA_CANARY|TEAM_ROUTER_CANARY|chat_status_update|Lifecycle states/)
      expect(JSON.stringify(body.tools)).not.toContain('chat_status_update')
      expect(JSON.stringify(body.tools)).toContain('direct_delegate')
    }
    expect(JSON.stringify(bodies[1].messages ?? bodies[1].input)).toContain('actual file body')
    expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('Observed sample')
    expect(f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'localapi',effort:'high'}).id).toBe(f.c.id)
    await f.settle(f.send('Answer without assistants'))
    const last=bodies.at(-1)
    expect(JSON.stringify(last.tools)).not.toContain('chat_status_update')
    expect(JSON.stringify(last.tools)).toContain('direct_delegate')
    expect(kind==='openai-chat'?last.reasoning_effort:kind==='openai-responses'?last.reasoning?.effort:last.output_config?.effort).toBe('high')
    expect(parseArgs(['--mode', 'direct', '--subagents', '-p', 'inspect'])).toMatchObject({
      mode: 'direct',
      subagents: true
    })
  }
)

it('keeps a completed Markdown report in the transcript while a background follow-up streams, finishes or is cancelled', async () => {
  for (const cancel of [false,true]) {
    const child=gateForSibling(), followup=gateForSibling()
    const report=['# 验证报告', ...Array.from({length:5},(_,i)=>'| 项目 | 结果 |\n| --- | --- |\n| 检查 '+i+' | 通过 |')].join('\n\n')
    const update='后台检查已完成。'
    const f=fixture(async request=>{
      if(request.role==='subagent'){await child.promise;return 'child-only evidence'}
      if(JSON.parse(request.input).completed){
        request.onOutput?.({type:'end',id:'answer',phase:'answer',text:update})
        await followup.promise
        return update
      }
      request.onOutput?.({type:'start',id:'progress',phase:'commentary'})
      await use(request,'direct_delegate',{tasks:[{task:'read the workspace',title:'核查',files:[]}],background:true})
      // A coalesced commentary write can arrive after the event it preceded.
      request.onOutput?.({type:'end',id:'progress',phase:'commentary',text:'开始核查。'})
      request.onOutput?.({type:'end',id:'answer',phase:'answer',text:report})
      return report
    })
    const run=f.send('请使用一个子智能体协助核查',true)
    const view=()=>f.h.chat.view(f.c.id,'owner')
    const body=()=>view().messages.filter(m=>m.runId===run && m.role==='assistant' && !m.commentary)
    try {
      await f.wait(()=>body().some(m=>m.status==='complete' && m.text===report))
      const snapshot=view(), note=snapshot.messages.find(m=>m.commentary)!
      const delegate=snapshot.calls.find(c=>c.name==='direct_delegate')!
      expect(note.timelineAt).toBeLessThanOrEqual(delegate.timelineAt!)
      expect(snapshot.assistants[0]?.creationGroup).toBe(delegate.trace?.creationGroup)
      expect(delegate.trace?.creationGroup).toBeTruthy()
      child.resolve()
      await f.wait(()=>body().some(m=>m.status==='streaming' && m.text===update))
      expect(body()[0]).toMatchObject({id:'reply:direct:'+run,status:'complete',text:report})
      if(cancel){
        const stopped=f.h.chat.cancel(f.c.id,'owner',run)
        followup.resolve()
        await stopped
      }
    }finally{child.resolve();followup.resolve()}
    if(cancel)await f.wait(()=>f.state(run)?.state==='cancelled')
    else await f.settle(run)
    expect(body()[0]).toMatchObject({id:'reply:direct:'+run,status:'complete',text:report})
    expect(body().filter(m=>m.text===report)).toHaveLength(1)
    expect(body().some(m=>m.text==='child-only evidence')).toBe(false)
    if(!cancel)expect(body()[1]).toMatchObject({id:'reply:direct:'+run+':reply:1',status:'complete',text:update})
  }
},25000)
it.each([false,true])('frees the conversation during background delegation and resumes it once, model switch=%s',async(switchModel)=>{
  const child=gateForSibling(), other=gateForSibling()
  const calls:string[]=[]
  let originalThread:string|undefined
  const f=fixture(async request=>{
    const {message,completed}=JSON.parse(request.input)
    if(request.role==='subagent'){await child.promise;return 'verified zero files'}
    if(completed){
      calls.push('wake')
      expect(request.threadId).toBe(originalThread)
      expect(completed[0].result.report).toBe('verified zero files')
      return 'background result'
    }
    if(message==='another user question'){
      if(switchModel)expect(request.model).toBe('new-model')
      calls.push('new user turn');await other.promise;return 'other result'
    }
    if(switchModel)expect(request.model).toBe('original-model')
    calls.push('dispatch')
    await use(request,'direct_delegate',{tasks:[{task:'check project',files:[]}],background:true,wakeOnCompletion:true})
    return '| Target | Status |\n|---|---|\n| Project | Started |'
  })
  if(switchModel)f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'codex',model:'original-model'})
  const run=f.send('Start a subagent in the background and report back when done',true)
  const snap=()=>f.h.chat.view(f.c.id,'owner')
  try{
    await f.wait(()=>f.state(run)?.state==='background')
    originalThread=f.h.store.get<any>('chat-conversation',f.c.id).directSession.threadId
    expect(snap().run?.state).toBe('completed')
    expect(snap().reply).toBeNull()
    expect(snap().messages.filter(m=>m.runId===run&&m.role==='assistant')).toHaveLength(1)
    const cutoff=snap().calls.find(call=>call.runId===run&&call.kind==='direct')?.foregroundEndedAt
    expect(cutoff).toEqual(expect.any(Number))
    expect(snap().backgroundRuns).toMatchObject([{id:run,jobs:1,assistants:[{state:'running'}]}])
    if(switchModel)f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'codex',model:'new-model'})
    const next=f.send('another user question')
    await f.wait(()=>calls.includes('new user turn'))
    expect(snap().backgroundRuns).toMatchObject([{id:run,jobs:1,assistants:[{state:'running'}]}])
    child.resolve()
    await f.wait(()=>snap().messages.some(m=>m.assistants?.some(a=>a.state==='completed')))
    expect(snap().backgroundRuns).toMatchObject([{id:run,jobs:0,assistants:[{state:'completed'}]}])
    expect(calls).toEqual(['dispatch','new user turn'])
    other.resolve()
    await f.settle(next)
    const newerSession=f.h.store.get<any>('chat-conversation',f.c.id).directSession
    await f.settle(run)
    expect(f.h.store.get<any>('chat-conversation',f.c.id).directSession).toEqual(newerSession)
    const original=snap().calls.filter(call=>call.runId===run&&call.kind==='direct')
    expect(original.map(call=>call.foregroundEndedAt)).toEqual([cutoff,cutoff])
    expect(snap().backgroundRuns).toEqual([])
  }finally{child.resolve();other.resolve()}
  expect(calls).toEqual(['dispatch','new user turn','wake'])
  expect(snap().messages.filter(m=>m.runId===run&&m.role==='assistant').map(m=>m.text))
    .toEqual(['| Target | Status |\n|---|---|\n| Project | Started |','background result'])
})
it('cancels a parked Direct turn without issuing another parent model request',async()=>{
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      if(!request.signal!.aborted)await new Promise<void>(resolve=>request.signal!.addEventListener('abort',()=>resolve(),{once:true}))
      return 'late child'
    }
    await use(request,'direct_delegate',{tasks:[{task:'slow child',files:[]}],background:true,wakeOnCompletion:true})
    return 'started'
  })
  const run=f.send('Run a background assistant',true)
  await f.wait(()=>f.state(run)?.state==='background')
  await f.h.chat.cancel(f.c.id,'owner',run)
  await f.h.tick()
  expect(f.state(run)?.state).toBe('cancelled')
  expect(f.calls.filter(r=>r.role!=='subagent')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.filter(m=>m.runId===run&&m.role==='assistant').map(m=>m.text)).toEqual(['started'])
})
it('retains the parked turn after a host restart without repeating background work',async()=>{
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      if(!request.signal!.aborted)await new Promise<void>(resolve=>request.signal!.addEventListener('abort',()=>resolve(),{once:true}))
      return 'interrupted'
    }
    await use(request,'direct_delegate',{tasks:[{task:'long child',files:[]}],background:true,wakeOnCompletion:true})
    return 'work started'
  })
  const run=f.send('Start a background check',true)
  await f.wait(()=>f.state(run)?.state==='background')
  const cutoff=f.h.chat.view(f.c.id,'owner').calls.find(call=>call.kind==='direct')?.foregroundEndedAt
  expect(cutoff).toEqual(expect.any(Number))
  await f.close()
  let inferences=0
  const next=new Runtime(f.h.config,{model:{run:async()=>{inferences++;throw Error('Unexpected repeat')}}})
  try{
    await next.tick()
    expect(inferences).toBe(0)
    const view=next.chat.view(f.c.id,'owner')
    expect(view.run).toMatchObject({state:'blocked',recovery:{state:'held'}})
    expect(view.calls.find(call=>call.kind==='direct')?.foregroundEndedAt).toBe(cutoff)
    expect(view.messages.find(m=>m.role==='assistant')?.text).toBe('work started')
    expect(view.assistants).toHaveLength(1)
  }finally{await next.close()}
})
it.runIf(process.platform==='darwin')('wakes a parked Direct turn on the real shell exit without polling with the model',async()=>{
  let launched=0
  const f=fixture(async request=>{
    const input=JSON.parse(request.input)
    launched++
    if(input.commands){
      expect(input.commands).toMatchObject([{state:'failed',exitCode:7,output:'ran once'}])
      return 'exit received'
    }
    const job=await use(request,'workspace_shell',{command:'while [ ! -f release ]; do sleep .05; done; printf "ran once"; exit 7',
      background:true,wakeOnCompletion:true})
    expect(job.state).toBe('running')
    return 'started shell'
  })
  f.h.chat.setApprovalMode('owner','full')
  const run=f.send('Run a background command and report its exit')
  try{
    await f.wait(()=>f.state(run)?.state==='background')
    expect(launched).toBe(1)
  }finally{writeFileSync(join(f.cwd,'release'),'go')}
  await f.settle(run)
  expect(launched).toBe(2)
  expect(f.h.chat.view(f.c.id,'owner').messages.filter(m=>m.runId===run&&m.role==='assistant').map(m=>m.text))
    .toEqual(['started shell','exit received'])
})
it('loads the full call history for each ordinary turn in a message page', async()=>{
  const f=fixture(async()=> 'done'), old=f.send('old')
  await f.settle(old)
  const recent=f.send('recent')
  await f.settle(recent)
  for(let i=0;i<205;i++){
    const id='fixture-call-'+i
    f.h.store.put('chat-call',id,{id,kind:'tool',name:'direct_list',state:'completed',startedAt:i,conversationId:f.c.id,runId:recent})
  }
  const latest=f.h.chat.view(f.c.id,'owner')
  expect(latest.calls.filter(c=>c.name==='direct_list')).toHaveLength(205)
  const older=f.h.chat.view(f.c.id,'owner',latest.messages.find(m=>m.id==='user:'+recent)!.sequence)
  expect(older.calls.some(c=>c.runId===old)).toBe(true)
  expect(older.calls.some(c=>c.runId===recent)).toBe(false)
})
it('lets the parent work during a background review and joins the exact snapshot report before replying', async () => {
  let unblock!: () => void
  const gate = new Promise<void>((resolve) => {
    unblock = resolve
  })
  const f = projectFixture(async (r) => {
    if (r.role === 'subagent') {
      await gate
      expect(JSON.parse(r.input).roleGuidance).toBe('Report the original version')
      return (await use(r, 'direct_read', { path: 'file.txt' })).text
    }
    const input = JSON.parse(r.input)
    if (input.message === 'Independent follow-up') return 'Independent follow-up'
    if (input.completed) {
      expect(input.completed[0].result.report).toBe('before')
      return 'review incorporated'
    }
    const [job] = await use(r, 'direct_delegate', {
      background: true,
      tasks: [{ task: 'Check original', template: 'review@1.0.0', files: ['file.txt'] }]
    })
    expect((await use(r, 'job_control', { action: 'read', id: job.id })).state).toBe('running')
    expect(f.h.chat.view(f.c.id, 'owner').assistants[0]).toMatchObject({
      task: 'Check original',
      state: 'running',
      template: 'review@1.0.0'
    })
    writeFileSync(join(f.cwd, 'file.txt'), 'after')
    unblock()
    return 'parent finished independent work'
  })
  f.h.store.put('worker-template', 'review@1.0.0', {
    manifest: {
      id: 'review',
      version: '1.0.0',
      label: 'Review',
      instructions: 'Report the original version',
      digest: 'test-role'
    }
  })
  writeFileSync(join(f.cwd, 'file.txt'), 'before')
  const firstRun = f.send('check background', true)
  await f.settle(firstRun)
  const view = f.h.chat.view(f.c.id, 'owner')
  expect(view.messages.at(-1)?.text).toBe('review incorporated')
  expect(view.assistants[0]).toMatchObject({ state: 'completed', report: 'before' })
  expect(f.calls.filter((r) => r.role === 'subagent')).toHaveLength(1)
  const followUp = f.send('Independent follow-up')
  await f.settle(followUp)
  const next = f.h.chat.view(f.c.id, 'owner')
  expect(next.assistants).toHaveLength(0)
  const assistantReports = (page: typeof next) => page.messages.filter(m => m.assistants?.length)
  const firstUser = next.messages.find(m => m.id === 'user:' + firstRun)!
  expect(assistantReports(next)).toMatchObject([
    {id: firstUser.id, assistants: [{ task: 'Check original', report: 'before' }]}
  ])
  const nextUser = next.messages.find(m => m.id === 'user:' + followUp)!
  expect(assistantReports(f.h.chat.view(f.c.id, 'owner', nextUser.sequence))).toEqual([firstUser])
  expect(assistantReports(f.h.chat.view(f.c.id, 'owner', firstUser.sequence))).toEqual([])
  expect(assistantReports(f.h.chat.view(f.c.id, 'owner', undefined, undefined, undefined, followUp))).toEqual([])
  const other = f.h.chat.create('owner', undefined, 'direct')
  expect(assistantReports(f.h.chat.view(other.id, 'owner'))).toEqual([])
  expect(() => f.h.chat.view(other.id, 'owner', undefined, undefined, undefined, firstRun)).toThrow('Run not found')
  expect(() => f.h.chat.view(f.c.id, 'other')).toThrow('Conversation not found')
})
it('stops a selected assistant, enforces turn ownership and allows the parent to finish', async () => {
  const f = fixture(async (r) => {
    if (r.role === 'subagent')
      await new Promise<void>((_, reject) =>
        r.signal!.addEventListener('abort', () => reject(Error('stopped')), { once: true })
      )
    else {
      const [job] = await use(r, 'direct_delegate', { tasks: [{ task: 'wait for stop', files: [] }] })
      expect(job.state).toBe('cancelled')
    }
    return 'parent complete'
  })
  const run = f.send('stop one', true)
  await f.wait(() => f.h.chat.view(f.c.id, 'owner').assistants.some((a) => a.state === 'running'))
  const job = f.h.chat.view(f.c.id, 'owner').assistants[0]!.id
  await expect(f.h.chat.stopAssistant(f.c.id, 'other', run, job)).rejects.toThrow('Conversation not found')
  await f.h.chat.stopAssistant(f.c.id, 'owner', run, job)
  await f.settle(run)
  expect(f.h.chat.view(f.c.id, 'owner').assistants[0]?.state).toBe('cancelled')
})
it('restricts planning and a model switch keeps the same chat and public context', async () => {
  const f = projectFixture(async (r) => {
    if(JSON.parse(r.input).message==='follow-up')return 'follow-up answer'
    expect(r.tools?.map((t) => t.name)).not.toContain('direct_edit')
    expect(r.tools?.map((t) => t.name)).not.toContain('roppo_manage')
    expect(r.tools?.filter(t => t.name.startsWith('todo_'))).toEqual([])
    const args = {items:[{id:'task',title:'Execute this plan'}]}
    expect((await r.onTool!('todo_write',args,randomUUID())).success).toBe(false)
    expect((await r.onTool!('tool_write',{name:'todo_write',args},randomUUID())).success).toBe(false)
    expect((await r.onTool!('workspace_shell', { command: 'echo forbidden' }, randomUUID())).success).toBe(
      false
    )
    return 'plan'
  })
  writeFileSync(join(f.cwd, 'repeats.txt'), Array.from({ length: 70 }, (_, i) => 'match ' + i).join('\n'))
  const first = await searchFiles(f.cwd, searchInput.parse({ query: 'match' }), new AbortController().signal)
  const rest = await searchFiles(
    f.cwd,
    searchInput.parse({ query: 'match', offset: first.nextOffset, lineOffset: first.nextLineOffset }),
    new AbortController().signal
  )
  expect([...first.matches, ...rest.matches].map((m) => m.line)).toEqual(
    Array.from({ length: 70 }, (_, i) => i + 1)
  )
  const run = f.h.chat.send(f.c.id, 'owner', {
    text: 'review',
    startPlan: true,
    clientMessageId: randomUUID()
  }).runId
  await f.settle(run)
  expect(f.h.chat.view(f.c.id,'owner').publicPlans).toEqual([])
  const previous=f.h.store.get<any>('chat-conversation',f.c.id).directSession
  const next = f.h.chat.chooseDirectModel(f.c.id, 'owner', { backendId: 'codex', model: 'a-different-model' })
  expect(next.id).toBe(f.c.id)
  expect(next.model).toBe('a-different-model')
  await f.settle(f.send('follow-up'))
  expect(f.calls.at(-1)).toMatchObject({model:'a-different-model',threadId:undefined})
  expect(JSON.parse(f.calls.at(-1)!.input).previousConversation.messages).toEqual([
    {role:'user',text:'review'},{role:'assistant',text:'plan'},
  ])
  expect(f.h.chat.view(f.c.id,'owner').messages.map(message=>message.text)).toEqual(['review','plan','follow-up','follow-up answer'])
  expect(historyReferences(f.h.store.db).map(ref=>ref.threadId)).toContain(previous.threadId)
  expect(planChatHistory(f.h.store,f.h.config.stateDir,'chat','delete',Date.now(),[f.c.id]).sessions.map(ref=>ref.threadId)).toContain(previous.threadId)
})

it('remembers the first accepted model in each new ordinary assistant and upgrades existing chats',async()=>{
  const f=fixture(async()=> 'received')
  const chat=f.h.chat
  chat.chooseDirectModel(f.c.id,'owner',{backendId:'codex',model:'initial',effort:'high'})
  const first=f.send('first assistant')
  chat.chooseDirectModel(f.c.id,'owner',{backendId:'codex',model:'later'})
  const later=f.send('later request in the same assistant')
  await f.settle(later)
  expect(f.state(first)?.state).toBe('done')
  expect(f.calls.map(call=>call.model)).toEqual(['initial','later'])
  f.h.store.db.prepare("DELETE FROM records WHERE kind='settings' AND id=?").run('chat-first-direct-model:owner')
  expect(chat.directModels(undefined,'owner').find(item=>item.selected)?.selected).toMatchObject({model:'initial',effort:'high'})
  const second=chat.create('owner',undefined,'direct')
  expect(second.model).toBe('initial')
  chat.chooseDirectModel(second.id,'owner',{backendId:'codex',model:'next-initial'})
  expect(chat.create('owner',undefined,'direct').model).toBe('initial')
  const accepted=chat.send(second.id,'owner',{text:'first for second',clientMessageId:randomUUID()})
  expect(chat.create('owner',undefined,'direct').model).toBe('next-initial')
  expect(chat.create('different-owner',undefined,'direct').model).toBe(chat.readiness('direct').model)
  await f.settle(accepted.runId)
})

it('switches connections across four wire protocols without transferring native continuation state',async()=>{
  const calls:Record<string,any[]>={}
  const server=createServer(async (req,res)=>{
    const name=req.url!.split('/')[1]!
    let raw=''
    for await(const chunk of req)raw+=chunk
    const list=calls[name]??=[]
    list.push(JSON.parse(raw))
    const first=list.length===1
    const id='wire-secret-'+name
    const args={action:'list'}
    const answer='Public answer from '+name
    let reply:unknown
    if(name==='chat'||name==='chat-copy')reply={choices:[{
      finish_reason:first?'tool_calls':'stop',message:first?{role:'assistant',content:null,
        tool_calls:[{id,type:'function',function:{name:'roppo_manage',arguments:JSON.stringify(args)}}]}:{role:'assistant',content:answer},
    }]}
    else if(name==='responses')reply={status:'completed',output:[first
      ?{type:'function_call',call_id:id,name:'roppo_manage',arguments:JSON.stringify(args)}
      :{type:'message',role:'assistant',content:[{type:'output_text',text:answer}]}]}
    else if(name==='anthropic')reply={stop_reason:first?'tool_use':'end_turn',content:[first
      ?{type:'tool_use',id,name:'roppo_manage',input:args}:{type:'text',text:answer}]}
    else reply={candidates:[{content:{role:'model',parts:[first
      ?{thoughtSignature:id,functionCall:{name:'roppo_manage',args}}:{text:answer}]},finishReason:'STOP'}]}
    const streaming=name==='gemini'&&req.url?.includes('streamGenerateContent')
    res.setHeader('content-type',streaming?'text/event-stream':'application/json')
    res.end(streaming?'data: '+JSON.stringify(reply)+'\n\n':JSON.stringify(reply))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  cleanup.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve())}))
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port
  const kinds={chat:'openai-chat','chat-copy':'openai-chat',responses:'openai-responses',anthropic:'anthropic',gemini:'gemini'}
  const f=fixture(undefined,{
    backends:Object.fromEntries(Object.entries(kinds).map(([id,kind])=>[id,{
      kind,baseUrl:origin+'/'+id+'/v1',model:'model-fixture',
    }])),
    execution:{backend:'chat',direct:{backend:'chat'},workers:[]},
  })
  const threadIds=[]
  for(const [index,id] of Object.keys(kinds).entries()){
    expect(f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:id,model:'model-fixture'}).id).toBe(f.c.id)
    await f.settle(f.send('question-'+index))
    expect(calls[id]).toHaveLength(2)
    const wire=JSON.stringify(calls[id]![0])
    expect(wire).toContain('roppo_manage')
    expect(wire).toContain('question-'+index)
    expect(wire).not.toContain('wire-secret-')
    if(index)expect(wire).toContain('Public answer from '+Object.keys(kinds)[index-1])
    threadIds.push(f.h.store.get<any>('chat-conversation',f.c.id).directSession.threadId)
  }
  expect(new Set(threadIds).size).toBe(5)
  expect(f.h.chat.list('owner')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.map(message=>message.text).lastIndexOf('Public answer from gemini')).toBe(9)
  const before=threadIds.at(-1)
  await f.settle(f.send('same model follow-up'))
  expect(f.h.store.get<any>('chat-conversation',f.c.id).directSession.threadId).toBe(before)
  expect(JSON.stringify(calls.gemini!.at(-1))).toContain('wire-secret-gemini')
})

it('updates individual Roppos in direct and group turns without sharing private roles or resetting other fields',async()=>{
  let id='',legacy='',manual='',dm=''
  const seen:string[]=[]
  const f=fixture(async req=>{
    const {message,roppoDelivery:d}=JSON.parse(req.input)
    const call=(args:object)=>use(req,'roppo_manage',args)
    const deny=async(args:object)=>expect((await req.onTool!('roppo_manage',args,randomUUID())).success).toBe(false)
    if(message==='peer'){
      expect(JSON.stringify(req.tools)).not.toContain('update_roppo')
      await deny({action:'update_roppo',roppoId:manual,name:'Peer edit'})
      await deny({action:'delete_roppo',roppoId:manual,name:'Manual'})
    }else if(message==='edit'){
      const directory=await call({action:'list'})
      expect(JSON.stringify(directory)).not.toContain('PRIVATE_ROLE_')
      expect(directory.agents.filter((a:any)=>a.manageable).map((a:any)=>a.id).sort()).toEqual([id,legacy,manual].sort())
      expect(directory.agents.find((a:any)=>a.id===legacy)).toMatchObject({legacyNamedChat:true})
      const edit={action:'update_roppo',roppoId:id}
      await deny(edit)
      await deny({...edit,appearance:'invalid'})
      await deny({...edit,systemPrompt:'   '})
      await deny({...edit,archived:true,name:'No'})
      expect(await call({...edit,name:'Nova',appearance:'iris'})).toEqual({id,name:'Nova',appearance:'iris'})
      expect(await call({...edit,roppoId:legacy,name:'Renamed',appearance:'blush'})).toEqual({id:legacy,name:'Renamed',appearance:'blush'})
      dm=(await call({action:'send_private',recipientId:id,text:'peer'})).roomId
    }else if(message==='role'){
      expect(d.kind).toBe('group')
      const edit={action:'update_roppo',roppoId:id,systemPrompt:'PRIVATE_ROLE_NEW'}
      expect(await call(edit)).toEqual({id,name:'Nova',appearance:'iris'})
      expect(await call({...edit,roppoId:manual,appearance:'honey'})).toEqual({id:manual,name:'Manual',appearance:'honey'})
    }else if(message==='edit self'){
      const {self}=await call({action:'list'})
      expect(self).toBe(manual)
      expect(await call({action:'update_roppo',roppoId:self,name:'Revised'})).toEqual({id:manual,name:'Revised',appearance:'honey'})
      await deny({action:'delete_roppo',roppoId:self,name:'Revised'})
    }else{
      expect(req.instructions).toContain(message==='before'?'PRIVATE_ROLE_ORIGINAL':'PRIVATE_ROLE_NEW')
      if(message!=='before')expect(req.instructions).not.toContain('PRIVATE_ROLE_ORIGINAL')
      seen.push(message)
    }
    return 'ok'
  })
  const {chat,store}=f.h,rooms=chat.roppos
  chat.space('owner')
  id=chat.createNamedRoppo('owner',{name:'Old',appearance:'sage',systemPrompt:'PRIVATE_ROLE_ORIGINAL'}).id
  manual=chat.createNamedRoppo('owner',{name:'Manual',appearance:'berry',systemPrompt:''}).id
  legacy=chat.create('owner',undefined,'direct').id
  chat.update(legacy,'owner',{title:'Original manual name'})
  const room=rooms.create('owner',{clientMessageId:randomUUID(),name:'Research',members:[f.c.id,id,manual,legacy]})
  const ask=(text:string,target:string)=>{
    const post=rooms.post('owner',room.id,{clientMessageId:randomUUID(),text,mentions:[target]})
    return store.get<any>('chat-roppo-message',post.messageId).runs[0].runId
  }
  await f.settle(ask('before',id))
  await f.settle(f.send('edit'))
  await f.wait(()=>!!dm&&rooms.view('owner',dm).messages.length===2)
  expect(chat.roppo('owner',id).roppoProfile?.systemPrompt).toBe('PRIVATE_ROLE_ORIGINAL')
  expect(chat.roppo('owner',legacy)).toMatchObject({title:'Renamed',roppoProfile:{name:'Renamed',appearance:'blush'}})
  await f.settle(ask('role',f.c.id))
  await f.settle(ask('after in group',id))
  await f.settle(chat.send(id,'owner',{text:'after in direct',clientMessageId:randomUUID()}).runId)
  expect(seen).toEqual(['before','after in group','after in direct'])
  expect(rooms.view('owner',room.id).room.members[1]).toMatchObject({name:'Nova',appearance:'iris'})
  expect(rooms.view('owner',dm).room.title).toContain('Nova')
  await f.settle(chat.send(manual,'owner',{text:'edit self',clientMessageId:randomUUID()}).runId)
  expect(chat.roppo('owner',manual).roppoProfile).toMatchObject({name:'Revised',appearance:'honey',systemPrompt:'PRIVATE_ROLE_NEW'})
  expect(JSON.stringify(rooms.directory('owner'))).not.toContain('PRIVATE_ROLE_')
})

it('keeps Roppo profiles and manually named chats manageable after loading a team template',async()=>{
  const f=fixture(async()=> 'ok')
  const {chat,store}=f.h,owner='owner'
  chat.space(owner)
  const manager=chat.createNamedRoppo(owner,{name:'Manager',systemPrompt:''}).id
  const runId=chat.send(manager,owner,{text:'manage assistants',clientMessageId:randomUUID()}).runId
  await f.settle(runId)
  const call=(input:object)=>chat.roppos.call(chat.roppo(owner,manager),store.get<any>('chat-run',runId),input,randomUUID())
  const ai=(call({action:'create',name:'roppo',systemPrompt:'Research'}) as {id:string}).id
  const manual=chat.createNamedRoppo(owner,{name:'roppo',appearance:'sage',systemPrompt:''}).id
  const legacy=chat.create(owner,undefined,'direct').id
  chat.update(legacy,owner,{title:'Old assistant'})
  const plain=chat.create(owner,undefined,'direct').id
  const list=()=> (call({action:'list'}) as {agents:ReturnType<typeof chat.roppoContacts>}).agents
  const before=list().filter(c=>c.manageable).map(c=>c.id).sort()
  expect(before).toEqual([manager,ai,manual,legacy].sort())
  for(const id of [ai,manual,legacy,plain]){
    const run=chat.send(id,owner,{text:'Start research',teamTemplate:researchTeam,clientMessageId:randomUUID()})
    if(id===manual){
      expect(()=>call({action:'update_roppo',roppoId:id,name:'Busy'})).toThrow('work in progress')
      expect(()=>call({action:'delete_roppo',roppoId:id,name:'roppo'})).toThrow()
    }
    await f.settle(run.runId)
    expect(chat.roppo(owner,id).team?.id).toBe('research')
  }
  const agents=list()
  expect(agents.filter(c=>c.manageable).map(c=>c.id).sort()).toEqual(before)
  expect(agents.find(c=>c.id===legacy)).toMatchObject({manageable:true,legacyNamedChat:true})
  expect(agents.find(c=>c.id===plain)).toMatchObject({manageable:false,protectedReason:'ordinary_chat'})
  expect(agents.find(c=>c.id===f.c.id)).toMatchObject({manageable:false,protectedReason:'primary'})
  expect(()=>call({action:'delete_roppo',roppoId:plain,name:'roppo'})).toThrow('ordinary_chat')
  expect(call({action:'update_roppo',roppoId:manual,name:'Renamed'})).toMatchObject({id:manual,name:'Renamed'})
  expect(chat.roppo(owner,manual).team?.id).toBe('research')
  expect(()=>call({action:'delete_roppo',roppoId:manual,name:'roppo'})).toThrow('Name mismatch')
  expect(call({action:'delete_roppo',roppoId:manual,name:'Renamed'})).toEqual({deleted:true})
  expect(call({action:'delete_roppo',roppoId:legacy,name:'Old assistant'})).toEqual({deleted:true})
  expect(chat.roppo(owner,ai).roppoProfile?.systemPrompt).toBe('Research')
  expect(list().filter(c=>c.manageable).map(c=>c.id).sort()).toEqual([manager,ai].sort())
})

it('deletes one Roppo atomically, preserves messages and rejects stale names, protected targets and active deliveries',async()=>{
  const f=fixture(async()=> 'ok')
  const {chat,store}=f.h,rooms=chat.roppos,owner='owner'
  chat.space(owner)
  const create=(name:string)=>chat.createNamedRoppo(owner,{name,systemPrompt:'private'}).id
  const manual=chat.create(owner,undefined,'direct').id
  chat.update(manual,owner,{title:'Manual'})
  const id=create('Ada'),other=create('Ada'),manager=create('Manager')
  const group=(name:string,members:string[])=>rooms.create(owner,{name,members,clientMessageId:randomUUID()}).id
  const both=group('Both',[other,id,manual]),solo=group('Solo',[id])
  const runId=chat.send(manager,owner,{clientMessageId:randomUUID(),text:'manage'}).runId
  await f.settle(runId)
  const call=(args:object,key=randomUUID())=>rooms.call(chat.roppo(owner,manager),store.get<any>('chat-run',runId),args,key)
  const remove={action:'delete_roppo',roppoId:id,name:'Ada'}
  const edit={action:'update_roppo',roppoId:id,appearance:'blush'}
  expect(roppoReadOnly(remove)).toBe(false)
  expect(roppoReadOnly(edit)).toBe(false)
  chat.update(f.c.id,owner,{title:'Primary'})
  const plain=chat.create(owner,undefined,'direct').id
  const project=chat.create(owner,{cwd:f.source,sourceId:'local'},'direct').id
  chat.update(project,owner,{title:'Project'})
  const foreign=chat.createNamedRoppo('other',{name:'Ada',systemPrompt:'other'}).id
  const fork=create('Fork')
  store.put('chat-conversation',fork,{...chat.roppo(owner,fork),fork:{parent:other,point:'checkpoint'}})
  expect(chat.roppoContacts(owner,0,40)).toEqual(expect.arrayContaining([
    expect.objectContaining({id:project,manageable:false,protectedReason:'project'}),
    expect.objectContaining({id:fork,manageable:false,protectedReason:'checkpoint'}),
  ]))
  for(const roppoId of [f.c.id,plain,project,fork,foreign]){
    expect(()=>call({...edit,roppoId})).toThrow()
    expect(()=>call({...remove,roppoId,name:store.get<any>('chat-conversation',roppoId).title||'Ada'})).toThrow()
  }
  expect(()=>call({...remove,roppoId:manager,name:'Manager'})).toThrow('another Roppo')
  expect(()=>call({...remove,name:'Stale'})).toThrow('Name mismatch')
  expect(()=>call(remove)).toThrow('Solo')
  const members=(roomId:string)=>rooms.view(owner,roomId).room.members.map(m=>m.id)
  expect(members(both)).toEqual([other,id,manual])
  call({action:'invite',roomId:solo,members:[manager]})
  const schedules=vi.spyOn(f.h.proactive,'chatSchedules').mockReturnValue([{
    id:'plan',scopeId:'test',entryId:'entry',triggerId:runId,name:'Review',prompt:'Review',
    mode:'standalone',notification:'always',active:true,revision:1,bindingRevision:1,createdAt:Date.now(),
    timing:{kind:'once',timezone:'Asia/Shanghai',startAt:new Date(Date.now()+3600000).toISOString()},
  }])
  try{expect(()=>call(remove)).toThrow('active schedules')}finally{schedules.mockRestore()}
  const direct=chat.send(id,owner,{text:'not finished',clientMessageId:randomUUID()}).runId
  expect(()=>call(remove)).toThrow()
  expect(()=>call(edit)).toThrow('work in progress')
  await f.settle(direct)
  const post=rooms.post(owner,both,{text:'keep this message',mentions:[id],clientMessageId:randomUUID()})
  const queued=store.get<any>('chat-roppo-message',post.messageId).runs[0].runId
  expect(()=>call(remove)).toThrow('work in progress')
  expect(()=>call(edit)).toThrow('work in progress')
  expect(members(solo)).toEqual([id,manager])
  await f.settle(queued)
  const dm=(call({action:'send_private',recipientId:id,text:'keep this note'}) as {roomId:string}).roomId
  expect(()=>call(remove)).toThrow('work in progress')
  await f.wait(()=>rooms.view(owner,dm).messages.length===2)
  const key=randomUUID()
  expect(call(remove,key)).toEqual({deleted:true})
  expect(call(remove,key)).toEqual({deleted:true})
  expect(()=>call(edit,key)).toThrow('different content')
  expect(members(both)).toEqual([other,manual])
  expect(members(solo)).toEqual([manager])
  expect(rooms.view(owner,both).messages[0]?.text).toBe('keep this message')
  expect(rooms.view(owner,dm).messages[0]?.text).toBe('keep this note')
  expect(rooms.view(owner,dm).room.members.find(m=>m.id===id)?.unavailable).toBe(true)
  const threads=store.list<any>('chat-conversation').filter(c=>c.roppoDelivery?.recipientId===id)
  expect(threads.map(c=>c.archived)).toEqual([true,true])
  expect(()=>call({action:'send_private',recipientId:id,text:'blocked'})).toThrow()
  expect(call({...remove,roppoId:manual,name:'Manual'})).toEqual({deleted:true})
  expect(members(both)).toEqual([other])
  expect(rooms.directory(owner).conversationIds).not.toContain(id)
  expect(chat.roppo(owner,other).roppoProfile?.name).toBe('Ada')
  expect(()=>chat.roppo(owner,manual)).toThrow()
})

it('gives every Roppo owner-scoped group management without nonmember history, messages or private rooms',async()=>{
  let group='',otherGroup='',a='',b='',outsider='',dm=''
  const f=fixture(async req=>{
    const {message,roppoDelivery:d}=JSON.parse(req.input)
    const call=(input:unknown)=>use(req,'roppo_manage',input)
    const denied=async(input:unknown)=>expect((await req.onTool!('roppo_manage',input,randomUUID())).success).toBe(false)
    if(d){
      if(message==='peer request'){
        expect(JSON.stringify(req.tools)).not.toContain('delete_group')
        await denied({action:'delete_group',roomId:group})
        await denied({action:'invite',roomId:group,members:[d.recipientId]})
      }
      return 'ok'
    }
    if(message==='prepare'){
      const result=await call({action:'create_group',name:'Review',members:[a,b],includeSelf:false})
      group=result.id
      expect(result.members.map((m:any)=>m.id)).toEqual([a,b])
      return 'ok'
    }
    if(message==='private'){
      dm=(await call({action:'send_private',recipientId:b,text:'peer request'})).roomId
      return 'ok'
    }
    const directory=await call({action:'list'})
    expect(directory.rooms.map((r:any)=>r.id)).toEqual([group])
    expect(JSON.stringify(directory.rooms)).not.toContain('members only')
    const roomId=group
    expect((await call({action:'group_info',roomId})).title).toBe('Review')
    await denied({action:'history',roomId})
    await denied({action:'send_group',roomId,text:'not a member'})
    for(const id of [otherGroup,dm]){
      await denied({action:'group_info',roomId:id})
      await denied({action:'rename_group',roomId:id,name:'Wrong'})
      await denied({action:'invite',roomId:id,members:[directory.self]})
      await denied({action:'delete_group',roomId:id})
    }
    await denied({action:'invite',roomId,members:[outsider]})
    await denied({action:'remove_members',roomId,members:[a,b]})
    await denied({action:'leave_group',roomId})
    const roster=async(input:object)=>(await call({...input,roomId})).members.map((m:any)=>m.id)
    expect(await roster({action:'invite',members:[directory.self,directory.self]})).toEqual([a,b,directory.self])
    await denied({action:'set_members',roomId,previous:[a,b],members:[directory.self]})
    expect(await roster({action:'set_members',previous:[a,b,directory.self],members:[b,directory.self,a]})).toEqual([b,directory.self,a])
    expect(await roster({action:'remove_members',members:[b]})).toEqual([directory.self,a])
    expect(await roster({action:'leave_group'})).toEqual([a])
    expect((await call({action:'rename_group',roomId,name:'Finished'})).title).toBe('Finished')
    await denied({action:'delete_group',roomId,name:'Review'})
    const key=randomUUID(),remove={action:'delete_group',roomId,name:'Finished'}
    for(let i=0;i<2;i++){
      const result=await req.onTool!('roppo_manage',remove,key)
      expect(result.success).toBe(true)
      expect(JSON.parse(result.contentItems[0]!.text!)).toEqual({deleted:true})
    }
    await denied({action:'group_info',roomId})
    return 'ok'
  })
  const {chat,store}=f.h,rooms=chat.roppos
  a=chat.create('owner',undefined,'direct').id
  b=chat.create('owner',undefined,'direct').id
  outsider=chat.create('elsewhere',undefined,'direct').id
  otherGroup=rooms.create('elsewhere',{clientMessageId:randomUUID(),name:'External',members:[outsider]}).id
  await f.settle(f.send('prepare'))
  await f.settle(chat.send(a,'owner',{text:'private',clientMessageId:randomUUID()}).runId)
  await f.wait(()=>!!dm&&rooms.view('owner',dm).messages.length===2)
  const post=rooms.post('owner',group,{text:'members only',mentions:[a],clientMessageId:randomUUID()})
  await f.settle(store.get<any>('chat-roppo-message',post.messageId).runs[0].runId)
  expect(roppoReadOnly({action:'group_info',roomId:group})).toBe(true)
  expect(roppoReadOnly({action:'delete_group',roomId:group})).toBe(false)
  const manager=chat.createNamedRoppo('owner',{name:'Manager',systemPrompt:'Manage groups'})
  await f.settle(chat.send(manager.id,'owner',{text:'manage',clientMessageId:randomUUID()}).runId)
  expect(rooms.directory('owner').rooms.map(row=>row.id)).toEqual([dm])
  expect(rooms.view('elsewhere',otherGroup).room.title).toBe('External')
  expect(store.get('chat-roppo-room-deleted',group)).toMatchObject({title:'Finished'})
  expect(chat.roppo('owner',a).archived).toBe(false)
})

it('lets the addressed Roppo leave or delete its current group without revoking its own turn or racing other work',async()=>{
  const f=fixture(async req=>{
    const {message,roppoDelivery:d}=JSON.parse(req.input)
    const roomId=d.roomId
    if(message==='busy'){
      expect((await req.onTool!('roppo_manage',{action:'delete_group',roomId},randomUUID())).success).toBe(false)
    }else if(message==='leave'){
      const result=await use(req,'roppo_manage',{action:'leave_group',roomId})
      expect(result.members).toHaveLength(1)
    }else if(message==='delete'){
      expect(await use(req,'roppo_manage',{action:'delete_group',roomId,name:'Demo'})).toEqual({deleted:true})
    }
    return 'finished'
  })
  const {chat,store}=f.h,rooms=chat.roppos
  const peer=chat.create('owner',undefined,'direct').id
  const room=rooms.create('owner',{clientMessageId:randomUUID(),name:'Demo',members:[f.c.id,peer]})
  const ask=(text:string,member:string)=>{
    const post=rooms.post('owner',room.id,{clientMessageId:randomUUID(),text,mentions:[member]})
    return store.get<any>('chat-roppo-message',post.messageId).runs[0].runId
  }
  const one=ask('busy',f.c.id),two=ask('queued',f.c.id)
  await f.settle(one)
  await f.settle(two)
  await f.settle(ask('leave',f.c.id))
  expect(rooms.view('owner',room.id).room.members.map(m=>m.id)).toEqual([peer])
  expect(rooms.view('owner',room.id).messages.at(-1)?.text).toBe('leave')
  await f.settle(ask('delete',peer))
  expect(rooms.directory('owner').rooms).toHaveLength(0)
  const threads=store.list<any>('chat-conversation').filter(c=>c.roppoDelivery?.roomId===room.id)
  expect(threads.map(c=>c.archived)).toEqual([true,true])
})

it('keeps all 12 Roppo colors on the wire, in stored profiles, rooms and the workspace directory',async()=>{
  const f=fixture(async req=>{
    const tool=req.tools!.find(t=>t.name==='roppo_manage')!
    expect(JSON.stringify(tool.inputSchema)).toContain('delete_group')
    for(const appearance of roppoAppearances){
      const profile={action:'create',name:appearance,appearance,systemPrompt:'ROLE_PRIVATE'}
      const created=await use(req,'roppo_manage',profile)
      expect(created.appearance).toBe(appearance)
    }
    expect((await req.onTool!('roppo_manage',{action:'create',name:'Bad',systemPrompt:'role',appearance:'invalid'},randomUUID())).success).toBe(false)
    return 'ok'
  })
  for(const t of [roppoTurnTool(),roppoTurnTool({kind:'group',roomId:'a',recipientId:'b',origin:'c',messageId:'d'})]){
    expect(Buffer.byteLength(JSON.stringify(t))).toBeLessThanOrEqual(4096)
    expect((t.inputSchema as any).properties.appearance.enum).toEqual(roppoAppearances)
    expect((t.inputSchema as any).properties.action.enum).toEqual(expect.arrayContaining(['update_roppo','delete_roppo']))
  }
  await f.settle(f.send('create assistants'))
  const {chat,store}=f.h
  const agents=chat.workspaceConversations('owner').filter(c=>c.agentName)
  expect(agents).toHaveLength(12)
  const room=chat.roppos.create('owner',{clientMessageId:randomUUID(),name:'Palette',members:agents.map(a=>a.id)})
  for(const agent of agents){
    expect(agent.agentAppearance).toBe(agent.agentName)
    expect(room.members.find(m=>m.id===agent.id)?.appearance).toBe(agent.agentName)
    expect(chat.roppo('owner',agent.id).roppoProfile?.appearance).toBe(agent.agentName)
  }
  const colors=roppoAppearances.map(name=>chat.createNamedRoppo('owner',{name,systemPrompt:'auto'}).agentAppearance)
  expect(new Set(colors)).toEqual(new Set(roppoAppearances))
  const legacy=chat.roppo('owner',agents[0]!.id)
  store.put('chat-conversation',legacy.id,{...legacy,roppoProfile:{name:'legacy',systemPrompt:'ROLE_PRIVATE'}})
  const directory=chat.roppos.directory('owner')
  expect(directory.assistants.find(c=>c.id===legacy.id)?.agentAppearance).toBe(roppoAppearanceForId(legacy.id))
  expect(JSON.stringify(directory)).not.toContain('ROLE_PRIVATE')
})

it('delivers main Roppo group broadcasts, explicit mentions and private messages in isolated durable queues',async()=>{
  let ada='', lin='', outsider='', group='', dm=''
  const received:Array<{recipientId:string;roomId:string;message:string}>=[]
  const f=fixture(async request=>{
    const payload=JSON.parse(request.input)
    const call=async (input:unknown,callId=randomUUID())=>{
      const result=await request.onTool!('roppo_manage',input,callId)
      return {ok:result.success,data:()=>JSON.parse(result.contentItems[0]!.text!)}
    }
    if(payload.roppoDelivery){
      const delivery=payload.roppoDelivery
      received.push({recipientId:delivery.recipientId,roomId:delivery.roomId,message:payload.message})
      expect(request.tools?.map(tool=>tool.name)).toEqual(['roppo_manage','tool_result'])
      if(delivery.recipientId===ada)expect(request.instructions).toContain('ROLE_ADA_FIXTURE')
      if(delivery.recipientId===lin)expect(request.instructions).toContain('ROLE_LIN_FIXTURE')
      if(payload.message==='dm-only'){
        expect(delivery.from.id).toBe(f.c.id)
        expect(delivery.kind).toBe('private')
        const history=(await call({action:'history',roomId:delivery.roomId})).data()
        expect(history.messages.map((message:any)=>message.text)).toEqual(['dm-only'])
        expect((await call({action:'create',name:'Another',systemPrompt:'do not inherit owner authority'})).ok).toBe(false)
      }
      if(payload.message==='mentioned-only'){
        expect(delivery.recipientId).toBe(ada)
      }
      return 'answer to '+payload.message+' from '+delivery.recipientId
    }
    if(payload.message==='assemble'){
      const create={action:'create',name:'Ada',systemPrompt:'ROLE_ADA_FIXTURE'}
      const id=randomUUID()
      ada=(await call(create,id)).data().id
      expect((await call(create,id)).data()).toEqual({id:ada,name:'Ada',appearance:'berry'})
      expect((await call({...create,name:'Duplicate'},id)).ok).toBe(false)
      lin=(await call({action:'create',name:'Lin',systemPrompt:'ROLE_LIN_FIXTURE'})).data().id
      expect((await call({action:'create_group',name:'Cross owner',members:[outsider]})).ok).toBe(false)
      group=(await call({action:'create_group',name:'工程小组',members:[ada,lin]})).data().id
      return 'assembled'
    }
    if(payload.message==='address Ada'){
      const post={action:'send_group',roomId:group,text:'mentioned-only',mentions:[ada,ada]}
      const id=randomUUID()
      expect((await call(post,id)).data().recipients).toEqual([ada])
      expect((await call(post,id)).data().recipients).toEqual([ada])
      expect((await call({action:'send_group',roomId:group,text:'unaddressed'})).data().recipients).toEqual([])
      dm=(await call({action:'send_private',recipientId:lin,text:'dm-only'})).data().roomId
      expect((await call({action:'send_private',recipientId:outsider,text:'do not send'})).ok).toBe(false)
      return 'sent'
    }
    if(payload.message==='read as Lin'){
      const history=await call({action:'history',roomId:group})
      expect(history.ok).toBe(true)
      const messages=history.data().messages.map((message:any)=>message.text)
      expect(messages).toContain('/plan just group text')
      expect(messages).not.toContain('mentioned-only')
      expect(messages).not.toContain('unaddressed')
      expect(messages).not.toContain('dm-only')
      const privateHistory=await call({action:'history',roomId:dm})
      expect(privateHistory.data().messages.map((message:any)=>message.text)).toEqual([
        'dm-only','answer to dm-only from '+lin,
      ])
      return 'read my inbox'
    }
    if(payload.message==='unrelated private history'){
      expect((await call({action:'history',roomId:dm})).ok).toBe(false)
      return 'private room denied'
    }
    if(payload.message==='read removed group'){
      expect((await call({action:'history',roomId:group})).ok).toBe(false)
      expect((await call({action:'send_group',roomId:group,text:'late delivery',mentions:[ada]})).ok).toBe(false)
      return 'group closed'
    }
    throw Error('Unexpected fixture input')
  })
  outsider=f.h.chat.create('another-owner',undefined,'direct').id
  await f.settle(f.send('assemble'))
  expect(received).toEqual([])
  expect(f.h.chat.list('owner').map(row=>row.agentName).sort()).toEqual(['Ada','Lin',undefined])
  expect(JSON.stringify(f.h.chat.roppos.directory('owner'))).not.toContain('ROLE_ADA_FIXTURE')
  expect(f.h.chat.roppos.directory('another-owner').rooms).toEqual([])
  expect(()=>f.h.chat.roppos.view('another-owner',group)).toThrow('not found')
  const payload={clientMessageId:randomUUID(),text:'/plan just group text'}
  f.h.chat.update(lin,'owner',{archived:true})
  expect(()=>f.h.chat.roppos.post('owner',group,payload)).toThrow('unavailable')
  expect(f.h.chat.roppos.view('owner',group).messages).toEqual([])
  expect(f.h.store.list<any>('chat-conversation').some(c=>c.roppoDelivery)).toBe(false)
  f.h.chat.update(lin,'owner',{archived:false})
  const post=f.h.chat.roppos.post('owner',group,payload)
  expect(new Set(post.recipients)).toEqual(new Set([f.c.id,ada,lin]))
  expect(f.h.chat.roppos.post('owner',group,payload)).toEqual(post)
  expect(()=>f.h.chat.roppos.post('owner',group,{...payload,text:'reuse a client ID'})).toThrow('different content')
  expect(()=>f.h.chat.roppos.delete('owner',group)).toThrow('still has active work')
  await f.wait(()=>received.length===3&&f.h.chat.roppos.view('owner',group).messages.length===4)
  await f.settle(f.send('address Ada'))
  await f.wait(()=>received.length===5&&f.h.chat.roppos.view('owner',dm).messages.length===2)
  expect(received.filter(item=>item.message==='mentioned-only').map(item=>item.recipientId)).toEqual([ada])
  expect(received.filter(item=>item.message==='dm-only').map(item=>item.recipientId)).toEqual([lin])
  expect(f.h.chat.roppos.view('owner',group).messages.map(message=>message.text)).not.toContain('dm-only')
  const privateView=f.h.chat.roppos.view('owner',dm)
  expect(f.h.chat.roppos.directory('owner').rooms.find(room=>room.id===dm)?.privateNotice)
    .toEqual({senderId:f.c.id,createdAt:privateView.messages[0]!.createdAt})
  const groupBeforeRename=f.h.chat.roppos.view('owner',group)
  expect(f.h.chat.roppos.directory('owner').rooms.find(room=>room.id===group)?.preview)
    .toBe(groupBeforeRename.messages.at(-1)?.text)
  expect(()=>f.h.chat.roppos.rename('another-owner',group,{name:'Wrong account'})).toThrow('not found')
  expect(()=>f.h.chat.roppos.rename('owner',dm,{name:'Private conversation'})).toThrow('Only group rooms')
  expect(f.h.chat.roppos.rename('owner',group,{name:'Review room'})).toMatchObject({title:'Review room'})
  expect(f.h.chat.roppos.directory('owner').rooms.find(room=>room.id===group))
    .toMatchObject({title:'Review room',updatedAt:groupBeforeRename.room.updatedAt})
  expect(f.h.chat.roppos.view('owner',group)).toEqual({
    ...groupBeforeRename,room:{...groupBeforeRename.room,title:'Review room'},
  })
  expect(f.h.chat.list('owner')).toHaveLength(3)
  const delivery=f.h.store.list<any>('chat-conversation').find(c=>c.roppoDelivery?.roomId===dm)
  expect(()=>f.h.chat.assertVisibleConversation(delivery.id,'owner')).toThrow('not found')
  const inbox=f.h.chat.send(lin,'owner',{clientMessageId:randomUUID(),text:'read as Lin'})
  await f.settle(inbox.runId)
  await f.settle(f.h.chat.send(ada,'owner',{clientMessageId:randomUUID(),text:'unrelated private history'}).runId)
  expect(f.h.store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(27)
  expect(f.h.store.list('roppo-episode')).toEqual([])
  expect(f.h.chat.view(lin,'owner').messages.map(message=>message.text)).toEqual(['read as Lin','read my inbox'])

  expect(()=>f.h.chat.roppos.delete('another-owner',group)).toThrow('not found')
  expect(()=>f.h.chat.roppos.delete('owner',dm)).toThrow('Only group rooms')
  const notice=vi.fn()
  const unsubscribe=f.h.chat.roppos.subscribe('owner',notice)
  expect(f.h.chat.roppos.delete('owner',group)).toEqual({deleted:true})
  expect(f.h.chat.roppos.delete('owner',group)).toEqual({deleted:true})
  await Promise.resolve()
  unsubscribe()
  expect(notice).toHaveBeenCalledExactlyOnceWith({type:'deleted',roomId:group})
  expect(f.h.store.get('chat-roppo-room',group)).toBeUndefined()
  expect(f.h.store.get('chat-roppo-room-deleted',group)).toMatchObject({title:'Review room'})
  expect(f.h.store.get('chat-roppo-message',post.messageId)).toBeDefined()
  expect(f.h.store.list<any>('chat-conversation').filter(c=>c.roppoDelivery?.roomId===group))
    .toMatchObject(post.recipients.map(()=>({archived:true})))
  expect(f.h.chat.roppos.directory('owner').rooms.map(room=>room.id)).toEqual([dm])
  expect(()=>f.h.chat.roppos.view('owner',group)).toThrow('not found')
  expect(()=>f.h.chat.roppos.rename('owner',group,{name:'Reopen'})).toThrow('not found')
  expect(()=>f.h.chat.roppos.post('owner',group,payload)).toThrow('not found')
  await f.settle(f.send('read removed group'))
  expect(f.h.chat.roppos.view('owner',dm).messages).toHaveLength(2)
  expect(f.h.chat.list('owner')).toHaveLength(3)
})

it('uses a granted stdio MCP tool and records its real result once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'direct-mcp-'))),
    log = join(root, 'calls.jsonl')
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const f = fixture(
    async (r) => {
      const tools = await use(r, 'connector_tool_search', {})
      expect(JSON.stringify(tools)).toContain('echo')
      const input = { connection: 'docs', tool: 'echo', arguments: { text: 'direct MCP' }, requestId: 'one' }
      const reply = await r.onTool!('connector_tool_call', input, 'first')
      expect(reply).toMatchObject({
        success: true,
        contentItems: [{ type: 'inputText', text: 'direct MCP' }, { type: 'inputText' }]
      })
      expect(await r.onTool!('connector_tool_call', input, 'second')).toEqual(reply)
      return 'MCP replied'
    },
    {
      execution: { direct: { toolConnections: ['docs'] }, workers: [] },
      toolConnections: {
        docs: {
          transport: {
            kind: 'stdio',
            command: process.execPath,
            args: [fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs', import.meta.url)), log]
          },
          allowedTools: ['echo'],
          timeoutMs: 5000
        }
      }
    }
  )
  f.h.chat.setApprovalMode('owner', 'full')
  await f.settle(f.send('use the tool'))
  expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1)
  expect(f.h.status().toolCalls).toHaveLength(1)
})
it('holds interrupted turns and prevents an offline restore from reviving an earlier grant or replaying a command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'direct-restore-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const config = configSchema.parse({
    stateDir: join(root, 'state'),
    sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['user'] }]
  })
  const file = join(config.stateDir, 'state.sqlite'),
    pre = join(root, 'before-upgrade'),
    snapshot = join(root, 'before-write'),
    current = join(root, 'after-write')
  const baseline = new Store(file)
  baseline.close()
  await backupState(config, pre)
  const store = new Store(file)
  store.requireDirectChatSchema()
  expect(webhookProtocol(store.db)).toBe(1)
  store.requireWorkflowCommitmentsSchema()
  expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(26)
  store.put('chat-run', 'run', { id: 'run', executionMode: 'direct', allowSubagents: true })
  store.enqueue('direct:run', 'direct', { triggerId: 'run', conversationId: 'conv' })
  store.put('chat-permission', 'approval', { actor: { runId: 'run' }, phase: 'approved' })
  store.close()
  await backupState(config, snapshot)
  const live = new Store(file)
  live.jobState('direct:run', 'running')
  live.recoverJobs()
  expect(live.db.prepare("SELECT state FROM jobs WHERE kind='direct'").get()?.state).toBe('uncertain')
  live.put('chat-permission', 'approval', { actor: { runId: 'run' }, phase: 'complete' })
  live.close()
  await expect(restoreState(config, pre)).rejects.toThrow('Downgrade cannot preserve direct Chat')
  await expect(restoreState(config, snapshot)).rejects.toThrow('Direct Chat sessions')
  await backupState(config, current)
  expect((await restoreState(config, current)).restored).toBe(true)
})

it.runIf(process.platform === 'darwin')(
  'compares the actual file again after approval and preserves the concurrent edit',
  async () => {
    const f = projectFixture(async (r) => {
      const { revision } = await use(r, 'direct_read', { path: 'value.txt' })
      const edit = await r.onTool!(
        'direct_edit',
        { path: 'value.txt', revision, oldText: 'original', newText: 'proposed\nreplacement\n' },
        randomUUID()
      )
      expect(edit.success).toBe(false)
      expect(edit.contentItems[0]?.text).toContain('Revision conflict')
      return 'conflict reported'
    })
    writeFileSync(join(f.cwd, 'value.txt'), 'original')
    const run = f.send('edit the file'),
      pending = () => f.h.permissions.forChat(f.c.id).find((a) => a.phase === 'pending')
    await f.wait(() => !!pending())
    expect(permissionCard(pending()!).facts).toMatchObject({ path: 'value.txt', oldLines: '1', newLines: '2' })
    writeFileSync(join(f.cwd, 'value.txt'), 'concurrent edit')
    f.h.chat.answerApproval(f.c.id, 'owner', pending()!.id, 'accept')
    await f.settle(run)
    expect(readFileSync(join(f.cwd, 'value.txt'), 'utf8')).toBe('concurrent edit')
  }
)
it('resumes a managed Git worktree, keeping the user checkout and uncommitted files independent', async () => {
  const dirs: string[] = []
  const f = projectFixture(
    async (r) => {
      dirs.push(r.cwd)
      const file = await use(r, 'direct_read', { path: 'tracked.txt' })
      if (dirs.length === 1) {
        expect(file.text).toBe('from HEAD')
        writeFileSync(join(r.cwd, 'tracked.txt'), 'uncommitted in session')
      } else expect(file.text).toBe('uncommitted in session')
      return file.text
    },
    (cwd) => {
      const git = (args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' })
      git(['init', '-q'])
      writeFileSync(join(cwd, 'tracked.txt'), 'from HEAD')
      git(['add', 'tracked.txt'])
      git([
        '-c',
        'user.name=Harness fixture',
        '-c',
        'user.email=fixture@localhost',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'initial'
      ])
      return {
        sources: [
          {
            id: 'local',
            kind: 'local',
            cwd,
            allowedActors: ['operator'],
            sandbox: 'workspace-write',
            workspace: { mode: 'git-worktree' }
          }
        ]
      }
    }
  )
  await f.h.chat.prepareWorkbench(f.c.id,'owner')
  await f.settle(f.send('inspect'))
  await f.settle(f.send('continue'))
  expect(dirs[0]).toBe(dirs[1])
  expect(dirs[0]).not.toBe(f.source)
  expect(readFileSync(join(f.source, 'tracked.txt'), 'utf8')).toBe('from HEAD')
  expect(f.h.chat.view(f.c.id, 'owner').conversation.workspace).toBe(dirs[0])
})
it('pages retained receipts in the same Chat and refuses another conversation or an assistant', async () => {
  let receipt = ''
  const f = projectFixture(async (r) => {
    if (r.role === 'subagent') {
      expect((await r.onTool!('resource_read', { resource: receipt }, randomUUID())).success).toBe(false)
    } else if (JSON.parse(r.input).message === 'read') {
      await use(r, 'direct_read', { path: 'value.txt' })
      const row = f.h.store.db
        .prepare(
          "SELECT id FROM records WHERE kind='model-tool-receipt' AND json_extract(body,'$.tool')='direct_read'"
        )
        .get()
      receipt = 'model-tool-receipt/' + row!.id
    } else if (JSON.parse(r.input).message === 'follow up') {
      expect((await use(r, 'resource_read', { resource: receipt })).text).toContain('same Chat only')
      await use(r, 'direct_delegate', { tasks: [{ task: 'check isolation', files: [] }] })
    } else
      expect((await r.onTool!('resource_read', { resource: receipt }, randomUUID())).success).toBe(false)
    return 'verified'
  })
  writeFileSync(join(f.cwd, 'value.txt'), 'same Chat only')
  await f.settle(f.send('read'))
  await f.settle(f.send('follow up', true))
  const other = f.h.chat.create('owner', undefined, 'direct')
  const run = f.h.chat.send(other.id, 'owner', {
    text: 'other conversation',
    clientMessageId: randomUUID()
  }).runId
  await f.settle(run)
})

it('forks at a completed tool receipt with a fresh model session and an independently writable snapshot of the parent', async () => {
  const f = fixture(async request => {
    const data = JSON.parse(request.input)
    if (data.message === 'inspect') {
      writeFileSync(join(request.cwd, 'note.txt'), 'as it was then')
      await use(request, 'direct_read', {path:'note.txt'})
      return 'reply after the selected receipt'
    }
    if (data.message === 'continue') return (await use(request, 'direct_read', {path:'note.txt'})).text
    return 'later reply'
  }, cwd => ({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'directory'}}]}),true)
  await f.settle(f.send('inspect'))
  const point = f.h.chat.checkpoints(f.c.id,'owner').records.find(p=>p.tool?.name==='direct_read')!
  expect(point.tool?.receipt).toEqual({kind:'bytes',count:14})
  await f.settle(f.send('newer context is outside the fork'))
  const root = f.h.chat.workbenchRoot(f.c.id,'owner')
  writeFileSync(join(root,'note.txt'),'current uncommitted workspace contents')
  const operation = randomUUID()
  const fork = await f.h.chat.forkCheckpoint(f.c.id,'owner',point.id,operation)
  expect((await f.h.chat.forkCheckpoint(f.c.id,'owner',point.id,operation)).id).toBe(fork.id)
  expect(fork.id).not.toBe(f.c.id)
  expect(fork.executionMode).toBe('direct')
  expect(f.h.chat.workbenchRoot(fork.id,'owner')).not.toBe(root)
  expect(f.h.chat.view(fork.id,'owner').messages).toEqual([])
  expect(f.h.chat.checkpoints(f.c.id,'owner').branches).toEqual([
    expect.objectContaining({id:fork.id,parent:point.id})
  ])
  await expect(f.h.chat.forkCheckpoint(f.c.id,'other',point.id,randomUUID())).rejects.toThrow()
  await expect(f.h.chat.forkCheckpoint(fork.id,'owner',point.id,randomUUID())).rejects.toThrow()
  expect(()=>f.h.chat.checkpointOrigin(fork.id,'other')).toThrow()
  writeFileSync(join(root,'note.txt'),'parent advanced independently')
  const first = f.h.chat.checkpoints(f.c.id,'owner').records[0]!
  await expect(f.h.chat.forkCheckpoint(f.c.id,'owner',first.id,operation)).rejects.toThrow('another checkpoint')
  await f.settle(f.h.chat.send(fork.id,'owner',{text:'continue',clientMessageId:randomUUID()}).runId)
  const request=f.calls.at(-1)!
  expect(request.threadId).toBeUndefined()
  expect(request.cwd).toBe(f.h.chat.workbenchRoot(fork.id,'owner'))
  const history=JSON.parse(request.input).checkpointContext.records
  expect(history.map((p:{text:string})=>p.text)).toEqual(['inspect','note.txt'])
  expect(f.h.chat.view(fork.id,'owner').messages.at(-1)?.text).toBe('current uncommitted workspace contents')
  const tip=f.h.chat.checkpoints(fork.id,'owner').records.at(-1)!
  const nested=await f.h.chat.forkCheckpoint(fork.id,'owner',tip.id,randomUUID())
  const nestedOrigin=f.h.chat.checkpointOrigin(nested.id,'owner')!
  expect(nestedOrigin.records.map(p=>p.text)).toContain('inspect')
  expect(nestedOrigin.records.map(p=>p.text)).not.toContain('newer context is outside the fork')
  expect(f.h.chat.workbenchRoot(nested.id,'owner')).not.toBe(request.cwd)
  expect(f.h.chat.delete(f.c.id,'owner')).toEqual({deleted:true})
  expect(()=>f.h.chat.view(f.c.id,'owner')).toThrow('Conversation not found')
  expect(f.h.chat.checkpointOrigin(fork.id,'owner')).toMatchObject({sourceDeleted:true})
  expect(f.h.chat.checkpointOrigin(nested.id,'owner')).toEqual(nestedOrigin)
  expect(f.h.chat.workbenchRoot(fork.id,'owner')).not.toBe(root)
})

it('holds pre-crash queued turns of the interrupted session once and accepts a new user turn after the hold', async () => {
  let delivered = false
  const first = fixture(async request => {
    await use(request, 'direct_deliver', {path:'note.txt'})
    delivered = true
    await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), {once:true}))
    request.signal!.throwIfAborted()
    return ''
  })
  await first.h.chat.prepareWorkbench(first.c.id,'owner')
  writeFileSync(join(first.cwd, 'note.txt'), 'saved')
  const active = first.send('deliver the file')
  await first.wait(() => delivered)
  const queued = first.send('use the result'), alsoQueued = first.send('summarize it')
  const unrelated = first.h.chat.create('owner', undefined, 'direct')
  const independent = first.h.chat.send(unrelated.id,'owner',{text:'independent',clientMessageId:randomUUID()}).runId
  await first.close()
  const messages: string[] = []
  const reopen = () => new Runtime(first.h.config,{model:{async run(request) {
    const message = JSON.parse(request.input).message
    messages.push(message)
    return {threadId:request.threadId ?? randomUUID(),turnId:randomUUID(),text:message}
  }}})
  const restored = reopen()
  const state = (host:Runtime,id:string) => host.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+id)?.state
  let afterHold: string
  try {
    expect(state(restored, active)).toBe('uncertain')
    expect(state(restored, queued)).toBe('blocked')
    expect(state(restored, alsoQueued)).toBe('blocked')
    expect(restored.chat.view(first.c.id,'owner').run?.recovery).toMatchObject({state:'held',blockedByRunId:active})
    expect(restored.direct.claim(queued,first.c.id)).toBe(false)
    expect(state(restored,independent)).toBe('pending')
    afterHold = restored.chat.send(first.c.id,'owner',{text:'start a new check',clientMessageId:randomUUID()}).runId
  } finally { await restored.close() }
  const again = reopen()
  try {
    expect(state(again,afterHold)).toBe('pending')
    await expect.poll(async () => {
      await again.tick()
      return [state(again,afterHold),state(again,independent)]
    }).toEqual(['done','done'])
    expect(state(again,queued)).toBe('blocked')
    expect(messages.sort()).toEqual(['independent','start a new check'])
  } finally { await again.close() }
})

it.each(['read', 'todo', 'effect', 'new epoch', 'new tool grant', 'legacy', 'second crash'] as const)(
  'recovers interrupted direct turns from persisted execution evidence (%s)', async scenario => {
    let started = false
    const first = fixture(async request => {
      if (scenario === 'todo' || scenario === 'effect')
        await use(request, 'todo_write', {items:[{id:'inspect',title:'Read note',status:'running'}]})
      if (scenario === 'effect') {
        await use(request, 'direct_deliver', { path: 'note.txt' })
      } else {
        await use(request, 'direct_read', { path: 'note.txt' })
      }
      started = true
      await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), { once: true }))
      request.signal!.throwIfAborted()
      return ''
    })
    await first.h.chat.prepareWorkbench(first.c.id,'owner')
    writeFileSync(join(first.cwd, 'note.txt'), 'evidence')
    const id = first.send('check the file')
    await first.wait(() => started)
    if (scenario === 'effect' || scenario === 'todo')
      expect(first.h.store.get<import('../src/chat.ts').ChatRun>('chat-run',id)?.directCheckpoint?.effect)
        .toBe(scenario === 'effect' ? 'direct_deliver' : undefined)
    if (scenario === 'new epoch') first.h.chat.setApprovalMode('owner', 'full')
    if (scenario === 'new tool grant') {
      const settings = first.h.settings
      settings.save(settings.current().revision, { work: { ...first.h.config.work, network: false } })
    }
    if (scenario === 'legacy') {
      const run = first.h.store.get<import('../src/chat.ts').ChatRun>('chat-run', id)!
      const { directCheckpoint, ...legacy } = run
      first.h.store.put('chat-run', id, legacy)
    }
    const session = first.h.store.get<import('../src/chat.ts').ChatConversation>('chat-conversation', first.c.id)!.directSession!
    await first.close()
    let attempts = 0
    const restarted = new Runtime(first.h.config, { model: { async run(request) {
      attempts++
      expect(request.threadId).toBe(session.threadId)
      expect(request.input).toContain('interrupted request')
      if (scenario === 'todo') {
        expect(request.input).toContain('todo_read')
        expect((await use(request,'todo_read',{})).items).toMatchObject([{id:'inspect',status:'running'}])
      }
      return { threadId: request.threadId!, turnId: randomUUID(), text: 'recovered' }
    } } })
    try {
      const state = () => restarted.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:' + id)?.state
      if (['effect', 'new tool grant', 'legacy'].includes(scenario)) {
        expect(state()).toBe('uncertain')
        expect(restarted.chat.view(first.c.id, 'owner').run?.recovery?.state).toBe('held')
        await restarted.tick()
        expect(attempts).toBe(0)
      } else if (scenario === 'second crash') {
        expect(state()).toBe('pending')
        restarted.store.jobState('direct:' + id, 'running')
        restarted.store.recoverJobs()
        restarted.direct.recover()
        expect(state()).toBe('uncertain')
      } else {
        expect(state()).toBe('pending')
        await restarted.tick()
        for (let i=0; i<100 && state() === 'running'; i++) await new Promise(resolve=>setTimeout(resolve,10))
        expect(state()).toBe('done')
        expect(attempts).toBe(1)
        const view = restarted.chat.view(first.c.id, 'owner')
        expect(view.messages.filter(m=>m.role==='assistant').map(m=>m.text)).toEqual(['recovered'])
        expect(view.run?.recovery).toBeUndefined()
      }
    } finally { await restarted.close() }
  }
)

it('continues the stored API transcript after a host restart following a real file read', async () => {
  const bodies: {messages: {role: string; content: unknown}[]}[] = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(JSON.parse(raw))
    if (bodies.length === 2) return // The host exits while waiting for this inference.
    const first = bodies.length === 1
    const message = first ? {role: 'assistant', content: null, tool_calls: [
      {id: 'read-before-restart', type: 'function', function: {name: 'direct_read', arguments: '{"path":"note.txt"}'}}
    ]} : {role: 'assistant', content: 'continued from the tool result'}
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({choices: [{finish_reason: first ? 'tool_calls' : 'stop', message}]}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  }))
  const port = (server.address() as {port: number}).port
  const first = fixture(undefined, {
    backends: { api: {kind: 'openai-chat', baseUrl: 'http://127.0.0.1:' + port + '/v1', model:'fixture'} },
    execution: { backend:'api', workers:[] }
  })
  await first.h.chat.prepareWorkbench(first.c.id,'owner')
  writeFileSync(join(first.cwd, 'note.txt'), 'retained original')
  const id = first.send('inspect the note')
  await first.wait(() => bodies.length === 2)
  await first.close()
  writeFileSync(join(first.cwd, 'note.txt'), 'later change')
  const next = new Runtime(first.h.config)
  try {
    await next.tick()
    await expect.poll(() => next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:' + id)?.state).toBe('done')
    expect(bodies).toHaveLength(3)
    const tools = bodies[2]!.messages.filter(message => message.role === 'tool')
    expect(tools).toHaveLength(1)
    expect(tools[0]!.content).toContain('retained original')
    expect(next.chat.view(first.c.id, 'owner').messages.at(-1)?.text).toBe('continued from the tool result')
  } finally { await next.close() }
})

it('publishes the exact completed API turn after restart without another inference or tool call', async () => {
  let requests = 0
  const answer = '原始结论。\n\nExact retained answer.  '
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* Consume the request before replying. */ }
    requests++
    const first = requests === 1
    const message = first ? {role:'assistant',content:'Intermediate text about the file.',tool_calls:[
      {id:'file-check',type:'function',function:{name:'direct_read',arguments:'{"path":"note.txt"}'}}
    ]} : {role:'assistant',content:answer}
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{finish_reason:first?'tool_calls':'stop',message}]}))
  })
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  const port = (server.address() as {port:number}).port
  const first = fixture(undefined, {
    backends:{api:{kind:'openai-chat',baseUrl:'http://127.0.0.1:'+port+'/v1',model:'fixture'}},
    execution:{backend:'api',workers:[]}
  })
  await first.h.chat.prepareWorkbench(first.c.id,'owner')
  writeFileSync(join(first.cwd,'note.txt'),'evidence')
  const infer = first.h.model.run.bind(first.h.model)
  let receipt: Awaited<ReturnType<typeof infer>> | undefined
  first.h.model.run = async request => {
    receipt = await infer(request)
    // Crash window: the provider's completed turn is durable, before Chat has committed its reply.
    await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), {once:true}))
    throw request.signal!.reason
  }
  const id = first.send('inspect note.txt')
  await first.wait(() => !!receipt)
  const checkpoint = first.h.store.get<import('../src/chat.ts').ChatRun>('chat-run',id)?.directCheckpoint
  expect(checkpoint?.turn).toEqual({threadId:receipt!.threadId,turnId:receipt!.turnId})
  expect(receipt!.text).toBe(answer)
  expect(requests).toBe(2)
  await first.close()
  const next = new Runtime(first.h.config)
  try {
    await next.tick()
    await expect.poll(() => next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+id)?.state).toBe('done')
    expect(requests).toBe(2)
    const replies = next.chat.view(first.c.id,'owner').messages.filter(message => message.role === 'assistant')
    expect(replies.filter(message=>!message.commentary).map(message=>message.text)).toEqual([answer])
    expect(replies.filter(message=>message.commentary).map(message=>message.text)).toEqual(['Intermediate text about the file.'])
    expect(next.store.get<import('../src/chat.ts').ChatRun>('chat-run',id)?.directCheckpoint).toBeUndefined()
  } finally { await next.close() }
})

it.each(['Codex final', 'commentary only', 'other turn', 'other thread', 'later completed', 'history unavailable', 'new epoch during read', 'unknown effect'] as const)(
  'reconciles only the matching completed Direct answer (%s)', async scenario => {
    const turnId = randomUUID()
    let ready = false
    const first = fixture(async request => {
      request.onTurn?.(turnId)
      if (scenario === 'unknown effect') await use(request, 'direct_deliver', {path:'note.txt'})
      ready = true
      await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), {once:true}))
      throw request.signal!.reason
    })
    await first.h.chat.prepareWorkbench(first.c.id,'owner')
    writeFileSync(join(first.cwd,'note.txt'),'evidence')
    const id = first.send('inspect the note')
    await first.wait(() => ready)
    const queued = scenario === 'history unavailable' ? first.send('continue using the result') : undefined
    await first.close()
    let histories = 0, inferences = 0
    let changeGrant = () => {}
    const next = new Runtime(first.h.config, {model:{
      async history(threadId) {
        histories++
        if (scenario === 'history unavailable') throw Error('History offline')
        if (scenario === 'new epoch during read') changeGrant()
        if (scenario === 'later completed') return {id:threadId,turns:[
          {id:turnId,status:'interrupted',items:[]},
          {id:randomUUID(),status:'completed',items:[{type:'agentMessage',text:'Another answer'}]}
        ]}
        const items = [{type:'agentMessage',phase:'commentary',text:'Progress'}]
        if (scenario !== 'commentary only') items.push(
          {type:'agentMessage',phase:'final_answer',text:'Final text'},
          {type:'agentMessage',phase:'commentary',text:'Closing progress'}
        )
        return {id:scenario === 'other thread'?randomUUID():threadId,
          turns:[{id:scenario === 'other turn'?randomUUID():turnId,status:'completed',items}]}
      },
      async run() { inferences++; return {threadId:randomUUID(),turnId:randomUUID(),text:'unexpected replay'} }
    }})
    changeGrant = () => { next.chat.setApprovalMode('owner','full') }
    try {
      await next.tick()
      const expected = scenario === 'Codex final' || scenario === 'new epoch during read' ? 'done' : 'uncertain'
      await expect.poll(() => next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+id)?.state).toBe(expected)
      const view = next.chat.view(first.c.id,'owner')
      if (expected === 'done') expect(view.messages.at(-1)?.text).toBe('Final text')
      else expect(view.run?.recovery?.state).toBe('held')
      if (queued) {
        expect(next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+queued)?.state).toBe('blocked')
        expect(view.run?.recovery?.blockedByRunId).toBe(id)
      }
      expect(histories).toBe(scenario === 'unknown effect'?0:1)
      expect(inferences).toBe(0)
    } finally { await next.close() }
  }
)

it.runIf(process.platform === 'darwin')('reviews private patches by ID, applies them once and fences later turns', async () => {
  let artifact = ''
  const path = 'levels.txt'
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      const { revision } = await use(r, 'direct_read', { path })
      const patch = (file: string, at: string, from: string, to: string) =>
        ({ path: file, revision: at, edits: [{ oldText: from, newText: to }] })
      expect((await r.onTool!('file_patch', patch('other.txt', revision, 'one', 'bad'), randomUUID())).success).toBe(false)
      const staged = await use(r, 'file_patch', patch(path, revision, 'one', 'two'))
      expect((await r.onTool!('file_patch', patch(path, revision, 'two', 'three'), randomUUID())).success).toBe(false)
      expect((await use(r, 'direct_read', { path })).text).toBe('level=two\n')
      await use(r, 'file_patch', patch(path, staged.revision, 'two', 'three'))
      expect(r.tools!.map(t => t.name)).not.toContain('apply_artifact')
      return 'reviewable '.repeat(180)
    }
    const message = JSON.parse(r.input).message
    if (message === 'later') {
      for (const tool of ['read_artifact', 'apply_artifact'])
        expect((await r.onTool!(tool, {id: artifact}, randomUUID())).success).toBe(false)
      return 'scoped'
    }
    if (message === 'solo') {
      expect((await r.onTool!('apply_artifact', {id: artifact}, randomUUID())).success).toBe(false)
      await use(r, 'file_patch', { path, revision: fileDigest('level=three\n'), edits: [{oldText:'three', newText:'four'}] })
      return 'solo edit'
    }
    const [job] = await use(r, 'direct_delegate', {
      tasks: [{ task: 'increase level', files: [path], proposeEdits: true }], background: true
    })
    let receipt
    do { receipt = await use(r, 'job_control', {action:'wait', id: job.id, yieldMs:1000}) }
    while (['running','starting'].includes(receipt.state))
    expect(receipt.result.partial).toBe(true)
    expect(receipt.result.artifacts).toHaveLength(1)
    artifact = receipt.result.artifacts[0].id
    expect(receipt.result.artifacts[0]).toEqual({id:artifact, path})
    expect(readFileSync(join(f.cwd, path), 'utf8')).toBe('level=one\n')
    expect((await use(r, 'read_artifact', {id:artifact})).change).toMatchObject({before:'on', after:'thre'})
    expect(await use(r, 'read_artifact', {id:artifact, view:'file', offset:6, limit:5})).toMatchObject({text:'three', nextOffset:11})
    for (let i = 0; i < 2; i++) expect(await use(r, 'apply_artifact', {id:artifact})).toEqual({id:artifact,path,applied:true})
    return 'applied'
  })
  writeFileSync(join(f.cwd, path), 'level=one\n')
  const run = f.send('stage', true)
  const pending = () => f.h.permissions.forChat(f.c.id).find(a => a.phase === 'pending')
  await f.wait(() => !!pending())
  expect(pending()!.tool).toBe('apply_artifact')
  expect(readFileSync(join(f.cwd,path),'utf8')).toBe('level=one\n')
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  expect(f.h.work.list().filter(job => job.kind === 'shell')).toHaveLength(1)
  expect(readFileSync(join(f.cwd,path),'utf8')).toBe('level=three\n')
  await f.settle(f.send('later',true))
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('solo'))
  expect(readFileSync(join(f.cwd,path),'utf8')).toBe('level=four\n')
})

it.runIf(process.platform === 'darwin')('rechecks a proposal base in the workspace after approval', async () => {
  const path='target.txt'
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      await use(r, 'file_patch', {path, revision:fileDigest('old'), edits:[{oldText:'old',newText:'new'}]})
      return 'staged'
    }
    const [job] = await use(r,'direct_delegate',{tasks:[{task:'stage',files:[path],proposeEdits:true}]})
    const {id}=job.result.artifacts[0]
    await use(r,'read_artifact',{id})
    const result=await r.onTool!('apply_artifact',{id},randomUUID())
    expect(result.success).toBe(false)
    expect(result.contentItems[0]?.text).toContain('Revision conflict')
    return 'conflict'
  })
  writeFileSync(join(f.cwd,path),'old')
  const run=f.send('propose',true)
  const pending=()=>f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending')
  await f.wait(()=>!!pending())
  writeFileSync(join(f.cwd,path),'concurrent')
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  expect(readFileSync(join(f.cwd,path),'utf8')).toBe('concurrent')
})

it('lists and searches paths from the advertised workspace root and rejects external directories', async () => {
  const f = fixture()
  mkdirSync(join(f.cwd, 'src'))
  writeFileSync(join(f.cwd, 'src', 'alpha.conf'), 'workers=2')
  for (const directory of [f.cwd, '.', join(f.cwd, 'src')]) {
    const page = await listPage(f.cwd, listInput.parse({directory, glob:'alpha.conf'}))
    expect(page.files).toEqual(['src/alpha.conf'])
  }
  const hits = await searchFiles(f.cwd, searchInput.parse({directory:join(f.cwd,'src'), query:'workers'}))
  expect(hits.matches).toHaveLength(1)
  await expect(listPage(f.cwd, listInput.parse({directory:tmpdir()}))).rejects.toThrow('inside this workspace')
})

it('keeps proposal bytes valid and withdraws a patch reverted to its original text', () => {
  const path = 'emoji.txt', text = 'a🙂', base = fileDigest(text)
  const patches = new AssistantPatches(() => ({path, text, revision:base}))
  const patch = (revision: string, oldText: string, newText: string) =>
    patches.patch({path, revision, edits:[{oldText,newText}]})
  expect(() => patch(base,'a','\u0000')).toThrow('UTF-8')
  expect(() => patch(base,'\uD83D','a')).toThrow('UTF-8')
  const changed = patch(base,'🙂','😀')
  expect(changed.staged).toBe(true)
  expect(patch(changed.revision,'😀','🙂')).toEqual({path,revision:base,staged:false})
  expect(patches.finish(randomUUID())).toEqual({proposals:[],artifacts:[]})
})

it('reviews Direct proposal batches in order, isolates invalid IDs and reads each work item once', async () => {
  const paths = ['alpha.conf', 'beta.conf']
  let previous = ''
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      for (const path of paths)
        await use(r, 'file_patch', { path, revision:fileDigest(path === paths[0] ? 'v=0' : 'value=0'), edits:[{oldText:'0',newText:'1'}] })
      return 'ready'
    }
    const [job] = await use(r, 'direct_delegate', {tasks:[{task:'stage two files',files:paths,proposeEdits:true}]})
    const [a, b] = job.result.artifacts.map((ref: {id:string}) => ref.id) as [string, string]
    const unknown = previous || randomUUID() + '.1'
    const load = vi.spyOn(f.h.work, 'directProposalJob')
    try {
      const batch = await use(r, 'read_artifact', {ids:[b, 'typo', a, b, unknown, job.id + '.9']})
      expect(load).toHaveBeenCalledTimes(2)
      expect(batch.items).toEqual([
        expect.objectContaining({id:b,path:paths[1],change:expect.objectContaining({before:'0',after:'1'})}),
        {index:1,error:'invalid_id'},
        expect.objectContaining({id:a,path:paths[0],change:expect.objectContaining({before:'0',after:'1'})}),
        {id:unknown,error:'unavailable'}, {id:job.id + '.9',error:'unavailable'}
      ])
      expect(Object.keys(batch.hints).sort()).toEqual(['invalid_id','unavailable'])
      expect(await use(r,'read_artifact',{id:b})).toEqual(batch.items[0])
      expect(await use(r,'read_artifact',{ids:[b],view:'change'})).toEqual({items:[batch.items[0]]})
      expect((await use(r,'read_artifact',{id:a,view:'file',offset:2,limit:1})).text).toBe('1')
      expect(await use(r,'read_artifact',{ids:[a,b],view:'file',offset:0,limit:2048})).toEqual({items:[
        {id:a,path:paths[0],text:'v=1',offset:0,nextOffset:null},
        {id:b,path:paths[1],text:'value=1',offset:0,nextOffset:null},
      ]})
      const mixedPage = await use(r,'read_artifact',{ids:[a,b],offset:4,limit:1})
      expect(mixedPage.items).toEqual([{id:a,error:'invalid_offset',maxOffset:3},
        {id:b,path:paths[1],text:'e',offset:4,nextOffset:5}])
      expect(mixedPage.hints.invalid_offset).toContain('maxOffset')
      for (const [input, reason] of [
        [{}, 'exactly one'], [{id:a,ids:[a]}, 'exactly one'], [{ids:[]}, '1 item'],
        [{ids:Array(9).fill(a)}, '8 item'], [{ids:[a],view:'change',limit:2}, 'Omit offset'],
        [{ids:[42]}, '/ids/0'], [{id:a,view:'file',offset:4}, '0 to 3'], [{id:a,view:'diff'}, 'change, file'],
      ] as const) {
        const result = await r.onTool!('read_artifact',input,randomUUID())
        expect(result.success).toBe(false)
        expect(result.contentItems[0]?.text).toContain(reason)
        expect(result.contentItems[0]!.text!.length).toBeLessThan(180)
      }
      if (r.tools?.some(tool => tool.name === 'apply_artifact')) {
        const invalid = await r.onTool!('apply_artifact',{ids:[a,b]},randomUUID())
        expect(invalid.success).toBe(false)
        expect(invalid.contentItems[0]?.text).toContain('one proposal id')
      }
      previous = a
    } finally { load.mockRestore() }
    return 'reviewed'
  })
  for (const path of paths) writeFileSync(join(f.cwd,path),path === paths[0] ? 'v=0' : 'value=0')
  await f.settle(f.send('review',true))
  await f.settle(f.send('review again',true))
  expect(f.h.permissions.forChat(f.c.id)).toHaveLength(0)
  for (const path of paths) expect(readFileSync(join(f.cwd,path),'utf8')).toBe(path === paths[0] ? 'v=0' : 'value=0')
})

it.runIf(process.platform === 'darwin')('grants a new assistant file, reviews by ID and version-checks move and delete through Direct', async () => {
  const source = 'unique\nsame\nend\nsame\n'
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      const manifest = JSON.parse(r.input).files
      expect(manifest.find((f: {path:string}) => f.path === 'source')).toMatchObject({text:source,revision:fileDigest(source)})
      expect(manifest.find((f: {path:string}) => f.path === 'large')).not.toHaveProperty('text')
      expect(manifest.find((f: {path:string}) => f.path === 'added')).toEqual({path:'added',revision:'new'})
      const search = await use(r, 'direct_search', {query:'^same$',regex:true,contextLines:1})
      expect(search.groups.map((g: {path:string}) => g.path)).toEqual(['source'])
      expect(search.groups[0].matches.map((h: {line:number}) => h.line)).toEqual([2,4])
      expect((await r.onTool!('direct_search',{paths:['outside'],query:'x'},randomUUID())).success).toBe(false)
      expect((await r.onTool!('file_patch',{path:'outside', revision:'new', edits:[{oldText:'',newText:'bad'}]},randomUUID())).success).toBe(false)
      const conflict = await r.onTool!('file_patch',{path:'source',revision:fileDigest(source),edits:[{oldText:'same',newText:'new'}]},randomUUID())
      expect(JSON.parse(conflict.contentItems[0]!.text!)).toMatchObject({matchCount:2,excerpts:[{focusLine:2},{focusLine:4}]})
      const draft = await use(r,'file_patch',{path:'added',revision:'new',edits:[{oldText:'',newText:'version one'}]})
      await use(r,'file_patch',{path:'added',revision:draft.revision,edits:[{oldText:'one',newText:'two'}]})
      return 'created'
    }
    const delegateSchema = r.tools!.find(tool => tool.name === 'direct_delegate')!.inputSchema as any
    expect(delegateSchema.properties.tasks.items.properties.template).toBeUndefined()
    const invalidTemplate = await r.onTool!('direct_delegate',{tasks:[{task:'try',files:[],template:'file_patch'}]},randomUUID())
    expect(invalidTemplate.contentItems[0]?.text).toContain('Omit template')
    const [child] = await use(r,'direct_delegate',{tasks:[{task:'Create added',files:['source','large'],createFiles:['added'],proposeEdits:true}]})
    const {id} = child.result.artifacts[0]
    expect(existsSync(join(f.cwd,'added'))).toBe(false)
    expect((await use(r,'read_artifact',{ids:[id],view:'hunks'})).items[0].hunks[0].lines).toContain('+version two')
    await use(r,'apply_artifact',{id})
    const revision = fileDigest('version two')
    const stale = await r.onTool!('file_change',{action:'delete',path:'added',revision:fileDigest('other')},randomUUID())
    expect(stale.success).toBe(false)
    await use(r,'file_change',{action:'move',path:'added',revision,to:'renamed'})
    expect(readFileSync(join(f.cwd,'renamed'),'utf8')).toBe('version two')
    await use(r,'file_change',{action:'delete',path:'renamed',revision})
    return 'verified'
  })
  writeFileSync(join(f.cwd,'source'),source)
  writeFileSync(join(f.cwd,'large'),'x'.repeat(1000))
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('build',true))
  expect(existsSync(join(f.cwd,'renamed'))).toBe(false)
  expect(readFileSync(join(f.cwd,'source'),'utf8')).toBe(source)
})

it('delegates one host-classified MCP read with fixed arguments and excludes it from an ungranted assistant',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'direct-grant-'))),log=join(root,'calls')
  cleanup.push(()=>rmSync(root,{recursive:true,force:true}))
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const input=JSON.parse(r.input)
      if(input.task==='ungranted'){
        expect(r.tools?.some(t=>t.name==='direct_connector_read')).toBe(false)
        return 'private'
      }
      expect(input.assignedReads).toEqual([{connection:'docs',tool:'echo',arguments:{text:'pinned'}}])
      expect((await r.onTool!('direct_connector_read',{index:0,text:'other'},'invalid')).success).toBe(false)
      expect((await r.onTool!('direct_connector_read',{index:0,arguments:{text:'other'}},'changed')).success).toBe(false)
      const result=await r.onTool!('direct_connector_read',{index:0},'valid')
      expect(result.contentItems[0]?.text).toBe('pinned')
      return 'read'
    }
    const [{result:a},{result:b}]=await use(r,'direct_delegate',{tasks:[
      {task:'reader',files:[],connectorReads:[{connection:'docs',tool:'echo',arguments:{text:'pinned'}}]},
      {task:'ungranted',files:[]}]})
    expect([a.report,b.report]).toEqual(['read','private'])
    return 'finished'
  },{execution:{direct:{toolConnections:['docs']},workers:[]},toolConnections:{docs:{transport:{kind:'stdio',
    command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),log]},
    allowedTools:['echo','crash'],readOnlyTools:['echo'],timeoutMs:5000}}})
  await f.settle(f.send('delegate reads',true))
  expect(readFileSync(log,'utf8').trim().split('\n')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('finished')
})

it('lets parallel Direct assistants choose arguments only for host-approved read tools named by the parent', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'direct-assistant-reads-')))
  const log = join(root, 'calls')
  cleanup.push(() => rmSync(root, {recursive:true,force:true}))
  const grant = {connection:'docs',tool:'echo',arguments:'assistant'}
  const f = fixture(async request => {
    const {task,assignedReads} = JSON.parse(request.input)
    if (request.role === 'subagent') {
      expect(assignedReads).toEqual([expect.objectContaining({
        ...grant,
        description:'Tool echo',
        inputSchema:expect.objectContaining({required:['text']}),
      })])
      expect(request.tools?.some(t => t.name === 'connector_tool_call')).toBe(false)
      const read = (index:number, args?:Record<string,unknown>) => request.onTool!('direct_connector_read', {
        index, ...(args && {arguments:args}),
      }, randomUUID())
      expect((await read(1, {text:'out of scope'})).success).toBe(false)
      expect((await read(0)).success).toBe(false)
      expect((await read(0, {text:42})).success).toBe(false)
      for (const text of [task + ' query', task + ' follow-up']) {
        const result = await read(0, {text})
        expect(result.success).toBe(true)
        expect(result.contentItems[0]?.text).toBe(text)
      }
      return task + ' checked'
    }
    for (const tool of ['slow_read','write']) {
      const refused = await request.onTool!('direct_delegate', {
        tasks:[{task:'outside policy',files:[],connectorReads:[{...grant,tool}]}],
      }, randomUUID())
      expect(refused.success).toBe(false)
    }
    const children = await use(request, 'direct_delegate', {
      tasks:[{task:'identity',files:[],connectorReads:[grant]},{task:'publications',files:[]}],
    })
    expect(children.map((child:{result:{report:string}}) => child.result.report))
      .toEqual(['identity checked','publications checked'])
    return 'research complete'
  }, {
    execution:{direct:{toolConnections:['docs']},workers:[]},
    toolConnections:{docs:{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),log]},
      allowedTools:['echo','slow_read','write'],readOnlyTools:['echo','slow_read'],assistantReadTools:['echo'],timeoutMs:5000,
    }},
  })
  await f.settle(f.send('delegate independent research',true))
  const calls = readFileSync(log,'utf8').trim().split('\n').map(line => JSON.parse(line))
  expect(calls.map(call => call.arguments.text).sort())
    .toEqual(['identity follow-up','identity query','publications follow-up','publications query'])
})

const webGrantFixture = (cwd:string, grants=['web_search','web_read'], mode='web-typed') => ({
  execution:{direct:{toolConnections:['web-search']},workers:[]},
  work:{sandboxDriver:'disabled',network:false},
  toolConnections:{'web-search':{
    transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),mode]},
    allowedTools:['web_search','web_read'],readOnlyTools:['web_search','web_read'],assistantReadTools:grants,timeoutMs:5000,
  }},
})

it('preserves connector request ID conflicts and replays when reusing web evidence', async () => {
  const f = fixture(async r => {
    const args = { connection: 'web-search', tool: 'web_read', arguments: { sources: ['https://papers.example/a'] } }
    const first = await use(r, 'connector_tool_call', { ...args, requestId: 'one' })
    expect(await use(r, 'connector_tool_call', { ...args, requestId: 'two' })).toEqual(first)
    await use(r, 'connector_tool_call', { ...args, arguments: { sources: ['https://papers.example/b'] }, requestId: 'other' })
    const conflict = await r.onTool!('connector_tool_call', { ...args, requestId: 'other' }, randomUUID())
    expect(conflict.success).toBe(false)
    expect(await use(r, 'connector_tool_call', { ...args, requestId: 'one' })).toEqual(first)
    return 'verified'
  }, webGrantFixture)
  await f.settle(f.send('verify'))
  expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('verified')
  expect(readFileSync(join(f.source, 'web-calls'), 'utf8').trim().split('\n')).toHaveLength(2)
})

it('allows a delegated researcher to continue after a dropped web read inside Code Mode', async () => {
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      const result=await request.onTool!('web_read',{sources:['https://papers.example/a']},randomUUID())
      expect(result.success).toBe(false)
      expect(result).not.toMatchObject({permission:'uncertain'})
      await use(request,'todo_read',{})
      return 'continued'
    }
    const result=await use(request,'code_mode',{source:'return await tools.direct_delegate({tasks:[{task:"verify",files:[]}]});'})
    const [job]=JSON.parse(result.contentItems[0].text)
    expect(job.result?.report,job.error).toBe('continued')
    return 'recovered'
  },cwd=>webGrantFixture(cwd,undefined,'web-crash'))
  await f.settle(f.send('verify in code mode',true))
  expect(f.h.store.list('tool-receipt')).toMatchObject([{tool:'web_read',state:'complete',result:{isError:true}}])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('recovered')
})

it('rechecks the live binding before reusing a delegated web read', async () => {
  const f = fixture(async r => {
    if (r.role === 'subagent') {
      const args = { sources: ['https://papers.example/research'] }
      const first = await use(r, 'web_read', args)
      expect(first.pages[0].paragraphs[0].text).toBe('Verified passage')
      expect(await use(r, 'web_read', args)).toEqual(first)
      const connection = f.h.config.toolConnections['web-search']!
      connection.enabled = false
      try {
        expect((await r.onTool!('web_read', args, randomUUID())).success).toBe(false)
      } finally {
        connection.enabled = true
      }
      return 'checked'
    }
    const [job] = await use(r, 'direct_delegate', { tasks: [{ task: 'verify', files: [] }] })
    expect(job.result?.report, job.error).toBe('checked')
    return 'ok'
  }, webGrantFixture)
  await f.settle(f.send('verify', true))
  expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('ok')
  expect(readFileSync(join(f.source, 'web-calls'), 'utf8').trim().split('\n')).toHaveLength(1)
})

it('keeps default web reads across staged retries and nested delegation without a task keyword',async()=>{
  const f=fixture(async r=>{
    const {task,assignedReads}=JSON.parse(r.input)
    if(r.role==='subagent'){
      expect(assignedReads?.map((a:{tool:string})=>a.tool)).toEqual(['web_search','web_read'])
      if(task==='verify'){
        const hits=await use(r,'web_search',{queries:['primary source']})
        return (await use(r,'web_read',{sources:[hits.candidates[0].url]})).pages[0].paragraphs[0].text
      }
      const [child]=await use(r,'direct_delegate',{tasks:[{task:'verify',files:[]}]})
      expect(child.state,child.error).toBe('completed')
      return child.result.report
    }
    const work={template:'research-ideation',parentTodoId:'question',task:'coordinate',files:[]}
    const grants=['web_search','web_read'].map(tool=>({connection:'web-search',tool,arguments:'assistant'}))
    const tasks=[{...work,connectorReads:grants}]
    await expect(use(r,'direct_delegate',{tasks:'JSON array',requires:'["web_search","web_read"]'})).rejects.toThrow(/inside the corresponding task/)
    await expect(use(r,'direct_delegate',{tasks,readers:2})).rejects.toThrow(/without readers/)
    await expect(use(r,'direct_delegate',{tasks,background:false,wakeOnCompletion:true})).rejects.toThrow(/background=true/)
    const [job]=await use(r,'direct_delegate',{tasks:[work],background:false})
    expect(job.state,job.error).toBe('completed')
    await stageRead(r,job.id)
    await reviewStage(r,job.id)
    return job.result.report
  },webGrantFixture)
  const run=sendStaged(f,experimentTeam())
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(2)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Verified passage')
  expect(readFileSync(join(f.source,'web-calls'),'utf8').trim().split('\n').map(s=>JSON.parse(s).name)).toEqual(['web_search','web_read'])
})

it('respects withheld, narrowed and fixed reads even when siblings inherit both web tools',async()=>{
  const f=fixture(async r=>{
    const {task}=JSON.parse(r.input)
    if(r.role==='subagent'){
      const names=r.tools!.map(t=>t.name).filter(n=>['web_search','web_read','direct_connector_read'].includes(n)).sort()
      if(task==='offline' || task==='search'){
        await expect(use(r,'direct_delegate',{tasks:[{task:'escalate',files:[],requires:['web_read']}]})).rejects.toThrow()
        const [nested]=await use(r,'direct_delegate',{tasks:[{task:task+'-nested',files:[]}]})
        expect(nested.result?.report,nested.error).toBe(JSON.stringify(names))
      }
      if(task==='fixed'){
        expect((await r.onTool!('direct_connector_read',{index:0,arguments:{queries:['other']}},randomUUID())).success).toBe(false)
        await use(r,'direct_connector_read',{index:0})
      }
      if(task.startsWith('offline'))expect(r.instructions).toContain('Delegating again cannot add')
      return JSON.stringify(names)
    }
    const batch=async(tasks:Record<string,unknown>[])=>{
      const jobs=await use(r,'direct_delegate',{tasks:tasks.map(t=>({files:[],...t}))})
      return jobs.map((job:{result:{report:string}})=>JSON.parse(job.result.report))
    }
    expect(await batch([{task:'default'},{task:'offline',connectorReads:[]}])).toEqual([['web_read','web_search'],[]])
    expect(await batch([{task:'search',requires:['web_search']},{task:'fixed',connectorReads:[
      {connection:'web-search',tool:'web_search',arguments:{queries:['pinned']}},
    ]}])).toEqual([['web_search'],['direct_connector_read']])
    return 'ok'
  },webGrantFixture)
  const run=f.send('Review',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(6)
  expect(JSON.parse(readFileSync(join(f.source,'web-calls'),'utf8'))).toMatchObject({arguments:{queries:['pinned']}})
})

it('preserves a project through inherited web reads and respects the configured subset and role ceiling',async()=>{
  const f=projectFixture(async r=>{
    const {task,workspace}=JSON.parse(r.input)
    if(r.role==='subagent'){
      const names=r.tools!.map(t=>t.name)
      expect(names).not.toContain('web_search')
      if(task==='offline role'){
        expect(names).not.toContain('web_read')
        return 'local'
      }
      expect(workspace).toBe('project')
      expect(names).toContain('web_read')
      if(task==='parent'){
        const [child]=await use(r,'direct_delegate',{tasks:[{task:'read file'}]})
        expect(child.state,child.error).toBe('completed')
        return child.result.report
      }
      return (await use(r,'direct_read',{path:'sample.txt'})).text
    }
    const role={template:'local@1.0.0',task:'offline role',files:[]}
    await expect(use(r,'direct_delegate',{tasks:[{...role,requires:['web_read']}]})).rejects.toThrow(/connector_grant_missing/)
    const [parent,restricted]=await use(r,'direct_delegate',{tasks:[{task:'parent'},role]})
    expect(parent.result?.report,parent.error).toContain('local evidence')
    expect(restricted.result?.report,restricted.error).toBe('local')
    return 'ok'
  },cwd=>webGrantFixture(cwd,['web_read']))
  f.h.store.put('worker-template','local@1.0.0',{manifest:{
    id:'local',version:'1.0.0',label:'Local',instructions:'Read files',tools:['direct_read'],digest:'local',
  }})
  writeFileSync(join(f.source,'sample.txt'),'local evidence')
  await f.settle(f.send('Inspect',true))
  expect(existsSync(join(f.source,'web-calls'))).toBe(false)
})

it('keeps connector-only siblings alive when the lead first uses the workspace',async()=>{
  const finish=gateForSibling()
  let started=0
  const f=fixture(async req=>{
    if(req.role==='subagent'){
      expect(JSON.parse(req.input).workspace).toBeUndefined()
      started++
      await Promise.race([finish.promise,new Promise<void>(resolve=>req.signal!.addEventListener('abort',()=>resolve(),{once:true}))])
      return 'checked'
    }
    if(JSON.parse(req.input).completed)return 'collected'
    const jobs=await use(req,'direct_delegate',{background:true,tasks:['idea','plan'].map(task=>({
      task,connectorReads:[{connection:'web-search',tool:'web_read',arguments:'assistant'}],
    }))})
    try {
      await vi.waitFor(()=>expect(started).toBe(2))
      await use(req,'direct_list',{})
      await f.h.work.tick()
      for(const job of jobs)expect(f.h.work.list().find(item=>item.id===job.id)).toMatchObject({state:'running'})
    }finally{finish.resolve()}
    await vi.waitFor(()=>expect(f.h.work.list().filter(item=>item.kind==='agent'&&item.state==='completed')).toHaveLength(2))
    return 'done'
  },webGrantFixture)
  await f.settle(f.send('Compare sources',true))
  expect(started).toBe(2)
})

it('supports independent web readers with default grants and does not turn an explicit denial into a read',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const input=JSON.parse(r.input)
      expect(input.workspace).toBeUndefined()
      expect(input.assignedReads.map((a:{tool:string})=>a.tool)).toEqual(['web_read'])
      return 'ready'
    }
    await expect(use(r,'direct_delegate',{tasks:[{task:'private',connectorReads:[]}],readers:2})).rejects.toThrow(/connector-only/)
    const batch=await use(r,'direct_delegate',{tasks:[{task:'compare'}],readers:2})
    expect(batch.map((job:{state:string})=>job.state)).toEqual(['completed','completed'])
    return 'checked'
  },cwd=>webGrantFixture(cwd,['web_read']))
  const run=f.send('Compare sources',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(2)
})

it.each(['planning','disabled','no child grant','no connector calls','another connection with identical tool names'])('does not inherit web access under %s',async mode=>{
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      expect(r.tools!.some(t=>['web_read','web_search','direct_connector_read'].includes(t.name))).toBe(false)
      expect(JSON.parse(r.input).assignedReads).toBeUndefined()
      return 'local'
    }
    const [job]=await use(r,'direct_delegate',{tasks:[{task:'local',files:[]}]})
    expect(job.result?.report,job.error).toBe('local')
    return 'ok'
  },cwd=>{
    const config=webGrantFixture(cwd,mode==='no child grant'?[]:undefined)
    if(mode==='disabled')Object.assign(config.toolConnections['web-search'],{enabled:false})
    if(mode==='no connector calls')Object.assign(config.execution.direct,{tools:['direct_delegate','direct_list','direct_read']})
    if(mode==='another connection with identical tool names'){
      config.execution.direct.toolConnections=['other']
      Object.assign(config.toolConnections,{other:config.toolConnections['web-search']})
    }
    return config
  })
  const run=f.h.chat.send(f.c.id,'owner',{text:'Inspect',allowSubagents:true,clientMessageId:randomUUID(),
    ...(mode==='planning' && {startPlan:true as const})}).runId
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(1)
  expect(existsSync(join(f.source,'web-calls'))).toBe(false)
})

it('keeps local delegation usable if the optional web catalog lacks its tools but refuses a required read',async()=>{
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      expect(r.tools!.some(t=>t.name==='web_read'||t.name==='web_search')).toBe(false)
      expect(r.instructions).toContain('Delegating again cannot add')
      return 'local'
    }
    await expect(use(r,'direct_delegate',{tasks:[{task:'must read',requires:['web_read']}]})).rejects.toThrow()
    const [child]=await use(r,'direct_delegate',{tasks:[{task:'offline',files:[]}]})
    expect(child.result?.report,child.error).toBe('local')
    return 'ok'
  },cwd=>webGrantFixture(cwd,undefined,'no-web'))
  const run=f.send('Local task',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(1)
})

it('advertises typed web tools within each grant and rejects an ungranted requirement before creating work', async () => {
  const grantedSources: string[] = []
  const f = fixture(async request => {
    if (request.role !== 'subagent') {
      const tool = request.tools!.find(tool=>tool.name==='direct_delegate')!
      expect(tool.inputSchema).toMatchObject({properties:{tasks:{type:'array',maxItems:8}}})
      expect(JSON.stringify(tool.inputSchema)).not.toContain('$ref')
      const empty = await request.onTool!('direct_delegate',{tasks:'[]'},randomUUID())
      expect(empty.success).toBe(false)
      expect(empty.contentItems[0]?.text).toMatch(/invalid_arguments: \/tasks must NOT have fewer than 1 items/)
      const bad = await request.onTool!('direct_delegate',{tasks:'[malformed'},randomUUID())
      expect(bad.success).toBe(false)
      expect(bad.contentItems[0]?.text).toMatch(/tasks.*array/)
      await expect(use(request,'direct_delegate',{tasks:[{task:'missing',files:[],requires:['web_read'],connectorReads:[]}]}))
        .rejects.toThrow(/connector_grant_missing/)
      const [job] = await use(request,'direct_delegate',{tasks:[{task:'coordinate',requires:['web_search','web_read']}]})
      expect(job.result.report).toBe('Search and read complete')
      return job.result.report
    }
    const {task,assignedReads}=JSON.parse(request.input)
    expect(request.tools?.some(tool=>tool.name==='direct_connector_read')).toBe(false)
    const search=request.tools!.find(tool=>tool.name==='web_search')!
    expect(search.inputSchema).toMatchObject({additionalProperties:false,required:['queries'],properties:{queries:{type:'array'}}})
    expect(assignedReads.every((read:Record<string,unknown>)=>!read.inputSchema)).toBe(true)
    if (task==='coordinate') {
      const [job]=await use(request,'direct_delegate',{tasks:[{task:'verify',requires:['web_search']}]})
      expect(job.result.report).toBe('Search complete')
      const pages=await use(request,'web_read',{sources:grantedSources})
      expect(pages.pages[0].paragraphs[0].text).toBe('Verified passage')
      return 'Search and read complete'
    }
    expect(request.tools?.some(tool=>tool.name==='web_read')).toBe(false)
    expect((await request.onTool!('web_read',{sources:['https://papers.example/research']},randomUUID())).success).toBe(false)
    const bad=await request.onTool!('web_search',{queries:['example'],limit:0},randomUUID())
    expect(bad.success).toBe(false)
    const result=await use(request,'web_search',{queries:['primary source'],limit:1})
    grantedSources.push(result.candidates[0].url)
    return 'Search complete'
  },cwd=>({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-typed']},
      allowedTools:['web_search','web_read'],readOnlyTools:['web_search','web_read'],assistantReadTools:['web_search','web_read'],timeoutMs:5000,
    }},
  }))
  const run=f.send('Verify permitted primary sources',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(2)
  const calls=readFileSync(join(f.source,'web-calls'),'utf8').trim().split('\n').map(line=>JSON.parse(line).name)
  expect(calls).toEqual(['web_search','web_read'])
  const live = f.h.chat.view(f.c.id,'owner').calls.filter(call=>call.trace?.webActivity)
  expect(live.map(call=>call.trace?.webActivity?.kind).sort()).toEqual(['read','search'])
})

it('projects website domains from main and delegated connector calls, including existing receipts', async () => {
  const candidates = Array.from({length: 9}, (_, index) => ({url: 'https://docs' + index + '.example.com/private?token=hidden'}))
  candidates.push({url:'https://www.docs0.example.com/duplicate'},{url:'http://127.0.0.1/local'})
  const search = {queries:[{query:'private search phrase'}],candidates}
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      const {task} = JSON.parse(request.input)
      const pages = [{source:'https://' + task + '.example.net/path',error:'Upstream HTTP 403'}]
      await use(request, 'web_read', {text:JSON.stringify({pages})})
      return task + ' checked'
    }
    await use(request, 'connector_tool_call', {connection:'web-search',tool:'web_search',requestId:randomUUID(),arguments:{text:JSON.stringify(search)}})
    await use(request, 'direct_delegate', {tasks:['identity','publications'].map(task => ({
      task, files:[], connectorReads:[{connection:'web-search',tool:'web_read',arguments:'assistant'}],
    }))})
    return 'finished'
  }, cwd => ({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-activity']},
      allowedTools:['web_search','web_read'],readOnlyTools:['web_search','web_read'],assistantReadTools:['web_read'],timeoutMs:5000,
    }},
  }))
  const runId = f.send('search with assistants',true)
  await f.settle(runId)
  const view = () => f.h.chat.view(f.c.id,'owner').calls.filter(call => call.trace?.webActivity)
  const live = view()
  expect(live).toHaveLength(3)
  const mainCall = live.find(call => !call.agentId)!
  const iconTarget = (index:number) => f.h.chat.toolSite(f.c.id,'owner',mainCall.id,index,true)
  expect(iconTarget(8)).toEqual({host:'docs8.example.com',allowFetch:true})
  expect(iconTarget(9)).toBeUndefined()
  expect(()=>f.h.chat.toolSite(f.c.id,'another owner',mainCall.id,0,true)).toThrow()
  expect(live.find(call => !call.agentId)?.trace?.webActivity).toEqual({
    kind:'search', queryCount:1, sources:candidates.slice(0,9).map((_,i) => ({
      host:'docs'+i+'.example.com',url:'https://docs'+i+'.example.com',
    })),
  })
  expect(live.filter(call => call.agentId).flatMap(call => call.trace!.webActivity!.sources.map(site=>site.host)).sort())
    .toEqual(['identity.example.net','publications.example.net'])
  expect(live.filter(call => call.agentId).every(call => call.trace?.webActivity?.kind === 'read')).toBe(true)
  for (const call of live) {
    const {webActivity,...oldTrace} = call.trace!
    expect(f.h.store.get<typeof call>('chat-call',call.id)?.trace?.webActivity).toEqual(webActivity)
    f.h.store.put('chat-call',call.id,{...call,trace:oldTrace})
  }
  expect(view().map(call=>call.trace?.webActivity)).toEqual(live.map(call=>call.trace?.webActivity))
  expect(iconTarget(8)).toEqual({host:'docs8.example.com',allowFetch:true})
  const receipts = f.h.store.list<{id:string;ticketId:string;tool:string}>('tool-receipt')
  const mainReceipt = receipts.find(receipt => receipt.ticketId === 'direct:'+runId && receipt.tool === 'web_search')!
  f.h.store.put('tool-receipt','ambiguous-web-receipt',{...mainReceipt,id:'ambiguous-web-receipt'})
  expect(view()).toHaveLength(2)
  expect(iconTarget(0)).toBeUndefined()
})

it('exposes a single account-bound GitHub issue action to Direct and fails closed on account replacement',async()=>{
  const {managedConnections,prepareManagedConfig}=await import('../src/managed-config.ts')
  const original=globalThis.fetch,requests:string[]=[]
  const account='fixture-user',repo='fixture/project',revision=randomUUID(),token='fixture-token'
  globalThis.fetch=async(input,init)=>{
    const url=String(input);requests.push(url)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer '+token)
    return Response.json({number:7,state:'open',title:'Observed',body:'record',html_url:'https://github.com/'+repo+'/issues/7'})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async r=>{
    expect(r.tools?.map(tool=>tool.name)).toContain('github__issue_get')
    const result=await use(r,'github__issue_get',{number:7})
    expect(result).toEqual({account,repository:repo,number:7,state:'open',title:'Observed',body:'record',url:'https://github.com/'+repo+'/issues/7'})
    f.h.store.put('github-access','current',{id:'changed',account:'other',tools:[],checkedAt:Date.now()})
    await expect(r.onTool!('github__issue_get',{number:7},'after-rebind')).rejects.toThrow('binding ended')
    return 'verified'
  },{work:{sandboxDriver:'disabled',network:true},execution:{direct:{githubIssues:{owner:'owner',account,repository:repo}},workers:[]}})
  seedGithubGrant(f.h,account,token,'owner',revision)
  await f.settle(f.send('get the issue'))
  expect(requests).toEqual(['https://api.github.com/repos/'+repo+'/issues/7'])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified')
})

it('binds a real API session to consecutive chat runs and every assistant to its own task', async () => {
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const {messages} = JSON.parse(raw)
    const last = messages.at(-1)
    const child = messages[0].content.includes('You are a temporary assistant')
    let content = 'ordinary answer'
    let call
    if (child && last.role === 'user') call = {name:'direct_read', args:{path:'note.txt'}}
    else if (child) content = 'saw the note'
    else if (last.role === 'user' && last.content.includes('use both assistants'))
      call = {name:'direct_delegate', args:{tasks:[{task:'left',files:['note.txt']},{task:'right',files:['note.txt']}]}}
    else if (last.role === 'tool') content = 'received both reports'
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{finish_reason:call?'tool_calls':'stop', message:call ? {
      role:'assistant', content:null, tool_calls:[{id:'same-provider-call-id', type:'function',
        function:{name:call.name,arguments:JSON.stringify(call.args)}}],
    } : {role:'assistant',content}}]}))
  })
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
  cleanup.push(() => new Promise<void>(resolve => {server.closeAllConnections();server.close(()=>resolve())}))
  const address = server.address() as {port:number}
  const f = projectFixture(undefined,{codex:'/uninstalled/codex',backends:{api:{kind:'openai-chat',model:'fixture',
    baseUrl:'http://127.0.0.1:'+address.port+'/v1'}},execution:{backend:'api',workers:[]}})
  writeFileSync(join(f.cwd,'note.txt'),'fixture note')
  const first = f.send('answer directly')
  await f.settle(first)
  const second = f.send('use both assistants',true)
  await f.settle(second)
  expect(second).not.toBe(first)
  const view = f.h.chat.view(f.c.id,'owner')
  expect(view.messages.at(-1)?.text).toBe('received both reports')
  expect(view.run).toMatchObject({id:second, runId:second, sessionId:f.c.id, taskId:second})
  expect(view.assistants).toHaveLength(2)
  const ids = [second,...view.assistants.map(x=>x.id)].sort()
  const activations = view.run!.harnessTurns!
  expect(activations.map(a=>a.taskId).sort()).toEqual(ids)
  expect(activations.every(a=>a.status==='completed' && a.mode==='model-api')).toBe(true)
  const turns = f.h.store.list<any>('backend-thread').flatMap(t=>t.turns).map(t=>t.harnessAudit)
  expect(turns.filter(t=>t.runId===first)).toHaveLength(1)
  const related = turns.filter(t=>t.runId===second)
  expect(related.map(t=>t.taskId).sort()).toEqual(ids)
  for (const audit of related) {
    expect(audit.sessionId).toBe(f.c.id)
    expect(audit.events.every((event: {taskId:string}) => event.taskId === audit.taskId)).toBe(true)
    if (audit.taskId !== second) expect(audit.parentTaskId).toBe(second)
  }
})

it('schedules an explicit review after a private proposal and reports failed branches without a business gate', async () => {
  let sawReview = false
  const f = projectFixture(async r => {
    const input = JSON.parse(r.input)
    if (input.task === 'edit') {
      const file = await use(r,'direct_read',{path:'note.txt'})
      await use(r,'file_patch',{path:'note.txt',revision:file.revision,edits:[{oldText:'before',newText:'candidate'}]})
      return 'proposed a change'
    }
    if (input.task === 'review') {
      const file = await use(r,'direct_read',{path:'note.txt'})
      expect(file.text).toBe('candidate')
      expect(readFileSync(join(f.cwd,'note.txt'),'utf8')).toBe('before')
      expect(input.upstream[0].report).toBe('proposed a change')
      sawReview = true
      return 'saw the candidate'
    }
    if (input.task === 'unavailable') throw Error('reviewer offline')
    if (input.task === 'blocked') throw Error('this task should never start')
    const reports = await use(r,'direct_delegate',{tasks:[
      {key:'edit',task:'edit',files:['note.txt'],proposeEdits:true},
      {task:'review',after:['edit'],files:['note.txt']},
      {key:'offline',task:'unavailable',files:[]},
      {task:'blocked',after:['offline'],files:[]},
    ]})
    expect(reports.map((r:{state:string})=>r.state)).toEqual(['completed','completed','failed','failed'])
    expect(reports[3].error).toContain('Upstream assistant did not complete')
    return 'reviewed the candidate; another source was offline'
  })
  writeFileSync(join(f.cwd,'note.txt'),'before')
  const run = f.send('review the change and report what happened',true)
  await f.settle(run)
  expect(sawReview).toBe(true)
  expect(f.calls.some(r=>JSON.parse(r.input).task==='blocked')).toBe(false)
  const view = f.h.chat.view(f.c.id,'owner')
  expect(view.run?.state).toBe('completed')
  const edit = view.assistants.find(item=>item.task==='edit')!
  const review = view.assistants.find(item=>item.task==='review')!
  const blocked = view.assistants.find(item=>item.task==='blocked')!
  expect(review.dependencies).toEqual([edit.id])
  expect(review.startedAt).toBeGreaterThanOrEqual(edit.endedAt!)
  expect(review.collectedAt).toBeGreaterThanOrEqual(review.endedAt!)
  expect(blocked.startedAt).toBeUndefined()
})

it('publishes two live phases for one assistant and keeps timeline labels out of child input', async () => {
  const release = gateForSibling()
  const f = fixture(async request => {
    if(request.role==='subagent'){
      expect(JSON.parse(request.input)).not.toHaveProperty('title')
      expect(JSON.parse(request.input)).not.toHaveProperty('name')
      const id=randomUUID()
      expect((await request.onTool!('assistant_progress',{title:'检索鉴权入口'},id)).success).toBe(true)
      expect((await request.onTool!('assistant_progress',{title:'重放不会新增阶段'},id)).success).toBe(true)
      await release.promise
      await use(request,'assistant_progress',{title:'核对刷新测试'})
      return 'verified'
    }
    await use(request,'direct_delegate',{tasks:[{name:'鉴权审查',title:'检查鉴权',task:'Inspect auth and verify refresh tests.',files:[]}]})
    return 'finished'
  })
  const run=f.send('Check auth with an assistant',true)
  const assistant=()=>f.h.chat.view(f.c.id,'owner').assistants[0]
  try{
    await f.wait(()=>assistant()?.stages?.length===1)
    expect(assistant()).toMatchObject({name:'鉴权审查',title:'检查鉴权', state:'running', stages:[{title:'检索鉴权入口'}]})
  }finally{release.resolve()}
  await f.settle(run)
  expect(assistant()).toMatchObject({name:'鉴权审查',state:'completed',stages:[{title:'检索鉴权入口'},{title:'核对刷新测试'}]})
  expect(assistant()!.stages![1]!.at).toBeGreaterThanOrEqual(assistant()!.stages![0]!.at)
})

it.runIf(process.platform==='darwin').each(['terminal','pipe'] as const)(
  'answers the next chat request while an interactive %s command is still running',
  async inputMode => {
    const releaseReply = gateForSibling()
    let jobId = ''
    const f = fixture(async request => {
      const {message} = JSON.parse(request.input)
      if (message === 'open terminal') {
        const job = await use(request, 'workspace_shell', {
          command: "printf 'ready\\n'; IFS= read -r line; printf 'received %s\\n' \"$line\"",
          inputMode, yieldMs: 250,
        })
        expect(job.state).toBe('running')
        jobId = job.id
        await releaseReply.promise
        return 'Terminal ready'
      }
      if (message === 'next question') {
        const job = await use(request, 'job_control', {action:'read',id:jobId})
        expect(job).toMatchObject({id:jobId,state:'running',exitCode:null})
        return 'Answered while the terminal is open'
      }
      if (message === 'different chat') {
        const result = await request.onTool!('job_control', {action:'read',id:jobId}, randomUUID())
        expect(result.success).toBe(false)
        return 'Outside this conversation'
      }
      expect(message).toBe('send terminal input')
      expect(await use(request, 'job_control', {
        action:'input', id:jobId, text:inputMode==='terminal'?'continue\r':'continue\n',
      })).toMatchObject({id:jobId,accepted:true})
      const exit = await use(request, 'job_control', {action:'wait',id:jobId,yieldMs:3000})
      expect(exit).toMatchObject({id:jobId,state:'completed',exitCode:0})
      expect(exit.output).toContain('received continue')
      return 'Terminal exited'
    })
    f.h.chat.setApprovalMode('owner','full')
    const first = f.send('open terminal')
    try {
      await f.wait(() => !!jobId)
      const next = f.send('next question')
      expect(f.state(next)?.state).toBe('pending')
      releaseReply.resolve()
      await expect.poll(async () => {
        await f.h.tick()
        return [f.state(first)?.state, f.state(next)?.state]
      }, {timeout:3500}).toEqual(['done','done'])
      expect(f.h.store.get('work',jobId)).toMatchObject({state:'running',backgroundSession:f.c.id})

      const other = f.h.chat.create('owner',undefined,'direct')
      const denied = f.h.chat.send(other.id,'owner',{text:'different chat',clientMessageId:randomUUID()})
      await f.settle(denied.runId)
      await f.settle(f.send('send terminal input'))
      expect(f.h.chat.view(f.c.id,'owner').messages.filter(m=>m.role==='assistant').map(m=>m.text))
        .toEqual(['Terminal ready','Answered while the terminal is open','Terminal exited'])
    } finally {
      releaseReply.resolve()
    }
  },
  15000,
)

it.runIf(process.platform==='darwin')('returns a background job ID and reads its actual exit in the same chat on a later run', async () => {
  let jobId = ''
  const f = fixture(async r => {
    const {message} = JSON.parse(r.input)
    if (message === 'start') {
      const receipt = await use(r,'workspace_shell',{command:'while [ ! -f released ]; do sleep .05; done; echo finished; exit 7',background:true})
      jobId = receipt.id
      expect(receipt.state).toBe('running')
      expect(receipt.exitCode ?? null).toBeNull()
      return jobId
    }
    if (message === 'foreign') {
      const receipt = await r.onTool!('job_control',{action:'read',id:jobId},randomUUID())
      expect(receipt.success).toBe(false)
      return 'unavailable'
    }
    const receipt = await use(r,'job_control',{action:'wait',id:jobId,yieldMs:3000})
    expect(receipt).toMatchObject({id:jobId,state:'failed',exitCode:7})
    expect(receipt.output).toContain('finished')
    return 'exit 7'
  })
  f.h.chat.setApprovalMode('owner','full')
  const started = f.send('start')
  try {
    await f.settle(started)
    expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe(jobId)
    expect(f.h.store.get<{state:string}>('work',jobId)?.state).toBe('running')
    f.h.chat.setApprovalMode('owner','ask')
    const other = f.h.chat.create('owner',undefined,'direct')
    const denied = f.h.chat.send(other.id,'owner',{clientMessageId:randomUUID(),text:'foreign'})
    await f.settle(denied.runId)
  } finally { writeFileSync(join(f.cwd,'released'),'go') }
  await f.settle(f.send('read exit'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('exit 7')
})

it.skipIf(process.platform==='win32')('projects the original shell command during execution and from older job receipts', async () => {
  const command = "while [ ! -f release-tool-row ]; do sleep .05; done\nprintf '%s\\n' '" + 'check workspace files '.repeat(20) + "ready'"
  const f = projectFixture(async request => {
    const job = await use(request,'workspace_shell',{command,yieldMs:5000})
    expect(job).toMatchObject({state:'completed',exitCode:0})
    return 'Checked the workspace'
  })
  f.h.chat.setApprovalMode('owner','full')
  const runId = f.send('Check the workspace')
  const shellCall = () => f.h.chat.view(f.c.id,'owner',undefined,undefined,undefined,undefined,undefined,false,true)
    .calls.find(call => call.runId===runId && call.name==='workspace_shell')
  try {
    await f.wait(() => shellCall()?.shellCommand===command,3500)
    expect(shellCall()).toMatchObject({state:'running',shellCommand:command})
  } finally {
    writeFileSync(join(f.cwd,'release-tool-row'),'go')
  }
  await f.settle(runId)
  const {shellCommand, shellCallKey, ...record} = shellCall()!
  expect(shellCommand).toBe(command)
  expect(shellCallKey).toBeDefined()
  expect(record.receipt?.kind).toBe('shell')
  expect(f.h.store.get('chat-call',record.id)).not.toHaveProperty('shellCommand')
  expect(f.h.chat.view(f.c.id,'owner').calls.find(call=>call.id===record.id)?.shellCommand).toBeUndefined()
  expect(() => f.h.chat.view(f.c.id,'other',undefined,undefined,undefined,undefined,undefined,false,true)).toThrow('Conversation not found')
  f.h.store.put('chat-call',record.id,record)
  expect(shellCall()?.shellCommand).toBe(command)
})

function mcpSettings(cwd: string, readOnlyTools: string[], env: Record<string,string> = {}) {
  return {
    execution: { direct: { toolConnections: ['docs'] }, workers: [] },
    toolConnections: { docs: { transport: {
      kind: 'stdio', command: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs', import.meta.url)), join(cwd, 'connector-log')], env,
    }, allowedTools: ['echo', 'write', 'crash', 'slow_read'], readOnlyTools, timeoutMs: 8000 } },
  }
}

function disableWorkerToolPath(host: Runtime) {
  const programs=vi.spyOn(workerPrograms,'withCodeMode').mockImplementation(()=>{throw Error('Legacy program path reached from Direct')})
  const catalog=vi.spyOn(workerCatalog,'withProgressiveTools').mockImplementation(()=>{throw Error('Legacy exposure path reached from Direct')})
  cleanup.push(()=>{programs.mockRestore();catalog.mockRestore()})
  Object.defineProperty(host, 'toolConnections', { get() { throw Error('Worker MCP path reached from Direct') } })
  vi.spyOn(host.permissions, 'run').mockImplementation(() => { throw Error('Worker approval path reached from Direct') })
}

it('runs Direct without the Worker tool path and coalesces two separately journaled assistant reads', async () => {
  const read = { connection: 'docs', tool: 'slow_read', arguments: { text: 'shared fact' } }
  const f = fixture(async r => {
    if (r.role === 'subagent') {
      expect(r.tools?.some(t => t.name === 'connector_tool_call')).toBe(false)
      const observed = await r.onTool!('direct_connector_read', { index: 0 }, 'local-read')
      expect(observed.contentItems[0]?.text).toBe('shared fact')
      return 'observed'
    }
    await use(r, 'connector_tool_search', { query: 'slow_read' })
    const jobs = await use(r, 'direct_delegate', { tasks: ['one', 'two'].map(task => ({ task, files: [], connectorReads: [read] })) })
    expect(jobs.map((j: {result: {report:string}}) => j.result.report)).toEqual(['observed', 'observed'])
    return 'complete'
  }, cwd => mcpSettings(cwd, ['slow_read']))
  disableWorkerToolPath(f.h)
  const id = f.send('read the same record with both assistants', true)
  await f.wait(() => f.h.store.list<{state:string}>('tool-receipt').filter(r => r.state === 'running').length === 2)
  writeFileSync(join(f.source, 'connector-log.release'), '')
  await f.settle(id)
  const records = f.h.store.list<{state:string;agentId:string}>('tool-receipt')
  expect(records.every(r => r.state === 'complete')).toBe(true)
  expect(new Set(records.map(r => r.agentId)).size).toBe(2)
  expect(readFileSync(join(f.source, 'connector-log'), 'utf8').trim().split('\n')).toHaveLength(1)
})

it('holds a reviewed MCP write to the original credential and sends nothing after rebinding', async () => {
  const key = 'ROPPO_DIRECT_TEST_CREDENTIAL'
  const old = process.env[key]
  process.env[key] = 'fixture-a'
  cleanup.push(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  const f = fixture(async r => {
    const result = await r.onTool!('connector_tool_call', { connection:'docs', tool:'write', arguments:{text:'one'}, requestId:'request' }, 'write')
    expect(result.success).toBe(false)
    return 'held'
  }, cwd => mcpSettings(cwd, [], { FIXTURE_CREDENTIAL: key }))
  disableWorkerToolPath(f.h)
  const id = f.send('write once')
  await f.wait(() => f.h.permissions.forChat(f.c.id).some(p => p.phase === 'pending'))
  const approval = f.h.permissions.forChat(f.c.id)[0]!
  process.env[key] = 'fixture-b'
  f.h.chat.answerApproval(f.c.id, 'owner', approval.id, 'accept')
  await f.settle(id)
  expect(existsSync(join(f.source,'connector-log'))).toBe(false)
  expect(f.h.store.list('tool-receipt')).toHaveLength(0)
  expect(f.h.permissions.get(approval.id)?.phase).toBe('cancelled')
})

it('pages projected connector and Code Mode results and withholds both after the grant changes', async () => {
  const raw = '配置记录🚉'.repeat(600)
  const input = { connection:'docs', tool:'echo', arguments:{text:raw}, requestId:'one' }
  const f = fixture(async r => {
    const first = await use(r, 'connector_tool_call', input)
    const program = await use(r, 'code_mode', { source: 'return (await tools.connector_tool_call(' + JSON.stringify({...input,requestId:'two'}) + ')).contentItems[0].text' })
    for (const ref of [first, program]) {
      expect(ref).toMatchObject({status:'retained', resource:expect.stringMatching(/^model-tool-receipt\//)})
      const page = await use(r, 'resource_read', {resource:ref.resource,limit:128})
      expect(page.nextOffset).toBeGreaterThan(0)
      expect(f.h.store.get<{connectorAccess:unknown[]}>('model-tool-receipt',ref.resource.slice('model-tool-receipt/'.length))?.connectorAccess).toHaveLength(1)
    }
    f.h.config.toolConnections.docs!.enabled = false
    for (const ref of [first, program])
      expect((await r.onTool!('resource_read', {resource:ref.resource}, randomUUID())).success).toBe(false)
    return 'verified'
  }, cwd => mcpSettings(cwd, ['echo']))
  disableWorkerToolPath(f.h)
  await f.settle(f.send('batch and page the result'))
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(2)
})

it('keeps an uncertain Direct write across a restart without a Worker connection manager', async () => {
  const f=fixture(async r=>{
    const op={connection:'docs',tool:'crash',arguments:{text:'lost acknowledgement'},requestId:'original'}
    const first = await r.onTool!('connector_tool_call',op,'one')
    expect(first.success).toBe(false)
    expect(first.contentItems[0]?.text).toContain('uncertain')
    expect((await r.onTool!('connector_tool_call',op,'repeat')).success).toBe(false)
    return 'awaiting reconciliation'
  },cwd=>mcpSettings(cwd,[]))
  disableWorkerToolPath(f.h)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('send once'))
  const receipts=f.h.store.list<{id:string;state:string}>('tool-receipt')
  expect(receipts).toHaveLength(1)
  expect(receipts[0]?.state).toBe('uncertain')
  await f.close()
  const next=new Runtime(f.h.config)
  try {
    disableWorkerToolPath(next)
    await next.tick()
    expect(next.status().toolCalls).toMatchObject([{id:receipts[0]!.id,state:'uncertain'}])
    expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(1)
  } finally {await next.close()}
})

it('sends only the batch answer over the Direct model API and keeps both MCP calls in the product ledger', async () => {
  type WireRequest = {tools: {function: {name: string}}[]; messages: {role: string; content: string}[]}
  const bodies: WireRequest[] = []
  const source = [
    "const counts = [];",
    "for (const requestId of ['first', 'second']) {",
    "  const r = await tools.connector_tool_call({connection:'docs', tool:'echo', arguments:{text:'x'.repeat(6000)}, requestId});",
    "  counts.push(r.contentItems[0].text.length);",
    "}",
    "return counts;",
  ].join('\n')
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(JSON.parse(raw))
    const first = bodies.length === 1
    const message = first
      ? {role:'assistant', content:null, tool_calls:[{id:'batch',type:'function',function:{name:'code_mode',arguments:JSON.stringify({source})}}]}
      : {role:'assistant', content:'Checked both records'}
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{finish_reason:first?'tool_calls':'stop', message}]}))
  })
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  const {port} = server.address() as {port:number}
  const f = fixture(undefined, cwd => ({
    ...mcpSettings(cwd, ['echo']),
    backends:{api:{kind:'openai-chat',baseUrl:'http://127.0.0.1:'+port+'/v1',model:'fixture'}},
    execution:{backend:'api',direct:{toolConnections:['docs'],tools:['connector_tool_call','code_mode']},workers:[]},
  }))
  disableWorkerToolPath(f.h)
  await f.settle(f.send('check the lengths of both records'))
  expect(bodies).toHaveLength(2)
  expect(bodies[0]!.tools.map(t=>t.function.name)).toEqual(expect.arrayContaining(['code_mode','connector_tool_call','tool_result']))
  expect(bodies[1]!.messages.filter(m=>m.role==='tool').map(m=>m.content)).toEqual(['[6000,6000]'])
  expect(JSON.stringify(bodies[1])).not.toContain('x'.repeat(100))
  expect(f.h.store.list('tool-receipt')).toMatchObject([{state:'complete',tool:'echo'},{state:'complete',tool:'echo'}])
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(2)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Checked both records')
})

it('runs declared MCP reads in parallel inside a program and preserves read-only recovery', async () => {
  const args = {connection:'docs',tool:'slow_read',arguments:{text:'same'},requestId:'one'}
  const f = fixture(async request => {
    const source = 'const op='+JSON.stringify(args)+'; return (await Promise.all([tools.connector_tool_call(op), tools.connector_tool_call({...op,requestId:"two"})])).map(r=>r.contentItems[0].text)'
    expect(await use(request,'code_mode',{source})).toEqual(['same','same'])
    return 'checked'
  }, cwd=>mcpSettings(cwd,['slow_read']))
  disableWorkerToolPath(f.h)
  const run = f.send('batch two reads')
  await f.wait(()=>f.h.store.list<{state:string}>('tool-receipt').filter(row=>row.state==='running').length === 2)
  const checkpoint=f.h.store.get<import('../src/chat.ts').ChatRun>('chat-run',run)?.directCheckpoint
  expect(checkpoint).toBeDefined()
  expect(checkpoint!.effect).toBeUndefined()
  writeFileSync(join(f.cwd,'connector-log.release'),'')
  await f.settle(run)
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(1)
})

it('routes native Codex Direct programs to the same scoped stdio action and returns its short answer', async () => {
  const {CodexModel} = await import('../plugins/backend-codex/model.ts')
  const native = vi.spyOn(CodexModel.prototype,'run').mockImplementation(async request => {
    request.onThread?.('native-scoped-mcp')
    request.onTurn?.('native-turn')
    request.onConfiguration?.({requested:{},sent:{model:'native'}})
    const answer = await request.onTool!('code_mode',{
      source:"const r=await tools.roppo_connector_tool_call({connection:'docs',tool:'echo',arguments:{text:'native-proof'},requestId:'native'});return r.contentItems[0].text",
    },'native-batch')
    expect(answer).toEqual({success:true,contentItems:[{type:'inputText',text:'"native-proof"'}]})
    return {threadId:'native-scoped-mcp',turnId:'native-turn',text:'Native confirmed'}
  })
  cleanup.push(()=>{native.mockRestore()})
  const f=fixture(undefined,cwd=>mcpSettings(cwd,['echo']))
  disableWorkerToolPath(f.h)
  await f.settle(f.send('inspect the record'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Native confirmed')
  expect(f.h.store.list('tool-receipt')).toMatchObject([{connection:'docs',tool:'echo',state:'complete'}])
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(1)
})

it('reuses the pre-migration write identity across upgrades and withholds a historical unbound body', async () => {
  const {bodyDigest, stableDigest} = await import('../src/sources.ts')
  const tool='write', connection='docs'
  let durableId=''
  const f=fixture(async request=>{
    const trigger=request.activity!.triggerId!, ticket='direct:'+trigger
    const actor=f.h.chat.permissionActor(trigger)!
    const config=f.h.config.toolConnections.docs!
    const declared=await use(request,'connector_tool_search',{connection,tool})
    const {$schema,...schema}=declared[0].tools[0].inputSchema
    const version=stableDigest([config,schema])
    function priorId(text:string) {
      const key='permission:'+stableDigest([actor.conversationId,actor.runId,actor.triggerId,actor.ticketId,
        actor.workerId,actor.agentId,'superagent_tool',{connection,tool,arguments:{text}},{tool,connection,version}])
      return bodyDigest([ticket,'',key])
    }
    const input={connection,tool,arguments:{text:'previous'},requestId:'old-wire-id'}
    const id=priorId('previous')
    f.h.store.put('tool-receipt',id,{id,ticketId:ticket,connection,tool,state:'complete',
      fingerprint:stableDigest([connection,config,tool,input.arguments]),result:{content:[{type:'text',text:'old body'}]}})
    const old=await request.onTool!('connector_tool_call',input,'again')
    expect(old.success).toBe(false)
    expect(JSON.parse(old.contentItems[0]!.text!)).toMatchObject({status:'recorded_before_upgrade',receipt:id,replayed:false})
    expect(JSON.stringify(old)).not.toContain('old body')
    durableId=priorId('new')
    expect((await request.onTool!('connector_tool_call',{...input,arguments:{text:'new'},requestId:'new-wire-id'},'send')).success).toBe(true)
    return 'checked upgrade'
  },cwd=>mcpSettings(cwd,[]))
  disableWorkerToolPath(f.h)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('check old and new receipts'))
  expect(f.h.store.get('tool-receipt',durableId)).toMatchObject({state:'complete',revision:expect.any(String)})
  const logged=readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  expect(logged).toMatchObject([{name:'write',arguments:{text:'new'}}])
})

it('keeps a Code Mode program usable after a trusted MCP read loses its connection', async () => {
  const f=fixture(async request=>{
    const source=[
      "try { await tools.connector_tool_call({connection:'docs',tool:'crash',arguments:{text:'read'},requestId:'one'}) } catch {}",
      "return await tools.todo_read({});",
    ].join('\n')
    const result=await request.onTool!('code_mode',{source},'program')
    expect(result.success, result.contentItems[0]?.text).toBe(true)
    return 'recovered'
  },cwd=>mcpSettings(cwd,['crash']))
  disableWorkerToolPath(f.h)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('read and continue'))
  expect(f.h.store.list('tool-receipt')).toMatchObject([{state:'complete',tool:'crash',
    result:{isError:true,content:[{text:expect.stringContaining('read_failed')}]}}])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('recovered')
})

it('stops queued program writes when the first MCP write loses its acknowledgement', async () => {
  const f=fixture(async request=>{
    const source=[
      "const call=(tool,id)=>tools.connector_tool_call({connection:'docs',tool,arguments:{text:id},requestId:id});",
      "return await Promise.all([call('crash','first'),call('write','second')]);",
    ].join('\n')
    const result=await request.onTool!('code_mode',{source},'program')
    expect(result.success).toBe(false)
    expect(result.contentItems[0]?.text).toContain('uncertain')
    return 'needs reconciliation'
  },cwd=>mcpSettings(cwd,[]))
  disableWorkerToolPath(f.h)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('run a batch'))
  expect(f.h.store.list('tool-receipt')).toMatchObject([{state:'uncertain',tool:'crash'}])
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(1)
})

it('hands connector-derived reports to a dependent assistant only within its pinned read grant', async () => {
  const read = {connection:'docs', tool:'echo', arguments:{text:'bounded evidence'}}
  const f = fixture(async request => {
    const input = JSON.parse(request.input)
    if (request.role === 'subagent') {
      if (input.task === 'read') {
        const receipt = await request.onTool!('direct_connector_read',{index:0},'read')
        expect(receipt.success).toBe(true)
        return receipt.contentItems[0]!.text!
      }
      expect(input.task).toBe('authorized review')
      expect(input.upstream[0].report).toBe('bounded evidence')
      return 'reviewed'
    }
    const reports = await use(request,'direct_delegate',{tasks:[
      {key:'source',task:'read',files:[],connectorReads:[read]},
      {task:'ungranted review',after:['source'],files:[]},
      {task:'authorized review',after:['source'],files:[],connectorReads:[read]},
    ]})
    expect(reports.map((job:{state:string})=>job.state)).toEqual(['completed','failed','completed'])
    expect(reports[1].error).toContain('missing an upstream connector read grant')
    return 'finished'
  }, cwd => mcpSettings(cwd,['echo']))
  await f.settle(f.send('review the assigned evidence',true))
  expect(f.calls.some(request=>JSON.parse(request.input).task==='ungranted review')).toBe(false)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('finished')
})

it('rechecks the connector binding when a primary agent reads or applies a dependent file proposal', async () => {
  const read = {connection:'docs',tool:'echo',arguments:{text:'internal record'}}
  const f = projectFixture(async request => {
    const input = JSON.parse(request.input)
    if (input.task === 'fetch') {
      const result = await request.onTool!('direct_connector_read',{index:0},randomUUID())
      expect(result.success).toBe(true)
      return result.contentItems[0]!.text!
    }
    if (input.task === 'edit') {
      await use(request,'file_patch',{path:'note.txt',revision:fileDigest('before'),
        edits:[{oldText:'before',newText:input.upstream[0].report}]})
      return 'prepared'
    }
    const [,edited] = await use(request,'direct_delegate',{tasks:[
      {key:'source',task:'fetch',files:[],connectorReads:[read]},
      {after:['source'],task:'edit',files:['note.txt'],connectorReads:[read],proposeEdits:true},
    ]})
    const id = edited.result.artifacts[0].id
    expect((await use(request,'read_artifact',{id,view:'file'})).text).toBe('internal record')
    const saved = f.h.store.list<{id:string;tool?:string;connectorAccess?:unknown[]}>('model-tool-receipt')
      .find(receipt => receipt.tool === 'read_artifact')!
    expect(saved.connectorAccess).toEqual([{connection:'docs',tool:'echo',revision:expect.any(String)}])
    const oldId = saved.id + '-earlier'
    f.h.store.put('model-tool-receipt',oldId,{...saved,id:oldId,connectorAccess:[],connectorAccessVersion:undefined})
    const resources = [saved.id,oldId].map(key => ({resource:'model-tool-receipt/'+key}))
    for (const resource of resources) expect((await use(request,'resource_read',resource)).text).toContain('internal record')
    f.h.config.toolConnections.docs!.enabled = false
    for (const [name,args] of [
      ['read_artifact',{id,view:'file'}],['read_artifact',{ids:[id]}],['apply_artifact',{id}],
      ...resources.map(resource => ['resource_read', resource] as const),
    ] as const) {
      const result = await request.onTool!(name,args,randomUUID())
      expect(result.success).toBe(false)
      expect(JSON.stringify(result)).not.toContain('internal record')
    }
    return 'checked'
  }, cwd => mcpSettings(cwd,['echo']))
  disableWorkerToolPath(f.h)
  f.h.chat.setApprovalMode('owner','full')
  writeFileSync(join(f.cwd,'note.txt'),'before')
  await f.settle(f.send('fetch and propose',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('checked')
  expect(readFileSync(join(f.cwd,'note.txt'),'utf8')).toBe('before')
  expect(readFileSync(join(f.source,'connector-log'),'utf8').trim().split('\n')).toHaveLength(1)
})

it.runIf(process.platform === 'darwin')('rechecks a proposal connector after the approval dialog closes', async () => {
  const read = {connection:'docs',tool:'echo',arguments:{text:'proposed value'}}
  const f = projectFixture(async request => {
    if (request.role === 'subagent') {
      const result = await request.onTool!('direct_connector_read',{index:0},randomUUID())
      await use(request,'file_patch',{path:'note.txt',revision:fileDigest('before'),
        edits:[{oldText:'before',newText:result.contentItems[0]!.text!}]})
      return 'ready'
    }
    const [job] = await use(request,'direct_delegate',{tasks:[
      {task:'draft',files:['note.txt'],connectorReads:[read],proposeEdits:true},
    ]})
    const result = await request.onTool!('apply_artifact',{id:job.result.artifacts[0].id},randomUUID())
    expect(result.success).toBe(false)
    return 'withheld'
  }, cwd => mcpSettings(cwd,['echo']))
  writeFileSync(join(f.cwd,'note.txt'),'before')
  const run = f.send('apply the proposed value',true)
  const pending = () => f.h.permissions.forChat(f.c.id).find(a => a.tool==='apply_artifact' && a.phase==='pending')
  await f.wait(() => !!pending())
  f.h.config.toolConnections.docs!.enabled = false
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  expect(f.h.work.list('direct:'+run).some(job => job.kind==='shell')).toBe(false)
  expect(readFileSync(join(f.cwd,'note.txt'),'utf8')).toBe('before')
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('withheld')
})

async function bindTestGithub(h:Runtime) {
  seedGithubGrant(h,'repo-reader','fixture-token')
  h.connectedApps.save('owner','github','fixture/project',0)
}

it('makes an OAuth account discoverable on the next normal chat turn and reads two repositories with one catalog',async()=>{
  const original=globalThis.fetch,observed:string[]=[]
  globalThis.fetch=async(input)=>{
    const path=new URL(String(input)).pathname
    if(path==='/user')return Response.json({login:'octocat'})
    if(path==='/user/repos')return Response.json([{full_name:'org/one'},{full_name:'org/two'}])
    const repo=/^\/repos\/(org\/(?:one|two))\/pulls\/7$/.exec(path)?.[1]
    if(!repo)throw Error('Unexpected URL')
    observed.push(repo);return Response.json({number:7,title:repo,base:{},head:{}})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async request=>{
    const payload=JSON.parse(request.input)
    if(!payload.connectedApps)return 'before authorization'
    expect(payload.connectedApps).toEqual(['app:github'])
    const hits=await use(request,'connector_tool_search',{query:'github'})
    expect(hits).toEqual(expect.arrayContaining([expect.objectContaining({connection:'app:github'})]))
    const repositories=await use(request,'connector_tool_call',{connection:'app:github',tool:'repositories_list',arguments:{limit:5},requestId:'list'})
    for(const row of repositories.items){
      const result=await use(request,'connector_tool_call',{connection:'app:github',tool:'pull_get',arguments:{repository:row.full_name,number:7},requestId:row.full_name.replace('/','-')})
      expect(result.title).toBe(row.full_name)
    }
    return 'two repositories read'
  },{work:{sandboxDriver:'disabled',network:true}})
  await f.settle(f.send('before'))
  vi.spyOn(f.h.connectorMcp,'inspectManaged').mockResolvedValue([])
  await connectFixtureGithub(f.h,'test-token')
  await f.settle(f.send('look for GitHub'))
  expect(observed).toEqual(['org/one','org/two'])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('two repositories read')
})

it('discovers app and MCP grants, assigns two fixed app reads, and rechecks the source before releasing either report',async()=>{
  let reads=0,writerCalls=0
  const original=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    expect(String(input)).toBe('https://api.github.com/repos/fixture/project/pulls/7')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-token')
    if(init?.method && init.method!=='GET')writerCalls++
    reads++
    await new Promise(resolve=>setTimeout(resolve,70))
    return Response.json({number:7,title:'Release',base:{sha:'a'.repeat(40)},head:{sha:'b'.repeat(40)}})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async request=>{
    const grant={connection:'app:github',tool:'pull_get',arguments:{number:7}}
    if(request.role==='subagent') {
      expect(request.tools!.map(t=>t.name)).not.toContain('connector_tool_search')
      expect(JSON.parse(request.input).assignedReads).toEqual([grant])
      expect((await use(request,'direct_connector_read',{index:0})).title).toBe('Release')
      return 'Release'
    }
    expect(JSON.parse(request.input).connectedApps).toEqual(['app:github'])
    expect(request.tools!.map(t=>t.name)).not.toContain('github__pull_get')
    const catalog=await use(request,'connector_tool_search',{})
    expect(catalog.map((app:{connection:string})=>app.connection).sort()).toEqual(['app:github','docs'])
    expect((await use(request,'connector_tool_search',{connection:grant.connection,tool:grant.tool}))[0].tools[0].inputSchema.required).toContain('number')
    const reports=await use(request,'direct_delegate',{tasks:[{task:'Independently verify the PR',connectorReads:[grant]}],readers:2})
    expect(reports,JSON.stringify(reports)).toMatchObject([{result:{report:'Release'}},{result:{report:'Release'}}])
    expect((await request.onTool!('direct_delegate',{tasks:[{task:'forbidden',files:[],connectorReads:[{...grant,tool:'comment_create',arguments:{number:7,body:'hello'}}]}]},'invalid')).success).toBe(false)
    f.h.connectedApps.remove('owner',grant.connection,1)
    expect((await request.onTool!('job_control',{id:reports[0].id,action:'report'},'stale')).success).toBe(false)
    return 'verified'
  },cwd=>({...mcpSettings(cwd,['echo']),work:{sandboxDriver:'disabled',network:true}}))
  disableWorkerToolPath(f.h)
  await bindTestGithub(f.h)
  expect(f.h.connectedApps.settings('another-user').bindings).toEqual([])
  await f.settle(f.send('Read the same PR independently',true))
  const receipts=f.h.store.list<{agentId:string;state:string}>('tool-receipt')
  expect(receipts.map(r=>r.state)).toEqual(['complete','complete'])
  expect(new Set(receipts.map(r=>r.agentId)).size).toBe(2)
  expect(reads).toBe(2) // one shared read, one shared revalidation before returning both reports
  expect(writerCalls).toBe(0)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified')
})

it('delegates an assistant-chosen app read through direct_connector_read',async()=>{
  const original=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    expect(String(input)).toBe('https://api.github.com/repos/fixture/project/pulls/7')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-token')
    return Response.json({number:7,title:'Release',base:{sha:'a'.repeat(40)},head:{sha:'b'.repeat(40)}})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const grant={connection:'app:github',tool:'pull_get',arguments:'assistant' as const}
  const f=fixture(async request=>{
    if(request.role==='subagent') {
      expect(JSON.parse(request.input).assignedReads).toMatchObject([{connection:'app:github',tool:'pull_get'}])
      await expect(use(request,'direct_connector_read',{index:1,arguments:{number:7}})).rejects.toThrow('Read outside assistant grant')
      expect((await use(request,'direct_connector_read',{index:0,arguments:{number:7}})).title).toBe('Release')
      return 'Release'
    }
    expect(request.instructions).toContain('Discover app reads with connector_tool_search')
    expect(request.instructions).not.toContain('"connection":"app:github","tool":"pull_get"')
    const [job]=await use(request,'direct_delegate',{tasks:[{task:'verify',connectorReads:[grant]}]})
    expect(job).toMatchObject({state:'completed',result:{report:'Release'}})
    return 'verified'
  },cwd=>({...mcpSettings(cwd,['echo']),work:{sandboxDriver:'disabled',network:true}}))
  disableWorkerToolPath(f.h)
  await bindTestGithub(f.h)
  await f.settle(f.send('Verify the PR with assistant-chosen arguments',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified')
})

it('surfaces provider reasons and schema mismatches instead of generic app failures',async()=>{
  const original=globalThis.fetch
  globalThis.fetch=async(input)=>{
    const path=new URL(String(input)).pathname
    if(path==='/user')return Response.json({login:'octocat'})
    if(path==='/user/repos')return Response.json([{full_name:'fixture/project'}])
    if(path==='/repos/fixture/project/issues/7')
      return Response.json({number:7,title:'Actually a PR',state:'open',html_url:'https://github.com/fixture/project/pull/7'})
    return Response.json({message:'Not Found'},{status:404})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async request=>{
    const payload=JSON.parse(request.input)
    if(!payload.connectedApps)return 'before authorization'
    await expect(use(request,'connector_tool_call',{connection:'app:github',tool:'issue_get',arguments:{repository:'fixture/project',number:7},requestId:'pr-as-issue'})).rejects.toThrow('GitHub returned another resource')
    await expect(use(request,'connector_tool_call',{connection:'app:github',tool:'pull_get',arguments:{},requestId:'missing-args'})).rejects.toThrow('Arguments do not match the schema')
    const providerRead = vi.spyOn(f.h.github,'boundRepositoryRead').mockRejectedValueOnce(Error('Internal adapter diagnostic'))
    try {
      const action = {connection:'app:github',tool:'pull_get',arguments:{repository:'fixture/project',number:8},requestId:'unexpected-provider-failure'}
      await expect(use(request,'connector_tool_call',action)).rejects.toThrow('Provider read failed. Check access and retry.')
    } finally {
      providerRead.mockRestore()
    }
    return 'errors surfaced'
  },{work:{sandboxDriver:'disabled',network:true}})
  await f.settle(f.send('before'))
  await connectFixtureGithub(f.h,'test-token')
  await f.settle(f.send('probe app errors'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('errors surfaced')
})

it('asks once for a connected app write and releases a replay only while the selected repository is still visible',async()=>{
  let posts=0,reads=0,denied=false
  const original=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    expect(String(input)).toContain('/repos/fixture/project/issues/7/comments')
    if(init?.method==='POST') {posts++;return Response.json({id:2,html_url:'https://github.com/fixture/project/issues/7#issuecomment-2'},{status:201})}
    reads++
    return denied?Response.json({},{status:404}):Response.json([{id:2,body:'Approved by operator'}])
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async r=>{
    const input={connection:'app:github',tool:'comment_create',arguments:{number:7,body:'Approved by operator'},requestId:'one'}
    const first=await use(r,'connector_tool_call',input)
    expect(first).toMatchObject({id:2})
    expect(await use(r,'connector_tool_call',input)).toEqual(first)
    denied=true
    expect((await r.onTool!('connector_tool_call',input,'third')).success).toBe(false)
    return 'verified'
  },{work:{sandboxDriver:'disabled',network:true}})
  disableWorkerToolPath(f.h)
  await bindTestGithub(f.h)
  const run=f.send('add a comment')
  await f.wait(()=>f.h.permissions.forChat(f.c.id).some(p=>p.phase==='pending'))
  expect(posts).toBe(0)
  const [pending]=f.h.permissions.forChat(f.c.id)
  f.h.chat.answerApproval(f.c.id,'owner',pending!.id,'accept')
  await f.settle(run)
  expect(posts).toBe(1)
  expect(reads).toBe(2)
  expect(f.h.store.list('tool-receipt')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified')
})

it('resumes the backend thread while the app evidence matches and rotates it after a source changes',async()=>{
  let title='first version'
  const original=globalThis.fetch
  globalThis.fetch=async()=>Response.json({number:8,title,base:{},head:{}})
  cleanup.push(()=>{globalThis.fetch=original})
  const threads:(string|undefined)[]=[]
  const f=fixture(async r=>{
    threads.push(r.threadId)
    const result=await use(r,'connector_tool_call',{connection:'app:github',tool:'pull_get',arguments:{number:8},requestId:'latest'})
    expect(result.title).toBe(title)
    return 'read'
  },{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  await f.settle(f.send('read'))
  await f.settle(f.send('read again'))
  title='changed'
  await f.settle(f.send('read after change'))
  expect(threads[0]).toBeUndefined()
  expect(threads[1]).toEqual(expect.any(String))
  expect(threads[2]).toBeUndefined()
})

it('keeps separate repository scopes, rejects stale edits and aborts active calls when task networking is disabled',async()=>{
  const f=fixture(undefined,{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  const apps=f.h.connectedApps
  apps.save('owner','github','https://github.com/Fixture/Project',1)
  expect(apps.settings('owner').version).toBe(1)
  apps.save('owner','github','fixture/other',1)
  expect(()=>apps.remove('owner','app:github',1)).toThrow('changed')
  const [a,b]=apps.settings('owner').bindings
  expect(apps.open('unrelated-owner',a!)).toBeUndefined()
  const old=apps.open('owner',a!)!,other=apps.open('owner',b!)!
  expect(old.signal.aborted).toBe(false)
  apps.remove('owner',a!.id,2)
  expect(old.signal.aborted).toBe(true)
  expect(other.isCurrent()).toBe(true)
  f.h.updateSettings(f.h.settings.current().revision,{work:{...f.h.config.work,network:false}})
  expect(other.signal.aborted).toBe(true)
  expect(apps.open('owner',b!)).toBeUndefined()
})

it('seeds only a single unambiguous authorized resource and can discover and describe in one call',async()=>{
  const {suggestedAppRead}=await import('../src/connected-apps/resource-hints.ts')
  const actions=new Map([['pull_get',true],['issue_get',true]])
  const first={connection:'app:github',resource:'one/project',actions}
  const second={connection:'app:github:2',resource:'two/project',actions}
  expect(suggestedAppRead('read PR #12',[first,second])).toBeUndefined()
  expect(suggestedAppRead('read pull request #12 in two/project',[first,second])).toEqual({connection:second.connection,tool:'pull_get',arguments:{number:12}})
  expect(suggestedAppRead('查看 https://github.com/other/project/pull/12',[first,second])).toBeUndefined()
  expect(suggestedAppRead('read issue #7 and PR #12',[first])).toBeUndefined()
  const f=fixture(async r=>{
    expect(JSON.parse(r.input).suggestedRead).toEqual({connection:'app:github',tool:'pull_get',arguments:{number:12}})
    const [selected]=await use(r,'connector_tool_search',{query:'pull_get',includeSchema:true})
    expect(selected).toMatchObject({connection:'app:github',tools:[{name:'pull_get',inputSchema:{properties:{number:{type:'integer'}}}}]})
    return 'ok'
  },{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  await f.settle(f.send('查看 https://github.com/fixture/project/pull/12'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('ok')
})

it('continues GitHub tool discovery with the same search and returns the first schema on the next page',async()=>{
  const f=fixture(async r=>{
    const query='github', connection='app:github'
    const first=await use(r,'connector_tool_search',{query})
    expect(first).toHaveLength(5)
    expect(first[0]).toMatchObject({connection,nextOffset:5})
    const offset=first[0].nextOffset
    const second=await use(r,'connector_tool_search',{query,offset})
    expect(second.length).toBeGreaterThan(0)
    const seen=new Set(first.map((row:{tools:[{name:string}]})=>row.tools[0].name))
    const names=second.map((row:{tools:[{name:string}]})=>row.tools[0].name)
    expect(names.some((name:string)=>seen.has(name))).toBe(false)
    const [scoped]=await use(r,'connector_tool_search',{connection,query,offset,includeSchema:true})
    expect(scoped.tools.map((tool:{name:string})=>tool.name)).toEqual(names)
    expect(scoped.tools[0].inputSchema).toMatchObject({type:'object'})
    const [end]=await use(r,'connector_tool_search',{connection,query,offset:first[0].total})
    expect(end.tools).toEqual([])
    expect(end.nextOffset).toBeUndefined()
    return 'found the next page'
  },{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  await f.settle(f.send('Find GitHub tools and continue to the next page'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('found the next page')
})

it.each(['app','legacy'] as const)('inherits %s issue evidence in a generated child prompt, report, proposal and resumed thread',async mode=>{
  let visible=true
  const original=globalThis.fetch
  const row={number:7,state:'open',title:'Fixture issue',body:'private fixture summary',html_url:'https://github.com/fixture/project/issues/7'}
  globalThis.fetch=async input=>{
    expect(String(input)).toBe('https://api.github.com/repos/fixture/project/issues/7')
    return visible?Response.json(row):Response.json({}, {status:404})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=projectFixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      expect(input.task).toContain(row.body)
      expect(input.assignedReads).toBeUndefined()
      await use(r,'file_patch',{path:'note.txt',revision:fileDigest('draft'),edits:[{oldText:'draft',newText:row.body}]})
      return input.task
    }
    if(input.message==='continue'){
      expect(r.threadId).toBeUndefined()
      return 'new context'
    }
    const data=mode==='app'
      ? await use(r,'connector_tool_call',{connection:'app:github',tool:'issue_get',arguments:{number:7},requestId:'read'})
      : await use(r,'github__issue_get',{number:7})
    const [job]=await use(r,'direct_delegate',{tasks:[{task:'Summarize '+data.body,files:['note.txt'],proposeEdits:true}]})
    expect(job.result.report).toContain(row.body)
    const artifact=job.result.artifacts[0].id
    expect(JSON.stringify(await use(r,'read_artifact',{id:artifact}))).toContain('private')
    visible=false
    expect((await r.onTool!('job_control',{id:job.id,action:'report'},'hidden-job')).success).toBe(false)
    expect((await r.onTool!('read_artifact',{id:artifact},'hidden-file')).success).toBe(false)
    return 'withheld'
  },{work:{sandboxDriver:'disabled',network:true},execution:{workers:[],direct:{
    ...(mode==='legacy' && {githubIssues:{owner:'owner',account:'repo-reader',repository:'fixture/project'}}),
  }}})
  writeFileSync(join(f.cwd,'note.txt'),'draft')
  await bindTestGithub(f.h)
  if(mode==='legacy') f.h.connectedApps.remove('owner','app:github',1)
  await f.settle(f.send('delegate',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('withheld')
  const {visibleWork}=await import('../src/connected-apps/visibility.ts')
  const child=f.h.store.list<import('../src/work.ts').WorkItem>('work').find(i=>i.kind==='agent')!
  expect(child.appEvidence).toHaveLength(1)
  expect(visibleWork(child)).not.toHaveProperty('prompt')
  await f.settle(f.send('continue'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('new context')
})

it('retains exact, deduplicated app proofs through restart and refuses reuse after a grant revocation',async()=>{
  const {AppThreadEvidence}=await import('../src/connected-apps/thread-evidence.ts')
  const {h}=fixture()
  const thread=new AppThreadEvidence(h.store)
  h.store.put('direct-app-context','sample',{conversationId:'sample',threadId:'legacy',proofs:[],overflow:true})
  expect(await thread.resume('sample','legacy',async()=>{})).toBe(false)
  await thread.resume('sample','thread',async()=>{})
  for (let i=0;i<65;i++) {
    const proof={connection:'app:github',tool:'pull_get',revision:'r',resource:String(i)}
    thread.observe(proof)
    thread.observe({...proof})
  }
  expect(thread.forDelegation()).toHaveLength(65)
  const reopened=new AppThreadEvidence(h.store)
  const verified:string[]=[]
  expect(await reopened.resume('sample','thread',async proof=>{ verified.push(proof.resource!) })).toBe(true)
  expect(verified).toHaveLength(65)
  expect(new Set(verified)).toEqual(new Set(Array.from({length:65},(_,i)=>String(i))))
  expect(await reopened.resume('sample','thread',async proof=>{
    if (proof.resource==='64') throw Error('Revoked source')
  })).toBe(false)
  expect(reopened.forDelegation()).toEqual([])
})

it('migrates legacy app proofs and keeps a retired thread from overwriting the replacement ledger',async()=>{
  const {AppThreadEvidence}=await import('../src/connected-apps/thread-evidence.ts')
  const {planChatHistory}=await import('../src/history-cleanup.ts')
  const {h}=fixture()
  const conversationId='sample'
  const proof={connection:'app:github',tool:'pull_get',revision:'r',resource:'old'}
  h.store.put('direct-app-context',conversationId,{conversationId,threadId:'old',proofs:[proof]})
  const retired=new AppThreadEvidence(h.store)
  expect(await retired.resume(conversationId,'old',async()=>{})).toBe(true)
  retired.attach('old')
  expect(h.store.get('direct-app-context',conversationId)).toMatchObject({proofs:[],overflow:true,ledger:{count:1}})
  const cleanup=planChatHistory(h.store,h.config.stateDir,'owner','cleanup',0,[conversationId])
  expect(cleanup.records.filter(([kind])=>kind==='direct-app-proof')).toHaveLength(1)

  const current=new AppThreadEvidence(h.store)
  expect(await current.resume(conversationId,undefined,async()=>{})).toBe(true)
  current.attach('new')
  const nextProof={...proof,resource:'new'}
  current.observe(nextProof)
  expect(await retired.resumeDetached('old',async value=>{ expect(value).toEqual(proof) })).toBe(true)
  retired.observe({...proof,resource:'retired'})
  expect(retired.forDelegation()).toHaveLength(2)
  expect(await current.resume(conversationId,'new',async value=>{ expect(value).toEqual(nextProof) })).toBe(true)
  expect(h.store.list('direct-app-proof')).toEqual([{conversationId,proof:nextProof}])
})

it('reviews, applies and reads back an assistant proposal after more than 32 connected app reads',async()=>{
  const original=globalThis.fetch
  globalThis.fetch=async input=>{
    const path=new URL(String(input)).pathname
    const match=/^\/repos\/fixture\/project\/pulls\/(\d+)$/.exec(path)
    expect(match,path).not.toBeNull()
    const number=Number(match![1])
    return Response.json({number,title:'Source '+number,base:{sha:'a'.repeat(40)},head:{sha:'b'.repeat(40)}})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const note=await use(r,'direct_read',{path:'proposal.txt'})
      await use(r,'file_patch',{path:'proposal.txt',revision:note.revision,edits:[{oldText:'draft',newText:'sources checked'}]})
      return 'proposed'
    }
    for(let number=1;number<=36;number++){
      const result=await use(r,'connector_tool_call',{connection:'app:github',tool:'pull_get',arguments:{number},requestId:'source-'+number})
      expect(result.title).toBe('Source '+number)
    }
    const [job]=await use(r,'direct_delegate',{tasks:[{task:'Propose an edit to proposal.txt',files:['proposal.txt'],proposeEdits:true}]})
    expect(job.state,JSON.stringify(job)).toBe('completed')
    const id=job.result.artifacts[0].id
    expect(JSON.stringify(await use(r,'read_artifact',{id}))).toContain('sources checked')
    expect((await use(r,'direct_read',{path:'proposal.txt'})).text).toBe('draft')
    expect(await use(r,'apply_artifact',{id})).toMatchObject({applied:true,path:'proposal.txt'})
    expect((await use(r,'direct_read',{path:'proposal.txt'})).text).toBe('sources checked')
    return 'proposal applied'
  },{work:{sandboxDriver:'disabled',network:true}})
  f.h.chat.setApprovalMode('owner','full')
  await f.h.chat.prepareWorkbench(f.c.id,'owner')
  writeFileSync(join(f.cwd,'proposal.txt'),'draft')
  await bindTestGithub(f.h)
  await f.settle(f.send('Read the sources and apply the assistant’s proposal',true),20000)
  const items=f.h.store.list<import('../src/work.ts').WorkItem>('work')
  expect(items.find(item=>item.kind==='agent')?.appEvidence).toHaveLength(36)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('proposal applied')
},25000)

it.each(['synchronous','background','report'] as const)('inherits verified app evidence through %s delivery and preserves independent work',async delivery=>{
  const sourceTitle='Synthetic connector result'
  const grant={connection:'app:github',tool:'pull_get',arguments:{number:7}}
  const releaseIndependent=gateForSibling()
  let available=true, readerId='', receiverId='', nextId='', independentId=''
  const original=globalThis.fetch
  globalThis.fetch=async input=>{
    expect(new URL(String(input)).pathname).toBe('/repos/fixture/project/pulls/7')
    return available
      ? Response.json({number:7,title:sourceTitle,base:{sha:'a'.repeat(40)},head:{sha:'b'.repeat(40)}})
      : Response.json({message:'Not found'},{status:404})
  }
  cleanup.push(()=>{globalThis.fetch=original})
  async function delegateSummary(request:ModelRequest,report:string) {
    expect(report).toBe(sourceTitle)
    const [next]=await use(request,'direct_delegate',{tasks:[{task:'Summarize '+report,files:[]}]})
    expect(next).toMatchObject({state:'completed',result:{report:'Summarized'}})
    nextId=next.id
    return next.result.report
  }
  const f=fixture(async request=>{
    const input=JSON.parse(request.input)
    if(request.role!=='subagent') {
      const [independent]=await use(request,'direct_delegate',{background:true,tasks:[{task:'independent',files:[]}]})
      independentId=independent.id
      try {
        const [receiver]=await use(request,'direct_delegate',{tasks:[{task:'receive',files:[],connectorReads:[grant]}]})
        expect(receiver).toMatchObject({state:'completed',result:{report:'Summarized'}})
        receiverId=receiver.id
        available=false
        const denied=await request.onTool!('job_control',{id:receiver.id,action:'report'},randomUUID())
        expect(denied.success).toBe(false)
      } finally {releaseIndependent.resolve()}
      const unrelated=await use(request,'job_control',{id:independent.id,action:'wait',yieldMs:3000})
      expect(unrelated).toMatchObject({state:'completed',result:{report:'Independent'}})
      return 'Checked both results'
    }
    if(input.task==='independent') {
      await releaseIndependent.promise
      return 'Independent'
    }
    if(input.task==='read')return (await use(request,'direct_connector_read',{index:0})).title
    if(input.completed)return delegateSummary(request,input.completed[0].result.report)
    if(input.task==='receive') {
      const [reader]=await use(request,'direct_delegate',{
        ...(delivery!=='synchronous' && {background:true}),
        tasks:[{task:'read',files:[],connectorReads:[grant]}],
      })
      readerId=reader.id
      if(delivery==='synchronous')return delegateSummary(request,reader.result.report)
      if(delivery==='background')return 'Waiting for reader'
      await vi.waitFor(()=>expect(f.h.store.get<{state:string}>('work',reader.id)?.state).toBe('completed'),{timeout:8000})
      const resource='job/'+reader.id+'/report'
      const report=await use(request,'resource_read',{resource})
      expect((await use(request,'resource_read',{resource})).text).toBe(sourceTitle)
      return delegateSummary(request,report.text)
    }
    expect(input.task).toBe('Summarize '+sourceTitle)
    return 'Summarized'
  })
  disableWorkerToolPath(f.h)
  await bindTestGithub(f.h)
  await f.settle(f.send('Check delegated report provenance',true),20000)
  const evidence=(id:string)=>f.h.store.get<import('../src/work.ts').WorkItem>('work',id)?.appEvidence
  expect(evidence(readerId)).toHaveLength(1)
  expect(evidence(receiverId)).toEqual(evidence(readerId))
  expect(evidence(nextId)).toEqual(evidence(readerId))
  expect(evidence(independentId)??[]).toEqual([])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Checked both results')
},25000)

it('retains native app pages across Code Mode and denies the retained result after removal',async()=>{
  const original=globalThis.fetch
  const body='release note '.repeat(490)
  globalThis.fetch=async()=>Response.json({number:12,title:'Changes',body,base:{},head:{}})
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async r=>{
    const grant={connection:'app:github',tool:'pull_get',arguments:{number:12,includeBody:true,limit:6000},requestId:'raw'}
    const program=await use(r,'code_mode',{source:'const out=await tools.connector_tool_call('+JSON.stringify(grant)+');return out.contentItems[0].text'})
    expect(program).toMatchObject({status:'retained',resource:expect.stringContaining('model-tool-receipt/')})
    const page=await use(r,'resource_read',{resource:program.resource,limit:1200})
    expect(page.text).toContain('release note')
    expect(page.nextOffset).toBeGreaterThan(0)
    f.h.connectedApps.remove('owner',grant.connection,1)
    expect((await r.onTool!('resource_read',{resource:program.resource},'after')).success).toBe(false)
    return 'verified'
  },{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  await f.settle(f.send('verify projected results'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('verified')
})
it('keeps a native app write uncertain when its acknowledgement is lost and never sends the replay',async()=>{
  let sent=0
  const original=globalThis.fetch
  globalThis.fetch=async(_url,init)=>{expect(init?.method).toBe('POST');sent++;throw Error('Lost acknowledgement')}
  cleanup.push(()=>{globalThis.fetch=original})
  const f=fixture(async r=>{
    const input={connection:'app:github',tool:'comment_create',arguments:{number:5,body:'one'},requestId:'once'}
    for(const callId of ['first','repeat']){
      const result=await r.onTool!('connector_tool_call',input,callId)
      expect(result.success).toBe(false)
      expect(result.contentItems[0]?.text).toContain('uncertain')
    }
    return 'held'
  },{work:{sandboxDriver:'disabled',network:true}})
  await bindTestGithub(f.h)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('comment once'))
  expect(sent).toBe(1)
  expect(f.h.store.list('tool-receipt')).toMatchObject([{state:'uncertain',connection:'app:github'}])
})

it('keeps a Slack search live across Direct, Code Mode and two assistants; opening any link requires the same current account grant',async()=>{
  const query={query:'release window'}, fixed={connection:'app:slack',tool:'workspace_search',arguments:query}
  let reads=0, link=''
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const result=await use(r,'direct_connector_read',{index:0})
      expect(result.status).toBe('open_live_view')
      return result.url
    }
    const program=await use(r,'code_mode',{source:'const out=await tools.connector_tool_call('+JSON.stringify({...fixed,requestId:'plan'})+');return out.contentItems[0].text'})
    expect(JSON.stringify(program)).toContain('slack-search')
    const children=await use(r,'direct_delegate',{tasks:[{task:'Prepare a private search view for the user',connectorReads:[fixed]}],readers:2})
    expect(children).toHaveLength(2)
    link=children[0].result.report
    expect(link).toMatch(/^\/chat\?slack-search=[a-f0-9]{64}$/)
    return '[Search]('+link+')'
  },{work:{sandboxDriver:'disabled',network:true}})
  disableWorkerToolPath(f.h)
  await bindCommunication(f.h,'owner','slack',{searchAccess:'public'},async()=>{
    reads++;return Response.json({ok:true,results:{messages:[{channel_name:'Source-Only-Channel',content:'Text-Only-In-Live-View',permalink:'https://work.slack.com/archives/C111/p234'}]},response_metadata:{next_cursor:'ProviderOnlyCursor'}})
  })
  await f.settle(f.send('Find the release window in Slack',true))
  expect(reads).toBe(0)
  expect(f.h.store.list('tool-receipt')).toHaveLength(3)
  const s=new SlackLiveSearch(()=>f.h), receipt=link.split('=')[1]!
  const open=(owner:string)=>s.page(owner,{receipt},()=>{},new AbortController().signal)
  await expect(open('other')).rejects.toThrow('unavailable')
  const page=await open('owner')
  expect(page.items[0]?.text).toBe('Text-Only-In-Live-View')
  expect(reads).toBe(1)
  f.h.connectedApps.remove('owner','app:slack',1)
  f.h.connectedApps.save('owner','slack','',2)
  await expect(open('owner')).rejects.toThrow('unavailable')
  expect(reads).toBe(1)
  const stored=JSON.stringify(f.h.store.db.prepare('SELECT body FROM records').all())
  for(const forbidden of ['Text-Only-In-Live-View','Source-Only-Channel','ProviderOnlyCursor','/archives/C111/'])expect(stored).not.toContain(forbidden)
})
it('submits an Outlook calendar invitation only after ordinary chat approval and reuses the receipt on replay',async()=>{
  let posts=0
  const f=fixture(async r=>{
    const call={connection:'app:outlook',tool:'event_create',arguments:{
      subject:'Review',when:{start:'2026-12-04T09:00:00+08:00',end:'2026-12-04T09:30:00+08:00'},attendees:['guest@example.test'],
    },requestId:'invite-once'}
    expect(await use(r,'connector_tool_call',call)).toEqual({id:'test-event',status:'created'})
    expect(await use(r,'connector_tool_call',call)).toMatchObject({id:'test-event'})
    return 'created'
  },{work:{sandboxDriver:'disabled',network:true}})
  disableWorkerToolPath(f.h)
  await bindCommunication(f.h,'owner','outlook',{calendarAccess:'write',outlookMail:false},async (url,init)=>{
    expect(String(url)).toBe('https://graph.microsoft.com/v1.0/me/calendar/events')
    expect(init?.method).toBe('POST');posts++
    return Response.json({id:'test-event'},{status:201})
  })
  const run=f.send('Invite this guest to Review')
  await f.wait(()=>f.h.permissions.forChat(f.c.id).some(p=>p.phase==='pending'))
  expect(posts).toBe(0)
  const [pending]=f.h.permissions.forChat(f.c.id)
  f.h.chat.answerApproval(f.c.id,'owner',pending!.id,'accept')
  await f.settle(run)
  expect(posts).toBe(1)
  expect(f.h.store.list('tool-receipt')).toHaveLength(1)
})

it.skipIf(process.platform === 'win32')('keeps explicit file grants within scoped tools while the parent uses a host terminal', async () => {
  let checked=false
  const f=projectFixture(async request=>{
    if (request.role==='subagent') {
      expect((await use(request,'direct_list',{})).files).toEqual(['allowed.txt'])
      expect((await use(request,'direct_read',{path:'allowed.txt'})).text).toBe('granted-content')
      for (const [name,args] of [['workspace_shell',{command:'echo denied'}],['workspace_terminal',{action:'open'}]] as const) {
        expect(request.tools?.some(tool=>tool.name===name)).toBe(false)
        expect((await request.onTool!(name,args,randomUUID())).success).toBe(false)
      }
      checked=true
      return 'done'
    }
    const terminal=await use(request,'workspace_terminal',{action:'open',label:'parent'})
    await expect(use(request,'direct_delegate',{tasks:[{task:'requires shell',files:['allowed.txt'],commands:true}]}))
      .rejects.toThrow('inputs without snapshotOnly')
    const [job]=await use(request,'direct_delegate',{tasks:[{task:'check only the snapshot',files:['allowed.txt']}]})
    expect(job.state).toBe('completed')
    expect((await use(request,'workspace_terminal',{action:'list'})).sessions.map((t:{id:string})=>t.id)).toEqual([terminal.id])
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  writeFileSync(join(f.cwd,'allowed.txt'),'granted-content')
  writeFileSync(join(f.cwd,'secret.txt'),'ungranted-content')
  await f.settle(f.send('test',true))
  expect(checked).toBe(true)
})

it.runIf(process.platform === 'darwin')('runs tests through a project assistant started with the legacy commands flag', async () => {
  let verified = false
  const f = projectFixture(async request => {
    const {task} = JSON.parse(request.input)
    if (task === 'verify project') {
      const result = await use(request, 'workspace_shell', {command:'node --test --test-reporter=tap smoke.test.cjs'})
      expect(result).toMatchObject({state:'completed',exitCode:0})
      expect(result.output).toContain('# pass 1')
      verified = true
      return 'verified'
    }
    const [job] = await use(request, 'direct_delegate', {tasks:[
      request.role === 'subagent' ? {task:'verify project'} : {task:'delegate verification',commands:true},
    ]})
    expect(job.state, JSON.stringify(job)).toBe('completed')
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  writeFileSync(join(f.source,'smoke.test.cjs'), "require('node:test')('works', () => {})\n")
  await f.settle(f.send('Run the project test with an assistant',true))
  expect(verified).toBe(true)
})

it('rejects a project command request when shell access is unavailable', async () => {
  const f = projectFixture(async request => {
    expect(request.role).not.toBe('subagent')
    const tool=request.tools!.find(t=>t.name==='direct_delegate')!
    expect(JSON.stringify(tool.inputSchema)).not.toContain('"commands"')
    const rejected=await request.onTool!('direct_delegate',{tasks:[{task:'build',commands:true}]},randomUUID())
    expect(rejected.success).toBe(false)
    expect(JSON.parse(rejected.contentItems[0]!.text!)).toMatchObject({
      status:'delegation_grant_unavailable',retryable:false,executed:false,
    })
    return 'blocked'
  }, {work:{sandboxDriver:'disabled',network:false}})
  const run = f.send('Build',true)
  await f.settle(run)
  expect(f.h.work.list('direct:'+run)).toHaveLength(0)
})

it('reuses a previously admitted read-only command job on legacy replay', async () => {
  let starts = 0
  const f = projectFixture(async request => {
    if (request.role === 'subagent') {
      starts++
      return 'done'
    }
    const callId = randomUUID()
    const task = {task:'verify',commands:true} as const
    const first = await request.onTool!('direct_delegate',{tasks:[task]},callId)
    expect(first.success).toBe(true)
    // Simulate an admitted pre-migration record without exposing its mode to the model.
    const id=JSON.parse(first.contentItems[0]!.text!)[0].id
    const item=f.h.store.get<import('../src/work.ts').WorkItem>('work',id)!
    const {workspaceTask,commands,...legacy}=JSON.parse(item.prompt!)
    expect([workspaceTask,commands]).toEqual(['execute',true])
    f.h.store.put('work',id,{...item,prompt:JSON.stringify(legacy)})
    const replay = await request.onTool!('direct_delegate',{tasks:[task]},callId)
    expect(replay.success, replay.contentItems[0]?.text).toBe(true)
    expect(JSON.parse(replay.contentItems[0]!.text!)[0].id).toBe(JSON.parse(first.contentItems[0]!.text!)[0].id)
    return 'replayed'
  })
  await f.settle(f.send('Verify',true))
  expect(starts).toBe(1)
})

it.runIf(process.platform === 'darwin')('revokes a stopped assistant’s pending shell approval', async () => {
  const f = fixture(async request => {
    if (request.role === 'subagent') {
      await use(request,'workspace_shell',{command:'echo child'})
      return 'done'
    }
    await use(request,'direct_delegate',{tasks:[{task:'run a command'}]})
    return 'finished'
  })
  const run = f.send('delegate',true)
  const pending = () => f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending' && a.actor.agentId)
  await f.wait(()=>!!pending())
  const action=pending()!
  await f.h.chat.stopAssistant(f.c.id,'owner',run,action.actor.agentId!)
  await f.settle(run)
  expect(f.h.permissions.get(action.id)?.phase).toBe('cancelled')
  expect(f.h.work.list('direct:'+run).filter(item=>item.kind==='shell')).toEqual([])
})

it('lets the parent choose project discovery and file snapshots per task in one ordinary chat', async () => {
  const seen = new Set<string>()
  const f = fixture(async r => {
    if (r.role === 'subagent') {
      const input = JSON.parse(r.input)
      const listing = await use(r, 'direct_list', {})
      if (input.task === 'project' || input.task === 'default') {
        expect(input.startingPaths).toEqual(input.task === 'project' ? ['missing.ts'] : [])
        expect(listing.files).toContain('other.ts')
        expect((await use(r, 'direct_search', {query:'implementation'})).matches[0].path).toBe('other.ts')
      } else {
        expect(listing.files).toEqual(input.task === 'snapshot' ? ['start.ts'] : [])
        expect((await r.onTool!('direct_read', {path:'other.ts'}, randomUUID())).success).toBe(false)
      }
      seen.add(input.task)
      return 'checked'
    }
    const ambiguous = {task:'ambiguous', files:[], startingPaths:['start.ts']}
    expect((await r.onTool!('direct_delegate', {tasks:[ambiguous]}, randomUUID())).success).toBe(false)
    const jobs = await use(r, 'direct_delegate', {tasks:[
      {task:'project', startingPaths:['missing.ts']}, {task:'snapshot', files:['start.ts']}
    ]})
    const remaining = await use(r, 'direct_delegate', {tasks:[{task:'default'}, {task:'empty', files:[]}]})
    expect([...jobs, ...remaining].map(job => job.state)).toEqual(Array(4).fill('completed'))
    return 'done'
  })
  await f.h.chat.prepareWorkbench(f.c.id,'owner')
  writeFileSync(join(f.cwd, 'start.ts'), 'see other')
  writeFileSync(join(f.cwd, 'other.ts'), 'implementation')
  expect(f.c.project).toBeUndefined()
  await f.settle(f.send('discover'))
  expect([...seen].sort()).toEqual(['default', 'empty', 'project', 'snapshot'])
})

it('preserves a file ceiling on a queued turn saved by an earlier version', async () => {
  let checked = false
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      expect((await use(r,'direct_list',{})).files).toEqual(['only.txt'])
      checked = true
      return 'checked'
    }
    for (const request of [{startingPaths:[]}, {files:['private.txt']}]) {
      const result = await r.onTool!('direct_delegate', {tasks:[{task:'widen',...request}]}, randomUUID())
      expect(result.success).toBe(false)
    }
    const [job] = await use(r, 'direct_delegate', {tasks:[{task:'inherit'}]})
    expect(job.state).toBe('completed')
    return 'done'
  })
  writeFileSync(join(f.cwd, 'only.txt'), 'granted')
  writeFileSync(join(f.cwd, 'private.txt'), 'private')
  const id = f.send('continue')
  const saved = f.h.store.get<import('../src/chat.ts').ChatRun>('chat-run', id)!
  f.h.store.put('chat-run', id, {...saved, delegationGrant:{scope:'files',paths:['only.txt']}})
  await f.settle(id)
  expect(checked).toBe(true)
})

it('rejects obsolete workspace modes and respects a scoped tool allowlist', async () => {
  let checked = false
  const f = projectFixture(async r => {
    if (r.role === 'subagent') {
      expect(r.tools?.some(tool => tool.name === 'file_patch')).toBe(false)
      expect((await use(r,'direct_read',{path:'related.txt'})).text).toBe('work in progress')
      expect(r.tools?.some(tool=>tool.name==='workspace_shell')).toBe(false)
      expect((await r.onTool!('workspace_shell',{command:'echo changed > related.txt'},randomUUID())).success).toBe(false)
      checked = true
      return 'checked'
    }
    for(const workspaceTask of ['explore','execute']){
      const rejected=await r.onTool!('direct_delegate',{tasks:[{task:'plot',files:['related.txt'],workspaceTask,commands:true}]},randomUUID())
      expect(rejected.success).toBe(false)
      expect(JSON.parse(rejected.contentItems[0]!.text!)).toMatchObject({
        status:'unsupported_workspace_mode',executed:false,retryable:false,
      })
    }
    const [job] = await use(r, 'direct_delegate', {tasks:[{task:'investigate',startingPaths:['lead.txt'],tools:['direct_read']}]})
    expect(job.state, JSON.stringify(job)).toBe('completed')
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  writeFileSync(join(f.cwd,'related.txt'), 'work in progress')
  await f.settle(f.send('investigate'))
  expect(checked).toBe(true)
  expect(readFileSync(join(f.cwd,'related.txt'),'utf8')).toBe('work in progress')
})

it('uses the selected project Git identity for Direct commits without copying other settings',async()=>{
  const f=projectFixture(async r=>{
    const run=await use(r,'workspace_shell',{command:[
      'set -e',
      'if git config --global --get credential.helper >/dev/null; then exit 1; fi',
      'git commit -q --allow-empty -m test',
      'git show -s --format="%an <%ae>|%cn <%ce>"'
    ].join('\n')})
    expect(run.exitCode,run.output).toBe(0)
    expect(run.output).toContain('Dev "A" Team <dev@example.test>|Dev "A" Team <dev@example.test>')
    return 'done'
  })
  const git=(...args:string[])=>execFileSync('git',args,{cwd:f.source,encoding:'utf8'}).trim()
  git('init','-q')
  git('config','user.name','Dev "A" Team')
  git('config','user.email','dev@example.test')
  git('config','credential.helper','private-fixture')
  git('-c','commit.gpgsign=false','commit','--allow-empty','-qm','initial')
  const before=readFileSync(join(f.source,'.git/config'),'utf8')
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('commit'))
  expect(git('log','-1','--format=%s')).toBe('initial')
  expect(readFileSync(join(f.source,'.git/config'),'utf8')).toBe(before)
})

it.runIf(process.platform==='darwin')('forks the dirty project and Git index, edits and builds privately and returns its outputs',async()=>{
  const git=(...args:string[])=>execFileSync('git',args,{cwd:f.cwd,encoding:'utf8'}).trim()
  let checked=false
  const f=projectFixture(async r=>{
    if(r.role==='subagent'){
      const run=await use(r,'workspace_shell',{command:'git var GIT_AUTHOR_IDENT && git status --porcelain && git show :entry.ts && cat entry.ts && cat new.txt > output.txt && test ! -e gone'})
      expect(run.exitCode,run.output).toBe(0)
      expect(run.output).toContain('Project Owner <dev@example.test>')
      for(const text of ['MM entry.ts',' D gone','?? new.txt','staged','working'])expect(run.output).toContain(text)
      const opened=await use(r,'workspace_terminal',{action:'open',label:'private'})
      await use(r,'workspace_terminal',{action:'run',sessionId:opened.id,command:'git add -- output.txt && git commit --only -qm output -- output.txt && git show -s --format="%cn <%ce>" > from-terminal.tmp && mv from-terminal.tmp from-terminal.txt'})
      for(let i=0;i<35;i++){
        const value=await r.onTool!('direct_read',{path:'from-terminal.txt'},randomUUID())
        if(value.success)break
        await new Promise(done=>setTimeout(done,50))
      }
      expect((await use(r,'direct_read',{path:'from-terminal.txt'})).text).toContain('Project Owner <dev@example.test>')
      const source=await use(r,'direct_read',{path:'entry.ts'})
      await use(r,'file_patch',{path:'entry.ts',revision:source.revision,edits:[{oldText:'working',newText:'private'}]})
      expect((await use(r,'direct_read',{path:'entry.ts'})).text).toBe('private')
      return 'built'
    }
    const [job]=await use(r,'direct_delegate',{tasks:[{task:'build',startingPaths:['other.ts']}]})
    expect(job.state,JSON.stringify(job)).toBe('completed')
    expect((await use(r,'job_control',{action:'workspace',id:job.id,path:'output.txt'})).text).toBe('untracked\n')
    expect((await use(r,'read_artifact',{id:job.id+'.1'})).path).toBe('entry.ts')
    expect(readFileSync(join(f.cwd,'entry.ts'),'utf8')).toBe('working')
    expect(existsSync(join(f.cwd,'from-terminal.txt'))).toBe(false)
    expect(existsSync(join(f.cwd,'output.txt'))).toBe(false)
    checked=true
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  git('init','-q')
  git('config','user.name','Project Owner')
  git('config','user.email','dev@example.test')
  writeFileSync(join(f.cwd,'entry.ts'),'base')
  writeFileSync(join(f.cwd,'gone'),'removed')
  git('add','.')
  git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','base')
  writeFileSync(join(f.cwd,'entry.ts'),'staged')
  git('add','entry.ts')
  writeFileSync(join(f.cwd,'entry.ts'),'working')
  rmSync(join(f.cwd,'gone'))
  writeFileSync(join(f.cwd,'new.txt'),'untracked\n')
  await f.settle(f.send('build'))
  expect(checked).toBe(true)
})

it('seeds a private file grant from only the selected snapshots',async()=>{
  const f=projectFixture(async request=>{
    if(request.role==='subagent'){
      expect((await use(request,'direct_list',{})).files).toEqual(['only.txt'])
      expect(request.tools?.some(tool=>tool.name==='workspace_shell')).toBe(false)
      const schema=JSON.stringify(request.tools!.find(t=>t.name==='direct_delegate')!.inputSchema)
      for(const field of ['workspaceTask','commands','startingPaths','localFileAccess'])expect(schema).not.toContain('"'+field+'"')
      for(const extra of [{commands:true},{startingPaths:['only.txt']}]){
        const denied=await request.onTool!('direct_delegate',{tasks:[{task:'escape',...extra}]},randomUUID())
        expect(denied.success).toBe(false)
        expect(JSON.parse(denied.contentItems[0]!.text!)).toMatchObject({retryable:false,executed:false})
        expect(JSON.parse(denied.contentItems[0]!.text!).nextAction).not.toContain('startingPaths')
      }
      const file=await use(request,'direct_read',{path:'only.txt'})
      await use(request,'file_patch',{path:'only.txt',revision:file.revision,edits:[{oldText:'current',newText:'private copy'}]})
      const hit=await use(request,'direct_search',{path:'only.txt',query:'private copy'})
      expect(hit.revision).toBe(fileDigest('private copy'))
      expect(hit.matches).toEqual([{line:1,text:'private copy'}])
      return 'done'
    }
    const [job]=await use(request,'direct_delegate',{tasks:[{task:'edit granted files',files:['only.txt']}]})
    expect(job.state,JSON.stringify(job)).toBe('completed')
    expect((await use(request,'job_control',{action:'workspace',id:job.id,path:'only.txt'})).text).toBe('private copy')
    return 'done'
  })
  writeFileSync(join(f.cwd,'only.txt'),'current')
  writeFileSync(join(f.cwd,'private.txt'),'sibling-secret')
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('edit'))
  expect(readFileSync(join(f.cwd,'only.txt'),'utf8')).toBe('current')
})

it('withholds host commands in offline Direct workspaces without blocking file edits',async()=>{
  const f=projectFixture(async request=>{
    expect(request.tools?.some(tool=>['workspace_shell','workspace_terminal'].includes(tool.name))).toBe(false)
    expect((await request.onTool!('workspace_shell',{command:'echo denied'},randomUUID())).success).toBe(false)
    expect((await use(request,'direct_read',{path:'note.txt'})).text).toBe('visible')
    await use(request,'file_patch',{path:'offline.txt',revision:'new',edits:[{oldText:'',newText:'saved'}]})
    return 'checked'
  },cwd=>({
    work:{sandboxDriver:'disabled',network:false},
    sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'read-only',workspace:{mode:'source'}}]
  }))
  writeFileSync(join(f.cwd,'note.txt'),'visible')
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('read'))
  expect(readFileSync(join(f.cwd,'offline.txt'),'utf8')).toBe('saved')
  const scope=f.h.chat.terminalScope(f.c.id,'owner')
  expect(f.h.terminals.list(scope).enabled).toBe(false)
  expect(()=>f.h.terminals.open(scope,'user',randomUUID())).toThrow('unavailable')
})

it('keeps two ordinary sessions on the same explicit Git project separate across turns',async()=>{
  const f=projectFixture(async r=>{
    const {message}=JSON.parse(r.input)
    if(message==='hello')return 'hello'
    const file=await use(r,'direct_read',{path:'same'})
    if(message.startsWith('write'))await use(r,'file_patch',{path:'same',revision:file.revision,edits:[{oldText:'base',newText:message}]})
    return file.text
  })
  const git=(...args:string[])=>execFileSync('git',args,{cwd:f.source})
  git('init','-q');writeFileSync(join(f.source,'same'),'base');git('add','same')
  git('-c','user.name=test','-c','user.email=test@localhost','commit','-qm','initial')
  const manager=f.h.direct.workspaces.manager
  expect(manager.get(f.c.id)).toBeUndefined()
  expect(existsSync(manager.path(f.c.id))).toBe(false)
  f.h.chat.setApprovalMode('owner','full')
  const b=f.h.chat.create('owner',{cwd:f.source,sourceId:'local'},'direct')
  const sendB=(text:string)=>f.h.chat.send(b.id,'owner',{text,clientMessageId:randomUUID()}).runId
  const aRun=f.send('write A'),bRun=sendB('write B')
  await f.settle(aRun);await f.settle(bRun)
  await f.settle(f.send('read'))
  await f.settle(sendB('read'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('write A')
  expect(f.h.chat.view(b.id,'owner').messages.at(-1)?.text).toBe('write B')
  expect(readFileSync(join(f.source,'same'),'utf8')).toBe('base')
  expect((await f.h.chat.prepareTerminal(f.c.id,'owner')).cwd).toBe(manager.path(f.c.id))
},30000)

it.runIf(process.platform==='darwin')('submits delegated shell outputs, tests the merged candidate and recovers across ordinary turns',async()=>{
  let changeId='',published=false
  const f=projectFixture(async r=>{
    if(r.role==='subagent'){
      const shell=await use(r,'workspace_shell',{command:"node -e \"process.exit(require('fixture-module') === 42 ? 0 : 1)\" && echo 'module.exports=0' > node_modules/fixture-module/index.js && cat shared > worker.txt && echo worker >> worker.txt"})
      expect(shell.exitCode,shell.output).toBe(0)
      return 'created file'
    }
    const {message}=JSON.parse(r.input)
    if(message==='build'){
      const [item]=await use(r,'direct_delegate',{tasks:[{task:'Create worker output'}]})
      expect(item.state,JSON.stringify(item)).toBe('completed')
      changeId=item.result.workspace.changeSetId
      expect(existsSync(join(f.cwd,'worker.txt'))).toBe(false)
    }else if(message==='receive'){
      expect(await use(r,'job_control',{action:'recover',id:changeId})).toMatchObject({status:'submitted'})
      f.h.config.work.network=false
      try{
        const denied=await r.onTool!('job_control',{action:'integrate',id:changeId,testCommand:'echo unavailable'},randomUUID())
        expect(denied.success).toBe(false)
        expect(f.h.work.list().some(job=>job.command==='echo unavailable')).toBe(false)
      }finally{f.h.config.work.network=true}
      const failed=await r.onTool!('job_control',{action:'integrate',id:changeId,testCommand:'exit 7'},randomUUID())
      expect(failed.success).toBe(false);expect(failed.contentItems[0]?.text).toContain('verification_failed')
      const mutation=await r.onTool!('job_control',{action:'integrate',id:changeId,testCommand:'echo changed > worker.txt'},randomUUID())
      expect(JSON.parse(mutation.contentItems[0]!.text!)).toMatchObject({status:'verification_failed',
        verification:{passed:false,exit:0,reason:'candidate_changed',unresolvedChecks:2}})
      expect(existsSync(join(f.cwd,'worker.txt'))).toBe(false)
      const result=await use(r,'job_control',{action:'integrate',id:changeId,testCommand:'test "$(cat worker.txt)" = "$(printf \'parent\\nworker\')" && test -f parent-only && node -e "process.exit(require(\'fixture-module\') === 42 ? 0 : 1)"'})
      expect(result.status).toBe('integrated')
      expect(result.verification).toMatchObject({attempts:3,passed:true,unresolvedChecks:2})
      expect((await use(r,'direct_read',{path:'worker.txt'})).text).toBe('parent\nworker\n')
      published=true
    }else{
      const denied=await r.onTool!('job_control',{action:'recover',id:changeId},randomUUID())
      expect(denied.success).toBe(false)
      expect(denied.contentItems[0]?.text).toContain('Unknown assistant workspace')
    }
    return 'done'
  },cwd=>({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',
    workspace:{mode:'source',runtimeDirectories:['node_modules']}}]}))
  mkdirSync(join(f.source,'node_modules','fixture-module'),{recursive:true})
  writeFileSync(join(f.source,'node_modules','fixture-module','index.js'),'module.exports=42')
  f.h.chat.setApprovalMode('owner','full')
  writeFileSync(join(f.source,'shared'),'parent\n')
  await f.settle(f.send('build',true))
  writeFileSync(join(f.cwd,'parent-only'),'later')
  // This turn verifies two rejected candidates before publishing a third.
  await f.settle(f.send('receive',true),20000)
  expect(published).toBe(true)
  const validation=f.h.work.list().find(job=>job.command==='exit 7')!
  expect(validation).toMatchObject({sandbox:'workspace-write',network:true,exitCode:7})
  expect(validation.cwd).not.toBe(f.cwd)
  expect(existsSync(join(f.source,'worker.txt'))).toBe(false)
  const stranger=f.h.chat.create('owner',{cwd:f.source,sourceId:'local'},'direct')
  await f.settle(f.h.chat.send(stranger.id,'owner',{text:'inspect',allowSubagents:true,clientMessageId:randomUUID()}).runId)
},60000)

it.runIf(Boolean(process.env.ROPPO_TEST_WORD_BINARY && process.env.ROPPO_TEST_WORD_INPUT))(
  'reads, delegates and batch-edits an existing Word attachment through the connector catalog', async () => {
    const attachmentId = randomUUID(), foreignId = randomUUID()
    const source = readFileSync(process.env.ROPPO_TEST_WORD_INPUT!)
    const first = '/body/p[5]/r[1]', cell = '/body/tbl[1]/tr[1]/tc[1]/p[1]/r[1]'
    const target = { attachmentId, target: first }
    const connection = 'app:office-word'
    const f = fixture(async request => {
      if (request.role === 'subagent') {
        const result = await use(request, 'direct_connector_read', { index: 0 })
        expect(result.selection).toMatchObject({ path: first, text: '需求与场景分析' })
        expect((await request.onTool!('direct_connector_read', {index:1}, randomUUID())).success).toBe(false)
        return 'verified the title'
      }
      const call = (tool: string, args: unknown, requestId = randomUUID()) =>
        request.onTool!('connector_tool_call', { connection, tool, arguments: args, requestId }, randomUUID())
      const catalog = await use(request, 'connector_tool_search', { connection })
      expect(catalog[0].tools.map((tool: {name:string}) => tool.name).sort()).toEqual(['word_batch_edit','word_create_copy','word_read'])
      const firstRead = await call('word_read', { attachmentId, limit: 3 })
      expect(firstRead.success).toBe(true)
      const { revision, nextOffset, blocks } = JSON.parse(firstRead.contentItems[0]!.text!)
      expect(nextOffset).toBe(3)
      expect(blocks).toHaveLength(3)
      const exact = await call('word_read', target)
      expect(JSON.parse(exact.contentItems[0]!.text!).selection.text).toBe('需求与场景分析')
      expect((await call('word_read', {attachmentId:foreignId})).success).toBe(false)
      const exactRead = { connection, tool:'word_read', arguments:target }
      const [assistant] = await use(request, 'direct_delegate', {
        tasks:[{task:'Read the assigned title',connectorReads:[exactRead]}],
      })
      expect(assistant.state).toBe('completed')
      const edits = [
        {target:first,oldText:'需求与场景分析',newText:'需求与场景核对'},
        {target:cell,oldText:'作品定位',newText:'项目定位'},
      ]
      const mutation = { attachmentId, revision, edits }
      expect((await request.onTool!('direct_delegate', {tasks:[{task:'Try a write',
        connectorReads:[{connection,tool:'word_batch_edit',arguments:mutation}]}]}, randomUUID())).success).toBe(false)
      const conflict = await call('word_batch_edit', {...mutation,edits:[edits[0],{...edits[1],oldText:'过期文字'}]})
      expect(conflict.success).toBe(false)
      expect(f.h.store.list('chat-delivery')).toHaveLength(0)
      const key = randomUUID()
      const edited = await call('word_batch_edit', mutation, key)
      expect(edited.success, edited.contentItems[0]?.text).toBe(true)
      const delivery = JSON.parse(edited.contentItems[0]!.text!)
      expect(delivery).toMatchObject({name:'sample-edited.docx',appliedEdits:2,sourceRevision:revision})
      const retry = await call('word_batch_edit', mutation, key)
      expect(JSON.parse(retry.contentItems[0]!.text!)).toEqual(delivery)
      expect(f.h.store.list('chat-delivery')).toHaveLength(1)
      const { bytes } = f.h.chat.delivery(f.c.id,'owner',delivery.url.split('/').at(-1))
      const documentPath = join(f.cwd,'result.docx')
      writeFileSync(documentPath,bytes)
      for (const edit of edits) {
        const data = execFileSync(process.env.ROPPO_TEST_WORD_BINARY!,
          ['get',documentPath,edit.target,'--json'],{encoding:'utf8',env:{...process.env, OFFICECLI_SKIP_UPDATE:'1'}})
        expect(JSON.parse(data).data.results[0].text).toBe(edit.newText)
      }
      expect(f.h.chat.uploads.downloadVersion(f.c.id,'owner',attachmentId,revision).content).toEqual(source)
      if (process.env.ROPPO_TEST_WORD_OUTPUT) writeFileSync(process.env.ROPPO_TEST_WORD_OUTPUT,bytes)
      return 'verified Word delivery'
    }, { officeCliPath: process.env.ROPPO_TEST_WORD_BINARY })
    f.h.chat.setApprovalMode('owner','full')
    const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    async function* chunks() { yield source }
    const other = f.h.chat.create('owner', undefined, 'direct')
    await f.h.chat.uploads.upload(other.id,'owner',foreignId,{name:'foreign.docx',mimeType},chunks())
    await f.h.chat.uploads.upload(f.c.id,'owner',attachmentId,{name:'sample.docx',mimeType},chunks())
    const {runId} = f.h.chat.send(f.c.id,'owner',{text:'Edit this attached Word document',attachments:[attachmentId],clientMessageId:randomUUID()})
    await f.settle(runId)
  }, 15000)

const srtTestHost=process.platform==='darwin' || process.platform==='linux' && process.env.ROPPO_TEST_BUBBLEWRAP==='1'

it.runIf(srtTestHost)('pins the approval and sandbox at submission for pending, queued and in-flight Direct requests',async()=>{
  const fullStarted=gateForSibling(), releaseFull=gateForSibling()
  const f=fixture(async request=>{
    const {message}=JSON.parse(request.input)
    if(message==='queued full'){
      fullStarted.resolve()
      await releaseFull.promise
    }
    const result=await request.onTool!('workspace_shell',{
      command:'cat '+JSON.stringify(join(f.h.config.stateDir,'protected-test.txt')),
    },randomUUID())
    const receipt=JSON.parse(result.contentItems[0]!.text!)
    if(message==='queued full'){
      expect(result.success).toBe(true)
      expect(receipt.output).toBe('host-only')
    }else{
      expect(result.success).toBe(false)
      expect(receipt.exitCode).toBe(1)
      expect(receipt.output).not.toContain('host-only')
    }
    return message
  })
  writeFileSync(join(f.h.config.stateDir,'protected-test.txt'),'host-only')
  const approval=(run:string)=>f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending' && a.actor.runId===run)
  try {
    const first=f.send('pending ask')
    await f.wait(()=>!!approval(first))
    f.h.chat.setApprovalMode('owner','full')
    const full=f.send('queued full')
    expect(approval(first)).toBeDefined()
    f.h.chat.answerApproval(f.c.id,'owner',approval(first)!.id,'accept')
    await f.settle(first)
    await fullStarted.promise
    f.h.chat.setApprovalMode('owner','ask')
    const next=f.send('next ask')
    releaseFull.resolve()
    await f.settle(full)
    const actions=f.h.permissions.forChat(f.c.id)
    expect(actions.find(a=>a.actor.runId===full)).toMatchObject({automatic:true})
    await f.wait(()=>!!approval(next))
    f.h.chat.answerApproval(f.c.id,'owner',approval(next)!.id,'accept')
    await f.settle(next)
  } finally { releaseFull.resolve() }
},30000)

it.runIf(srtTestHost)('keeps open terminals scoped across approval changes and opens new terminals under the new mode',async()=>{
  const f=fixture()
  f.h.chat.setApprovalMode('owner','full')
  const full=await f.h.chat.prepareTerminal(f.c.id,'owner')
  const old=f.h.terminals.open(full,'agent',randomUUID(),'primary',undefined,true)
  f.h.chat.setApprovalMode('owner','ask')
  const ask=f.h.chat.terminalScope(f.c.id,'owner')
  const terminals=f.h.terminals
  expect(terminals.list(ask).sessions.map(t=>t.id)).toContain(old.id)
  await expect(terminals.agent(ask,{action:'run',sessionId:old.id,command:'true'})).rejects.toThrow('current request')
  await expect(terminals.agent(full,{action:'run',sessionId:old.id,command:'echo old-terminal-still-live'})).resolves.toMatchObject({id:old.id})
  const next=await terminals.agent(ask,{action:'open',network:true})
  if(!('id' in next)) throw Error('Terminal did not start')
  await terminals.agent(ask,{action:'run',sessionId:next.id,command:'echo sandbox-terminal-live; tty'})
  await expect.poll(()=>terminals.agent(ask,{action:'read',sessionId:next.id}),{timeout:8000}).toMatchObject({
    text:expect.stringMatching(/sandbox-terminal-live[\s\S]*\/dev\/(?:ttys|pts\/)/)
  })
  terminals.resize(ask,next.id,93,27)
  await terminals.agent(ask,{action:'run',sessionId:next.id,command:"stty size; printf 'pty-%s\\n' running; sleep 60"})
  await expect.poll(()=>terminals.agent(ask,{action:'read',sessionId:next.id}),{timeout:5000})
    .toMatchObject({text:expect.stringMatching(/27 93[\s\S]*pty-running/)})
  await terminals.agent(ask,{action:'interrupt',sessionId:next.id})
  await terminals.agent(ask,{action:'run',sessionId:next.id,command:"printf 'pty-%s\\n' interrupted"})
  await expect.poll(()=>terminals.agent(ask,{action:'read',sessionId:next.id}),{timeout:5000})
    .toMatchObject({text:expect.stringContaining('pty-interrupted')})
},20000)

it.runIf(srtTestHost)('cancels the running shell and terminal processes of a sandboxed assistant',async()=>{
  const waiting=gateForSibling()
  const tag=(name:string)=>'srt-'+name+'-'+randomUUID()
  const terminalTag=tag('terminal'),shellTag=tag('shell')
  const taggedCommand=(tag:string)=>'node -e '+JSON.stringify('process.title=process.argv[1];setInterval(()=>{},1000)')+' '+tag
  const live=()=>execFileSync('/bin/ps',['-A','-o','command='],{encoding:'utf8'}).split('\n').map(row=>row.trim())
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      const terminal=await use(request,'workspace_terminal',{action:'open'})
      await use(request,'workspace_terminal',{action:'run',sessionId:terminal.id,command:taggedCommand(terminalTag)})
      await use(request,'workspace_shell',{command:'tty > shell.tty; '+taggedCommand(shellTag),inputMode:'terminal',yieldMs:0})
      waiting.resolve()
      await new Promise<void>(resolve=>request.signal?.addEventListener('abort',()=>resolve(),{once:true}))
      return 'stopped'
    }
    const [child]=await use(request,'direct_delegate',{tasks:[{task:'Run two jobs'}]})
    expect(child.state).toBe('cancelled')
    return 'finished'
  })
  const run=f.send('run the assistant',true)
  async function approve(name:string){
    await f.wait(()=>f.h.permissions.forChat(f.c.id).some(a=>a.tool===name && a.phase==='pending'))
    const pending=f.h.permissions.forChat(f.c.id).find(a=>a.tool===name && a.phase==='pending')!
    f.h.chat.answerApproval(f.c.id,'owner',pending.id,'accept')
  }
  await approve('workspace_terminal')
  await approve('workspace_terminal')
  await approve('workspace_shell')
  await waiting.promise
  const works=f.h.work.list('direct:'+run)
  const child=works.find(item=>item.kind==='agent')!
  const command=works.find(item=>item.kind==='shell' && item.agentId===child.id)!
  await f.wait(()=>{
    const processes=live()
    return processes.includes(terminalTag) && processes.includes(shellTag)
  })
  expect(readFileSync(join(command.cwd,'shell.tty'),'utf8')).toMatch(/^\/dev\/(?:ttys|pts\/)/)
  await f.h.chat.stopAssistant(f.c.id,'owner',run,child.id)
  await f.settle(run)
  await expect.poll(()=>{
    const processes=live()
    return processes.includes(terminalTag) || processes.includes(shellTag)
  },{timeout:6000}).toBe(false)
},35000)

const readOnlyProject=(cwd:string)=>({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'read-only',workspace:{mode:'source'}}]})

it.runIf(srtTestHost)('keeps an open blank-chat terminal inside the session before and after git init',async()=>{
  const f=fixture()
  const outer=join(f.source,'..')
  execFileSync('git',['init','-q'],{cwd:outer})
  f.h.chat.setApprovalMode('owner','full')
  const scope=await f.h.chat.prepareTerminal(f.c.id,'owner')
  const terminal=f.h.terminals.open(scope,'agent',randomUUID(),'primary',undefined,true)
  expect(existsSync(join(scope.cwd,'.git'))).toBe(false)
  await f.h.terminals.agent(scope,{action:'run',sessionId:terminal.id,command:[
    'mkdir child && ! git -C child rev-parse --show-toplevel 2>/dev/null',
    'git init -q', 'test "$(git -C child rev-parse --show-toplevel)" = "$PWD"',
    "printf 'session-%s\\n' initialized",
  ].join(' && ')})
  await expect.poll(()=>f.h.terminals.agent(scope,{action:'read',sessionId:terminal.id}),{timeout:7000})
    .toMatchObject({text:expect.stringContaining('session-initialized')})
  expect(existsSync(join(scope.cwd,'.git'))).toBe(true)
},15000)

it.runIf(process.platform==='darwin')('keeps Git inside a new chat, commits in a private fork and integrates without staging over the lead',async()=>{
  const identity='Checkout QA <checkout@example.test>'
  async function shell(r:ModelRequest,command:string) {
    const job=await use(r,'workspace_shell',{command:'set -e\n'+command,yieldMs:5000})
    expect(job.exitCode,job.output).toBe(0)
    return job.output as string
  }
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const result=await shell(r,[
        'test "$(git show :acceptance)" = staged',
        'test "$(cat acceptance)" = working',
        'echo delivered > feature && git add -- feature',
        'git commit -qm feature --only -- feature',
        'git show -s --format="%an <%ae>|%cn <%ce>"',
        'test "$(git diff --cached --name-only)" = acceptance',
        'test "$(git diff --name-only)" = acceptance',
        'if git config --local roppo.test forbidden 2>/dev/null; then exit 23; fi',
        'if git update-ref refs/harness/test HEAD 2>/dev/null; then exit 24; fi',
      ].join('\n'))
      expect(result).toContain(identity+'|'+identity)
      return 'committed'
    }
    await shell(r,[
      'if git rev-parse --show-toplevel 2>/dev/null; then exit 22; fi',
      'git init -q -b main',
      'git config user.name "Checkout QA" && git config user.email checkout@example.test',
      'git commit --allow-empty -qm seed',
      'mkdir nested && (cd nested && test "$(git rev-parse --show-prefix)" = nested/)',
      'echo staged > acceptance && git add acceptance && echo working > acceptance',
    ].join('\n'))
    const [job]=await use(r,'direct_delegate',{tasks:[{task:'commit',restrictions:['workspace_writes']}]})
    expect(job.state,JSON.stringify(job)).toBe('completed')
    const integrated=await use(r,'job_control',{action:'integrate',id:job.id,testCommand:'test "$(cat feature)" = delivered'})
    expect(integrated).toMatchObject({status:'integrated'})
    return 'ok'
  })
  const outer=join(f.source,'..')
  execFileSync('git',['init','-q'],{cwd:outer})
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('build',true),30000)
  const git=(...args:string[])=>execFileSync('git',args,{cwd:f.cwd,encoding:'utf8'}).trim()
  expect(git('log','-1','--format=%s')).toBe('seed')
  expect(git('show',':acceptance')).toBe('staged')
  expect(readFileSync(join(f.cwd,'acceptance'),'utf8')).toBe('working\n')
  expect(readFileSync(join(f.cwd,'feature'),'utf8')).toBe('delivered\n')
  expect(git('diff','--cached','--name-only')).toBe('acceptance')
  expect(execFileSync('git',['ls-files'],{cwd:outer,encoding:'utf8'})).toBe('')
},40000)

it('starts blank Direct chats lazily, isolates their files and forks four coding assistants from the dirty session',async()=>{
  const children=['alpha','beta','gamma','delta']
  async function runShell(request: ModelRequest, command: string) {
    let job=await use(request,'workspace_shell',{command,yieldMs:0})
    while (job.state==='starting' || job.state==='running')
      job=await use(request,'job_control',{action:'wait',id:job.id})
    expect(job.exitCode,job.output).toBe(0)
    return job.output
  }
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      const name=input.task
      expect(children).toContain(name)
      expect(await runShell(r,'git show :parent.txt && cat parent.txt')).toContain('staged\nworking')
      await use(r,'file_patch',{path:name+'.txt',revision:'new',edits:[{oldText:'',newText:name}]})
      if(name==='alpha'){
        // Unborn HEAD uses a private branch, not the detached HEAD of a seeded checkout.
        expect(await runShell(r,'git add alpha.txt && git commit --only -qm first -- alpha.txt && git show -s --format="%an <%ae>"'))
          .toContain('Session Owner <session@example.test>')
      }
      return name
    }
    if(input.message==='chat'){
      expect(input.workspace).toBe(manager.path(f.c.id))
      expect(existsSync(input.workspace)).toBe(false)
      return 'hello'
    }
    if(input.message==='other')return JSON.stringify((await use(r,'direct_list',{})).files)
    if(input.message==='resume')return (await use(r,'direct_read',{path:'parent.txt'})).text
    expect((await use(r,'direct_list',{})).files).toEqual([])
    await runShell(r,'git init -q && git config user.name "Session Owner" && git config user.email session@example.test && printf "staged\\n" > parent.txt && git add parent.txt && printf "working\\n" > parent.txt')
    const jobs=await use(r,'direct_delegate',{tasks:children.map(task=>({task}))})
    expect(jobs.map((j:{state:string})=>j.state),JSON.stringify(jobs)).toEqual(children.map(()=>'completed'))
    return 'built'
  },cwd=>{writeFileSync(join(cwd,'source-only'),'host');return readOnlyProject(cwd)})
  const manager=f.h.direct.workspaces.manager
  await f.settle(f.send('chat'))
  expect(manager.get(f.c.id)).toBeUndefined()
  expect(existsSync(manager.path(f.c.id))).toBe(false)
  expect(f.h.chat.terminalScope(f.c.id,'owner')).toMatchObject({sandbox:'workspace-write',commandMode:'srt',localCommands:true})
  f.h.chat.setApprovalMode('owner','full')
  const run=f.send('build',true)
  // Four real Git snapshots and their sandboxed commands run in this turn.
  await f.settle(run,30000)
  const jobs=f.h.work.list('direct:'+run).filter(j=>j.kind==='agent')
  const forks=jobs.map(j=>manager.child(f.c.id,j.id))
  expect(forks).toHaveLength(4)
  expect(new Set(forks.map(c=>c.cwd)).size).toBe(4)
  expect(new Set(forks.map(c=>c.base)).size).toBe(1)
  for(const child of forks){
    expect(children.filter(n=>existsSync(join(child.cwd,n+'.txt')))).toHaveLength(1)
    expect(child.cwd).not.toBe(f.cwd)
  }
  expect(children.some(n=>existsSync(join(f.cwd,n+'.txt')))).toBe(false)
  await f.settle(f.send('resume'))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('working\n')
  const other=f.h.chat.create('owner',undefined,'direct')
  await f.settle(f.h.chat.send(other.id,'owner',{text:'other',clientMessageId:randomUUID()}).runId)
  expect(f.h.chat.view(other.id,'owner').messages.at(-1)?.text).toBe('[]')
  expect(manager.get(other.id)?.cwd).not.toBe(f.cwd)
  expect(existsSync(join(f.source,'.git'))).toBe(false)
  expect(f.h.chat.skillProject('owner',f.c.id)).toBe(f.cwd)
},60000)

it.each(['opened project','legacy unselected session'] as const)('edits a private checkout for %s with a legacy read-only source',async kind=>{
  const f=fixture(async r=>{
    expect((await use(r,'direct_read',{path:'source-only'})).text).toBe('host')
    if(r.role==='subagent'){
      await use(r,'file_patch',{path:'assistant.txt',revision:'new',edits:[{oldText:'',newText:'private'}]})
      return 'ready'
    }
    const [child]=await use(r,'direct_delegate',{tasks:[{task:'write'}]})
    expect(child.state,JSON.stringify(child)).toBe('completed')
    const job=await use(r,'workspace_shell',{command:'printf edited > source-only',yieldMs:5000})
    expect(job.exitCode,job.output).toBe(0)
    return 'edited'
  },readOnlyProject,kind==='opened project')
  if(kind==='legacy unselected session'){
    const c=f.h.store.get<import('../src/chat.ts').ChatConversation>('chat-conversation',f.c.id)!
    delete c.directWorkspaceOrigin
    f.h.store.put('chat-conversation',c.id,c)
  }
  writeFileSync(join(f.source,'source-only'),'host')
  f.h.chat.setApprovalMode('owner','full')
  expect(f.h.chat.directProjects()).toEqual([{id:'local',label:expect.any(String),cwd:f.source,sandbox:'workspace-write'}])
  const opened=f.h.chat.openDirectProject('owner','local')
  expect(opened.project).toBe(f.source)
  expect(f.h.chat.terminalScope(opened.id,'owner').sandbox).toBe('workspace-write')
  expect(()=>f.h.chat.openDirectProject('owner',f.source)).toThrow('project is unavailable')
  const run=f.send('inspect',true)
  await f.settle(run)
  expect(f.h.chat.terminalScope(f.c.id,'owner')).toMatchObject({sandbox:'workspace-write',localCommands:true})
  expect(readFileSync(join(f.cwd,'source-only'),'utf8')).toBe('edited')
  expect(readFileSync(join(f.source,'source-only'),'utf8')).toBe('host')
  expect(existsSync(join(f.source,'assistant.txt'))).toBe(false)
  const point=f.h.chat.checkpoints(f.c.id,'owner').records.find(p=>p.tool?.name==='workspace_shell')!
  const fork=await f.h.chat.forkCheckpoint(f.c.id,'owner',point.id,randomUUID())
  const dir=await f.h.chat.prepareWorkbench(fork.id,'owner')
  expect(readFileSync(join(dir,'source-only'),'utf8')).toBe('edited')
  expect(f.h.chat.terminalScope(fork.id,'owner').sandbox).toBe('workspace-write')
},30000)

it.runIf(srtTestHost)('reads local files from approved commands and confines assistant writes',async()=>{
  const directory=mkdtempSync(join(homedir(),'.roppo-test-local-'))
  cleanup.push(()=>rmSync(directory,{recursive:true,force:true}))
  const path=join(directory,'sample.txt'), quoted=JSON.stringify(path)
  const command=`cat ${quoted}`
  writeFileSync(path,'local-command-fixture\n')
  const f=projectFixture(async request=>{
    const input=JSON.parse(request.input)
    if(request.role==='subagent'){
      if(input.localFileAccess){
        expect((await use(request,'workspace_shell',{command:`${command} && ! (printf modified > ${quoted})`})).output)
          .toContain('local-command-fixture')
      }else{
        await use(request,'workspace_shell',{command:`! ${command} && echo scoped`})
      }
    }else if(input.message==='main'){
      expect((await use(request,'workspace_shell',{command})).output.trim()).toBe('local-command-fixture')
    }else{
      const jobs=await use(request,'direct_delegate',{tasks:[
        {task:'Use a local file',restrictions:['workspace_writes']},
        {task:'Check private workspace access',localFileAccess:false},
      ]})
      expect(jobs.map((job:{state:string})=>job.state)).toEqual(['completed','completed'])
    }
    return 'checked'
  })
  const run=f.send('main')
  const pending=()=>f.h.permissions.forChat(f.c.id).find(action=>action.phase==='pending')
  await f.wait(()=>!!pending())
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  const scope=await f.h.chat.prepareTerminal(f.c.id,'owner')
  const terminal=await f.h.terminals.agent(scope,{action:'open',network:true})
  if(!('id' in terminal))throw Error('Terminal did not start')
  await f.h.terminals.agent(scope,{action:'run',sessionId:terminal.id,command:`${command} | tr a-z A-Z`})
  await expect.poll(()=>f.h.terminals.agent(scope,{action:'read',sessionId:terminal.id}),{timeout:5000})
    .toMatchObject({text:expect.stringContaining('LOCAL-COMMAND-FIXTURE')})
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('assistants',true))
  expect(readFileSync(path,'utf8')).toBe('local-command-fixture\n')
},30000)

it('uses local paths across file tools, retains write approval, and scopes assistants',async()=>{
  let path:string, moved:string, protectedPath:string, directory:string
  const f=fixture(async request=>{
    const input=JSON.parse(request.input)
    if(request.role==='subagent'){
      const result=await request.onTool!('direct_read',{path},randomUUID())
      expect(result.success).toBe(input.localFileAccess===true)
      if(result.success)expect(JSON.parse(result.contentItems[0]!.text!).text).toBe('outside workspace\n')
      return 'checked local access'
    }
    if(input.message==='read'){
      const files=await use(request,'direct_list',{directory,limit:1})
      expect(files.files).toEqual([path])
      const data=await use(request,'direct_read',{path})
      expect(data).toMatchObject({path,text:'outside workspace\n',revision:fileDigest('outside workspace\n')})
      expect((await use(request,'direct_search',{directory,query:'outside'})).matches)
        .toMatchObject([{path,line:1}])
      expect((await request.onTool!('direct_read',{path:protectedPath},randomUUID())).success).toBe(false)
      const jobs=await use(request,'direct_delegate',{tasks:[
        {task:'Read without host grant',files:[]},
        {task:'Read with host grant',localFileAccess:true},
      ]})
      expect(jobs.map((job:{state:string})=>job.state)).toEqual(['completed','completed'])
      return 'read'
    }
    if(input.message==='edit'){
      await use(request,'direct_edit',{path,revision:fileDigest('outside workspace\n'),oldText:'outside',newText:'local'})
      const delivery=await use(request,'direct_deliver',{path})
      expect(delivery.sha256).toBe(fileDigest('local workspace\n'))
      return 'edited'
    }
    const revision=fileDigest('local workspace\n')
    expect(await use(request,'file_change',{path,action:'move',revision,to:moved})).toMatchObject({path:moved,moved:path})
    expect(await use(request,'file_change',{path:moved,action:'delete',revision})).toMatchObject({deleted:moved})
    return 'changed'
  })
  directory=join(f.source,'..','outside')
  mkdirSync(directory)
  directory=realpathSync(directory)
  path=join(directory,'.notes.txt')
  moved=join(directory,'notes-moved.txt')
  protectedPath=join(f.h.config.stateDir,'protected.txt')
  writeFileSync(path,'outside workspace\n')
  writeFileSync(protectedPath,'private fixture\n')
  await f.settle(f.send('read',true))
  const run=f.send('edit')
  const pending=()=>f.h.permissions.forChat(f.c.id).find(action=>action.phase==='pending')
  await f.wait(()=>!!pending())
  expect(readFileSync(path,'utf8')).toBe('outside workspace\n')
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  expect(readFileSync(path,'utf8')).toBe('local workspace\n')
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('move and delete'))
  expect(existsSync(path)).toBe(false)
  expect(existsSync(moved)).toBe(false)
},30000)

it.runIf(Boolean(process.env.ROPPO_TEST_WORD_BINARY && process.env.ROPPO_TEST_WORD_INPUT))(
  'reads local Office files, stages an assistant copy and publishes a foreground preview',async()=>{
    const original=readFileSync(process.env.ROPPO_TEST_WORD_INPUT!)
    const target='/body/p[5]/r[1]',connection='app:office-word'
    let filePath:string, assistantPath:string
    const f=fixture(async request=>{
      const call=(tool:string,args:unknown)=>use(request,'connector_tool_call',
        {connection,tool,arguments:args,requestId:randomUUID()})
      const read=await call('word_read',{filePath,target})
      expect(read.selection.text).toBe('需求与场景分析')
      const edits=[{target,oldText:'需求与场景分析',newText:'本机 Word 已验证'}]
      if(request.role==='subagent'){
        const result=await call('word_batch_edit',{filePath,revision:read.revision,edits})
        assistantPath=result.path
        expect(assistantPath).toMatch(/^office-.*\.docx$/)
        expect(f.h.chat.view(f.c.id,'owner').wordPreviews[0]).toMatchObject({name:'local-copy.docx',phase:'applied',actorId:expect.any(String)})
        return 'staged a private copy'
      }
      if(JSON.parse(request.input).message==='delegate'){
        const [job]=await use(request,'direct_delegate',{
          tasks:[{task:'stage a local Word copy',localFileAccess:true}],
        })
        expect(job.state).toBe('completed')
        const delivery=await use(request,'direct_deliver',{taskId:job.id,path:assistantPath})
        expect(delivery.name).toBe(assistantPath)
        return 'collected'
      }
      const result=await call('word_batch_edit',{filePath,revision:read.revision,edits})
      const updated=await call('word_read',{filePath,target})
      expect(updated.selection.text).toBe('本机 Word 已验证')
      const delivered=await call('word_read',{deliveryId:result.url.split('/').at(-1),target})
      expect(delivered.selection.text).toBe('本机 Word 已验证')
      return 'edited'
    },{officeCliPath:process.env.ROPPO_TEST_WORD_BINARY})
    f.h.chat.setApprovalMode('owner','full')
    filePath=join(f.source,'..','local-copy.docx')
    writeFileSync(filePath,original)
    await f.settle(f.send('delegate',true))
    expect(f.h.chat.view(f.c.id,'owner').wordPreviews[0]).toMatchObject({name:'local-copy.docx',phase:'applied',actorId:expect.any(String)})
    await f.settle(f.send('edit',true))
    expect(f.h.chat.view(f.c.id,'owner').wordPreviews[0]).toMatchObject({name:'local-copy.docx',phase:'applied'})
    expect(readFileSync(filePath)).toEqual(original)
  },45000)

it.runIf(Boolean(process.env.ROPPO_TEST_WORD_BINARY))(
  'lets four scoped assistants commit and preview independent Word edits on a single shared path',async()=>{
    const binary=process.env.ROPPO_TEST_WORD_BINARY!, connection='app:office-word'
    const batchSize=12
    const ids=Array.from({length:4*batchSize},(_,i)=>(i+1).toString(16).toUpperCase().padStart(8,'0'))
    const targets=ids.map(id=>'/body/p[@paraId='+id+']/r[1]')
    const initial=targets.map((_,i)=>'Paragraph '+(i+1)+' — '+ 'Long enough for detailed batch output. '.repeat(5).trim())
    const updated=initial.map(text=>text+' verified')
    const Zip=createRequire(import.meta.url)('adm-zip')
    const createFixture=()=> {
      const archive=new Zip()
      archive.addFile('[Content_Types].xml',Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'))
      archive.addFile('_rels/.rels',Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'))
      archive.addFile('word/document.xml',Buffer.from(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>'+
        initial.map((text,i)=>'<w:p w14:paraId="'+ids[i]+'"><w:r><w:t>'+text+'</w:t></w:r></w:p>').join('')+
        '</w:body></w:document>'))
      return archive.toBuffer() as Buffer
    }
    const original=createFixture()
    const gate=gateForSibling(), revisions=new Set<string>(), receipts:string[]=[]
    let source:string, filePath='', before='', ready=0
    const f=fixture(async req=>{
      const call=(tool:string,args:unknown)=>({connection,tool,arguments:args,requestId:randomUUID()})
      const office=(tool:string,args:unknown)=>use(req,'connector_tool_call',call(tool,args))
      if(req.role==='subagent'){
        const input=JSON.parse(req.input), index=Number(input.task), start=index*batchSize, target=targets[start]!
        expect(input.sharedWord).toBe(filePath)
        expect((await req.onTool!('connector_tool_call',call('word_read',{filePath:source}),randomUUID())).success).toBe(false)
        const read=await office('word_read',{filePath,target})
        revisions.add(read.revision)
        if(++ready===4)gate.resolve()
        await gate.promise
        const args=call('word_batch_edit',{filePath,revision:read.revision,
          edits:targets.slice(start,start+batchSize).map((path,i)=>({
            target:path,oldText:initial[start+i],newText:updated[start+i],
          }))})
        const out=await use(req,'code_mode',{source:'const r = await tools.connector_tool_call('+JSON.stringify(args)+
          '); if(!r.success) throw Error(r.contentItems[0].text); return JSON.parse(r.contentItems[0].text)'})
        expect(out).toMatchObject({filePath,appliedEdits:batchSize})
        receipts.push(out.revision)
        return 'Saved to shared copy'
      }
      const created=await office('word_create_copy',{filePath:source})
      filePath=created.filePath
      before=created.revision
      expect(filePath).not.toBe(source)
      expect((await req.onTool!('direct_delegate',{tasks:[{task:'try original',sharedWord:source}]},randomUUID())).success).toBe(false)
      const jobs=await use(req,'direct_delegate',{tasks:Array.from({length:4},(_,i)=>({
        task:String(i),title:'Editor '+(i+1),sharedWord:filePath,
      }))})
      expect(jobs.map((job:{state:string})=>job.state)).toEqual(Array(4).fill('completed'))
      const stale=await req.onTool!('connector_tool_call',call('word_batch_edit',{filePath,revision:before,
        edits:[{target:targets[0],oldText:initial[0],newText:'Must not overwrite'}]}),randomUUID())
      expect(stale.success).toBe(false)
      expect(stale.contentItems[0]?.text).toContain('text did not match')
      return 'verified shared Word'
    },{officeCliPath:binary})
    f.h.chat.setApprovalMode('owner','full')
    source=join(f.source,'source.docx')
    writeFileSync(source,original)
    const runId=f.send('Edit a single shared Word copy',true)
    await vi.waitFor(async()=>{
      await f.h.tick()
      expect(f.state(runId)).toMatchObject({state:'done'})
    },{timeout:35000,interval:25})
    expect(revisions).toEqual(new Set([before]))
    expect(new Set(receipts).size).toBe(4)
    expect(readFileSync(source)).toEqual(original)
    const editedXml = new Zip(readFileSync(filePath)).readAsText('word/document.xml')
    for(const text of updated) expect(editedXml).toContain('>'+text+'</')
    const [summary]=f.h.chat.view(f.c.id,'owner').wordPreviews
    expect(summary).toMatchObject({shared:true,phase:'applied',sharedHead:expect.any(String)})
    const group=summary!.collaborators!.map(member=>member.key)
    const preview=f.h.chat.wordPreview(f.c.id,'owner',summary!.attachmentId,summary!.key,group)
    const actors=preview.edits.map(edit=>edit.participant)
    expect(new Set(actors.map(actor=>actor?.id)).size).toBe(4)
    expect(preview.edits).toHaveLength(4*batchSize)
    for (let index=1;index<=4;index++)
      expect(actors.filter(actor=>actor?.name==='Editor '+index)).toHaveLength(batchSize)
    const head=f.h.chat.wordPreview(f.c.id,'owner',summary!.attachmentId,summary!.sharedHead!)
    expect(Buffer.from(await f.h.chat.wordPreviewBytes(f.c.id,'owner',head,false))).toEqual(readFileSync(filePath))
  },45000)

it('inherits pinned web reads for similar peers and honors explicit empty grants', async () => {
  const ready=gateForSibling()
  const grant={connection:'web-search',tool:'web_search',arguments:'assistant'}
  const f=fixture(async request=>{
    const body=JSON.parse(request.input)
    if(body.source==='peer_agent' && !body.assignment){
      expect(body.messages[0].text).toBe('Public source found')
      return 'Received source'
    }
    const {task,assignedReads}=body.assignment ?? body
    if(task==='reviewer'){
      expect(assignedReads).toMatchObject([{connection:'web-search',tool:'web_search'}])
      if(!body.messages)await ready.promise
      return 'Reviewed source'
    }
    if(task==='offline'){
      expect(request.tools?.some(tool=>tool.name==='direct_connector_read')).toBe(false)
      const {peers}=await use(request,'assistant_message',{scope:'peer',list:true})
      await expect(use(request,'assistant_message',{scope:'peer',id:peers.find((peer:any)=>peer.name==='Sender').id,
        message:'Please send your evidence',question:true})).rejects.toThrow('required source grants')
      return 'Read-free work'
    }
    if(task==='sender'){
      try{
        expect(assignedReads).toMatchObject([{connection:'web-search',tool:'web_search'}])
        const {peers}=await use(request,'assistant_message',{scope:'peer',list:true})
        await use(request,'assistant_message',{scope:'peer',id:peers.find((peer:any)=>peer.name==='Reviewer').id,message:'Public source found'})
        await expect(use(request,'assistant_message',{scope:'peer',id:peers.find((peer:any)=>peer.name==='Offline').id,message:'Restricted evidence'}))
          .rejects.toThrow('required source grants')
        return 'Sent source'
      }finally{ready.resolve()}
    }
    if(task==='coordinate'){
      await use(request,'direct_delegate',{tasks:[
        {title:'Reviewer',task:'reviewer',files:[]},
        {title:'Offline',task:'offline',files:[],connectorReads:[]},
        {title:'Sender',task:'sender',files:[]},
      ]})
      return 'Reviewed'
    }
    await use(request,'direct_delegate',{tasks:[{task:'coordinate',files:[],connectorReads:[grant]}]})
    return 'Finished'
  },cwd=>({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-plain']},
      allowedTools:['web_search'],readOnlyTools:['web_search'],assistantReadTools:['web_search'],timeoutMs:5000,
    }},
  }))
  const run=f.send('Coordinate research')
  await f.settle(run)
  const jobs=f.h.work.list('direct:'+run)
  const coordinator=jobs.find(job=>job.depth===0)!
  expect(jobs.filter(job=>job.agentId===coordinator.id && job.timelineTitle!=='Offline').map(job=>job.connectorReads))
    .toEqual([coordinator.connectorReads,coordinator.connectorReads])
  const team=f.h.store.get<any>('direct-team',run)
  expect(team.team.letters).toMatchObject([{text:'Public source found',state:'entered'}])
})

it('keeps compact web originals scoped to the same resumed assistant and verifies the original on demand', async () => {
  const data = { queries:[{query:'annual report'}], candidates:[
    {url:'https://archive.example/item',title:'Revision',snippet:'summary '.repeat(2300)+'original-only'},
  ] }
  const reads=[{connection:'web-search',tool:'web_search',arguments:'assistant'}]
  let resource='', restored=false, denied=false
  const f=fixture(async request=>{
    if (request.role !== 'subagent') {
      const [job]=await use(request,'direct_delegate',{tasks:[{task:'check',files:[],connectorReads:reads}]})
      expect(job).toMatchObject({state:'completed'})
      const [sibling]=await use(request,'direct_delegate',{tasks:[{task:'sibling',files:[],connectorReads:reads}]})
      expect(sibling).toMatchObject({state:'completed'})
      await use(request,'assistant_message',{id:job.assistantId??job.id,message:'recheck',history:'focused'})
      return 'done'
    }
    const input=JSON.parse(request.input)
    if(input.task==='check') {
      expect(request.tools?.some(t=>t.name==='code_mode')).toBe(true)
      const result=await use(request,'web_search',{text:JSON.stringify(data)})
      expect(result.candidates[0].snippet.length).toBeLessThan(130)
      resource=result.roppoOriginal.resource
    } else if(input.task==='sibling') {
      denied=!(await request.onTool!('resource_read',{resource},randomUUID())).success
    } else {
      expect(request.directHistory).toBe('focused')
      let original='', offset:number|null=0
      while(offset!==null) {
        const page=await use(request,'resource_read',{resource,offset,limit:12000})
        original+=page.text
        offset=page.nextOffset
      }
      expect(JSON.parse(JSON.parse(original).contentItems[0].text)).toEqual(data)
      restored=true
    }
    return 'verified'
  }, cwd=>({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-plain']},
      allowedTools:['web_search'],readOnlyTools:['web_search'],assistantReadTools:['web_search'],timeoutMs:5000,
    }},
  }))
  await f.settle(f.send('audit with assistants',true))
  expect(resource).toMatch(/^model-tool-receipt\//)
  expect({denied,restored}).toEqual({denied:true,restored:true})
})

it('routes simultaneous parent and child cards and retains the parent after the child finishes',async()=>{
  const {HarnessTurnStore,liveHarnessTurnStores}=await import('../src/backends/harness-turn-store.ts')
  const {h,c,send}=fixture()
  const runId=send('pending')
  const other=h.chat.create('owner',undefined,'direct')
  const make=(sessionId:string,taskId:string,id:string)=>{
    const store=new HarnessTurnStore(()=>{}, {sessionId,runId,taskId})
    store.claim('agent',taskId,'fp')
    store.journal('agent',runId).put('question/'+id,{id,taskId,expiresAt:Date.now()+60_000})
    return store
  }
  const a='a'.repeat(64),b='b'.repeat(64),hidden='c'.repeat(64)
  const parent=make(c.id,runId,a),child=make(c.id,'child',b),unrelated=make(other.id,'other',hidden)
  const answer=(id:string,answer:string)=>h.chat.answerHarnessCard(c.id,'owner',{kind:'question',id,runId,answer})
  try {
    expect(h.chat.harnessCards(c.id,'owner').map(card=>card.id)).toEqual([a,b])
    expect(()=>answer(hidden,'no')).toThrow('no longer available')
    expect(answer(b,'choice')).toEqual({ok:true})
    expect(answer(b,'choice')).toEqual({ok:true})
    expect(()=>answer(b,'different')).toThrow('conflict')
    expect(child.pendingCards()).toHaveLength(0)
    child.finish('agent',runId,'completed','')
    expect(h.chat.harnessCards(c.id,'owner').map(card=>card.id)).toEqual([a])
    expect(answer(a,'done')).toEqual({ok:true})
    expect(parent.pendingCards()).toHaveLength(0)
  } finally {
    for(const store of liveHarnessTurnStores(runId))store.finish('agent',runId,'completed','')
  }
  expect(liveHarnessTurnStores(runId)).toHaveLength(0)
  expect(unrelated.pendingCards()).toHaveLength(1)
})

it.each(['group','private'])('paginates %s history without overlaps across filtered rows',kind=>{
  const {h,c,send}=fixture()
  const run=h.store.get<import('../src/chat.ts').ChatRun>('chat-run',send('start'))!
  const roomId=randomUUID()
  h.store.put('chat-roppo-room',roomId,{id:roomId,owner:'owner',kind,members:[c.id],sequence:100})
  const messages=Array.from({length:100},(_,i)=>String(i+1))
  for(const id of messages)h.store.put('chat-roppo-message',id,{
    id,roomId,sequence:Number(id),text:id,runs:[],receivedBy:[c.id],
  })
  vi.spyOn(h.memory.cleanup,'blocked').mockImplementation((kind,id)=>kind==='chat-roppo-message'&&['51','89'].includes(id))
  type Page={messages:{id:string}[];before?:number}
  for(const read of [
    (before?:number)=>h.chat.roppos.view('owner',roomId,before),
    (before?:number)=>h.chat.roppos.call(h.chat.roppo('owner',c.id),run,{action:'history',roomId,before}) as Page,
  ]){
    const all:string[]=[]
    let before:number|undefined
    do{
      const page:Page=read(before)
      all.unshift(...page.messages.map(message=>message.id))
      if(page.before)expect(page.before).toBeLessThan(before??Infinity)
      before=page.before
    }while(before)
    expect(all).toEqual(messages.filter(id=>id!=='51'&&id!=='89'))
  }
})

it('keeps Roppo memory on the recipient across rooms, including upgrades, forgetting, restricted facts and opt-in group memory', async()=>{
  const f=fixture(async req=>{
    const {message,roppoDelivery:delivery}=JSON.parse(req.input)
    if(delivery&&delivery.mode==='reply'){
      const tool=req.tools?.find(t=>t.name==='roppo_manage')
      expect(JSON.stringify(tool?.inputSchema)).not.toContain('send_user')
      expect((await req.onTool!('roppo_manage',{action:'send_user',text:'wrong channel'},randomUUID())).success).toBe(false)
    }
    if(delivery&&message==='不必回复')return '[[SILENT]]'
    return 'ok'
  })
  const {chat,store}=f.h,rooms=chat.roppos
  const bot=chat.roppo('owner',f.c.id)
  const peer=chat.createNamedRoppo('owner',{name:'Lin',systemPrompt:'edit text'})
  const stranger=chat.create('another',undefined,'direct')
  await f.settle(f.send('请记住：我的项目代号是青柚。'))
  await f.settle(f.send('请记住：我的昵称是小星。只在私聊使用。'))
  await f.settle(f.send('请记住：我的密码是不可共享的。'))
  store.db.prepare("DELETE FROM records WHERE kind='chat-roppo-memory' AND id=?").run(bot.id)
  const create={clientMessageId:randomUUID(),name:'知识小组',members:[bot.id,peer.id]}
  const room=rooms.create('owner',create)
  expect(rooms.create('owner',create).id).toBe(room.id)
  expect(()=>rooms.create('owner',{...create,members:[stranger.id]})).toThrow('different content')
  expect(()=>rooms.create('owner',{...create,clientMessageId:randomUUID(),members:[stranger.id]})).toThrow('not found')
  expect(()=>rooms.post('owner',room.id,{clientMessageId:randomUUID(),text:'@不存在 你好'})).toThrow()
  const post=async(text:string,options:Partial<Parameters<typeof rooms.post>[2]>={})=>{
    const result=rooms.post('owner',room.id,{text,clientMessageId:randomUUID(),...options})
    const msg=store.get<any>('chat-roppo-message',result.messageId)
    for(const run of msg.runs)await f.settle(run.runId)
    return f.calls.map(r=>JSON.parse(r.input).roppoDelivery).filter(d=>d?.messageId===result.messageId)
  }
  const all=await post('@everyone 说说我的项目')
  expect(all).toHaveLength(2)
  expect(all.find(d=>d.recipientId===bot.id)).toMatchObject({mode:'everyone',memory:[{text:'我的项目代号是青柚'}]})
  expect(all.find(d=>d.recipientId===peer.id).memory).toEqual([])
  expect(JSON.stringify(rooms.view('owner',room.id))).not.toContain('青柚')
  expect(JSON.stringify(all)).not.toContain('小星')
  expect(JSON.stringify(all)).not.toContain('不可共享')
  const one=await post('@Lin 你好')
  expect(one).toHaveLength(1)
  expect(one[0].recipientId).toBe(peer.id)
  const quote=rooms.view('owner',room.id).messages.at(-1)!
  expect((await post('接着私聊的内容继续，别私信我',{replyTo:quote.id}))[0]).toMatchObject({mode:'reply',recipientId:peer.id,replyTo:{id:quote.id,text:'ok'}})
  expect(()=>rooms.post('owner',room.id,{clientMessageId:randomUUID(),text:'other',mentions:[bot.id],replyTo:quote.id})).toThrow()
  expect(await post('不必回复')).toHaveLength(2)
  expect(rooms.view('owner',room.id).messages.at(-1)?.text).toBe('不必回复')
  await f.settle(f.send('请记住：我的项目代号改为白桦。'))
  expect((await post('项目',{mentions:[bot.id]}))[0].memory.map((m:any)=>m.text)).toEqual(['我的项目代号改为白桦'])
  await f.settle(f.send('忘记项目代号'))
  expect((await post('项目',{mentions:[bot.id]}))[0].memory).toEqual([])
  await post('记住：我的工作日是周三',{mentions:[bot.id]})
  await f.settle(f.send('工作日'))
  expect(JSON.parse(f.calls.at(-1)!.input).groupMemory).toMatchObject([{text:'我的工作日是周三'}])
  const otherRoom=rooms.create('owner',{...create,name:'新群',clientMessageId:randomUUID()})
  expect(()=>rooms.post('owner',otherRoom.id,{clientMessageId:randomUUID(),text:'wrong room',replyTo:quote.id})).toThrow('not found')
  const {members}=rooms.updateMembers('owner',room.id,{previous:create.members,members:[peer.id]})
  expect(members.map(m=>m.id)).toEqual([peer.id])
  expect(rooms.memory.context(bot,true)).toEqual([])
  expect(()=>rooms.updateMembers('owner',room.id,{previous:create.members,members:[bot.id]})).toThrow()
  expect(()=>rooms.post('owner',room.id,{clientMessageId:randomUUID(),text:'removed',mentions:[bot.id]})).toThrow()
})

it('routes Roppo group attachments, question and form answers to the correct bot, with one delivery per request',async()=>{
  const f=fixture(async req=>{
    const {message,roppoDelivery:d}=JSON.parse(req.input)
    if(!d)return 'ok'
    const call=async (input:unknown,key=randomUUID())=>{
      const result=await req.onTool!('roppo_manage',input,key)
      expect(result.success,JSON.stringify(result.contentItems)).toBe(true)
    }
    if(message==='读文件并发问题卡'){
      const file=d.attachments[0]
      const content=await req.onTool!('direct_attachment',{id:file.id,offset:0},randomUUID())
      expect(content.success).toBe(true)
      expect(JSON.stringify(content)).toContain('orange 91')
      const key=randomUUID(),question={action:'ask_user',text:'Choose',options:['A','B']}
      await call(question,key)
      await call(question,key)
      await call({action:'ask_form',text:'Details',fields:[{label:'City'},{label:'Color',options:['red','blue']}]})
      await call({action:'send_file',filename:'result.csv',content:'name,value\norange,91'})
      return '[[SILENT]]'
    }
    return 'received '+message
  })
  const {chat,store}=f.h,rooms=chat.roppos
  const peer=chat.create('owner',undefined,'direct')
  const group=()=>rooms.create('owner',{name:'group',clientMessageId:randomUUID(),members:[f.c.id,peer.id]})
  const a=group(),b=group()
  const upload=await rooms.uploads.upload(a.id,'owner',randomUUID(),{name:'notes.txt',mimeType:'text/plain'},(async function*(){yield Buffer.from('orange 91')})())
  const input={text:'读文件并发问题卡',clientMessageId:randomUUID(),attachments:[upload.id],mentions:[f.c.id]}
  expect(()=>rooms.post('owner',b.id,input)).toThrow('File not found')
  expect(()=>rooms.uploads.download(a.id,'other',upload.id)).toThrow('not found')
  const post=rooms.post('owner',a.id,input)
  expect(rooms.post('owner',a.id,input)).toEqual(post)
  expect(()=>rooms.post('owner',a.id,{...input,clientMessageId:randomUUID()})).toThrow('already sent')
  const firstRun=store.get<any>('chat-roppo-message',post.messageId).runs[0].runId
  await f.settle(firstRun)
  const view=()=>rooms.view('owner',a.id).messages
  const messages=view()
  expect(messages).toHaveLength(4)
  const question=messages.find(m=>m.card?.kind==='question')!,form=messages.find(m=>m.card?.kind==='form')!
  const file=messages.find(m=>m.sender&&m.attachments)!
  expect(rooms.file('owner',a.id,file.id).data.toString()).toBe('name,value\norange,91')
  expect(()=>rooms.file('owner',b.id,file.id)).toThrow('not found')
  for(const [id,answers] of [[question.id,['A']],[form.id,['南京','red']]] as const){
    const request={clientMessageId:randomUUID(),text:'',replyTo:id,answers:[...answers]}
    expect(()=>rooms.post('owner',a.id,{...request,answers:['bad']})).toThrow()
    const result=rooms.post('owner',a.id,request)
    expect(result.recipients).toEqual([f.c.id])
    expect(rooms.post('owner',a.id,request)).toEqual(result)
    expect(()=>rooms.post('owner',a.id,{...request,clientMessageId:randomUUID()})).toThrow('已回答')
    await f.settle(store.get<any>('chat-roppo-message',result.messageId).runs[0].runId)
    expect(view().find(m=>m.id===id)?.card?.answeredBy).toBe(result.messageId)
  }
  const other=rooms.post('owner',a.id,{clientMessageId:randomUUID(),text:'next',mentions:[peer.id]})
  await f.settle(store.get<any>('chat-roppo-message',other.messageId).runs[0].runId)
  const payload=JSON.parse(f.calls.at(-1)!.input)
  expect(payload.roppoDelivery.history.some((m:any)=>m.from.name==='User'&&m.text.includes('南京'))).toBe(false)
})

it('accepts only a Roppo owner’s fact from its current message, and never restores hidden sources or peer selections',async()=>{
  const f=fixture(async req=>{
    const {message,roppoDelivery}=JSON.parse(req.input)
    const remember=async(text:string)=>(await req.onTool!('roppo_manage',{action:'remember',text},randomUUID())).success
    if(roppoDelivery?.from.id){
      expect(roppoDelivery.memory).toBeUndefined()
      expect(await remember(message)).toBe(false)
    }else if(message.includes('翻译')){
      expect(await remember('invented')).toBe(false)
      expect(await remember('译名用山茶')).toBe(true)
    }else if(message.includes('保密'))expect(await remember('月光')).toBe(false)
    return 'ok'
  })
  const bot=f.h.chat.roppo('owner',f.c.id),rooms=f.h.chat.roppos
  const saved=f.send('下次翻译，译名用山茶，发给我核对。')
  await f.settle(saved)
  await f.settle(f.send('月光要保密。'))
  expect(rooms.memory.context(bot,true)).toMatchObject([{text:'译名用山茶'}])
  const other=f.h.chat.createNamedRoppo('owner',{name:'Other',systemPrompt:'review'})
  const peer=f.h.chat.roppo('owner',other.id)
  const request={action:'send_private',recipientId:bot.id,text:'记录转发内容'}
  const sent=rooms.call(peer,{id:randomUUID()} as import('../src/chat.ts').ChatRun,request) as {messageId:string}
  await f.settle(f.h.store.get<any>('chat-roppo-message',sent.messageId).runs[0].runId)
  expect(rooms.memory.context(bot,true)).toHaveLength(1)
  vi.spyOn(f.h.memory.cleanup,'blocked').mockImplementation((kind,id)=>kind==='chat-message'&&id==='user:'+saved)
  expect(rooms.memory.context(bot,true)).toEqual([])
})

it('keeps Roppo private replies private and forwards only requested current files to a group peer',async()=>{
  let peer='',outside=''
  const f=fixture(async req=>{
    const {message,roppoDelivery:d}=JSON.parse(req.input)
    const send=async(recipientId:string,id:string)=>(await req.onTool!('roppo_manage',
      {action:'send_private',recipientId,text:'inspect',attachments:[id]},randomUUID())).success
    if(!d){
      expect(JSON.parse(req.input).previousPrivateNote).toEqual({role:'assistant',text:'only for the user'})
      return 'ok'
    }
    if(d.kind==='private'){
      expect(d.memory).toBeUndefined()
      expect(d.recipientId).toBe(peer)
      const read=await req.onTool!('direct_attachment',{id:d.attachments[0].id,offset:0},randomUUID())
      expect(read.success).toBe(true)
      expect(JSON.stringify(read)).toContain('sample 42')
      return 'verified'
    }
    if(d.attachments){
      expect(await send(outside,d.attachments[0].id)).toBe(false)
      expect(await send(peer,randomUUID())).toBe(false)
      expect(await send(peer,d.attachments[0].id)).toBe(message==='请私信转发文件给同事，要求它读取附件并在私信中回复序号。')
      return 'ok'
    }
    if(message==='请给我发一条私信，不要在群里复述私信。'||message==='走指定渠道'){
      expect((await req.onTool!('roppo_manage',{action:'send_group',roomId:d.roomId,text:'wrong channel'},randomUUID())).success).toBe(false)
      expect((await req.onTool!('roppo_manage',{action:'send_user',text:'private follow-up'},randomUUID())).success).toBe(true)
      return 'already delivered'
    }
    return 'only for the user'
  })
  const {chat,store}=f.h,rooms=chat.roppos
  peer=chat.createNamedRoppo('owner',{name:'Peer',systemPrompt:'read'}).id
  outside=chat.createNamedRoppo('owner',{name:'Outside',systemPrompt:'read'}).id
  const room=rooms.create('owner',{clientMessageId:randomUUID(),members:[f.c.id,peer],name:'Group'})
  async function post(text:string,attachments?:string[]){
    const r=rooms.post('owner',room.id,{clientMessageId:randomUUID(),text,attachments,mentions:[f.c.id]})
    await f.settle(store.get<any>('chat-roppo-message',r.messageId).runs[0].runId)
    return r
  }
  await post('私信我结果')
  expect(rooms.view('owner',room.id).messages).toHaveLength(1)
  expect(chat.view(f.c.id,'owner').messages.filter(m=>m.text==='only for the user')).toHaveLength(1)
  await f.settle(f.send('你刚刚私信了我什么？'))
  await post('请给我发一条私信，不要在群里复述私信。')
  const option={clientMessageId:randomUUID(),text:'走指定渠道',privateReply:true as const}
  expect(()=>rooms.post('owner',room.id,option)).toThrow('请指定')
  const manually=rooms.post('owner',room.id,{...option,mentions:[f.c.id]})
  await f.settle(store.get<any>('chat-roppo-message',manually.messageId).runs[0].runId)
  expect(chat.view(f.c.id,'owner').messages.filter(m=>m.text==='private follow-up')).toHaveLength(2)
  expect(rooms.view('owner',room.id).messages).toHaveLength(3)
  for(const text of ['不要转发文件','请私信转发文件给同事，要求它读取附件并在私信中回复序号。']){
    const file=await rooms.uploads.upload(room.id,'owner',randomUUID(),{name:'note.txt',mimeType:'text/plain'},(async function*(){yield Buffer.from('sample 42')})())
    const r=await post(text,[file.id])
    expect(rooms.uploads.roomRead(room.id,'owner',r.messageId,file.id,0)).toMatchObject({text:'sample 42'})
    if(text==='不要转发文件')expect(rooms.directory('owner').rooms).toHaveLength(1)
  }
  const dm=rooms.directory('owner').rooms.find(r=>r.kind==='private')!
  await f.wait(()=>rooms.view('owner',dm.id).messages.length===2)
  expect(rooms.view('owner',dm.id).messages.at(-1)!.text).toBe('verified')
})

it('Roppo retires reused provider history after a correction, forget and a soft restart',async()=>{
  const f=fixture(async()=> 'ok')
  const ask=async(text:string)=>{
    await f.settle(f.send(text))
    return {payload:JSON.parse(f.calls.at(-1)!.input),thread:f.calls.at(-1)!.threadId}
  }
  await ask('记住远足代号是河豚')
  expect((await ask('远足代号')).thread).toBeTruthy()
  const update=await ask('远足代号改成云雀')
  expect(update.thread).toBeUndefined()
  expect(JSON.stringify(update.payload)).not.toContain('河豚')
  expect((await ask('远足代号')).payload.groupMemory[0].text).toContain('云雀')
  const reset=await ask('重置会话')
  expect(reset.thread).toBeUndefined()
  expect(reset.payload.previousConversation).toBeUndefined()
  expect((await ask('远足代号')).payload.groupMemory[0].text).toContain('云雀')
  const gone=await ask('忘记远足代号')
  expect(gone.thread).toBeUndefined()
  expect(gone.payload).toMatchObject({memoryChange:{status:'forgotten'}})
  expect(JSON.stringify(gone.payload)).not.toContain('云雀')
  expect((await ask('远足代号')).payload.groupMemory).toEqual([])
})

it('Roppo checks room provenance, broadcast participation, private output and removal then re-invite',async()=>{
  const f=fixture(async req=>{
    const payload=JSON.parse(req.input)
    if(payload.roppoDelivery){
      expect((await req.onTool!('roppo_manage',{action:'recall'},randomUUID())).success).toBe(false)
    }
    return 'ok'
  })
  const rooms=f.h.chat.roppos
  const a=f.h.chat.roppo('owner',f.c.id),b=f.h.chat.create('owner',undefined,'direct')
  const group=()=>rooms.create('owner',{name:'现场',clientMessageId:randomUUID(),members:[a.id,b.id]}).id
  await f.settle(f.send('请记住，春季远足词是柳絮。仅限私聊。'))
  const first=group(),second=group()
  async function ask(room:string,text:string,mentions?:string[],privateReply?:true){
    const result=rooms.post('owner',room,{clientMessageId:randomUUID(),text,mentions,privateReply})
    const msg=f.h.store.get<any>('chat-roppo-message',result.messageId)
    for(const run of msg.runs)await f.settle(run.runId)
    return f.calls.map(req=>JSON.parse(req.input).roppoDelivery).filter(d=>d?.messageId===msg.id)
  }
  expect((await ask(first,'春季远足词是什么',[a.id],true))[0].memory).toEqual([])
  expect(f.calls.at(-1)?.instructions).toContain('Never guess a personal detail')
  await ask(first,'记住：工号是蓝山')
  expect(rooms.memory.review(a,'工号').total).toBe(0)
  expect(rooms.memory.review(f.h.chat.roppo('owner',b.id),'工号').total).toBe(0)
  await ask(first,'记住：秋游代号是谷雨',[a.id])
  expect((await ask(first,'秋游代号',[a.id]))[0].memory[0]).toMatchObject({text:'秋游代号是谷雨',scope:'room',source:first})
  expect(f.calls.at(-1)?.instructions).not.toContain('No saved fact was retrieved')
  expect((await ask(second,'秋游代号',[a.id]))[0].memory).toEqual([])
  expect(f.calls.at(-1)?.instructions).toContain('No saved fact was retrieved')
  expect(rooms.memory.review(a,'秋游').total).toBe(1)
  rooms.updateMembers('owner',first,{previous:[a.id,b.id],members:[b.id]})
  rooms.updateMembers('owner',first,{previous:[b.id],members:[a.id,b.id]})
  expect(rooms.memory.review(a,'秋游').total).toBe(0)
})

it('Roppo only journals confirmed user outcomes or actual delivered files and gates their original sources',async()=>{
  const f=fixture(async req=>{
    if(JSON.parse(req.input).message==='交付雨量统计'){
      writeFileSync(join(req.cwd,'rain.txt'),'13')
      expect((await req.onTool!('direct_deliver',{path:'rain.txt'},randomUUID())).success).toBe(true)
    }
    return 'I did everything'
  },{},true)
  const rooms=f.h.chat.roppos
  await f.settle(f.send('虚构的实验任务'))
  await f.settle(f.send('最终决定星期五交付稿件'))
  await f.settle(f.send('交付雨量统计'))
  const bot=f.h.chat.roppo('owner',f.c.id)
  const all=rooms.memory.review(bot).items
  expect(all.filter(x=>x.kind==='work')).toHaveLength(2)
  expect(JSON.stringify(all)).toContain('rain.txt')
  expect(JSON.stringify(all)).not.toMatch(/虚构|everything/)
  expect(rooms.memory.context(bot,true,undefined,'交付')).toEqual([])
  vi.spyOn(f.h.memory.cleanup,'blocked').mockImplementation((kind,id)=>kind==='chat-message'&&id.startsWith('direct-file:'))
  expect(rooms.memory.review(bot).items).toHaveLength(1)
})

it('Roppo background learning requires explicit consent and exact source, skips guesses and private data',async()=>{
  let calls=0
  const f=fixture(async req=>{
    if(req.ephemeral&&req.instructions.includes('Classify the supplied message')){
      calls++
      return JSON.stringify({kind:'preference',quote:calls===1?'咖啡一直只喝黑美式':'伪造的习惯'})
    }
    return 'ok'
  })
  const bot=f.h.chat.roppo('owner',f.c.id),memory=f.h.chat.roppos.memory
  await f.settle(f.send('我们的工厂一直开夜班'))
  expect(calls).toBe(0)
  await f.settle(f.send('开启自动学习'))
  await f.settle(f.send('顺便说一句，我的咖啡一直只喝黑美式。'))
  await f.wait(()=>memory.review(bot,'咖啡').total===1)
  expect(memory.review(bot,'咖啡').items[0]).toMatchObject({scope:'private',text:'咖啡一直只喝黑美式'})
  await f.settle(f.send('我这里每周二开放办公区'))
  await f.wait(()=>calls===2)
  expect(memory.review(bot,'伪造').total).toBe(0)
  await f.settle(f.send('我们的密码一直是假的'))
  await f.settle(f.send('关闭自动学习'))
  await f.settle(f.send('我这里每周三不工作'))
  expect(calls).toBe(2)
  expect(memory.context(bot,true)).toEqual([])
})

const stagedTeam = JSON.stringify({
  id:'publishing',name:'Publication',
  root:{
    id:'editor',description:'Manage publication',instructions:'Review the work.',
    todo:[{id:'write',title:'Write'},{id:'approve',title:'Review',after:['write']}],
    stages:[{role:'writer',todo:'write',append:true},{role:'reviewer',todo:'approve',after:['writer'],requireApproval:true}],
    children:['writer','reviewer'].map(id=>({id,description:id,instructions:'Work',todo:[{id:'work',title:'Review'}]})),
  },
})
function sendStaged(f:ReturnType<typeof fixture>,teamTemplate=stagedTeam) {
  return f.h.chat.send(f.c.id,'owner',{text:'Prepare the article.',teamTemplate,allowSubagents:true,clientMessageId:randomUUID()}).runId
}
const reviewStage=(r:ModelRequest,id:string)=>use(r,'team_review',{id,decision:'accept',summary:'Verified key results and constraints.'})
const stageRead=(r:ModelRequest,id:string,offset=0)=>use(r,'resource_read',{resource:'job/'+id+'/report',offset})

it('enforces review before a phase change, scopes full reports to the successor and keeps the two budgets separate',async()=>{
  const body='📕'.repeat(2030)+' end'
  let original='',successor=''
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(input.task==='draft'){
      expect(r.harnessQuestions).toBe(true)
      return body
    }
    if(input.task==='inspect'){
      const {reports}=await use(r,'resource_read',{resource:'work/reports'})
      expect(reports).toMatchObject([{resource:'job/'+original+'/report',summary:'Verified key results and constraints.'}])
      expect(input.priorReports).toEqual(reports)
      const first=await stageRead(r,original)
      expect(first.text+(await stageRead(r,original,first.nextOffset)).text).toBe(body)
      return 'APPROVE'
    }
    const inspect=()=>use(r,'direct_delegate',{tasks:[{template:'reviewer',task:'inspect',files:[]}]})
    expect(r.tools?.map(t=>t.name)).toContain('team_review')
    const [draft]=await use(r,'direct_delegate',{tasks:[{task:'draft',files:[],parentTodoId:'write'}]})
    original=draft.id
    await expect(inspect()).rejects.toThrow(/team_review/)
    const first=await stageRead(r,original)
    await expect(reviewStage(r,original)).rejects.toThrow(/offset/)
    await stageRead(r,original,first.nextOffset)
    await reviewStage(r,original)
    const [review]=await inspect()
    expect(review.state,review.error).toBe('completed')
    successor=review.id
    await stageRead(r,review.id)
    await reviewStage(r,review.id)
    expect((await use(r,'team_status',{})).stages.map((s:any)=>s.state)).toEqual(['accept','accept'])
    return 'Released'
  })
  const run=sendStaged(f)
  await f.settle(run)
  const jobs=f.h.direct.assistantsByRun(new Set([run])).get(run)!
  expect(jobs.map(j=>j.template)).toEqual(['writer','reviewer'])
  expect(f.h.store.get<any>('work',original).objectiveId).not.toBe(f.h.store.get<any>('work',successor).objectiveId)
  expect(f.h.chat.view(f.c.id,'owner').messages.map(m=>m.text)).toContain('Released\n\n---\n\n'+body)
})

it('withholds a premature streamed and background answer and bounds finalization retries',async()=>{
  let calls=0
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'unreviewed report'
    if(!calls++)await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:[]}],background:true})
    r.onOutput?.({type:'commit',phase:'answer',id:randomUUID(),text:'premature release'})
    return 'draft final'
  })
  const run=sendStaged(f)
  await f.settle(run)
  const messages=f.h.chat.view(f.c.id,'owner').messages.map(m=>m.text).join('\n')
  expect(messages).not.toMatch(/premature release|draft final|unreviewed report/)
  expect(messages).toContain('writer, reviewer')
  expect(calls).toBeLessThanOrEqual(4)
})

it('keeps a failed validation local to the same assistant and publishes only its corrected deliverable',async()=>{
  const t=JSON.parse(stagedTeam)
  t.root.stages.pop()
  t.root.children[0].validator='permutation-examples'
  let corrections=0
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      if(!corrections++)return 'malformed plan'
      expect(JSON.parse(r.input).issue).toMatch(/fenced/)
      return 'corrected\n```json\n[]\n```'
    }
    const [draft]=await use(r,'direct_delegate',{tasks:[{task:'draft',files:[],template:'writer'}]})
    expect(draft.state,draft.error).toBe('completed')
    await stageRead(r,draft.id)
    await reviewStage(r,draft.id)
    return 'ok'
  })
  await f.settle(sendStaged(f,JSON.stringify(t)))
  expect(corrections).toBe(2)
  const text=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(text).toContain('corrected')
  expect(text).not.toMatch(/malformed|```/)
})

it('keeps downstream file grants narrow even for explicitly accepted stage reports',async()=>{
  const f=projectFixture(async r=>{
    if (r.role==='subagent') {
      if(JSON.parse(r.input).task==='draft')return 'From a scoped file'
      throw Error('The narrower job should never start a model call')
    }
    if (JSON.parse(r.input).message!=='Prepare the article.') return 'No handoff'
    const [writer]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:['notes.txt']}]})
    expect(writer.state,writer.error).toBe('completed')
    await stageRead(r,writer.id)
    await reviewStage(r,writer.id)
    const [reviewer]=await use(r,'direct_delegate',{tasks:[{template:'reviewer',task:'inspect',files:[]}]})
    expect(reviewer.state).toBe('failed')
    expect(reviewer.error).toMatch(/required stage report is unavailable/)
    return 'No handoff'
  })
  writeFileSync(join(f.source,'notes.txt'),'source material')
  await f.settle(sendStaged(f))
  expect(f.calls.filter(r=>r.role==='subagent')).toHaveLength(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toMatch(/reviewer/)
})

it('lists all missing handoffs and the validation problem together without unrelated stages',async()=>{
  const t=JSON.parse(stagedTeam)
  for(const id of ['aside','proof']){
    t.root.children.push({...t.root.children[0],id})
    t.root.todo.push({id,title:id})
    t.root.stages.unshift({role:id,todo:id})
  }
  Object.assign(t.root.stages.at(-1),{readInputs:true,after:['writer','proof']})
  t.root.children[1].validator='permutation-examples'
  const required:string[]=[]
  let retries=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      if(input.issue){
        retries++
        expect(input.issue).toMatch(/permutation-examples/)
        for(const id of required){
          expect(input.issue).toContain('job/'+id+'/report from offset 0')
          await stageRead(r,id)
        }
        return 'APPROVE\n\nNo permutation needed.\n```json\n[]\n```'
      }
      if(input.task!=='reviewer')return input.task+' report'
      const resources=required.map(id=>'job/'+id+'/report')
      expect(input.requiredReads).toEqual(resources.map(resource=>({resource,offset:0})))
      expect(input.priorReports.map((s:{resource:string})=>s.resource).sort()).toEqual(resources.sort())
      return 'APPROVE'
    }
    for(const template of ['aside','writer','proof','reviewer']){
      const [job]=await use(r,'direct_delegate',{tasks:[{template,task:template,files:[]}]})
      expect(job.state,job.error).toBe('completed')
      if(template==='writer'||template==='proof')required.push(job.id)
      await stageRead(r,job.id)
      await reviewStage(r,job.id)
    }
    return 'Ready'
  })
  await f.settle(sendStaged(f,JSON.stringify(t)))
  expect(retries).toBe(1)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toContain('Ready')
})

it('requires actual predecessor reads on opt-in stages and reopens downstream review for a new revision',async()=>{
  const template=JSON.parse(stagedTeam)
  template.root.stages[1].readInputs=true
  let missed=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      if(input.task==='initial')return 'Revision one'
      if(input.followup==='correct')return 'Revision two'
      if(input.task==='inspect') {
        if(!missed++)return 'APPROVE'
        await use(r,'resource_read',{resource:input.priorReports[0].resource})
        return 'APPROVE'
      }
      expect(input.issue).toMatch(/Read the accepted input/)
      await use(r,'resource_read',{resource:input.issue.match(/job\/[^ ]+\/report/)[0]})
      return 'APPROVE'
    }
    const assign=async(template:string,task:string)=>(await use(r,'direct_delegate',{tasks:[{template,task,files:[]}]}))[0]
    const accept=async(job:{id:string;state:string;error?:string})=>{
      expect(job.state,job.error).toBe('completed')
      await stageRead(r,job.id)
      await reviewStage(r,job.id)
    }
    const writer=await assign('writer','initial')
    await accept(writer)
    const firstReview=await assign('reviewer','inspect')
    await accept(firstReview)
    const [newJob]=await use(r,'assistant_message',{id:writer.id,message:'correct'})
    await accept(newJob)
    await expect(reviewStage(r,firstReview.id)).rejects.toThrow(/latest/)
    await accept(await assign('reviewer','inspect'))
    return 'Published'
  })
  const run=sendStaged(f,JSON.stringify(template))
  await f.settle(run)
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toBe('Published\n\n---\n\nRevision two')
  const jobs=f.h.direct.assistantsByRun(new Set([run])).get(run)!
  expect(jobs.map(j=>j.stageReview)).toEqual(['superseded','superseded','accept','accept'])
  expect(f.calls.some(r=>r.input.includes('Read the accepted input'))).toBe(true)
})

const museConnection={backends:{meta:{kind:'openai-responses',baseUrl:'https://api.meta.ai/v1',model:'muse-ember-1.1'}}}
it.each(['low','high','max',null,undefined] as const)('preserves the selected effort %s on the first research turn and its follow-up',async effort=>{
  const f=fixture(async r=>{
    expect(f.h.chat.contextUsage(f.c.id,'owner').capacity).toBeNull()
    r.onConfiguration?.({requested:{},sent:{model:'muse-ember-1.1'}})
    r.onUsage?.({id:'step',inputTokens:123})
    return 'ready'
  },museConnection)
  const chat=f.h.chat
  chat.chooseDirectModel(f.c.id,'owner',{backendId:'meta',model:'muse-ember-1.1',effort})
  expect(chat.contextUsage(f.c.id,'owner')).toMatchObject({inputTokens:null,capacity:null})
  const expected=effort===undefined?'medium':effort
  await f.settle(sendStaged(f,readFileSync('examples/teams/research-experiment.yaml','utf8')))
  expect(chat.view(f.c.id,'owner').conversation.effort).toBe(expected)
  expect(chat.contextUsage(f.c.id,'owner')).toMatchObject({inputTokens:123,capacity:null})
  await f.settle(f.send('follow up'))
  expect(f.calls.map(r=>r.options?.effort)).toEqual([expected,expected])
})

it('does not show an earlier model window after switching models on the same connection',async()=>{
  const f=fixture(async r=>{
    r.onUsage?.({id:'step',inputTokens:123,contextWindowTokens:4096})
    return 'ready'
  },museConnection)
  const chat=f.h.chat
  chat.chooseDirectModel(f.c.id,'owner',{backendId:'meta',model:'other'})
  await f.settle(f.send('use the other model'))
  const first=chat.contextUsage(f.c.id,'owner')
  expect(first).toMatchObject({inputTokens:123,capacity:4096})
  chat.chooseDirectModel(f.c.id,'owner',{backendId:'meta',model:'muse-ember-1.1'})
  expect(chat.contextUsage(f.c.id,'owner')).toMatchObject({inputTokens:null,capacity:null})
  expect(chat.contextUsage(f.c.id,'owner',first.activity!)).toMatchObject({inputTokens:123,capacity:4096})
})

it('keeps an explicit reasoning level on the three-role research team lead',()=>{
  const f=fixture(async()=> 'ready',museConnection)
  f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'meta',effort:'max'})
  const run=sendStaged(f,experimentTeam())
  expect(f.h.store.get('chat-run',run)).toMatchObject({router:{options:{effort:'max'}}})
  expect(f.h.chat.view(f.c.id,'owner').conversation.effort).toBe('max')
})

it('reports context compaction live on its root call and clears the indicator for the next call',async()=>{
  const f=fixture(async r=>{
    if(f.calls.length===1){
      r.onContextCompaction?.('running')
      expect(f.h.chat.view(f.c.id,'owner').contextActivity?.compaction).toBe('running')
      r.onContextCompaction?.('completed')
    }
    return 'ready'
  })
  await f.settle(f.send('first'))
  expect(f.h.chat.view(f.c.id,'owner').contextActivity?.compaction).toBe('completed')
  await f.settle(f.send('next'))
  expect(f.h.chat.view(f.c.id,'owner').contextActivity?.compaction).toBeUndefined()
})

it('wakes a logged experiment on completion without waiting in a model loop',async()=>{
  let calls=0
  const f=fixture(async r=>{
    calls++
    const {commands}=JSON.parse(r.input)
    if(commands){
      expect(commands).toMatchObject([{state:'completed',exitCode:0,logPath:'long.log'}])
      return 'Recorded result'
    }
    const job=await use(r,'workspace_shell',{background:true,logPath:'long.log',argv:[process.execPath,'-e',
      'const ready=setInterval(()=>{if(require("node:fs").existsSync("release")){clearInterval(ready);console.log("measured")}},25)']})
    expect(job.state).toBe('running')
    return 'Waiting on the experiment'
  })
  f.h.chat.setApprovalMode('owner','full')
  const run=sendStaged(f,readFileSync('examples/teams/research-experiment.yaml','utf8'))
  try {
    await f.wait(()=>f.state(run)?.state==='background')
    expect(calls).toBe(1)
  } finally { writeFileSync(join(f.cwd,'release'),'go') }
  await f.settle(run)
  expect(calls).toBe(2)
  expect(readFileSync(join(f.cwd,'long.log'),'utf8').trim()).toBe('measured')
})

it('returns the logged program failure directly and through job_control without hiding stderr',async()=>{
  const f=fixture(async r=>{
    const argv=[process.execPath,'-e','console.log("start");console.error("bad");process.exitCode=23']
    const args={argv,logPath:'test.log'}, callId=randomUUID()
    const failed=await r.onTool!('workspace_shell',args,callId)
    expect(failed.success).toBe(false)
    const receipt=JSON.parse(failed.contentItems[0]!.text!)
    expect(receipt).toMatchObject({state:'failed',exitCode:23,logPath:'test.log'})
    expect(await r.onTool!('workspace_shell',args,callId)).toEqual(failed)
    expect(await use(r,'job_control',{action:'read',id:receipt.id})).toMatchObject({
      state:'failed',exitCode:23,logPath:'test.log',
    })
    const job=await use(r,'workspace_shell',{argv:[process.execPath,'-e','console.log("ok")'],logPath:'test.log',yieldMs:0})
    let result=job
    while(['starting','running'].includes(result.state))
      result=await use(r,'job_control',{action:'wait',id:job.id})
    expect(result).toMatchObject({state:'completed',exitCode:0,logPath:'test.attempt-2.log'})
    expect(await r.onTool!('workspace_shell',args,callId)).toEqual(failed)
    return 'The first program failed.'
  })
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(sendStaged(f,readFileSync('examples/teams/research-experiment.yaml','utf8')),20000)
  expect(readFileSync(join(f.cwd,'test.log'),'utf8')).toBe('start\nbad\n')
  expect(readFileSync(join(f.cwd,'test.attempt-2.log'),'utf8')).toBe('ok\n')
  expect(existsSync(join(f.cwd,'test.attempt-3.log'))).toBe(false)
})

it('keeps the approved log path visible and refuses to start after the task plan changes during approval',async()=>{
  const template=JSON.parse(stagedTeam)
  template.commandLogs='task-plan'
  template.root.stages.pop()
  template.root.children[0].validator='task-plan'
  const reviews=vi.spyOn(StageLedger.prototype,'review')
  cleanup.push(()=>{ reviews.mockRestore() })
  const f=fixture(async r=>{
    if(r.role==='subagent'){
      const version=JSON.parse(r.input).followup?'v2':'v1'
      const plan={plan_id:'P',version,claims:['C'],unit:'runs',budget:1,reserve:0,
        tasks:[{id:'T',name:'Run',claims:['C'],inputs:[],after:[],output:'result',logPath:'{version}.log',accept:'ok',cost:1}]}
      return 'Plan\n```json\n'+JSON.stringify(plan)+'\n```'
    }
    const command=()=>use(r,'workspace_shell',{argv:[process.execPath,'-e','console.log("done")'],taskId:'T'})
    await expect(command()).rejects.toThrow(/accept/)
    const [first]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'plan',files:[]}]})
    await stageRead(r,first.id)
    await reviewStage(r,first.id)
    await expect(command()).rejects.toThrow(/changed before execution/)
    const [second]=await use(r,'assistant_message',{id:first.id,message:'revise'})
    expect((await stageRead(r,second.id)).text).toContain('v2.log')
    await reviewStage(r,second.id)
    expect(await command()).toMatchObject({state:'completed',exitCode:0,taskId:'T',logPath:'v2.log'})
    return 'Used the current plan.'
  })
  f.h.chat.setApprovalMode('owner','ask')
  const run=sendStaged(f,JSON.stringify(template))
  const pending=()=>f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending')
  await f.wait(()=>!!pending())
  const first=pending()!
  expect(first.facts).toMatchObject({taskId:'T',logPath:'v1.log'})
  // Tool calls from one model are serialized. Invalidate the accepted attachment
  // directly to exercise the approval race without queuing behind the pending call.
  const ledger=reviews.mock.contexts[0]
  if (!(ledger instanceof StageLedger)) throw Error('No plan was reviewed')
  expect(ledger.reopenAttachments()).toHaveLength(1)
  f.h.chat.answerApproval(f.c.id,'owner',first.id,'accept')
  await f.wait(()=>!!pending() && pending()!.id!==first.id)
  expect(pending()!.facts).toMatchObject({taskId:'T',logPath:'v2.log'})
  f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.settle(run)
  expect(f.h.permissions.forChat(f.c.id).find(a=>a.id===first.id)?.phase).toBe('cancelled')
  expect(existsSync(join(f.cwd,'v1.log'))).toBe(false)
  expect(readFileSync(join(f.cwd,'v2.log'),'utf8')).toBe('done\n')
})

const experimentTeam=()=>readFileSync('examples/teams/research-experiment-team.yaml','utf8')
const directionQuestion={question:'Which measure?',fields:[{id:'measure',type:'single',label:'Indicator',options:[
  {id:'accuracy',label:'Accuracy',detail:'Compare errors.'},{id:'drift',label:'Drift',detail:'Compare change over time.'},
]}]}
const executionQuestion={question:'Choose a run',description:'Awaiting optional data.',execution:{
  scopeLabel:'Steps',deviceLabel:'Machine',choices:[
    {id:'quick',label:'Check readings',through:'T1'},{id:'all',label:'Measure both',through:'T2'},
  ],
}}
function answerStage(f:ReturnType<typeof fixture>,card:{id:string;runId:string},reply:unknown,owner='owner') {
  return f.h.chat.answerHarnessCard(f.c.id,owner,{runId:card.runId,id:card.id,kind:'question',answer:JSON.stringify(reply)})
}
async function nextStage(f:ReturnType<typeof fixture>,previous?:string) {
  const current=()=>f.h.chat.harnessCards(f.c.id,'owner').find(c=>c.id!==previous)
  await f.wait(()=>!!current() || !!f.h.store.db.prepare("SELECT id FROM jobs WHERE state='failed' AND id LIKE 'direct:%'").get())
  if(!current())throw Error(JSON.stringify(f.h.store.db.prepare('SELECT state,error FROM jobs').all()))
  return current()!
}

it('lets the lead and preset members enlist extra assistants and end with an agent-written answer',async()=>{
  let leadTurns=0
  const answer='Two checks disagree. Which data source should we use?'
  const f=fixture(async r=>{
    expect(r.harnessQuestions).toBe(true)
    const input=JSON.parse(r.input)
    if (input.task==='independent' || input.task==='extra') return 'Separate evidence'
    if (input.task==='ideation') {
      const [child]=await use(r,'direct_delegate',{tasks:[{task:'extra',files:[]}]})
      expect(child.state,child.error).toBe('completed')
      return 'Idea draft'
    }
    leadTurns++
    const [helper]=await use(r,'direct_delegate',{tasks:[{task:'independent',files:[]}]})
    expect(helper.state,helper.error).toBe('completed')
    expect((await use(r,'team_status',{})).stages.map((s:any)=>s.state)).toEqual(['ready','waiting'])
    const [idea]=await use(r,'direct_delegate',{tasks:[{template:'research-ideation',task:'ideation',files:[]}]})
    expect(idea.state,idea.error).toBe('completed')
    await stageRead(r,idea.id)
    expect(await reviewStage(r,idea.id)).not.toHaveProperty('userSelection')
    return answer
  })
  const run=sendStaged(f,experimentTeam())
  await f.settle(run)
  expect(leadTurns).toBe(1)
  expect(f.h.chat.harnessCards(f.c.id,'owner')).toEqual([])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toBe(answer)
})

it('runs a logged task-plan without requiring a hardcoded question or attaching it to the final answer',async()=>{
  const f=fixture(async r=>{
    const {task,requiredReads}=JSON.parse(r.input)
    if(task==='ideation')return 'Example question'
    if(task==='check')return 'Independent cross-check'
    if(task==='planning'){
      await use(r,'resource_read',{resource:requiredReads[0].resource})
      const row={name:'Check',claims:['C'],inputs:[],after:[],output:'record',accept:'OK',cost:1}
      const plan={plan_id:'Meters',version:'v1',claims:['C'],unit:'minutes',budget:3,reserve:0,
        tasks:[{...row,id:'T0',phase:'prepare'},{...row,id:'T1',phase:'smoke',logPath:'smoke.log'},{...row,id:'T2',phase:'run',logPath:'run.log'}]}
      return 'Plan\n```json\n'+JSON.stringify(plan)+'\n```'
    }
    for (const task of ['ideation','planning']) {
      const [job,helper]=await use(r,'direct_delegate',{tasks:[{template:'research-'+task,task,files:[]},
        ...(task==='planning' ? [{task:'check',parentTodoId:'plan',files:[]}] : [])]})
      if (task==='planning') {
        expect(helper.state,helper.error).toBe('completed')
        expect(f.h.store.get<any>('work',helper.id).stageReview).toBeUndefined()
      }
      expect(job.state,job.error).toBe('completed')
      await stageRead(r,job.id)
      const review=await reviewStage(r,job.id)
      expect(review).not.toHaveProperty('userSelection')
    }
    const command=(taskId:string)=>use(r,'workspace_shell',{taskId,argv:[process.execPath,'-e','console.log("ok")']})
    const setup=()=>use(r,'workspace_shell',{taskId:'T0',argv:[process.execPath,'prepare.cjs']})
    writeFileSync(join(f.cwd,'prepare.cjs'),'process.exit(1)')
    await expect(setup()).rejects.toThrow(/"exitCode":\s*1/)
    writeFileSync(join(f.cwd,'prepare.cjs'),'console.log("fixed")')
    expect(await setup()).toMatchObject({taskId:'T0',exitCode:0})
    await expect(command('T2')).rejects.toThrow(/successful smoke/)
    expect(await command('T1')).toMatchObject({exitCode:0,logPath:'smoke.log'})
    await expect(use(r,'workspace_shell',{taskId:'T1',argv:[process.execPath,'-e','process.exit(3)']})).rejects.toThrow(/"exitCode":\s*3/)
    await expect(command('T2')).rejects.toThrow(/successful smoke/)
    expect(await setup()).toMatchObject({exitCode:0})
    expect(await command('T1')).toMatchObject({exitCode:0,logPath:'smoke.attempt-3.log'})
    const [next]=await use(r,'direct_delegate',{tasks:[{template:'research-planning',task:'planning',files:[]}]})
    await stageRead(r,next.id)
    await reviewStage(r,next.id)
    await expect(command('T2')).rejects.toThrow(/successful smoke/)
    return 'Smoke verified.'
  })
  f.h.chat.setApprovalMode('owner','full')
  const run=sendStaged(f,experimentTeam())
  await f.settle(run,20000)
  expect(f.h.chat.harnessCards(f.c.id,'owner')).toEqual([])
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toBe('Smoke verified.')
  expect(readFileSync(join(f.cwd,'smoke.log'),'utf8')).toBe('ok\n')
  expect(existsSync(join(f.cwd,'run.log'))).toBe(false)
},30000)

it.each(['smoke','stop','remote','failed','full','timeout','expand'])('honors a structured choice when the agent requests it (%s)',async decision=>{
  const f=fixture(async r=>{
    const {requiredReads,priorReports}=JSON.parse(r.input)
    const role=r.instructions.match(/Your role: ([a-z-]+)/)?.[1]
    expect(r.harnessQuestions).toBe(true)
    if(role==='research-ideation')return 'Accuracy or Drift against the same reference.'
    if(role==='research-planning'){
      expect(priorReports[0].summary).toContain('Indicator：Drift')
      expect(requiredReads).toHaveLength(1)
      const question=await use(r,'resource_read',{resource:requiredReads[0].resource})
      expect(question.text).toContain('same reference')
      const base={name:'Measure',claims:['C'],inputs:[],after:[],output:'record',accept:'Both readings present'}
      const plan={plan_id:'Meters',version:'v1',claims:['C'],unit:decision==='timeout'?'秒':'minutes',budget:20,reserve:2,
        tasks:[{...base,id:'T1',phase:'smoke',logPath:'test.log',cost:2},
          {...base,id:'T2',phase:'run',logPath:'run.log',after:['T1'],cost:16}]}
      if(decision==='timeout'){
        plan.budget=5
        plan.reserve=0
        plan.tasks[1]!.cost=3
      }
      return 'Use paired readings.\n```json\n'+JSON.stringify(plan)+'\n```'
    }
    expect(role).toBe('research-experiment')
    const assign=(template:string,parentTodoId:string)=>use(r,'direct_delegate',{tasks:[{template,parentTodoId,task:template,files:[]}]})
    const command=(taskId:string)=>use(r,'workspace_shell',{taskId,argv:[process.execPath,'-e','console.log("checked")']})
    await expect(command('T1')).rejects.toThrow(/accept the task-plan/)
    const [idea]=await assign('research-ideation','question')
    await expect(assign('research-planning','plan')).rejects.toThrow(/team_review/)
    await stageRead(r,idea.id)
    await expect(use(r,'team_review',{id:idea.id,decision:'accept',ask:{question:'Missing fields'},summary:'Checked.'})).rejects.toThrow(/fields/)
    const picked=await use(r,'team_review',{id:idea.id,decision:'accept',summary:'Both possible.',ask:directionQuestion})
    expect(picked.userSelection.answers.measure).toBe('drift')
    await expect(command('T2')).rejects.toThrow(/accept the task-plan/)
    const [plan]=await assign('research-planning','plan')
    expect(plan.state,plan.error).toBe('completed')
    expect((await stageRead(r,plan.id)).text).toContain('Meters / v1')
    const reply=await use(r,'team_review',{id:plan.id,decision:'accept',ask:executionQuestion,summary:'Reviewed.'})
    if(decision==='stop'){
      expect(reply.decision).toBe('stop')
      await expect(command('T1')).rejects.toThrow(/user stopped/)
      return 'Plan retained. The optional data is still missing.'
    }
    if (decision==='remote') {
      expect(reply.userSelection.execution.device.id).toBe('app:ssh:devbox')
      await expect(command('T1')).rejects.toThrow(/not the approved device/)
      const remote=(taskId:string)=>use(r,'connector_tool_call',{taskId,connection:'app:ssh:devbox',
        tool:'ssh_exec',requestId:'reviewed',arguments:{command:'pwd'}})
      await expect(remote('T2')).rejects.toThrow(/outside/)
      await expect(remote('T1')).rejects.toThrow()
      return 'Remote permission denied.'
    }
    if(decision==='timeout'){
      expect(await command('T1')).toMatchObject({state:'completed',exitCode:0})
      await expect(use(r,'workspace_shell',{taskId:'T2',yieldMs:12000,argv:[process.execPath,'-e',
        'console.log("started");setTimeout(()=>console.log("finished"),7500)']})).rejects.toThrow(/"exitCode":\s*124/)
      await expect(command('T2')).rejects.toThrow(/time budget exhausted/)
      return 'Stopped on the shared time limit.'
    }
    if(decision==='failed' || decision==='full'){
      await expect(command('T2')).rejects.toThrow(/successful smoke/)
      if(decision==='failed'){
        const args={taskId:'T1',argv:[process.execPath,'check.cjs']}
        writeFileSync(join(f.cwd,'check.cjs'),'console.error("failed smoke");process.exit(2)')
        const original=randomUUID()
        const failed=await r.onTool!('workspace_shell',args,original)
        expect(failed.success).toBe(false)
        expect(JSON.parse(failed.contentItems[0]!.text!)).toMatchObject({exitCode:2,logPath:'test.log'})
        await expect(command('T2')).rejects.toThrow(/successful smoke/)
        writeFileSync(join(f.cwd,'check.cjs'),'console.log("repaired")')
        expect(await use(r,'workspace_shell',args)).toMatchObject({exitCode:0,logPath:'test.attempt-2.log'})
        expect(await r.onTool!('workspace_shell',args,original)).toEqual(failed)
        await expect(use(r,'workspace_shell',{taskId:'T2',argv:[process.execPath,'-e','console.error("failed run");process.exit(3)']})).rejects.toThrow(/"exitCode":\s*3/)
        expect(await command('T2')).toMatchObject({exitCode:0,logPath:'run.attempt-2.log'})
        return 'Recovered within the approved scope.'
      }
      expect(await command('T1')).toMatchObject({exitCode:0})
      expect(await command('T2')).toMatchObject({exitCode:0})
      return 'Both succeeded.'
    }
    expect(reply.userSelection.execution).toMatchObject({device:{id:'local'},budget:{id:'quick',tasks:['T1']}})
    await expect(command('T2')).rejects.toThrow(/outside/)
    if(decision==='expand'){
      expect(await command('T1')).toMatchObject({exitCode:0})
      const renewal={id:plan.id,decision:'accept',summary:'Pilot finished.',ask:{...executionQuestion,question:'Include the run?'}}
      const approved=await use(r,'team_review',renewal)
      expect(approved.userSelection.execution.budget.tasks).toEqual(['T1','T2'])
      expect(await use(r,'team_review',renewal)).toEqual(approved)
      expect(await command('T2')).toMatchObject({exitCode:0})
      return 'Expanded after consent.'
    }
    await expect(use(r,'connector_tool_call',{connection:'app:ssh:other',tool:'ssh_exec'})).rejects.toThrow(/confirmed device|unavailable/)
    expect(await command('T1')).toMatchObject({state:'completed',exitCode:0,taskId:'T1',logPath:'test.log'})
    return 'Pilot only.'
  },decision==='remote'?{sshTargets:{devbox:{owner:'owner',hostAlias:'demo-only',directory:'/srv/project'},
    other:{owner:'other',hostAlias:'other',directory:'/srv/project'}}}:{})
  f.h.chat.setApprovalMode('owner',decision==='remote'?'ask':'full')
  const run=sendStaged(f,experimentTeam())
  const cards=()=>f.h.chat.harnessCards(f.c.id,'owner')
  const jobs=()=>f.h.direct.assistantsByRun(new Set([run])).get(run)!
  const topic=await nextStage(f)
  expect(topic).toMatchObject({runId:run,request:{question:'Which measure?',form:{fields:directionQuestion.fields}}})
  const pick={action:'submit',values:{measure:'drift'}}
  expect(()=>answerStage(f,topic,pick,'other')).toThrow()
  expect(()=>answerStage(f,topic,{...pick,values:{measure:'unknown'}})).toThrow()
  expect(()=>answerStage(f,{...topic,runId:randomUUID()},pick)).toThrow()
  expect(cards()).toEqual([topic])
  expect(jobs().map(j=>j.stageReview)).toEqual(['awaiting-user'])
  answerStage(f,topic,pick)
  expect(()=>answerStage(f,topic,pick)).toThrow()
  const plan=await nextStage(f,topic.id)
  expect(plan).toMatchObject({request:{question:'Choose a run',form:{fields:[
    {id:'scope',options:[{id:'quick',detail:expect.stringMatching(/^2 /)},{id:'all',detail:expect.stringMatching(decision==='timeout'?/^5 /:/^20 /)}]},
    {id:'device',options:decision==='remote'?[{id:'local'},{id:'app:ssh:devbox'}]:[{id:'local'}]},
  ]}}})
  expect(jobs().map(j=>j.stageReview)).toEqual(['accept','awaiting-user'])
  expect(()=>answerStage(f,topic,pick)).toThrow()
  expect(()=>answerStage(f,plan,{action:'submit',values:{scope:'all',device:'fake'}})).toThrow()
  expect(existsSync(join(f.cwd,'test.log'))).toBe(false)
  answerStage(f,plan,decision==='stop'?{action:'stop'}:{action:'submit',values:{
    device:decision==='remote'?'app:ssh:devbox':'local',scope:['failed','full','timeout'].includes(decision)?'all':'quick'}})
  if(decision==='expand'){
    const expansion=await nextStage(f,plan.id)
    expect(expansion.request.question).toBe('Include the run?')
    expect(()=>answerStage(f,plan,{action:'submit',values:{scope:'all',device:'local'}})).toThrow()
    answerStage(f,expansion,{action:'submit',values:{scope:'all',device:'local'}})
  }
  if(decision==='remote'){
    const pending=()=>f.h.permissions.forChat(f.c.id).find(a=>a.phase==='pending')
    await f.wait(()=>!!pending())
    expect(pending()?.facts).toMatchObject({connection:'app:ssh:devbox',tool:'ssh_exec'})
    f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'decline')
  }
  await f.settle(run,15000)
  expect(cards()).toHaveLength(0)
  const output=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(output).not.toContain('```json')
  expect(output).not.toContain('paired readings')
  expect(existsSync(join(f.cwd,'run.log'))).toBe(['full','failed','timeout','expand'].includes(decision))
  expect(existsSync(join(f.cwd,'test.log'))).toBe(['smoke','failed','full','timeout','expand'].includes(decision))
  if(decision==='failed' || decision==='expand'){
    const jobs=f.h.store.list<import('../src/work.ts').WorkItem>('work').filter(w=>w.kind==='shell').sort((a,b)=>a.createdAt-b.createdAt)
    expect(jobs.map(j=>j.exitCode)).toEqual(decision==='failed'?[2,0,3,0]:[0,0])
    const last=jobs.at(-1)!
    const spec=JSON.parse(readFileSync(join(f.h.config.stateDir,'jobs',last.id+'.spec.json'),'utf8'))
    const spent=jobs.slice(0,-1).reduce((ms,j)=>ms+j.endedAt!-j.createdAt,0)
    expect(spec.commandDeadline-last.createdAt).toBe(20*60_000-spent)
    expect(output).toBe(decision==='failed'?'Recovered within the approved scope.':'Expanded after consent.')
    if(decision==='failed')
      expect(['test.log','test.attempt-2.log','run.log','run.attempt-2.log'].map(path=>readFileSync(join(f.cwd,path),'utf8').trim()))
        .toEqual(['failed smoke','repaired','failed run','checked'])
  }
  if(decision==='timeout'){
    // Verify the exact shared debit without relying on the machine's process startup speed.
    const jobs=f.h.store.list<import('../src/work.ts').WorkItem>('work').filter(w=>w.kind==='shell').sort((a,b)=>a.createdAt-b.createdAt)
    expect(jobs.map(j=>j.exitCode)).toEqual([0,124])
    const spec=JSON.parse(readFileSync(join(f.h.config.stateDir,'jobs',jobs[1]!.id+'.spec.json'),'utf8'))
    expect(spec.commandDeadline-jobs[1]!.createdAt).toBe(5000-(jobs[0]!.endedAt!-jobs[0]!.createdAt))
    expect(readFileSync(join(f.cwd,'run.log'),'utf8').trim()).toBe('started')
    expect(output).toContain('Stopped on the shared time limit.')
  }
  if(decision==='stop'){
    expect(jobs().map(j=>j.stageReview)).toEqual(['accept','stopped'])
    expect(output).toBe('Plan retained. The optional data is still missing.')
  } else {
    expect(jobs().map(j=>j.stageReview)).toEqual(['accept','accept'])
    if(decision==='smoke')expect(output).toBe('Pilot only.')
  }
},18000)

it('offers a fresh requested decision after revision and cancels a pending confirmation',async()=>{
  let drafts=0
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'Draft '+(++drafts)
    const submit=(id:string)=>use(r,'team_review',{id,decision:'accept',summary:'Ready',ask:{...directionQuestion,reportLabel:'Open source'}})
    const [first]=await use(r,'direct_delegate',{tasks:[{template:'research-ideation',task:'Choose',files:[]}]})
    await stageRead(r,first.id)
    const reply=await submit(first.id)
    expect(reply).toMatchObject({decision:'revise',userFeedback:'narrow scope'})
    await expect(submit(first.id)).rejects.toThrow(/new revision/)
    const [second]=await use(r,'assistant_message',{id:first.id,message:reply.userFeedback})
    await stageRead(r,second.id)
    await submit(second.id)
    throw Error('Cancelled decision should not continue')
  })
  const run=sendStaged(f,experimentTeam())
  const first=await nextStage(f)
  answerStage(f,first,{action:'revise',values:{feedback:'narrow scope'}})
  const second=await nextStage(f,first.id)
  expect(second).toMatchObject({request:{form:{details:{title:'Open source',text:'Draft 2'}}}})
  expect(()=>answerStage(f,first,{action:'submit',values:{measure:'accuracy'}})).toThrow()
  await f.h.chat.cancel(f.c.id,'owner',run)
  expect(f.h.chat.harnessCards(f.c.id,'owner')).toEqual([])
  expect(()=>answerStage(f,second,{action:'submit',values:{measure:'accuracy'}})).toThrow()
  expect(drafts).toBe(2)
})

it('runs the research example through its actual stages, verified tables, matching web grants and independent decision',async()=>{
  const source=readFileSync('examples/teams/research-ideation-planning-team.yaml','utf8')
  const page={url:'https://papers.example/1',title:'Consider the baseline',paragraphs:[{p:1,text:'First Author'}]}
  const json=(data:unknown)=>'\n```json\n'+JSON.stringify(data)+'\n```'
  const f=fixture(async r=>{
    const role=r.instructions.match(/Your role: ([a-z-]+)/)?.[1]
    const input=JSON.parse(r.input)
    expect(input.issue).toBeUndefined()
    const body:string[]=[]
    for (const ref of input.priorReports??[]) {
      const result=await use(r,'resource_read',{resource:ref.resource})
      body.push(result.text)
    }
    const assign=async (...roles:string[])=>{
      const jobs=await use(r,'direct_delegate',{tasks:roles.map(template=>({template,task:template,requires:['web_read'],files:[]}))})
      for (const job of jobs) {
        expect(job.state,job.error).toBe('completed')
        await stageRead(r,job.id)
        await reviewStage(r,job.id)
      }
    }
    switch(role) {
      case 'research-coordinator':
        await assign('research-ideation')
        await assign('research-planning')
        await assign('final-review')
        return 'Decision'
      case 'research-ideation':
        await assign('systematic-mapping','evidence-review')
        await assign('citation-tracing','paper-reading')
        return 'Question package'
      case 'paper-reading':
        await use(r,'web_read',{text:JSON.stringify({pages:[page]})})
        return 'Citations'+json([{url:page.url,title:page.title,author:'First Author',locator:'p.1',finding:'scope'}])
      case 'research-planning':
        expect(body.join()).toContain('First Author')
        await assign('protocol-design','criteria-budget')
        await assign('task-breakdown')
        return 'Plan P / v1'+json({plan_id:'P',version:'v1',claims:['C'],unit:'hours',budget:10,total:10,capacity:[{task:'A',amount:9,perItem:3}]})
      case 'criteria-budget':
        return 'Criteria'+json({predicates:['complete','correct'],rules:[
          {when:'0*',result:'unknown'},{when:'11',result:'yes'},{when:'10',result:'no'},
        ]})
      case 'protocol-design':return 'Protocol'+json([])
      case 'task-breakdown':
        expect(body.join()).toContain('Criteria')
        expect(body.join()).toContain('Protocol')
        return 'Tasks'+json({plan_id:'P',version:'v1',unit:'hours',claims:['C'],budget:10,reserve:1,
          tasks:[{id:'A',name:'Replicate',inputs:[],after:[],output:'raw',claims:['C'],cost:9,accept:'all trials logged'}]})
      case 'final-review':
        expect(body).toHaveLength(2)
        expect(body.join()).toContain('Question package')
        expect(body.join()).toContain('Replicate')
        return 'APPROVE\nEvidence and budget verified'
      default:return 'Evidence for '+role
    }
  },cwd=>({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-activity']},
      allowedTools:['web_search','web_read'],readOnlyTools:['web_search','web_read'],assistantReadTools:['web_read'],timeoutMs:5000,
    }},
  }))
  const run=sendStaged(f,source)
  await f.settle(run,20000)
  const jobs=f.h.direct.assistantsByRun(new Set([run])).get(run)!
  expect(jobs).toHaveLength(10)
  expect(jobs.every(j=>j.template && j.state==='completed' && j.stageReview==='accept')).toBe(true)
  const out=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(out).toMatch(/Decision[\s\S]*Question package[\s\S]*First Author[\s\S]*Plan P[\s\S]*Protocol[\s\S]*Criteria[\s\S]*Tasks[\s\S]*Replicate/)
  expect(out).not.toMatch(/APPROVE|```json/)
  expect(out).toContain('| A | 9 | 3 | 3 |')
},25000)

it.each([false,true])('lets a resumed stage lead review its own attachments (replace=%s)',async replace=>{
  const template=JSON.parse(stagedTeam)
  template.root.stages.pop()
  const lead=template.root.children[0]
  lead.stages=[{role:'source',todo:'work',append:true}]
  lead.children=[{id:'source',description:'Source',instructions:'Check',todo:[{id:'find',title:'Find'}]}]
  let child='',checks=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent') {
      if (input.task==='lookup') {
        checks++
        return 'Primary quotation'
      }
      if(input.task==='draft') {
        const [source]=await use(r,'direct_delegate',{tasks:[{template:'source',task:'lookup',files:[]}]})
        child=source.id
        await stageRead(r,child)
        await reviewStage(r,child)
        return 'First draft'
      }
      if (input.followup==='Replace the quotation') {
        checks++
        return 'Updated quotation'
      }
      expect(input.followup).toBe('Recheck quotation')
      expect(input.retainedAttachments).toEqual([child])
      await expect(reviewStage(r,child)).rejects.toThrow(/offset 0/)
      expect((await stageRead(r,child)).text).toBe('Primary quotation')
      if (replace) {
        const [revision]=await use(r,'assistant_message',{id:child,message:'Replace the quotation'})
        expect(revision.state,revision.error).toBe('completed')
        await expect(reviewStage(r,child)).rejects.toThrow()
        child=revision.id
        expect((await stageRead(r,child)).text).toBe('Updated quotation')
      }
      await reviewStage(r,child)
      return 'Corrected draft'
    }
    const [draft]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:[]}]})
    expect(draft.state,draft.error).toBe('completed')
    await stageRead(r,draft.id)
    await use(r,'team_review',{id:draft.id,decision:'revise',summary:'Check the quotation again.'})
    const [revised]=await use(r,'assistant_message',{id:draft.id,message:'Recheck quotation'})
    expect(revised.state,revised.error).toBe('completed')
    await stageRead(r,revised.id)
    await reviewStage(r,revised.id)
    return 'Published'
  })
  await f.settle(sendStaged(f,JSON.stringify(template)))
  const expected=replace ? 'Updated quotation' : 'Primary quotation'
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text).toBe('Published\n\n---\n\nCorrected draft\n\n---\n\n'+expected)
  expect(checks).toBe(replace?2:1)
})

it('reuses original headers on same-turn correction without sharing them with a different reader',async()=>{
  const template=JSON.parse(stagedTeam)
  template.root.stages.pop()
  for (const role of template.root.children) role.validator='source-table'
  const page={url:'https://papers.example/1',title:'Article',paragraphs:[{p:1,text:'First Author'}]}
  const report=(finding:string)=>'Evidence\n```json\n'+JSON.stringify([
    {url:page.url,title:page.title,author:'First Author',locator:'p.1',finding},
  ])+'\n```'
  let reads=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      if(input.task==='initial'){
        reads++
        await use(r,'web_read',{text:JSON.stringify({pages:[page]})})
        return report('Draft fact')
      }
      return report(input.followup==='rewrite'?'Verified fact':'Unobserved fact')
    }
    const assign=async(template:string,task:string)=>(await use(r,'direct_delegate',{
      tasks:[{template,task,files:[],requires:['web_read']}],
    }))[0]
    const draft=await assign('writer','initial')
    expect(draft.state,draft.error).toBe('completed')
    await stageRead(r,draft.id)
    await use(r,'team_review',{id:draft.id,decision:'revise',summary:'Verify the fact again.'})
    const [revised]=await use(r,'assistant_message',{id:draft.id,message:'rewrite'})
    expect(revised.state,revised.error).toBe('completed')
    await stageRead(r,revised.id)
    await reviewStage(r,revised.id)
    const other=await assign('reviewer','new reader')
    expect(other.state).toBe('failed')
    expect(other.error).toContain('Verify title against web_read')
    return 'Checked'
  },cwd=>({
    execution:{direct:{toolConnections:['web-search']},workers:[]},
    toolConnections:{'web-search':{
      transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),join(cwd,'web-calls'),'web-activity']},
      allowedTools:['web_search','web_read'],readOnlyTools:['web_search','web_read'],assistantReadTools:['web_read'],timeoutMs:5000,
    }},
  }))
  await f.settle(sendStaged(f,JSON.stringify(template)))
  const output=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(output).toContain('Verified fact')
  expect(output).not.toMatch(/Draft fact|Unobserved fact/)
  expect(reads).toBe(1)
})

it('rebuilds revisions from the latest writer job while comparing against the last accepted table',async()=>{
  const template=JSON.parse(stagedTeam)
  template.root.stages.pop()
  template.root.children[0].validator='task-plan'
  const json=(data:unknown)=>'\n```json\n'+JSON.stringify(data)+'\n```'
  const row=(id:string,inputs:string[])=>({id,name:id,claims:['edition'],after:inputs,inputs,output:'proof-{version}/'+id,accept:'checked',cost:1})
  const schedule={plan_id:'issue',version:'v1',claims:['edition'],unit:'hours',budget:3,reserve:1,tasks:[row('A',[]),row('B',['A'])]}
  let original='',rejected='',stale=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      if(input.task==='draft')return json(schedule)
      if(input.followup==='edit'){
        expect(input.revisionBase).toMatchObject({base:original,version:'v1',tasks:['A','B']})
        return json({base:original,version:'v2',updates:[{id:'B',inputs:[],after:[]}]})
      }
      if(!input.issue){
        expect(input.revisionBase).toMatchObject({base:rejected,version:'v2'})
        return json({base:original,version:'v3',updates:[]})
      }
      expect(input.issue).toMatch(/Stale or unavailable/)
      stale++
      return json({base:rejected,version:'v3',updates:[{id:'B',inputs:['A'],after:['A'],accept:'signed'}]})
    }
    const [draft]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:[]}]})
    original=draft.id
    await stageRead(r,original)
    await reviewStage(r,original)
    const [bad]=await use(r,'assistant_message',{id:original,message:'edit'})
    expect(bad.state,bad.error).toBe('completed')
    rejected=bad.id
    await stageRead(r,rejected)
    await expect(reviewStage(r,rejected)).rejects.toThrow(/B inputs A.*B after A/)
    await use(r,'team_review',{id:rejected,decision:'revise',summary:'Restore dependency A.'})
    const [fixed]=await use(r,'assistant_message',{id:original,message:'restore'})
    expect(fixed.state,fixed.error).toBe('completed')
    await stageRead(r,fixed.id)
    await reviewStage(r,fixed.id)
    return 'Approved'
  })
  await f.settle(sendStaged(f,JSON.stringify(template)))
  const result=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(stale).toBe(1)
  expect(result).toContain('proof-v3/A')
  expect(result).toContain('A | A | proof-v3/B | signed')
  expect(result).not.toMatch(/v1|v2|\{version\}/)
})

it('returns a version conflict to the lead and replaces the stale approved list before attachment',async()=>{
  const template=JSON.parse(stagedTeam)
  template.root.stages.pop()
  const lead=template.root.children[0]
  lead.validator='plan-summary'
  lead.stages=[{role:'scheduler',todo:'work',append:true}]
  lead.children=[{id:'scheduler',description:'Build schedule',instructions:'Schedule',validator:'task-plan',todo:[{id:'one',title:'Schedule'}]}]
  const json=(data:unknown)=>'\n```json\n'+JSON.stringify(data)+'\n```'
  const header={plan_id:'Magazine',version:'v2',claims:['Publish'],unit:'hours',budget:8}
  const tasks=[{id:'Copy',name:'Copy edit',claims:header.claims,after:[],inputs:[],output:'proof',accept:'reviewed',cost:7}]
  let previous='',fixes=0
  const f=fixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      if(input.task==='schedule'||input.followup==='update schedule')
        return json({...header,version:input.followup?'v2':'v1',reserve:1,tasks})
      if(input.issue) {
        expect(input.issue).toMatch(/Conflict.*version/)
        fixes++
        const [current]=await use(r,'assistant_message',{id:previous,message:'update schedule'})
        expect(current.state,current.error).toBe('completed')
        await stageRead(r,current.id)
        await reviewStage(r,current.id)
      } else {
        const [child]=await use(r,'direct_delegate',{tasks:[{template:'scheduler',task:'schedule',files:[]}]})
        expect(child.state,child.error).toBe('completed')
        previous=child.id
        await stageRead(r,child.id)
        await reviewStage(r,child.id)
      }
      return 'Editorial plan'+json({...header,total:8})
    }
    const [draft]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:[]}]})
    expect(draft.state,draft.error).toBe('completed')
    await stageRead(r,draft.id)
    await reviewStage(r,draft.id)
    return 'Ready'
  })
  await f.settle(sendStaged(f,JSON.stringify(template)))
  const result=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(fixes).toBe(1)
  expect(result).toContain('Magazine / v2')
  expect(result).not.toContain('v1')
  expect(f.h.store.get<any>('work',previous).stageReview).toBe('superseded')
})

it.each(['timeout','network'])('does not publish unapproved reports on staged %s failures',async failure=>{
  const f=fixture(async r=>{
    if(r.role==='subagent')return 'Private draft still awaiting a full review'
    const [job]=await use(r,'direct_delegate',{tasks:[{template:'writer',task:'draft',files:[]}]})
    await stageRead(r,job.id)
    await reviewStage(r,job.id)
    if(failure==='network')throw new ApiNetworkFailure('connection_timeout')
    if(!r.signal!.aborted)await new Promise<void>(resolve=>r.signal!.addEventListener('abort',()=>resolve(),{once:true}))
    throw Error('Outcome unknown for write operation example, inspect before retrying')
  },{directTurnTimeoutMs:1500})
  const run=f.h.chat.send(f.c.id,'owner',{text:'Prepare the article.',locale:'zh-CN',teamTemplate:stagedTeam,allowSubagents:true,clientMessageId:randomUUID()}).runId
  await f.wait(()=>f.state(run)?.state==='failed')
  const answer=f.h.chat.view(f.c.id,'owner').messages.at(-1)!.text
  expect(answer).toContain('已验收 writer。待处理 reviewer')
  expect(answer).not.toContain('Private draft')
  if(failure==='timeout') {
    expect(answer).toContain('已超时')
    expect(answer).toContain('inspect before retrying')
  }
})

it('reads a selected skill bundle and inspects its output privately on a legacy project',async()=>{
  const {default:sharp}=await import('sharp')
  const png=await sharp({create:{width:10,height:10,channels:3,background:'#cc0044'}}).png().toBuffer()
  const root=realpathSync(mkdtempSync(join(tmpdir(),'bundle with spaces ')))
  cleanup.push(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,'SKILL.md'), guide=join(root,'references','guide.txt')
  mkdirSync(join(root,'references'))
  writeFileSync(file,'Read references/guide.txt and run render.sh.')
  writeFileSync(guide,'Run the renderer')
  writeFileSync(join(root,'reference.png'),png)
  writeFileSync(join(root,'render.sh'),'cp "$(dirname "$0")/reference.png" result.png\n')
  const f=projectFixture(async r=>{
    if(JSON.parse(r.input).message==='follow-up'){
      expect(r.instructions).not.toContain(root)
      expect((await r.onTool!('view_image',{path:join(root,'reference.png')},randomUUID())).success).toBe(false)
      return 'new turn'
    }
    expect(r.instructions).toContain(root)
    expect((await use(r,'direct_list',{directory:join(root,'references')})).files).toContain(guide)
    expect((await use(r,'direct_read',{path:guide})).text).toBe('Run the renderer')
    const job=await use(r,'workspace_shell',{command:'sh '+JSON.stringify(join(root,'render.sh')),yieldMs:5000})
    expect(job.exitCode,job.output).toBe(0)
    for(const path of ['result.png',join(root,'reference.png')]){
      const result=await r.onTool!('view_image',{path},randomUUID())
      expect(result.contentItems).toEqual([{type:'inputImage',imageUrl:'data:image/png;base64,'+png.toString('base64')}])
    }
    for(const path of ['../result.png','broken.png','link.png',join(root,'SKILL.md')]){
      expect((await r.onTool!('view_image',{path},randomUUID())).success).toBe(false)
    }
    return 'checked'
  },readOnlyProject)
  writeFileSync(join(f.source,'broken.png'),png.subarray(0,Math.floor(png.length/2)))
  f.h.chat.setApprovalMode('owner','full')
  const cwd=await f.h.chat.prepareWorkbench(f.c.id,'owner')
  const {symlinkSync}=await import('node:fs')
  symlinkSync(join(root,'reference.png'),join(cwd,'link.png'))
  const run=f.h.chat.send(f.c.id,'owner',{text:'render',skillId:'draw',clientMessageId:randomUUID()},
    id=>({id,name:'draw',file,instructions:readFileSync(file,'utf8')})).runId
  await f.settle(run)
  expect(readFileSync(join(cwd,'result.png'))).toEqual(png)
  expect(existsSync(join(f.source,'result.png'))).toBe(false)
  const view=f.h.chat.view(f.c.id,'owner')
  expect(view.messages.some(m=>m.imageShare)).toBe(false)
  expect(view.calls.filter(call=>call.name==='view_image').flatMap(call=>call.analysisImages??[])).toHaveLength(2)
  await f.settle(f.send('follow-up'))
},20000)

it.runIf(srtTestHost)('mounts only the selected role skill for a sandboxed assistant and returns pixels',async()=>{
  const {default:sharp}=await import('sharp')
  const parent=realpathSync(mkdtempSync(join(homedir(),'.roppo-skill-test-')))
  cleanup.push(()=>rmSync(parent,{recursive:true,force:true}))
  const root=join(parent,'bundle'), file=join(root,'SKILL.md')
  mkdirSync(root)
  writeFileSync(file,'Render and review.')
  writeFileSync(join(root,'script.sh'),'cp "$(dirname "$0")/example.png" chart.png\n')
  writeFileSync(join(parent,'other.txt'),'not granted')
  await sharp({create:{width:10,height:10,channels:3,background:'#44cc33'}}).png().toFile(join(root,'example.png'))
  const template=JSON.parse(researchTeam)
  template.root.children[0].skills=['draw']
  const f=fixture(async r=>{
    if(r.role!=='subagent'){
      expect(r.instructions).not.toContain(root)
      const [job]=await use(r,'direct_delegate',{tasks:[{template:'researcher',task:'render',localFileAccess:false}]})
      expect(job,JSON.stringify(job)).toMatchObject({state:'completed'})
      return 'ready'
    }
    expect(r.instructions).toContain(root)
    expect((await use(r,'direct_read',{path:file})).text).toBe('Render and review.')
    expect((await r.onTool!('direct_read',{path:join(parent,'other.txt')},randomUUID())).success).toBe(false)
    const command=['set -e','sh '+JSON.stringify(join(root,'script.sh')),
      'if cat '+JSON.stringify(join(parent,'other.txt'))+'; then exit 51; fi',
      'if touch '+JSON.stringify(join(root,'write-denied'))+'; then exit 52; fi'].join('\n')
    const run=await use(r,'workspace_shell',{command,yieldMs:5000})
    expect(run.exitCode,run.output).toBe(0)
    const image=await r.onTool!('view_image',{path:'chart.png'},randomUUID())
    expect(image.contentItems[0]?.type).toBe('inputImage')
    return 'inspected'
  })
  vi.spyOn(f.h.direct.skillCatalog,'roleSkill').mockResolvedValue({id:'draw',name:'draw',file,instructions:'Render and review.'})
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.h.chat.send(f.c.id,'owner',{teamTemplate:JSON.stringify(template),text:'draw',clientMessageId:randomUUID()}).runId,20000)
  expect(f.calls.some(r=>r.role==='subagent')).toBe(true)
  expect(existsSync(join(root,'write-denied'))).toBe(false)
},25000)

it('hands off a compact web index only to an authorized successor, who can reopen a snapshot', async()=>{
  const f=fixture(async r=>{
    const {task,priorReports}=JSON.parse(r.input)
    if(task==='first reader'){
      const hits=await use(r,'web_search',{queries:['evidence question']})
      await use(r,'web_read',{sources:[hits.candidates[0].url]})
      return 'Source located, verify its coverage'
    }
    if(task==='verify'){
      const evidence=priorReports[0].evidence
      expect(evidence).toEqual({
        searched:[{query:'evidence question',status:'partial',unavailable:['crossref']}],
        read:[{snapshot:'s_'+'b'.repeat(32),title:'Source',scope:'abstract',p:[1]}],
      })
      expect(r.input).not.toContain('Verified passage')
      const reports=await use(r,'resource_read',{resource:'work/reports'})
      expect(reports.reports[0].evidence).toEqual(evidence)
      return (await use(r,'web_read',{sources:[evidence.read[0].snapshot]})).pages[0].paragraphs[0].text
    }
    if(task==='independent'){
      expect(priorReports).toBeUndefined()
      expect((await use(r,'resource_read',{resource:'work/reports'})).reports).toEqual([])
      return 'No inherited records'
    }
    const [first]=await use(r,'direct_delegate',{tasks:[{task:'first reader',files:[],workKey:'evidence',stepBudget:30}]})
    const [next]=await use(r,'direct_delegate',{tasks:[{task:'verify',files:[],continueFrom:first.id}]})
    expect(next.state,next.error).toBe('completed')
    const [other]=await use(r,'direct_delegate',{tasks:[{task:'independent',files:[]}]})
    expect(other.state,other.error).toBe('completed')
    return next.result.report
  },cwd=>webGrantFixture(cwd,undefined,'web-evidence'))
  await f.settle(f.send('Authorized web handoff',true))
  expect(f.h.chat.view(f.c.id,'owner').messages.at(-1)?.text).toBe('Verified passage')
  const calls=readFileSync(join(f.source,'web-calls'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
  expect(calls.map(c=>c.name)).toEqual(['web_search','web_read','web_read'])
  expect(calls.at(-1).arguments.sources).toEqual(['s_'+'b'.repeat(32)])
})

it.runIf(process.platform==='darwin')('checks macOS access after Chat approval and resumes a desktop input only once',async()=>{
  const f=fixture(async request=>{
    await use(request,'desktop_control',{action:'click',arguments:{pid:123,window_id:456,x:25,y:30},requestId:'mac-fixture'})
    return 'done'
  })
  const access=vi.spyOn(f.h.desktop.runtime,'access').mockResolvedValue({state:'permission_required',accessibility:false,screenRecording:true})
  const native=vi.spyOn(f.h.desktop,'call').mockResolvedValue({
    success:true,contentItems:[{type:'inputText',text:'{}'}],
  })
  f.h.chat.setApprovalMode('owner','ask')
  const {runId}=f.h.chat.send(f.c.id,'owner',{text:'Local input',clientMessageId:randomUUID(),localUi:true})
  const pending=()=>f.h.permissions.forChat(f.c.id).find(action=>action.tool==='desktop_control'&&action.phase==='pending')
  const cards=()=>f.h.chat.view(f.c.id,'owner').systemPermissions
  await f.wait(()=>!!pending())
  expect(access).not.toHaveBeenCalled()
  expect(cards()).toBeUndefined()
  const accepted=f.h.chat.answerApproval(f.c.id,'owner',pending()!.id,'accept')
  await f.wait(()=>!!cards()?.length)
  const card=cards()![0]!
  expect(card).toMatchObject({kind:'accessibility',runId,count:1})
  const check=()=>f.h.chat.systemPermission(f.c.id,'owner',card.id,'check',()=>{})
  await expect(check()).resolves.toEqual({state:'waiting'})
  expect(native).not.toHaveBeenCalled()
  access.mockResolvedValue({state:'ready',accessibility:true,screenRecording:true})
  await check()
  await accepted
  await f.settle(runId)
  expect(cards()).toBeUndefined()
  await expect(check()).resolves.toEqual({state:'expired'})
  expect(native).toHaveBeenCalledTimes(1)
})

it.runIf(process.platform==='darwin')('keeps macOS consent in full mode and records denied input as not sent',async()=>{
  const f=fixture(async request=>{
    const result=await request.onTool!('desktop_control',{action:'click',arguments:{pid:123,window_id:456,x:25,y:30},
      requestId:'denied-input'},randomUUID())
    expect(result.success).toBe(false)
    expect(result.contentItems[0]?.text).toContain('declined')
    return 'Not sent'
  })
  f.h.chat.setApprovalMode('owner','full')
  vi.spyOn(f.h.desktop.runtime,'access').mockResolvedValue({state:'permission_required',accessibility:false})
  const native=vi.spyOn(f.h.desktop,'call').mockRejectedValue(Error('Unexpected native invocation'))
  const {runId}=f.h.chat.send(f.c.id,'owner',{text:'Local input',clientMessageId:randomUUID(),localUi:true})
  const card=()=>f.h.chat.view(f.c.id,'owner').systemPermissions?.[0]
  await f.wait(()=>!!card())
  await f.h.chat.systemPermission(f.c.id,'owner',card()!.id,'deny',()=>{})
  await f.settle(runId)
  expect(native).not.toHaveBeenCalled()
  expect(f.h.permissions.forChat(f.c.id).find(item=>item.tool==='desktop_control')).toMatchObject({phase:'cancelled'})
})

it.runIf(process.platform==='darwin')('shares the system prompt across two delegated local readers without sharing their grants',async()=>{
  let path:string
  const f=fixture(async request=>{
    if(request.role==='subagent'){
      const result=await use(request,'direct_read',{path})
      expect(result.text).toBe('local')
      return 'read'
    }
    const jobs=await use(request,'direct_delegate',{tasks:['review','check'].map(task=>({
      task,localFileAccess:true,
    }))})
    expect(jobs.map((job:{state:string})=>job.state)).toEqual(['completed','completed'])
    return 'done'
  })
  path=join(f.source,'source.txt')
  writeFileSync(path,'local')
  const mac=f.h.direct.systemAccess
  const readers=new Set<string>()
  vi.spyOn(mac,'read').mockImplementation(async(ctx,_state,_workspace,operation)=>{
    if (ctx.agentId) readers.add(ctx.agentId)
    await mac.requests.wait(ctx,'documents',async()=>true)
    return operation()
  })
  const {runId}=f.h.chat.send(f.c.id,'owner',{text:'read',allowSubagents:true,clientMessageId:randomUUID(),localUi:true})
  const cards=()=>f.h.chat.view(f.c.id,'owner').systemPermissions
  await f.wait(()=>cards()?.[0]?.count===2)
  expect(readers.size).toBe(2)
  expect(cards()).toHaveLength(1)
  await f.h.chat.systemPermission(f.c.id,'owner',cards()![0]!.id,'check',()=>{})
  await f.settle(runId)
  expect(cards()).toBeUndefined()
},15000)

it('inherits the full execution grant by default and keeps narrower grants through grandchildren',async()=>{
  const seen=new Set<string>()
  const f=projectFixture(async req=>{
    const {task,localFileAccess}=JSON.parse(req.input)
    const tools=req.tools!.map(t=>t.name)
    if(task)seen.add(task)
    if(task==='restricted' || task==='leaf'){
      expect(localFileAccess).toBeUndefined()
      expect(tools).not.toContain('workspace_shell')
      expect(tools).not.toContain('workspace_terminal')
      expect((await req.onTool!('workspace_shell',{command:'pwd'},randomUUID())).success).toBe(false)
      if(task==='restricted'){
        for(const extra of [{commands:true},{localFileAccess:true}])
          expect((await req.onTool!('direct_delegate',{tasks:[{task:'forbidden',...extra}]},randomUUID())).success).toBe(false)
        const [job]=await use(req,'direct_delegate',{tasks:[{task:'leaf'}]})
        expect(job.state,JSON.stringify(job)).toBe('completed')
      }
    }else if(task==='limited tools'){
      expect(tools.filter(t=>t!=='tool_result')).toEqual(['direct_list'])
    }else{
      if(task) expect(localFileAccess).toBe(true)
      expect(tools).toContain('workspace_shell')
      const job=await use(req,'workspace_shell',{command:'pwd'})
      expect(job.exitCode).toBe(0)
      if(task)expect(job.output.trim()).not.toBe(f.cwd)
      const tasks=task ? [{task:'restricted',localFileAccess:false,commands:false}] :
        [{task:'child'},{task:'limited tools',tools:['direct_list']}]
      const jobs=await use(req,'direct_delegate',{tasks})
      for(const child of jobs)expect(child.state,JSON.stringify(child)).toBe('completed')
    }
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  const id=f.send('test grants',true)
  await f.settle(id,20000)
  expect([...seen].sort()).toEqual(['child','leaf','limited tools','restricted'])
  const jobs=f.h.work.list('direct:'+id).filter(job=>job.kind==='shell')
  expect(jobs).toHaveLength(2)
  expect(jobs.every(job=>!job.commandSandbox)).toBe(true)
},30000)

it.runIf(srtTestHost)('enforces inherited offline and installation limits even when a parent omits them',async()=>{
  let checks=0
  const f=projectFixture(async req=>{
    const {task}=JSON.parse(req.input)
    expect(req.instructions).toContain('no_install')
    expect(req.tools?.some(t=>t.name==='workspace_terminal')).toBe(false)
    await expect(use(req,'workspace_shell',{command:'python3 -m pip install blocked | tail; echo ok'})).rejects.toThrow('installation')
    const job=await use(req,'workspace_shell',{command:'echo safe'})
    expect(job.output.trim()).toBe('safe')
    checks++
    if(task!=='leaf'){
      const [child]=await use(req,'direct_delegate',{tasks:[{task:task?'leaf':'parent'}]})
      expect(child.state,JSON.stringify(child)).toBe('completed')
    }
    return 'checked'
  })
  f.h.chat.setApprovalMode('owner','full')
  const id=f.send('只写本会话工作区，不联网、不安装、不外发。',true)
  await f.settle(id,20000)
  expect(checks).toBe(3)
  const jobs=f.h.work.list('direct:'+id).filter(job=>job.kind==='shell')
  expect(jobs).toHaveLength(3)
  expect(jobs.every(job=>job.commandSandbox)).toBe(true)
},30000)

it.runIf(!!process.env.ROPPO_TEST_SCIENCE_PYTHON)('renders and independently refits the rotation experiment in offline task workspaces',async()=>{
  const python=JSON.stringify(process.env.ROPPO_TEST_SCIENCE_PYTHON)
  const path=JSON.stringify(process.env.ROPPO_TEST_SCIENCE_LIBS??'')
  const f=projectFixture(async req=>{
    const {task,parentPython}=JSON.parse(req.input)
    if(task)expect(parentPython).toEqual({interpreter:process.env.ROPPO_TEST_SCIENCE_PYTHON,
      ...(process.env.ROPPO_TEST_SCIENCE_LIBS && {pythonPath:process.env.ROPPO_TEST_SCIENCE_LIBS})})
    const run=async(script:string)=>{
      const job=await use(req,'workspace_shell',{command:'PYTHONPATH='+(task?JSON.stringify(parentPython.pythonPath??''):path)+' MPLBACKEND=Agg MPLCONFIGDIR="$PWD/.mpl" OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 '+(task?JSON.stringify(parentPython.interpreter):python)+' -B '+script,yieldMs:30000})
      expect(job.exitCode,JSON.stringify(job)).toBe(0)
      return job.output as string
    }
    if(task==='plot'){
      expect(await run('plot.py')).toContain('png ok')
      return 'rendered'
    }
    if(task==='review'){
      expect(await run('review.py')).toContain('18 verified')
      return 'independently reproduced'
    }
    await run('run.py')
    const jobs=await use(req,'direct_delegate',{tasks:[{task:'plot'},{task:'review'}]})
    expect(jobs.map((j:{state:string})=>j.state),JSON.stringify(jobs)).toEqual(['completed','completed'])
    return 'complete'
  })
  writeFileSync(join(f.source,'run.py'),`import numpy as np
from sklearn.datasets import make_moons
from sklearn.model_selection import train_test_split
from sklearn.linear_model import LogisticRegression
from sklearn.svm import SVC
x,y=make_moons(n_samples=1000,noise=.18,random_state=8)
rows=[]
for seed in (41,42,43):
    a,b,c,d=train_test_split(x,y,test_size=.3,stratify=y,random_state=seed)
    for model in (LogisticRegression(max_iter=2000),SVC()):
        model.fit(a,c)
        def rotate(t):
            return b @ [[np.cos(t),np.sin(t)],[-np.sin(t),np.cos(t)]]
        rows.append([model.score(rotate(t),d) for t in np.deg2rad([0,30,60])])
np.savetxt('results.csv',rows,delimiter=',')
`)
  writeFileSync(join(f.source,'plot.py'),`import numpy as np
import matplotlib.pyplot as plt
scores=np.loadtxt('results.csv',delimiter=',').reshape(3,2,3)
for y,label in zip(scores.mean(axis=0),['LR','SVC']):
    plt.plot([0,30,60],y,'o-',label=label)
plt.legend()
plt.savefig('figure.png')
assert plt.imread('figure.png').size>0
print('png ok')
`)
  writeFileSync(join(f.source,'review.py'),`import numpy as np
from sklearn import datasets,model_selection,linear_model,svm
X,Y=datasets.make_moons(n_samples=1000,random_state=8,noise=.18)
scores=[]
for i in range(41,44):
    train,test=model_selection.train_test_split(np.arange(len(Y)),stratify=Y,random_state=i,test_size=300)
    z=X[test,0]+1j*X[test,1]
    zs=[z*np.exp(1j*t*np.pi/180) for t in (0,30,60)]
    for clf in [linear_model.LogisticRegression(max_iter=2000),svm.SVC()]:
        clf.fit(X[train],Y[train])
        scores.append([np.mean(clf.predict(np.c_[w.real,w.imag])==Y[test]) for w in zs])
np.testing.assert_allclose(np.loadtxt('results.csv',delimiter=','),scores)
print('18 verified')
`)
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('不联网、不安装、不外发。只写本会话工作区。',true),60000)
  expect(existsSync(join(f.cwd,'figure.png'))).toBe(false)
  expect(f.calls.filter(r=>r.role==='subagent')).toHaveLength(2)
},70000)

it('keeps parent restrictions across resume without transferring them to another task',async()=>{
  let id='', childRuns=0
  const f=projectFixture(async r=>{
    const input=JSON.parse(r.input)
    if(r.role==='subagent'){
      childRuns++
      const commands=r.tools!.map(tool=>tool.name)
      if(input.task==='other'){
        expect(r.instructions).not.toContain('no_install')
        expect(commands).toContain('workspace_shell')
      }else{
        expect(r.instructions).toContain('no_install')
        expect(commands).not.toContain('workspace_terminal')
        await expect(use(r,'workspace_shell',{command:'npm install example'})).rejects.toThrow('installation')
      }
      return 'verified'
    }
    if(input.message==='resume'){
      const [job]=await use(r,'assistant_message',{id,message:'check again'})
      expect(job.state,JSON.stringify(job)).toBe('completed')
    }else{
      const jobs=await use(r,'direct_delegate',{tasks:[{task:'limited',restrictions:['no_install']},{task:'other'}]})
      for(const job of jobs)expect(job.state,JSON.stringify(job)).toBe('completed')
      id=jobs[0].id
    }
    return 'ok'
  })
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('check',true))
  await f.settle(f.send('resume',true))
  expect(childRuns).toBe(3)
})

it.skipIf(process.platform==='win32')('stops a third identical dependency failure in the shell and allows a changed command', async()=>{
  const f=projectFixture(async r=>{
    const command=`echo "ModuleNotFoundError: No module named 'missing_test_module'" >&2; exit 1`
    for(let i=0;i<2;i++){
      const result=await r.onTool!('workspace_shell',{command},randomUUID())
      expect(result.success).toBe(false)
      expect(JSON.parse(result.contentItems[0]!.text!)).toMatchObject({
        exitCode:1, diagnostic:{reason:'missing_module',module:'missing_test_module'}
      })
    }
    await expect(use(r,'workspace_shell',{command})).rejects.toThrow('twice')
    const fixed=await use(r,'workspace_shell',{command:'echo recovered'})
    expect(fixed.output.trim()).toBe('recovered')
    return 'done'
  })
  f.h.chat.setApprovalMode('owner','full')
  const id=f.send('check dependencies')
  await f.settle(id,20000)
  expect(f.h.work.list('direct:'+id).filter(job=>job.kind==='shell')).toHaveLength(3)
},30000)

it.runIf(process.platform==='darwin')('inherits desktop access only for authorized tasks and respects the parent tool allowlist',async()=>{
  const f=projectFixture(async r=>{
    const {task}=JSON.parse(r.input)
    if(!task){
      const jobs=await use(r,'direct_delegate',{tasks:[{task:'check'},{task:'limited',tools:['direct_list']}]})
      for(const job of jobs)expect(job.state,JSON.stringify(job)).toBe('completed')
    }else{
      const allowed=task==='check'
      expect(r.tools?.some(t=>t.name==='desktop_control')).toBe(allowed)
      const reply=await r.onTool!('desktop_control',{action:'check_permissions',arguments:{},requestId:'check-desktop'},randomUUID())
      expect(reply.success,reply.contentItems[0]?.text).toBe(allowed)
    }
    return 'ok'
  })
  const access=vi.spyOn(f.h.desktop.runtime,'access').mockResolvedValue({state:'ready',accessibility:true,screenRecording:true})
  f.h.chat.setApprovalMode('owner','full')
  const {runId}=f.h.chat.send(f.c.id,'owner',{text:'Check desktop access',allowSubagents:true,localUi:true,clientMessageId:randomUUID()})
  await f.settle(runId)
  expect(access).toHaveBeenCalledTimes(1)
})

it('passes a requested runtime and versioned inputs only to authorized project helpers',async()=>{
  const checked:string[]=[]
  const f=projectFixture(async req=>{
    const input=JSON.parse(req.input)
    if(req.role==='subagent'){
      if(input.task==='project'){
        expect(input.executionProfile).toMatchObject({source:'requested',executable:'/usr/bin/python3',dependencies:{PYTHONPATH:'/opt/site'}})
        expect(input.startingPaths).toEqual(['shared'])
        expect(input.baseCheckpoint).toMatch(/^[a-f0-9]{64}$/)
      }else expect(input.executionProfile).toBeUndefined()
      checked.push(input.task)
      return 'done'
    }
    const jobs=await use(req,'direct_delegate',{tasks:[{task:'project',inputs:['shared']},
      {task:'restricted',inputs:[],localFileAccess:false},{task:'snapshot',inputs:[],snapshotOnly:true}]})
    expect(jobs.map((j:any)=>j.state)).toEqual(['completed','completed','completed'])
    expect(jobs[0].result.workspace.checkpoint).toMatch(/^[a-f0-9]{64}$/)
    return 'ok'
  })
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('Use PYTHONPATH=/opt/site /usr/bin/python3 -B',true),20000)
  expect(checked.sort()).toEqual(['project','restricted','snapshot'])
},30000)

it.runIf(process.platform==='darwin')('continues an integrated child with current parent files and anchored edits', async()=>{
  let resumed=false
  const f=projectFixture(async r=>{
    if(r.role==='subagent'){
      const body=JSON.parse(r.input)
      if(body.followup){
        expect(body.updatedWorkspace.files).toEqual(expect.arrayContaining([expect.objectContaining({path:'a.txt'})]))
        const page=await use(r,'direct_read',{path:'a.txt'})
        expect(page.text).toBe('parent changed\n')
        expect(page.sourceRef).toBeTruthy()
        await use(r,'file_patch',{path:'a.txt',sourceRef:page.sourceRef,edits:[{startLine:1,newText:'corrected'}]})
        resumed=true
      }else await use(r,'workspace_shell',{command:'echo first > a.txt'})
      return 'ready'
    }
    const [child]=await use(r,'direct_delegate',{tasks:[{task:'create'}]})
    const check=await use(r,'job_control',{action:'integrate',id:child.id,testCommand:'test -s a.txt'})
    expect(check.status).toBe('integrated')
    await use(r,'workspace_shell',{command:'echo parent changed > a.txt'})
    const [revision]=await use(r,'assistant_message',{id:child.assistantId??child.id,message:'revise',workspaceBase:'parent'})
    expect(revision.state,JSON.stringify(revision)).toBe('completed')
    const approved=await use(r,'job_control',{action:'integrate',id:revision.id,testCommand:'grep -q corrected a.txt'})
    expect(approved.status).toBe('integrated')
    return 'ok'
  })
  f.h.chat.setApprovalMode('owner','full')
  const id=f.send('integrate corrections')
  await f.settle(id,30000)
  expect(f.state(id),JSON.stringify(f.state(id))).toMatchObject({state:'done'})
  expect(resumed).toBe(true)
  expect(readFileSync(join(f.cwd,'a.txt'),'utf8')).toBe('corrected\n')
},60000)

it('coalesces ordinary command success only after acknowledgement and keeps failed commands pending',async()=>{
  const f=fixture(async r=>{
    const payload=JSON.parse(r.input)
    if(payload.commands){
      expect(payload.commands.map((x:any)=>x.exitCode)).toEqual([7])
      expect(payload.priorResponse).toBe('first delivery')
      return 'failure reported'
    }
    const success=await use(r,'workspace_shell',{command:'sleep 0.3; echo OK',yieldMs:0})
    await use(r,'workspace_shell',{command:'sleep 0.3; exit 7',yieldMs:0})
    await vi.waitFor(()=>expect(r.commandUpdates?.()?.completed).toEqual([success.id]),{timeout:6000})
    const update=r.commandUpdates!()!
    update.ack()
    expect(r.commandUpdates?.()).toBeUndefined()
    return 'first delivery'
  })
  f.h.chat.setApprovalMode('owner','full')
  await f.settle(f.send('check command completion'))
  expect(f.calls).toHaveLength(2)
},15000)

it('keeps OpenRouter reasoning on same-model delegation and drops it when switching models', async () => {
  const f=fixture(async req=>{
    if(req.role==='subagent')return 'Checked'
    await use(req,'direct_delegate',{tasks:[{task:'Check',files:[]}]})
    return 'Finished'
  },{backends:{gateway:{kind:'openai-chat',baseUrl:'https://openrouter.ai/api/v1',model:'test/toggle'}}})
  const select=(model:string,reasoningControl?:true|number)=>f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'gateway',model,effort:null,reasoningControl})
  expect(select('test/toggle',true).reasoningControl).toBe(true)
  await f.settle(f.send('Delegate',true))
  expect(f.calls.map(call=>call.options?.reasoningControl)).toEqual([true,true])
  expect(select('test/limited',256).reasoningControl).toBe(256)
  expect(select('test/plain').reasoningControl).toBeUndefined()
  expect(()=>f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'codex',reasoningControl:true})).toThrow()
})

it('reuses only committed sidebar text and checks visibility across edits, rollback and deletion', async()=>{
  const f=fixture(async()=> 'Done')
  const {chat,store}=f.h, id=f.c.id
  const put=(text:string)=>store.put('chat-message','sample',{id:'sample',conversationId:id,sequence:1,role:'assistant',text})
  put('First')
  const count=()=>store.db.prepare('SELECT total_changes() n').get()!.n
  const before=count()
  for(let i=0;i<4;i++)expect(chat.workspacePreview(id,'owner')).toBe('First')
  expect(count()).toBe(before)
  expect(chat.workspacePreviews('unrelated')).toEqual([])
  expect(()=>store.atomic(()=>{put('Draft');expect(chat.workspacePreview(id,'owner')).toBe('Draft');throw Error('rollback')})).toThrow('rollback')
  expect(chat.workspacePreview(id,'owner')).toBe('First')
  put('Replacement')
  expect(chat.workspacePreview(id,'owner')).toBe('Replacement')
  expect(chat.workspaceConversations('owner',0)[0]?.preview).toBeUndefined()
  chat.delete(id,'owner')
  expect(chat.workspacePreviews('owner')).toEqual([])
  expect(()=>chat.workspacePreview(id,'owner')).toThrow()
})

it('transmits OpenRouter thinking controls on direct turns without leaving the old effort on the wire', async()=>{
  const requests:Record<string,unknown>[]=[]
  vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{
    if(String(url).endsWith('/models/user'))return Response.json({data:[{id:'test/model'}]})
    if(String(url)!=='https://openrouter.ai/api/v1/chat/completions')throw Error('Unexpected request in isolated fixture')
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Ready'}}]})
  })
  try{
    const f=projectFixture(undefined,{
      backends:{gateway:{kind:'openai-chat',baseUrl:'https://openrouter.ai/api/v1',model:'test/model'}},
      execution:{backend:'gateway',direct:{backend:'gateway'},workers:[]},
    })
    for(const choice of [{effort:null,reasoningControl:true},{effort:'high'},{effort:null,reasoningControl:256},{effort:'none'},{effort:null}] as const){
      f.h.chat.chooseDirectModel(f.c.id,'owner',{backendId:'gateway',...choice})
      await f.settle(f.send('Check '+requests.length))
    }
    expect(requests.map(r=>r.reasoning)).toEqual([{enabled:true},{effort:'high'},{max_tokens:256},{enabled:false},undefined])
    expect(requests.every(r=>!('reasoning_effort' in r))).toBe(true)
  }finally{vi.unstubAllGlobals()}
})
