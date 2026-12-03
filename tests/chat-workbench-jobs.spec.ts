import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import { resourcePage } from '../src/execution-limits.ts'
import { Runtime } from '../src/runtime.ts'
import { preparePersonalSetup } from '../src/personal-setup.ts'
import { serve } from '../src/server.ts'
import type { WorkItem } from '../src/work.ts'

it('returns only retained shell commands for the authenticated Direct conversation over a read-only API', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-workbench-')))
  const cwd = join(dir, 'project')
  mkdirSync(cwd)
  const h = new Runtime(configSchema.parse({
    stateDir: join(dir, 'state'), port: 0, work: { sandboxDriver: 'disabled' },
    execution: { router: { mode: 'assessment' }, workers: [] },
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'] }],
  }), { model: { async run() { return { threadId: randomUUID(), turnId: randomUUID(), text: 'done' } } } })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    server = await serve(h)
    const owner = 'local-operator'
    const chat = h.chat.create(owner, undefined, 'direct')
    const other = h.chat.create(owner, undefined, 'direct')
    const run = h.chat.send(chat.id, owner, { text: 'Check a command', clientMessageId: randomUUID() }).runId
    const url = (conversation: string) => server!.url + '/api/chat/conversations/' + conversation + '/workbench/jobs'
    const headers = { authorization: 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim() }
    const ticketId = 'direct:' + run
    const shell = (tool: string, command: string) => {
      const id = randomUUID(), action = randomUUID()
      const job: WorkItem = { id, cwd, ticketId, assignmentId: run, command, kind: 'shell', sandbox: 'read-only',
        createdAt: Date.now(), state: 'failed', notify: 'auto', exitCode: 7, error: 'exit 7', depth: 0 }
      h.store.put('work', id, job)
      h.store.put('chat-permission', action, { id: action, actor: { conversationId: chat.id, runId: run },
        tool, args: { command }, facts: { command }, phase: 'complete', createdAt: job.createdAt })
      h.store.put('work-request', ticketId + ':' + run + ':root:' + action, id)
      return id
    }
    const id = shell('superagent_shell', 'exit 7')
    const edit = shell('direct_edit', 'internal edit implementation')
    const output = 'x'.repeat(resourcePage.defaultCharacters) + '结尾'
    writeFileSync(join(h.work.directory, id + '.output'), output)
    expect((await fetch(url(chat.id))).status).toBe(401)
    expect((await fetch(url(chat.id), { method: 'POST', headers })).status).toBe(405)
    const first = await fetch(url(chat.id), { headers })
    expect(first.status).toBe(200)
    const data = await first.json() as ReturnType<typeof h.chat.workbenchJobs>
    expect(data.jobs.map(job => job.id)).toEqual([id])
    expect(data.selected).toMatchObject({ id, state: 'failed', exitCode: 7, error: 'exit 7', nextOffset: resourcePage.defaultCharacters })
    expect(data.selected).not.toHaveProperty('cwd')
    const next = await fetch(url(chat.id) + '?jobId=' + id + '&offset=' + data.selected?.nextOffset, { headers })
    expect(await next.json()).toMatchObject({ selected: { output: '结尾', nextOffset: null } })
    expect((await fetch(url(chat.id) + '?jobId=' + edit, { headers })).status).toBe(404)
    expect((await fetch(url(other.id) + '?jobId=' + id, { headers })).status).toBe(404)
    expect((await fetch(url(chat.id) + '?offset=-1', { headers })).status).toBe(400)
    expect(h.store.get<WorkItem>('work', id)?.notify).toBe('auto')
    h.store.put('router-cancelled', run, { at: Date.now() })
    expect((await fetch(url(chat.id) + '?jobId=' + id, { headers })).status).toBe(404)
  } finally {
    if (server) await server.shutdown()
    else await h.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  'shows user commands and hides managed edits in Team HTTP history, including jobs retained before shellTool', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-team-job-history-')))
    const config = preparePersonalSetup(dir).config
    config.execution.workers = [{ id: 'builder', backend: 'codex' }]
    const command = 'node -e "process.stdout.write(\'normal output\')"'
    let shellId = '', editId = '', problem: unknown, finished = false
    const host = new Runtime(config, { model: { async run(request) {
      const threadId = request.threadId ?? randomUUID(), turnId = randomUUID()
      request.onThread?.(threadId)
      if (request.role !== 'worker') return { threadId, turnId, text: '{"reply":""}' }
      try {
        const call = async (name: string, args: object) => {
          const reply = await request.onTool!(name, args, randomUUID())
          expect(reply.success, reply.contentItems[0]?.text).toBe(true)
          return JSON.parse(reply.contentItems[0]!.text!)
        }
        editId = (await call('direct_edit', {
          path: 'notes.txt', revision: 'new', oldText: '', newText: 'private edit payload',
        })).id
        shellId = (await call('superagent_shell', { command, requestId: randomUUID() })).id
      } catch (error) { problem = error } finally { finished = true }
      return { threadId, turnId, text: JSON.stringify({ state: 'waiting', summary: 'Done', reply: '', question: null, handbacks: [], appliedChatInputs: [] }) }
    } } })
    let server: Awaited<ReturnType<typeof serve>> | undefined
    try {
      server = await serve(host)
      const owner = 'local-operator', chat = host.chat.create(owner, undefined, 'team')
      host.chat.setApprovalMode(owner, 'full')
      const { runId } = host.chat.send(chat.id, owner, { text: 'Edit my notes and run a command.', clientMessageId: randomUUID() })
      const discussion = 'local:chat:' + chat.id, trigger = host.store.triggers.get(runId)!
      const scoped = host.scopes.context(trigger, discussion)
      await host.manager.call({ action: 'assign', id: 'builder', text: 'Edit notes and check the command.', revision: 0, requestId: 'assign' },
        { trigger, discussion, scoped, manifest: scoped && host.memory.build(scoped, {}, 'codex').manifest })
      await expect.poll(async () => { await host.tick(); return finished }, { timeout: 12000, interval: 15 }).toBe(true)
      if (problem) throw problem
      expect(readFileSync(join(config.sources[0]!.cwd, 'notes.txt'), 'utf8')).toBe('private edit payload')
      const edit = host.store.get<WorkItem>('work', editId)!, shell = host.store.get<WorkItem>('work', shellId)!
      expect(edit.shellTool).toBe('direct_edit')
      expect(shell.shellTool).toBe('superagent_shell')
      const url = server.url + '/api/chat/conversations/' + chat.id + '/workbench/jobs'
      const headers = { authorization: 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim() }
      const assertPage = async () => {
        const response = await fetch(url, { headers })
        expect(response.status).toBe(200)
        const page = await response.json() as ReturnType<typeof host.chat.workbenchJobs>
        expect(page.jobs.map(job => job.id)).toEqual([shellId])
        expect(page.selected).toMatchObject({ id: shellId, command, output: 'normal output' })
        expect((await fetch(url + '?jobId=' + editId, { headers })).status).toBe(404)
      }
      await assertPage()
      // Recreate the retained pre-discriminator format, preserving the real durable request/permission links.
      for (const { shellTool, ...legacy } of [edit, shell]) host.store.put('work', legacy.id, legacy)
      await assertPage()
      // Some legacy commands ran directly, using the caller's request key without an approval row.
      const link = host.store.db.prepare("SELECT id FROM records WHERE kind='work-request' AND body=?").get(JSON.stringify(shellId))!
      host.store.db.prepare("UPDATE records SET id=? WHERE kind='work-request' AND id=?").run(
        [shell.ticketId, shell.assignmentId, 'root', randomUUID()].join(':'), String(link.id))
      await assertPage()
      const approval = host.permissions.forChat(chat.id).find(action => action.tool === 'direct_edit')!
      host.store.db.prepare("DELETE FROM records WHERE kind='chat-permission' AND id=?").run(approval.id)
      await assertPage()
    } finally {
      if (server) await server.shutdown()
      else await host.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20000
)
