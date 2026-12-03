import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runHarness, type ToolContext } from '#roppo-harness'
import { HarnessTurnStore } from '../src/backends/harness-turn-store.ts'
import { CodexModel } from '../plugins/backend-codex/model.ts'
import { runCodexDirect } from '../src/backends/codex-direct.ts'
import { BackendRegistry } from '../src/backends/registry.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Store } from '../src/store.ts'

it('runs native Direct calls through SDK validation, preserves full tool results and resumes the native thread', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'roppo-codex-core-')), store = new Store(join(cwd, 'state.sqlite'))
  const config = configSchema.parse({ stateDir: cwd, sources: [{id:'local', kind:'local', cwd, allowedActors:['owner']}] })
  const registry = new BackendRegistry(config, store)
  const result = {success:true, contentItems:[{type:'inputImage' as const, imageUrl:'data:image/png;base64,YQ=='}]}
  const execute = vi.fn(async () => result)
  const configurations: Parameters<NonNullable<ModelRequest['onConfiguration']>>[0][] = []
  const transport = vi.spyOn(CodexModel.prototype, 'run').mockImplementation(async request => {
    const threadId = request.threadId ?? 'native-session'
    request.onThread?.(threadId)
    request.onConfiguration?.({ requested: {}, sent: { model: 'native' } })
    if (!request.threadId) {
      const [invalid, valid] = await Promise.all([
        request.onTool!('read_artifact', {id:12}, 'invalid'),
        request.onTool!('read_artifact', {id:'proposal'}, 'valid'),
      ])
      expect(invalid.success).toBe(false)
      expect(valid).toEqual(result)
    }
    return {threadId, turnId:'turn', text:'final'}
  })
  try {
    const request: ModelRequest = {
      directTurn:true, managed:true, cwd, input:'read it', instructions:'', schema:{},
      tools:[{type:'function', name:'read_artifact', description:'Read a host proposal',
        inputSchema:{type:'object', properties:{id:{type:'string'}}, required:['id'], additionalProperties:false}}],
      onTool:execute, onConfiguration:value => configurations.push(value),
    }
    const first = await registry.run(request)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith('read_artifact', {id:'proposal'}, 'valid')
    const audit = configurations.at(-1)?.harnessAudit
    expect(audit?.status).toBe('completed')
    expect(configurations.at(-1)?.sent).toMatchObject({model:'native', harness:'roppo', harnessRunId:audit!.runId})
    expect(audit?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({type:'tool.rejected',data:expect.objectContaining({callId:'invalid'})}),
      expect.objectContaining({type:'tool.completed',data:expect.objectContaining({callId:'valid',success:true})}),
    ]))
    expect(JSON.stringify(audit)).not.toContain('base64')
    expect(store.get('backend-binding', first.threadId)).toMatchObject({id:'codex', harness:'builtin:roppo'})
    expect((await registry.run({...request, threadId:first.threadId})).threadId).toBe(first.threadId)
    expect(configurations.at(-1)?.harnessAudit?.runId).not.toBe(audit!.runId)
    const hosted = {sessionId:'conversation',runId:'single-request',taskId:'assistant',parentTaskId:'single-request'}
    await registry.run({...request,harnessTask:hosted})
    const receipt = configurations.at(-1)!
    expect(receipt.sent).toMatchObject({harnessMode:'native-codex',harnessRunId:hosted.runId})
    expect(receipt.harnessAudit).toMatchObject({...hosted,status:'completed',scope:'model-turn'})
    expect(receipt.harnessAudit!.events.every(event=>event.taskId===hosted.taskId)).toBe(true)
  } finally { transport.mockRestore(); store.close(); rmSync(cwd, {recursive:true, force:true}) }
})

it('interrupts a waiting native transport and closes the SDK run when Direct is cancelled', async () => {
  const cancel = new AbortController()
  let announce!: () => void
  const ready = new Promise<void>(ok => { announce = ok })
  let finalStatus: string | undefined
  const run = runCodexDirect({ async run(request) {
    request.onConfiguration?.({requested:{},sent:{}})
    announce()
    return await new Promise((_, reject) => request.signal!.addEventListener('abort', () => reject(Error('interrupted')), {once:true}))
  } }, {
    cwd:tmpdir(), instructions:'', input:'wait', schema:{}, signal:cancel.signal,
    onConfiguration:value => { finalStatus=value.harnessAudit?.status },
  }, 'codex')
  await ready
  cancel.abort()
  await expect(run).rejects.toThrow()
  expect(finalStatus).toBe('cancelled')
})

it('propagates a host-owned session and child task to SDK tools without attaching another session history', async () => {
  const task = {sessionId:'conversation', runId:'chat-run', taskId:'assistant', parentTaskId:'chat-run'}
  let observed: ToolContext | undefined
  const result = await runHarness({
    store: new HarnessTurnStore(() => {}, task),
    provider: {id:'model-api', async step({messages}) {
      return messages.at(-1)?.role === 'tool'
        ? {text:'done', calls:[]}
        : {text:'', calls:[{id:'tool-call', name:'observe', arguments:'{}'}]}
    }},
    requestId:'activation', principal:'owner', scopeKey:'workspace', prompt:'read',
    tools:[{name:'observe', description:'Record the task identity', effect:'read',
      inputSchema:{type:'object',properties:{},additionalProperties:false},
      async execute(_args, context) {observed = context; return {ok:true}}}],
  })
  expect(result).toMatchObject({runId:task.runId, taskId:task.taskId, sessionId:task.sessionId, status:'completed'})
  expect(observed).toMatchObject({runId:task.runId, taskId:task.taskId, sessionId:task.sessionId, scopeKey:'workspace'})
})
