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
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Store } from '../src/store.ts'
import { backupState, restoreState } from '../src/backup.ts'
import { webhookProtocol } from '../src/webhook-schema.ts'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { permissionCard } from '../src/chat-permissions.ts'
import { planChatHistory } from '../src/history-cleanup.ts'
import { fileDigest, searchFiles, searchInput } from '../src/direct-files.ts'
import { parseArgs } from '../src/terminal/main.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})
function fixture(
  perform?: (request: ModelRequest) => Promise<string>,
  extra: Record<string, unknown> | ((cwd: string) => Record<string, unknown>) = {}
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-direct-test-'))),
    cwd = join(root, 'project')
  mkdirSync(cwd)
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const config = configSchema.parse({
    stateDir: join(root, 'state'),
    port: 0,
    execution: { router: { mode: 'assessment' }, workers: [] },
    work: { sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'disabled', network: false },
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
  const c = h.chat.create('owner', undefined, 'direct')
  const send = (text: string, allowSubagents?: true, clientMessageId = randomUUID()) =>
    h.chat.send(c.id, 'owner', { text, allowSubagents, clientMessageId }).runId
  const state = (id: string) =>
    h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + id)
  async function wait(condition: () => boolean) {
    for (let i = 0; i < 700; i++) {
      await h.tick()
      if (condition()) return
      await new Promise((r) => setTimeout(r, 8))
    }
    throw Error(
      'Timed out waiting for direct turn: ' +
        JSON.stringify(h.store.db.prepare('SELECT kind,state,error FROM jobs').all())
    )
  }
  const settle = async (id: string) => {
    await wait(() => !['running', 'pending'].includes(String(state(id)?.state)))
    expect(state(id)).toMatchObject({ state: 'done' })
  }
  return { h, c, cwd, calls, send, settle, wait, state, close }
}
async function use(r: ModelRequest, name: string, args: unknown) {
  const result = await r.onTool!(name, args, randomUUID())
  if (!result.success) throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}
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
  const f=fixture(async r=>{
    const file=await use(r,'direct_read',{path:'prepared.txt'})
    expect(file.text).toContain('prepared once')
    return 'Workspace checked.'
  }, cwd=>({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',
    workspace:{mode:'directory',prepare:{command:'/bin/sh',args:['-c','echo "prepared once" >> prepared.txt']}}}]}))
  const [one,two]=await Promise.all([f.h.chat.prepareTerminal(f.c.id,'owner'),f.h.chat.prepareTerminal(f.c.id,'owner')])
  expect(one.cwd).toBe(two.cwd)
  expect(one.cwd).not.toBe(f.cwd)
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
    expect(r.tools?.some((t) => t.name === 'direct_delegate')).toBe(false)
    const denied = await r.onTool!(
      'direct_delegate',
      { tasks: [{ task: 'secret', files: [] }] },
      randomUUID()
    )
    expect(denied.success).toBe(false)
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
  expect(() => f.send('first', true, id)).toThrow('identity')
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
  f.h.chat.react(f.c.id, 'owner', { messageId: view.messages.at(-1)!.id, emoji: '👍', active: true })
  expect(f.h.store.list('chat-pending-reactions')).toHaveLength(0)
  expect(f.h.store.list('worker-assignment')).toHaveLength(0)
  expect(f.h.store.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='router'").get()?.n).toBe(0)
  expect(
    planChatHistory(f.h.store, f.h.config.stateDir, 'scope', 'op', Date.now(), [f.c.id]).sessions
  ).toContainEqual({ threadId: f.calls[1]!.threadId, cwd: f.cwd })
  expect(f.h.store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(26)
})
it('gives parallel assistants snapshots of uncommitted files and returns revision-bound proposals', async () => {
  const f = fixture(async (r) => {
    if (r.role === 'subagent') {
      expect(r.tools?.map((t) => t.name)).not.toContain('superagent_shell')
      expect(r.instructions).toContain('temporary assistant')
      expect(r.instructions).not.toMatch(/superagent_status|Lifecycle states|multi-agent workspace/)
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
it.runIf(process.platform === 'darwin')(
  'holds a real sandbox mutation for approval, delivers immutable bytes and cancels a pending approval',
  async () => {
    const f = fixture(async (r) => {
      if (JSON.parse(r.input).message === 'stop')
        await use(r, 'superagent_shell', { command: 'touch forbidden' })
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
        id = 'call-read',
        name = 'direct_read',
        input = { path: 'sample.txt' },
        text = 'Observed sample'
      let reply
      if (kind === 'openai-chat') {
        const message = first
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(input) } }]
            }
          : { role: 'assistant', content: text }
        reply = { choices: [{ finish_reason: first ? 'tool_calls' : 'stop', message }] }
      } else if (kind === 'openai-responses') {
        reply = {
          status: 'completed',
          output: [
            first
              ? { type: 'function_call', call_id: id, name, arguments: JSON.stringify(input) }
              : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
          ]
        }
      } else {
        reply = {
          stop_reason: first ? 'tool_use' : 'end_turn',
          content: [first ? { type: 'tool_use', id, name, input } : { type: 'text', text }]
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
    const f = fixture(undefined, {
      backends: { localapi: { kind, baseUrl: 'http://127.0.0.1:' + port + '/v1', model: 'fixture', defaults: { prompt: 'SHARED_PERSONA_CANARY' } } },
      execution: { backend: 'localapi', direct: { prompt: 'DIRECT_PROFILE_CANARY' }, router: { mode: 'client', prompt: 'TEAM_ROUTER_CANARY' }, workers: [] }
    })
    writeFileSync(join(f.cwd, 'sample.txt'), 'actual file body')
    await f.settle(f.send('inspect sample'))
    expect(bodies).toHaveLength(2)
    expect(bodies[0].response_format).toBeUndefined()
    for (const body of bodies) {
      const instructions = body.instructions ?? body.system ?? body.messages[0].content
      expect(instructions).toContain('general-purpose assistant')
      expect(instructions).toContain('DIRECT_PROFILE_CANARY')
      expect(instructions).not.toMatch(/SHARED_PERSONA_CANARY|TEAM_ROUTER_CANARY|superagent_status|Lifecycle states/)
      expect(JSON.stringify(body.tools)).not.toMatch(/superagent_status|direct_delegate/)
    }
    expect(JSON.stringify(bodies[1].messages ?? bodies[1].input)).toContain('actual file body')
    expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('Observed sample')
    expect(parseArgs(['--mode', 'direct', '--subagents', '-p', 'inspect'])).toMatchObject({
      mode: 'direct',
      subagents: true
    })
  }
)

it('lets the parent work during a background review and joins the exact snapshot report before replying', async () => {
  let unblock!: () => void
  const gate = new Promise<void>((resolve) => {
    unblock = resolve
  })
  const f = fixture(async (r) => {
    if (r.role === 'subagent') {
      await gate
      expect(JSON.parse(r.input).roleGuidance).toBe('Report the original version')
      return (await use(r, 'direct_read', { path: 'file.txt' })).text
    }
    const input = JSON.parse(r.input)
    if (!input.allowSubagents && !input.completed) return 'Independent follow-up'
    if (input.completed) {
      expect(input.completed[0].result.report).toBe('before')
      return 'review incorporated'
    }
    const [job] = await use(r, 'direct_delegate', {
      background: true,
      tasks: [{ task: 'Check original', template: 'review@1.0.0', files: ['file.txt'] }]
    })
    expect((await use(r, 'superagent_job', { action: 'read', id: job.id })).state).toBe('running')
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
it('restricts a planning turn, paginates all search matches, and binds a new model in a separate conversation', async () => {
  const f = fixture(async (r) => {
    expect(r.tools?.map((t) => t.name)).not.toContain('direct_edit')
    expect((await r.onTool!('superagent_shell', { command: 'echo forbidden' }, randomUUID())).success).toBe(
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
  const next = f.h.chat.chooseDirectModel(f.c.id, 'owner', { backendId: 'codex', model: 'a-different-model' })
  expect(next.id).not.toBe(f.c.id)
  expect(next.model).toBe('a-different-model')
  expect(f.h.chat.view(f.c.id, 'owner').messages.at(-1)?.text).toBe('plan')
  expect(f.h.chat.view(next.id, 'owner').messages).toHaveLength(0)
})
it('uses a granted stdio MCP tool and records its real result once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'direct-mcp-'))),
    log = join(root, 'calls.jsonl')
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const f = fixture(
    async (r) => {
      const tools = await use(r, 'superagent_tools', {})
      expect(JSON.stringify(tools)).toContain('echo')
      const input = { connection: 'docs', tool: 'echo', arguments: { text: 'direct MCP' }, requestId: 'one' }
      const reply = await r.onTool!('superagent_tool', input, 'first')
      expect(reply).toMatchObject({
        success: true,
        contentItems: [{ type: 'inputText', text: 'direct MCP' }, { type: 'inputText' }]
      })
      expect(await r.onTool!('superagent_tool', input, 'second')).toEqual(reply)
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
  expect(f.h.toolConnections.receipts()).toHaveLength(1)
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
    const f = fixture(async (r) => {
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
  const f = fixture(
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
  await f.settle(f.send('inspect'))
  await f.settle(f.send('continue'))
  expect(dirs[0]).toBe(dirs[1])
  expect(dirs[0]).not.toBe(f.cwd)
  expect(readFileSync(join(f.cwd, 'tracked.txt'), 'utf8')).toBe('from HEAD')
  expect(f.h.chat.view(f.c.id, 'owner').conversation.workspace).toBe(dirs[0])
})
it('pages retained receipts in the same Chat and refuses another conversation or an assistant', async () => {
  let receipt = ''
  const f = fixture(async (r) => {
    if (r.role === 'subagent') {
      expect((await r.onTool!('superagent_read', { resource: receipt }, randomUUID())).success).toBe(false)
    } else if (JSON.parse(r.input).message === 'read') {
      await use(r, 'direct_read', { path: 'value.txt' })
      const row = f.h.store.db
        .prepare(
          "SELECT id FROM records WHERE kind='model-tool-receipt' AND json_extract(body,'$.tool')='direct_read'"
        )
        .get()
      receipt = 'model-tool-receipt/' + row!.id
    } else if (JSON.parse(r.input).message === 'follow up') {
      expect((await use(r, 'superagent_read', { resource: receipt })).text).toContain('same Chat only')
      await use(r, 'direct_delegate', { tasks: [{ task: 'check isolation', files: [] }] })
    } else
      expect((await r.onTool!('superagent_read', { resource: receipt }, randomUUID())).success).toBe(false)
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

it('forks at a completed tool receipt with a fresh model session and the same live managed workspace', async () => {
  const f = fixture(async request => {
    const data = JSON.parse(request.input)
    if (data.message === 'inspect') {
      writeFileSync(join(request.cwd, 'note.txt'), 'as it was then')
      await use(request, 'direct_read', {path:'note.txt'})
      return 'reply after the selected receipt'
    }
    if (data.message === 'continue') return (await use(request, 'direct_read', {path:'note.txt'})).text
    return 'later reply'
  }, cwd => ({sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'directory'}}]}))
  await f.settle(f.send('inspect'))
  const point = f.h.chat.checkpoints(f.c.id,'owner').records.find(p=>p.tool?.name==='direct_read')!
  expect(point.tool?.receipt).toEqual({kind:'bytes',count:14})
  await f.settle(f.send('newer context is outside the fork'))
  const root = f.h.chat.workbenchRoot(f.c.id,'owner')
  writeFileSync(join(root,'note.txt'),'current uncommitted workspace contents')
  const operation = randomUUID()
  const fork = f.h.chat.forkCheckpoint(f.c.id,'owner',point.id,operation)
  expect(f.h.chat.forkCheckpoint(f.c.id,'owner',point.id,operation).id).toBe(fork.id)
  expect(fork.id).not.toBe(f.c.id)
  expect(fork.executionMode).toBe('direct')
  expect(f.h.chat.workbenchRoot(fork.id,'owner')).toBe(root)
  expect(f.h.chat.view(fork.id,'owner').messages).toEqual([])
  expect(f.h.chat.checkpoints(f.c.id,'owner').branches).toEqual([
    expect.objectContaining({id:fork.id,parent:point.id})
  ])
  expect(()=>f.h.chat.forkCheckpoint(f.c.id,'other',point.id,randomUUID())).toThrow()
  expect(()=>f.h.chat.forkCheckpoint(fork.id,'owner',point.id,randomUUID())).toThrow()
  expect(()=>f.h.chat.checkpointOrigin(fork.id,'other')).toThrow()
  const first = f.h.chat.checkpoints(f.c.id,'owner').records[0]!
  expect(()=>f.h.chat.forkCheckpoint(f.c.id,'owner',first.id,operation)).toThrow('another checkpoint')
  await f.settle(f.h.chat.send(fork.id,'owner',{text:'continue',clientMessageId:randomUUID()}).runId)
  const request=f.calls.at(-1)!
  expect(request.threadId).toBeUndefined()
  expect(request.cwd).toBe(root)
  const history=JSON.parse(request.input).checkpointContext.records
  expect(history.map((p:{text:string})=>p.text)).toEqual(['inspect','note.txt'])
  expect(f.h.chat.view(fork.id,'owner').messages.at(-1)?.text).toBe('current uncommitted workspace contents')
  const tip=f.h.chat.checkpoints(fork.id,'owner').records.at(-1)!
  const nested=f.h.chat.forkCheckpoint(fork.id,'owner',tip.id,randomUUID())
  const nestedOrigin=f.h.chat.checkpointOrigin(nested.id,'owner')!
  expect(nestedOrigin.records.map(p=>p.text)).toContain('inspect')
  expect(nestedOrigin.records.map(p=>p.text)).not.toContain('newer context is outside the fork')
  expect(f.h.chat.workbenchRoot(nested.id,'owner')).toBe(root)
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

it.each(['read', 'effect', 'new epoch', 'new tool grant', 'legacy', 'second crash'] as const)(
  'recovers interrupted direct turns from persisted execution evidence (%s)', async scenario => {
    let started = false
    const first = fixture(async request => {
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
    writeFileSync(join(first.cwd, 'note.txt'), 'evidence')
    const id = first.send('check the file')
    await first.wait(() => started)
    if (scenario === 'new epoch') first.h.chat.setApprovalMode('owner', 'full')
    if (scenario === 'new tool grant') {
      const settings = first.h.settings
      settings.save(settings.current().revision, { work: { ...first.h.config.work, network: true } })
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
      return { threadId: request.threadId!, turnId: randomUUID(), text: 'recovered' }
    } } })
    try {
      const state = () => restarted.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:' + id)?.state
      if (['effect', 'new epoch', 'new tool grant', 'legacy'].includes(scenario)) {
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
    expect(replies.map(message => message.text)).toEqual([answer])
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
      const expected = scenario === 'Codex final' ? 'done' : 'uncertain'
      await expect.poll(() => next.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+id)?.state).toBe(expected)
      const view = next.chat.view(first.c.id,'owner')
      if (scenario === 'Codex final') expect(view.messages.at(-1)?.text).toBe('Final text')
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
