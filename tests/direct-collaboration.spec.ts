import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { CollaborationTemplate } from '#roppo-harness'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { serve } from '../src/server.ts'
import { isParallelRead } from '../src/tool-dispatch.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

// Keep the provider deterministic; every operation below goes through the product tool dispatcher.
async function call(req: ModelRequest, name: string, args: unknown) {
  const direct = req.tools?.some(tool => tool.name === name)
  const route = direct ? name : isParallelRead(name) ? 'tool_read' : 'tool_write'
  const result = await req.onTool!(route, direct ? args : { name, args }, randomUUID())
  if (!result.success) throw Error(name + ': ' + result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}

async function chat(perform: (req: ModelRequest) => Promise<string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-chat-template-')))
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  const config = configSchema.parse({
    port: 0, stateDir: join(root, 'state'), execution: { router: { mode: 'assessment' }, workers: [] },
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'], sandbox: 'workspace-write', workspace: { mode: 'source' } }],
  })
  const requests: ModelRequest[] = []
  const model = { async run(req: ModelRequest) {
    const threadId = req.threadId ?? randomUUID()
    req.onThread?.(threadId)
    requests.push(req)
    return { threadId, turnId: randomUUID(), text: await perform(req) }
  } }
  let h = new Runtime(config, {model}), server = await serve(h)
  cleanup.push(async () => { try { await server.shutdown() } finally { rmSync(root, { recursive: true, force: true }) } })
  async function http(path: string, method = 'GET', data?: unknown) {
    const resp = await fetch(server.url + '/api/chat/' + path, { method,
      headers: { authorization: 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim(), 'content-type': 'application/json', connection:'close', origin:server.url },
      body: data === undefined ? undefined : JSON.stringify(data) })
    const value = await resp.json()
    if (!resp.ok) throw Error(method + ' ' + path + ': ' + JSON.stringify(value))
    return value
  }
  const {templates} = await http('collaboration-templates') as {templates:CollaborationTemplate[]}
  const research = templates.find(t=>t.id==='research' && t.version==='1.0.0')!
  const open = async () => 'conversations/' + (await http('conversations?mode=direct', 'POST', {})).id
  const path = await open()
  const load = (template:CollaborationTemplate) => http(path + '/collaboration-template', 'PUT', {template})
  const send = async (text: string, route = path) => (await http(route + '/messages', 'POST', {text,clientMessageId:randomUUID()})).runId as string
  const settle = async (run: string) => {
    await vi.waitFor(async () => {
      await h.tick()
      const row = h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+run)
      expect(row?.state, String(row?.error ?? 'Direct run has not completed')).toBe('done')
    }, { timeout:7000, interval:20 })
  }
  async function observeChanges(action:()=>Promise<void>, waitForVersion:number) {
    const stream=await fetch(server.url+'/api/chat/'+path+'/events',{signal:AbortSignal.timeout(5000),
      headers:{authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim()}})
    expect(stream.headers.get('content-type')).toBe('text/event-stream')
    const reader=stream.body!.getReader(),decoder=new TextDecoder()
    try{
      const initial=decoder.decode((await reader.read()).value)
      expect(initial).toContain('event: change')
      await action()
      for(;;){
        const event=await reader.read()
        if(event.done)throw Error('Conversation event stream closed')
        if(decoder.decode(event.value).includes('event: change') && (await http(path)).sharedTodo?.version===waitForVersion)return
      }
    }finally{await reader.cancel()}
  }
  return { http, path, open, send, settle, load, requests, research, templates, observeChanges, get runtime(){return h},
    async restart() { await server.shutdown(); h = new Runtime(config,{model}); server = await serve(h) },
  }
}

