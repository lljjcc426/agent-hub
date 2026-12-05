import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { ChatPermissions, permissionCard, type PermissionActor } from '../src/chat-permissions.ts'
import { Store } from '../src/store.ts'
import { backupState, restoreState } from '../src/backup.ts'
import { planChatHistory } from '../src/history-cleanup.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

function project() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-shell-')))
  cleanups.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function direct(model: (request: ModelRequest) => Promise<string>) {
  const root = project(), cwd = join(root, 'project')
  mkdirSync(cwd)
  const config = configSchema.parse({
    stateDir: join(root, 'state'), port: 0, execution: { router: { mode: 'assessment' }, workers: [] },
    work: { sandboxDriver: 'disabled', network: true },
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'], sandbox: 'workspace-write', workspace: { mode: 'source' } }]
  })
  const host = new Runtime(config, { model: { async run(request) {
    const threadId = request.threadId ?? randomUUID()
    request.onThread?.(threadId)
    return { threadId, turnId: randomUUID(), text: await model(request) }
  } } })
  cleanups.push(() => host.close())
  const conversation = host.chat.create('owner', {cwd, sourceId:'local'}, 'direct')
  async function finish() {
    const { runId } = host.chat.send(conversation.id, 'owner', { text: 'check', clientMessageId: randomUUID() })
    const saved = () => host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + runId)
    await expect.poll(async () => {
      await host.tick()
      for (const a of host.permissions.forChat(conversation.id))
        if (a.phase === 'pending') host.chat.answerApproval(conversation.id, 'owner', a.id, 'accept')
      return saved()?.state
    }, { timeout: 18000, interval: 20 }).toMatch(/done|failed|uncertain|cancelled/)
    expect(saved()?.state, String(saved()?.error)).toBe('done')
  }
  return { cwd, host, conversation, finish }
}

async function tool(r: ModelRequest, name: string, args: object, callId: string) {
  const reply = await r.onTool!(name, args, callId)
  return { success: reply.success, body: JSON.parse(reply.contentItems[0]!.text!) }
}

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  'reruns a completed local check after a real edit while both earlier call IDs replay their own job', async () => {
    const f = direct(async r => {
      const args = { command: 'node check.cjs' }
      const old = await tool(r, 'workspace_shell', args, 'first')
      expect(old).toMatchObject({ success: false, body: { exitCode: 1, state: 'failed' } })
      const file = await tool(r, 'direct_read', { path: 'value' }, 'read')
      const edit = await tool(r, 'direct_edit', { path: 'value', revision: file.body.revision, oldText: '41', newText: '42' }, 'edit')
      expect(edit.body.exitCode).toBe(0)
      const fresh = await tool(r, 'workspace_shell', args, 'second')
      expect(fresh).toMatchObject({ success: true, body: { state: 'completed', exitCode: 0 } })
      expect(fresh.body.id).not.toBe(old.body.id)
      expect(await tool(r, 'workspace_shell', args, 'first')).toEqual(old)
      expect(await tool(r, 'workspace_shell', args, 'second')).toEqual(fresh)
      const changed = await r.onTool!('workspace_shell', { command: 'echo changed' }, 'second')
      expect(changed.success).toBe(false)
      return 'verified'
    })
    writeFileSync(join(f.cwd, 'check.cjs'), "process.exit(require('node:fs').readFileSync('value', 'utf8') === '42' ? 0 : 1)")
    writeFileSync(join(f.cwd, 'value'), '41')
    await f.finish()
    expect(readFileSync(join(f.host.chat.workbenchRoot(f.conversation.id,'owner'), 'value'), 'utf8')).toBe('42')
    expect(readFileSync(join(f.cwd,'value'),'utf8')).toBe('41')
    expect(f.host.work.list()).toHaveLength(3)
    expect(f.host.permissions.forChat(f.conversation.id).filter(a => a.tool === 'workspace_shell'))
      .toMatchObject([{ automatic: false, approved: true }, { automatic: false, approved: true }])
  }, 25000)

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  'can inspect and stop a running command, wait for its sibling, and join an uncollected command before replying', async () => {
    const f = direct(async r => {
      const input = JSON.parse(r.input)
      if (input.commands) {
        expect(input.completed).toEqual([])
        expect(input.commands).toMatchObject([{ state: 'completed', exitCode: 0, outputCharacters: 8006 }])
        expect(input.commands[0].outputTail).toMatchObject({offset:5958,text:expect.stringMatching(/joined$/)})
        return 'joined'
      }
      const start = async (command: string, id: string, outputMode?: 'summary') =>
        (await tool(r, 'workspace_shell', { command, yieldMs: 0, outputMode }, id)).body
      const sleeper = await start('while [ ! -f stop-gate ]; do sleep 0.05; done', 'sleep')
      expect(sleeper.state).toMatch(/starting|running/)
      const check = await start('printf ready', 'check')
      const read = await tool(r, 'job_control', { id: sleeper.id, action: 'read' }, 'read')
      expect(read.body.state).toMatch(/starting|running/)
      const waited = await tool(r, 'job_control', { id: check.id, action: 'wait', yieldMs: 5000 }, 'wait')
      expect(waited.body).toMatchObject({ state: 'completed', output: 'ready', exitCode: 0 })
      const replay = await tool(r, 'workspace_shell', {command:'printf ready',yieldMs:0}, 'check')
      expect(replay.body).toMatchObject({id:check.id,state:'completed',output:'ready',exitCode:0})
      const stop = await tool(r, 'job_control', { id: sleeper.id, action: 'stop' }, 'stop')
      expect(stop.body.state).toBe('cancelled')
      const command = "while [ ! -f join-gate ]; do sleep 0.05; done; node -e \"process.stdout.write('x'.repeat(8000)+'joined')\""
      expect((await start(command, 'join', 'summary')).state).toMatch(/starting|running/)
      writeFileSync(join(f.host.chat.workbenchRoot(f.conversation.id,'owner'), 'join-gate'), '')
      return 'provisional'
    })
    f.host.chat.setApprovalMode('owner', 'full')
    await f.finish()
    expect(f.host.chat.view(f.conversation.id, 'owner').messages.at(-1)?.text).toBe('joined')
    const cleanup = planChatHistory(f.host.store, f.host.config.stateDir, 'scope', 'delete', Date.now(), [f.conversation.id])
    expect(cleanup.records.filter(([kind]) => kind === 'chat-shell-call')).toHaveLength(3)
  }, 25000)

