import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import { BackendRegistry } from '../src/backends/registry.ts'
import { Store } from '../src/store.ts'
import type { HarnessTurnAudit } from '../src/backends/harness-turn-store.ts'

it('preserves the ordered run audit and acknowledged write across an abrupt host exit, then purges both histories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roppo-harness-audit-'))
  const secret = randomUUID(),
    endpoint = '/v1/chat/completions'
  let requests = 0,
    ready!: () => void,
    failed!: (error: Error) => void
  const observed = new Promise<void>((ok, no) => {
    ready = ok
    failed = no
  })
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url !== endpoint) {
      res.writeHead(404).end()
      return
    }
    const index = ++requests
    if (index === 2) {
      if (body.includes('WRITE_RECEIPT_')) ready()
      else failed(Error('Host did not send the write receipt'))
      return
    }
    if (index === 3 && !body.includes('WRITE_RECEIPT_')) {
      res.writeHead(400).end()
      return
    }
    const message =
      index === 1
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'append-once', type: 'function', function: { name: 'append_line', arguments: '{}' } },
            ],
          }
        : { role: 'assistant', content: 'done' }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(
        JSON.stringify({
          choices: [{ message, finish_reason: index === 1 ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
        }),
      )
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const config = configSchema.parse({
    stateDir: root,
    execution: { backend: 'api' },
    backends: {
      api: {
        kind: 'openai-chat',
        model: 'fixture',
        baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
      },
    },
    sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['owner'] }],
  })
  const db = join(root, 'turns.sqlite'),
    file = join(root, 'effect.txt')
  const request = {
    cwd: root,
    directTurn: true,
    instructions: 'Return the receipt.',
    input: 'PRIVATE_PROMPT_' + secret,
    schema: { type: 'string' },
    tools: [
      {
        type: 'function' as const,
        name: 'append_line',
        description: 'Append one line',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  }
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
  import {appendFileSync} from 'node:fs'
  import {configSchema} from './src/config.ts'
  import {BackendRegistry} from './src/backends/registry.ts'
  import {Store} from './src/store.ts'
  const {db,config,request,file,secret}=JSON.parse(process.argv[1])
  const host=new BackendRegistry(configSchema.parse(config),new Store(db))
  await host.run({...request,onTool:async()=>{appendFileSync(file,'write\\n');return {success:true,contentItems:[{type:'inputText',text:'WRITE_RECEIPT_'+secret}]}}})
 `,
      JSON.stringify({ db, config, request, file, secret }),
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  child.on('error', failed)
  child.once('exit', (code) => {
    if (requests < 2) failed(Error('Writer exited ' + code + ': ' + stderr))
  })
  const exit = once(child, 'exit')
  let store: Store | undefined
  let timeout: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      observed,
      new Promise<void>((_, no) => {
        timeout = setTimeout(() => no(Error('No confirmed write before timeout: ' + stderr)), 15000)
      }),
    ])
    child.kill('SIGKILL')
    await exit
    store = new Store(db)
    const [binding] = store.list<{ id: string }>('backend-thread')
    const host = new BackendRegistry(config, store!),
      thread = binding!.id
    const old = (await host.history(thread, root)).turns[0]!.harnessAudit as HarnessTurnAudit
    expect(old.status).toBe('running')
    expect(old.events.map((e) => e.sequence)).toEqual(old.events.map((_, i) => i + 1))
    expect(old.events.map((e) => e.type)).toEqual([
      'run.started',
      'task.started',
      'model.started',
      'model.completed',
      'tool.started',
      'tool.completed',
      'model.started',
    ])
    expect(old.events.find((e) => e.type === 'model.completed')?.data.usage).toEqual({
      inputTokens: 12,
      outputTokens: 3,
      totalTokens: 15,
    })
    expect(old.events.find((e) => e.type === 'tool.completed')?.data).toMatchObject({
      callId: 'append-once',
      name: 'append_line',
      success: true,
    })
    expect(JSON.stringify(old)).not.toContain(secret)
    const result = await host.run({
      ...request,
      input: 'Continue with the confirmed write.',
      threadId: thread,
      onTool: async () => {
        throw Error('Retried a confirmed write')
      },
    })
    expect(result.text).toBe('done')
    expect(readFileSync(file, 'utf8')).toBe('write\n')
    expect(requests).toBe(3)
    const [first, next] = (await host.history(thread, root)).turns
    expect(first.harnessAudit).toEqual({ ...old, interruptedAt: expect.any(Number) })
    expect(next.harnessAudit.runId).not.toBe(old.runId)
    expect(next.harnessAudit).toMatchObject({
      status: 'completed',
      events: expect.arrayContaining([
        {
          type: 'run.completed',
          taskId: next.harnessAudit.runId,
          sequence: 6,
          observedAt: expect.any(Number),
          data: {},
        },
      ]),
    })
    expect(await host.purge(thread, root)).toMatchObject({ local: 'verified' })
    expect(JSON.stringify(store!.get('backend-thread', thread))).not.toContain(old.runId)
    await expect(host.history(thread, root)).rejects.toThrow(/deletion/)
  } finally {
    if (timeout) clearTimeout(timeout)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await exit
    }
    server.closeAllConnections()
    await new Promise<void>((ok) => server.close(() => ok()))
    store?.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 25000)
