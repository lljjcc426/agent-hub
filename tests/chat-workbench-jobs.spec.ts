import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import { resourcePage } from '../src/execution-limits.ts'
import { Runtime } from '../src/runtime.ts'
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