it('binds external effects, outstanding decisions and unknown outcomes across new call IDs', async () => {
  const store = new Store(join(project(), 'state.db'))
  cleanups.push(() => store.close())
  const permissions = new ChatPermissions(store)
  const actor: PermissionActor = { conversationId: 'c', runId: 'r', triggerId: 'r', ticketId: 'w', workerId: 'worker', mode: 'ask' }
  const args = { command: 'do work', access: 'network' }, facts = { command: 'do work', access: 'network' }
  let executions = 0
  const perform = async () => {
    executions++
    store.put('work', 'w1', { ticketId: 'w', state: 'completed', exitCode: 0 })
    return { success: true, contentItems: [{ type: 'inputText' as const, text: JSON.stringify({ id: 'w1', state: 'completed', exitCode: 0 }) }] }
  }
  const run = (callId: string) => permissions.run(actor, 'workspace_shell', args, facts, perform, undefined, undefined, callId)
  const pending = await run('first')
  const id = JSON.parse(pending.contentItems[0]!.text!).id
  expect(await run('pending-retry')).toEqual(pending)
  permissions.decide(id, true, () => {})
  const executed = await run('first')
  expect(await run('second')).toEqual(executed)
  expect(executions).toBe(1)
  const local = (key: string) => permissions.run(actor, 'workspace_shell', {command:'local'}, {command:'local'}, perform, undefined, undefined, key)
  const proposal = await local('local1')
  const lid = JSON.parse(proposal.contentItems[0]!.text!).id
  permissions.decide(lid, false, () => {})
  expect((await local('local2')).permission).toBe('denied')
  store.put('chat-permission',lid,{...permissions.get(lid)!,phase:'uncertain'})
  expect((await local('local3')).permission).toBe('uncertain')
  expect(permissionCard(permissions.get(id)!, store).executionState).toBe('complete')
})

it('reserves competing calls once, retains legacy receipts, and rolls back a partial SQLite reservation', async () => {
  const store = new Store(join(project(), 'state.db'))
  cleanups.push(() => store.close())
  const p = new ChatPermissions(store)
  const actor: PermissionActor = {conversationId:'c',runId:'turn',triggerId:'turn',workerId:'worker',mode:'full'}
  const args={command:'check'}, facts={command:'check',cwd:'/workspace'}
  let count=0
  const perform=async () => {
    const id='job'+(++count)
    store.put('work',id,{ticketId:'direct:turn',state:'completed',exitCode:0})
    return {success:true,contentItems:[{type:'inputText' as const,text:JSON.stringify({id,state:'completed',exitCode:0})}]}
  }
  const run = (id?:string) => p.run(actor,'workspace_shell',args,facts,perform,undefined,undefined,id)
  const legacy = await run()
  expect(await run('legacy-retry')).toEqual(legacy)
  // A failure while writing the successor approval must leave no alias or moved head.
  store.db.exec("CREATE TEMP TRIGGER fail_claim BEFORE INSERT ON records WHEN NEW.kind='chat-permission' AND NEW.id != (SELECT id FROM records WHERE kind='chat-permission' LIMIT 1) BEGIN SELECT RAISE(ABORT,'fault'); END")
  await expect(run('fresh')).rejects.toThrow('fault')
  expect(store.list('chat-shell-call')).toHaveLength(1)
  expect(p.forChat('c')[0]!.latestShellAction).toBe(p.forChat('c')[0]!.id)
  store.db.exec('DROP TRIGGER fail_claim')
  const [fresh, concurrent] = await Promise.all([run('fresh'), run('concurrent')])
  expect(JSON.parse(concurrent.contentItems[0]!.text!).permission).toBe('executing')
  expect(await run('concurrent')).toEqual(fresh)
  expect(count).toBe(2)
})