it('keeps research v3 suggestions out of tool filters and loads only the delegated prompt', async () => {
  const tools = new Map<string, string[]>()
  const f = await chat(async req => {
    const input = JSON.parse(req.input)
    if (req.role === 'subagent') {
      const role = template.roles.find(r => r.id === input.task)
      const guidance = [template.sharedInstructions,role?.instructions].filter(Boolean).join('\n')
      expect(input.roleGuidance === guidance).toBe(true)
      tools.set(input.task, req.tools!.map(t => t.name).sort())
      // This tool is allowed by the host, even though the workbook did not recommend it.
      expect((await call(req,'chat_plan_read',{})).current.version).toBe(0)
      return 'checked'
    }
    expect(input.collaborationTemplate.mainInstructions === template.mainInstructions).toBe(true)
    expect(input.assistantTemplates.map((r:{id:string}) => r.id)).toEqual(template.roles.map(r => r.id))
    expect(template.roles.some(r => req.input.includes(JSON.stringify(r.instructions)))).toBe(false)
    const tasks = [{task:'baseline',files:[]}, ...template.roles.map(r=>({task:r.id,template:r.id,files:[]}))]
    for(let i=0;i<tasks.length;i+=2){
      const jobs = await call(req,'direct_delegate',{tasks:tasks.slice(i,i+2)})
      expect(jobs.map((j:{state:string})=>j.state)).toEqual(['completed','completed'])
    }
    return 'done'
  })
  const template = f.templates[0]!
  expect([template.id,template.version,template.todoMaintainer]).toEqual(['research','3.0.0','main'])
  expect(template.roles.map(r=>r.id)).toEqual(['ideation','planning','execution','verification','writing'])
  expect(template.sharedInstructions.match(/【共同协议 /g)).toHaveLength(6)
  expect(template.mainInstructions.includes('【工具建议】')).toBe(true)
  for(const role of template.roles){
    expect(role.tools).toBeUndefined()
    expect(role.instructions.includes('【工具建议】')).toBe(true)
    expect(role.instructions.includes('【共同协议 ')).toBe(false)
  }
  await f.load(template)
  expect(f.requests).toHaveLength(0)
  await f.settle(await f.send('compare available tools'))
  expect(tools.size).toBe(6)
  for (const role of template.roles) expect(tools.get(role.id)).toEqual(tools.get('baseline'))
})

it('uses a subset of research roles, lets the experimenter delegate and the reviewer address its peer, and restores the plan and goal', async () => {
  let reviewer = '', experimenter = '', reopened = false, releasePeer!: () => void
  const sent = new Promise<void>(resolve => { releasePeer = resolve })
  const f = await chat(async req => {
    const input = JSON.parse(req.input)
    if (req.role !== 'subagent') {
      if (input.message === 'ordinary') {
        expect(input).not.toHaveProperty('collaborationTemplate')
        expect(input).not.toHaveProperty('sharedTodo')
        expect(await req.onTool!('chat_plan_update', {expectedVersion:0,title:'foreign'}, randomUUID())).toMatchObject({success:false})
        return 'ordinary reply'
      }
      expect(input.collaborationTemplate.id).toBe('research')
      expect(req.input).not.toContain('ROLE_ONLY_MARKER')
      if (input.message === 'simple') return 'answered without delegation'
      if (input.message === 'addition') {
        const {current} = await call(req,'chat_plan_read',{})
        expect(current).toMatchObject({version:1,title:'Compare A and B',steps:[{id:'part-a',state:'completed'}]})
        const resumed = await call(req,'assistant_message',{id:reviewer,message:'check sample B'})
        expect(resumed[0]).toMatchObject({assistantId:reviewer,result:{report:'same reviewer, new sample'}})
        await call(req,'chat_plan_update',{expectedVersion:current.version,upsert:[{id:'part-b',title:'Check sample B'}]})
        return 'original results and new requirement recorded'
      }
      expect(input.message).toBe('compare')
      const jobs = await call(req,'direct_delegate',{tasks:[
        {template:'experimenter',task:'collect',title:'Experiment',files:[]},
        {template:'reviewer',task:'check',title:'Review',files:[]},
      ]})
      expect(jobs).toHaveLength(2)
      expect(jobs.map((j:any)=>j.state)).toEqual(['completed','completed'])
      ;[experimenter,reviewer] = jobs.map((j:any)=>j.id)
      await call(req,'chat_plan_update',{expectedVersion:0,title:'Compare A and B',upsert:[{id:'part-a',title:'Inspect sample A',state:'completed',owner:'experimenter',refs:['sample-a']}]})
      return 'sample A complete'
    }
    if(input.followup==='check sample B'){
      expect(input.roleGuidance).toContain('ROLE_ONLY_MARKER')
      expect(req.threadId).toBeTruthy(); reopened = true
      return 'same reviewer, new sample'
    }
    if(input.source==='peer_agent') return 'peer message received'
    if(input.task==='temporary') return 'sample A'
    if(input.task==='collect'){
      const [child] = await call(req,'direct_delegate',{tasks:[{task:'temporary',files:[]}]})
      expect(child.result.report).toBe('sample A')
      await sent
      return 'kept raw sample A'
    }
    expect(input.task).toBe('check')
    expect(input.roleGuidance).toContain('ROLE_ONLY_MARKER')
    expect(req.model).toBe('review-model'); expect(req.options?.effort).toBe('low')
    const roster = await call(req,'assistant_message',{scope:'peer',list:true})
    expect(roster.peers).toHaveLength(1)
    await call(req,'assistant_message',{scope:'peer',id:roster.peers[0].id,message:'check the raw sample ID'})
    releasePeer()
    return 'reviewer sent evidence request'
  })
  const research = f.research
  const reviewRole = research.roles.find(r=>r.id==='reviewer')!
  Object.assign(reviewRole,{instructions: 'ROLE_ONLY_MARKER',model:'review-model',effort:'low',tools:['assistant_message','chat_plan_read']})
  await f.load(research)
  expect(f.requests).toHaveLength(0)
  await f.settle(await f.send('simple'))
  expect(f.requests.every(req=>req.role!=='subagent')).toBe(true)
  const run = await f.send('compare')
  await f.settle(run)
  const children = f.runtime.work.list('direct:'+run)
  expect(children.some(child=>child.agentId===experimenter && child.depth===1 && child.result)).toBe(true)
  expect(f.runtime.direct.assistants(run).some(agent=>agent.peerEvents?.some(event=>event.to===experimenter))).toBe(true)
  const other = await f.open()
  await f.settle(await f.send('ordinary',other))
  expect(await f.http(other)).not.toHaveProperty('sharedTodo')
  await f.restart()
  expect((await f.http(f.path)).sharedTodo).toMatchObject({version:1,title:'Compare A and B'})
  await f.settle(await f.send('addition'))
  expect(reopened).toBe(true)
  expect((await f.http(f.path)).sharedTodo.steps.map((s:any)=>s.id)).toEqual(['part-a','part-b'])
},15000)