it('preserves shell invocation aliases and their decisions when restoring a backup', async () => {
  const root = project(), config = configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
  const path=join(config.stateDir,'state.sqlite')
  const first=new Store(path)
  first.close()
  await backupState(config,join(root,'before'))
  const store=new Store(path), permissions=new ChatPermissions(store)
  const actor:PermissionActor={conversationId:'c',runId:'r',triggerId:'r',ticketId:'worker',workerId:'worker',mode:'ask'}
  const call = () => permissions.run(actor,'workspace_shell',{command:'check'},{command:'check'},async()=>{throw Error('Not approved')},undefined,undefined,'call')
  const pending=await call()
  store.close()
  await expect(restoreState(config,join(root,'before'))).rejects.toThrow('Shell invocation receipts advanced')
  await backupState(config,join(root,'with-alias'))
  expect((await restoreState(config,join(root,'with-alias'))).restored).toBe(true)
  const reopened=new Store(path)
  try {
    const p = new ChatPermissions(reopened)
    p.decide(JSON.parse(pending.contentItems[0]!.text!).id, false, () => {})
    expect(reopened.list('chat-shell-call')).toHaveLength(1)
  } finally {reopened.close()}
  await expect(restoreState(config,join(root,'with-alias'))).rejects.toThrow('Shell invocation receipts advanced')
})

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  'honors the same invocation contract through the personal Chat Worker entry point', async () => {
    const root = project(), cwd = join(root, 'project')
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'value'), 'before')
    const config = configSchema.parse({
      stateDir: join(root, 'state'), port: 0,
      work: { sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap', network: false },
      execution: { router: { mode: 'host' }, management: { enabled: true }, workers: [{ id: 'research', label: 'Research', backend: 'codex' }] },
      sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'], sandbox: 'workspace-write', workspace: { mode: 'source' } }]
    })
    const outputs: string[] = [], jobs: string[] = []
    let started = false
    const host = new Runtime(config, { model: { async run(r) {
      const threadId = r.threadId ?? randomUUID(), turnId = randomUUID()
      r.onThread?.(threadId)
      r.onTurn?.(turnId)
      if (r.role === 'worker') {
        if (!started) {
          started = true
          const shell = async (command: string, requestId: string) => {
            const res = await tool(r, 'workspace_shell', { command, access: 'write', requestId }, randomUUID())
            return res.body
          }
          for (const [command, requestId] of [['cat value','first'],['printf after > value','edit'],['cat value','second'],['cat value','first']] as const) {
            const result = await shell(command, requestId)
            outputs.push(result.output)
            jobs.push(result.id)
          }
        }
        return { threadId, turnId, text: JSON.stringify({state:'ready',summary:'Checked',reply:'Checked',question:null,askedBy:null,handbacks:[]}) }
      }
      const input = JSON.parse(r.input)
      if (input.kind === 'user_message') await r.onTool!('worker_manage', {
        action:'assign',id:'research',revision:0,requestId:input.trigger.id,text:'Check the workspace'
      }, 'assign')
      return { threadId, turnId, text: JSON.stringify({reply:'Checked.'}) }
    } } })
    cleanups.push(() => host.close())
    const chat = host.chat.create('owner')
    host.chat.setApprovalMode('owner', 'full')
    host.chat.send(chat.id, 'owner', { text:'Check', clientMessageId:randomUUID() })
    await expect.poll(async () => {
      await host.tick()
      return outputs.length
    }, {timeout:15000,interval:20}).toBe(4)
    expect(outputs).toEqual(['before', '', 'after', 'before'])
    expect(jobs[0]).toBe(jobs[3])
    expect(new Set(jobs).size).toBe(3)
    expect(readFileSync(join(cwd, 'value'), 'utf8')).toBe('after')
  }, 25000)