it('switches and unloads during a retained role activation without replacing its instructions, Todo, or cancellation scope', async () => {
  let id = '', started = false, waitingForCancel = false, cancelled = false, current = ''
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const f = await chat(async req => {
    const input = JSON.parse(req.input)
    if(req.role==='subagent'){
      if(input.task==='wait'){
        expect(input.roleGuidance).toContain('draft-OLD')
        expect(await call(req,'chat_plan_update',{expectedVersion:0,title:'Original objective',upsert:[{id:'keep',title:'Prior result',state:'completed'}]})).toMatchObject({ok:true})
        started = true
        await gate
        const denied = await req.onTool!('chat_plan_update',{expectedVersion:1,title:'Stale role overwrote'},randomUUID())
        expect(denied.contentItems[0]?.text).toContain('todo_maintainer_required')
        return 'old activation finished'
      }
      if(input.task==='until-cancel'){
        waitingForCancel = true
        await new Promise<void>((_,reject) => req.signal!.addEventListener('abort',()=>{cancelled=true;reject(Error('stopped'))},{once:true}))
      }
      expect(input.followup).toBe('continue the original work')
      expect(input.roleGuidance).toContain('draft-OLD')
      expect(input.roleGuidance).not.toContain('draft-NEW')
      return 'retained original role'
    }
    current=input.collaborationTemplate?.id ?? 'ordinary'
    if(input.message==='start'){
      const [child]=await call(req,'direct_delegate',{tasks:[{template:'reviewer',task:'wait',files:[]}]})
      expect(child).toMatchObject({state:'completed',result:{report:'old activation finished'}})
      id=child.id
    }else if(input.message==='review'){
      expect(current).toBe('next')
      const [continued]=await call(req,'assistant_message',{id,message:'continue the original work'})
      expect(continued).toMatchObject({assistantId:id,result:{report:'retained original role'}})
    }else if(input.message==='stop'){
      await call(req,'direct_delegate',{tasks:[{task:'until-cancel',files:[]}]})
    }else{
      expect(current).toBe('ordinary')
      expect((await call(req,'chat_plan_read',{})).current).toMatchObject({version:1,title:'Original objective'})
    }
    return 'OK'
  })
  const first = structuredClone(f.research)
  const writer = first.roles.find(role=>role.id==='reviewer')!
  Object.assign(writer,{instructions:'draft-OLD', tools:['chat_plan_read','chat_plan_update']})
  first.todoMaintainer='reviewer'
  await f.load(first)
  const run=await f.send('start')
  await vi.waitFor(async()=>{await f.runtime.tick();expect(started).toBe(true)}, {timeout:5000,interval:20})
  const next=structuredClone(first)
  next.id='next'; next.todoMaintainer='main'
  next.roles.find(role=>role.id==='reviewer')!.instructions='draft-NEW'
  try { await f.load(next) } finally { release() }
  await f.settle(run)
  await f.settle(await f.send('review'))
  const cancellation=await f.send('stop')
  await vi.waitFor(async()=>{await f.runtime.tick();expect(waitingForCancel).toBe(true)}, {timeout:5000,interval:20})
  await f.http(f.path+'/collaboration-template','DELETE')
  expect(cancelled).toBe(false)
  expect(await f.http(f.path+'/cancel','POST',{runId:cancellation})).toMatchObject({cancelled:true})
  await vi.waitFor(()=>expect(cancelled).toBe(true))
  await f.settle(await f.send('ordinary'))
  const snapshot=await f.http(f.path)
  expect(snapshot.conversation).not.toHaveProperty('collaborationTemplate')
  expect(snapshot.sharedTodo).toMatchObject({version:1,steps:[{id:'keep',state:'completed'}]})
},15000)

it('keeps one role writer on prompt edits and prevents a revoked writer from reclaiming a reloaded template of the same version',async()=>{
  let edited=false,started=false, releaseEdit!:()=>void,releaseReload!:()=>void
  const writingAfterEdit = new Promise<void>(resolve=>{releaseEdit=resolve})
  const writingAfterReload = new Promise<void>(resolve=>{releaseReload=resolve})
  const f=await chat(async req=>{
    const input=JSON.parse(req.input)
    if(req.role!=='subagent'){
      const [child]=await call(req,'direct_delegate',{tasks:[{template:'planner',task:input.message,files:[]}]})
      expect(child.state).toBe('completed')
      return child.result.report
    }
    if(input.task==='first'){
      await call(req,'chat_plan_update',{expectedVersion:0,title:'Original'})
      started=true
      await writingAfterEdit
      // Editing the prompt (including without a version bump) preserves the owner's tenure.
      await call(req,'chat_plan_update',{expectedVersion:1,upsert:[{id:'basis',title:'Keep original data'}]})
      edited=true
      await writingAfterReload
      const blocked=await req.onTool!('chat_plan_update',{expectedVersion:2,title:'stale'},randomUUID())
      expect(blocked.success).toBe(false)
      expect(blocked.contentItems[0]?.text).toContain('todo_maintainer_required')
    }else{
      expect((await call(req,'chat_plan_read',{})).current).toMatchObject({version:2,title:'Original'})
      await call(req,'chat_plan_update',{expectedVersion:2,upsert:[{id:'basis',state:'completed'}]})
    }
    return 'recorded'
  })
  const template=structuredClone(f.research)
  template.todoMaintainer='planner'
  template.roles.find(r=>r.id==='planner')!.tools=['chat_plan_read','chat_plan_update']
  await f.load(template)
  const run=await f.send('first')
  try{
    await vi.waitFor(async()=>{await f.runtime.tick();expect(started).toBe(true)},{timeout:5000})
    template.roles.find(role=>role.id==='planner')!.instructions='Updated planner instructions.'
    await f.load(template)
    await f.observeChanges(async()=>{releaseEdit()},2)
    expect(edited).toBe(true)
    expect((await f.http(f.path)).sharedTodo.maintainerId).toBeTruthy()
    await f.http(f.path+'/collaboration-template','DELETE')
    const saved=(await f.http(f.path)).sharedTodo
    expect(saved.version).toBe(2)
    expect(saved.maintainerId).toBeUndefined()
    await f.load(template)
  }finally{releaseEdit();releaseReload()}
  await f.settle(run)
  await f.settle(await f.send('new owner'))
  expect((await f.http(f.path)).sharedTodo).toMatchObject({version:3,title:'Original',steps:[{id:'basis',state:'completed'}]})
},15000)
