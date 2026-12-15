import {
  ConnectorManager,
  InFlight,
  createToolSchemaCompiler,
  ToolNotExecutedError,
  type ConnectorScope,
  type Json,
  type JsonObject,
  type ToolContext,
} from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import type { WorkOwner, WorkItem } from '../work.ts'
import type { ToolResult } from '../chat-permissions.ts'
import { bodyDigest, stableDigest } from '../sources.ts'
import { maxMcpResultBytes, maxWireBytes } from '../execution-limits.ts'
import type { connectorJournal } from '../connector-records.ts'
import type { ConnectorAccess, ConnectorCall } from '../direct-mcp.ts'
import { observeDirectAccess } from '../direct-tool-results.ts'
import { GithubError } from '../github-errors.ts'
import { containsAppAccess } from './visibility.ts'
import { suggestedAppRead } from './resource-hints.ts'
import { AppThreadEvidence } from './thread-evidence.ts'
import type { AppConnection } from './contract.ts'
import { officeConnection } from './office-word.ts'
import { isOfficeConnection, officeContract, officeKinds } from './office-operations.ts'
import { sshConnections } from './ssh.ts'

type Action = AppConnection['tools'][number]
interface BoundApp {
  resource: string
  generation: string
  provider: AppConnection
  scope: ConnectorScope
  signal: AbortSignal
  local: boolean
  actions: Map<string, { definition: Action; inputSchema: JsonObject; revision: string }>
}
const rejected = () => new ToolNotExecutedError('The connected app or its task grant changed')
const compile = createToolSchemaCompiler()
const reply = (value: Json, success = true): ToolResult => ({
  success,
  contentItems: [{ type: 'inputText', text: JSON.stringify(value) }],
})

/** Task-local catalog and coalescing. The host supplies accounts, the Harness scopes all execution. */
export class AppSession {
  readonly thread: AppThreadEvidence
  private readonly verifications = new InFlight<void>()
  private readonly bound = new Map<string, BoundApp>()
  private readonly devices: ReturnType<typeof sshConnections>[number]['device'][] = []
  constructor(
    private readonly host: Runtime,
    private readonly owner: WorkOwner,
    private readonly principal: string,
    private readonly receipts: ReturnType<typeof connectorJournal>,
    private readonly lifetime: AbortSignal,
  ) {
    this.thread = new AppThreadEvidence(host.store)
    for (const kind of officeKinds) {
      const office = officeConnection(host, owner, principal, kind)
      if (office) this.bind('app:' + office.id, officeContract(kind).name + ' files', office.revision, office, lifetime, true)
    }
    if (owner.network === false || !host.config.work.network) return
    for (const { id, label, provider, signal, device } of sshConnections(host, principal)) {
      this.bind(id, label, provider.revision, provider, signal, false)
      this.devices.push(device)
    }
    for (const { grant, provider, signal, isCurrent } of host.connectedApps.openAll(principal))
      this.bind(grant.id, grant.resource, grant.generation, provider, signal, false, isCurrent)
  }
  private bind(id: string, resource: string, generation: string, provider: AppConnection, signal: AbortSignal, local: boolean, isCurrent = provider.isCurrent) {
    const manager = new ConnectorManager()
    const revision = stableDigest([generation, provider.revision])
    manager.register({ ...provider, revision, isCurrent })
    const scope = manager.bind(this.principal, provider.tools.map(tool => ({ connection: provider.id, tool: tool.name })))
    const actions = new Map(provider.tools.map(definition => [
      definition.name,
      { definition, inputSchema: definition.inputSchema,
        revision: stableDigest([revision, definition.name, definition.effect, definition.inputSchema]) }
    ]))
    this.bound.set(id, { resource, generation, provider, scope, actions, signal, local })
  }
  get size() {
    return this.bound.size
  }
  suggest(text: string) {
    const targets = [...this.bound]
      .filter(([, v]) => !v.signal.aborted)
      .map(([connection, app]) => ({ connection, ...app }))
    const hint = suggestedAppRead(text, targets)
    if (!hint) return
    try {
      this.pin(hint)
      return hint
    } catch {
      return
    }
  }
  label(id: string) {
    return this.bound.get(id)?.resource.slice(0, 160)
  }
  remoteDevices() {
    return this.devices.filter(device => this.bound.get(device.connection)?.provider.isCurrent?.())
  }
  entries(): [string, string[]][] {
    return [...this.bound]
      .filter(([, app]) => (app.local || this.host.config.work.network) && !app.signal.aborted && (app.provider.isCurrent?.() ?? true))
      .map(([id, app]) => [id, [...app.actions.keys()]])
  }
  catalog(id: string) {
    const app = this.bound.get(id)
    if (!app) throw rejected()
    app.scope.assertCurrent()
    return app
  }
  prepare(connection: string, tool: string) {
    if (!this.host.direct.toolAllowed(this.owner, 'connector_tool_call')) throw rejected()
    const app = this.catalog(connection),
      action = app.actions.get(tool)
    if (!action) throw new ToolNotExecutedError('Action is outside the app grant')
    const accepts = compile(action.inputSchema)
    return { app, action, readOnly: action.definition.effect === 'read', revision: action.revision, accepts }
  }
  pin(input: { connection: string; tool: string; arguments: JsonObject }) {
    const { action, readOnly, accepts } = this.prepare(input.connection, input.tool)
    if (!readOnly || !accepts(input.arguments))
      throw new ToolNotExecutedError('Only valid fixed reads can be delegated')
    return { ...input, revision: action.revision }
  }
  async verify(proof: ConnectorAccess, observe = true) {
    const { app, revision } = this.prepare(proof.connection, proof.tool)
    if (proof.revision !== revision) throw rejected()
    if (app.provider.verifyResource) {
      if (proof.resource === undefined)
        throw new ToolNotExecutedError('Re-run this read to verify its source')
      const verify = app.provider.verifyResource
      const key = proof.resource
      await this.verifications.read(
        stableDigest(proof),
        AbortSignal.any([app.signal, this.lifetime]),
        (stop) => verify(proof.tool, key, stop),
      )
    }
    app.scope.assertCurrent()
    if (observe) {
      this.thread.observe(proof)
      observeDirectAccess(proof)
    }
  }
  async call(
    owner: WorkOwner,
    input: ConnectorCall,
    expected: string,
    ctx: ToolContext,
    assigned?: JsonObject | 'assistant',
  ): Promise<ToolResult> {
    const { app, action, readOnly, accepts } = this.prepare(input.connection, input.tool)
    if (Buffer.byteLength(JSON.stringify(input.arguments)) > maxWireBytes)
      throw new ToolNotExecutedError('App arguments exceed the request budget')
    if (action.revision !== expected || !this.host.direct.valid(owner))
      throw rejected()
    if (!accepts(input.arguments))
      throw new ToolNotExecutedError('Arguments do not match the schema for ' + input.tool + ' on ' + input.connection + '. Re-read its exact schema and retry.')
    const office = app.local && isOfficeConnection(input.connection)
    const officePath = office && typeof input.arguments.filePath==='string'
    if (owner.agentId && (assigned === undefined ? !officePath : !readOnly)) throw rejected()
    const fixed = assigned === 'assistant' ? undefined : assigned
    const scoped = assigned !== undefined
      ? app.scope.narrow([{ connection: app.provider.id, tool: input.tool, where: fixed }])
      : app.scope
    const alias = app.provider.id + '__' + input.tool.replaceAll('.', '_')
    const fn = scoped.tools.find((t) => t.name === alias)
    if (!fn) throw rejected()
    const signal = AbortSignal.any([app.signal, this.lifetime, ctx.signal])
    let dispatched = false
    const receiptId = bodyDigest([owner.ticketId, owner.agentId ?? '', input.requestId])
    const row = await this.receipts.run(
      {
        id: receiptId,
        ticketId: owner.ticketId,
        agentId: owner.agentId,
        connection: input.connection,
        tool: input.tool,
        revision: expected,
        state: 'running',
        fingerprint: stableDigest([input.connection, input.tool, expected, input.arguments]),
      },
      async () => {
        signal.throwIfAborted()
        if (!this.host.direct.valid(owner)) throw rejected()
        dispatched = true
        try {
          const view = app.provider.liveViews?.[input.tool]
          if (view) {
            // Agent histories, Code Mode and handoffs all see the same host-authored link.
            // Only a foreground, authenticated user interaction executes the live query.
            await scoped.check(alias, input.arguments, { ...ctx, signal })
            return {
              value: { status: 'open_live_view', url: '/chat?' + view + '=' + receiptId },
              resource: 'live-view',
              live: { owner: ctx.principal, generation: app.generation, args: input.arguments },
            } as JsonObject
          }
          const context = { ...ctx,signal,...(office && fixed && {taskId:owner.assignmentId}) }
          const value = await fn.execute(input.arguments, context)
          const resource = app.provider.accessResource?.(input.tool, input.arguments, value, context)
          if (Buffer.byteLength(JSON.stringify(value)) > maxMcpResultBytes)
            throw Error('App result exceeds receipt budget')
          return { value, ...(resource !== undefined && { resource }) } as JsonObject
        } catch (error) {
          const safeReason = app.local || app.provider.id === 'wechat' || app.provider.id === 'qq'
          if (!readOnly && !(safeReason && error instanceof ToolNotExecutedError)) throw error
          return {
            failed: true,
            reason:
              (error instanceof ToolNotExecutedError || error instanceof GithubError) && error.message
                ? error.message.slice(0, 220)
                : 'Provider read failed. Check access and retry.',
          }
        }
      },
    )
    if (row.state === 'uncertain')
      return { ...reply({ status: 'uncertain', receipt: row.id }, false), permission: 'uncertain' }
    const saved = row.result as
      | { value?: Json; resource?: string; failed?: boolean; reason?: string }
      | undefined
    if (!saved || !Object.hasOwn(saved, 'value'))
      return reply({ error: saved?.reason ?? row.reason ?? 'App call unavailable' }, false)
    if (expected !== row.revision || !this.host.direct.valid(owner)) throw rejected()
    scoped.assertCurrent()
    const proof = {
      connection: input.connection,
      tool: input.tool,
      revision: expected,
      ...(saved.resource !== undefined && { resource: saved.resource }),
    }
    if (!dispatched) await this.verify(proof)
    else {
      if (!owner.agentId) this.thread.observe(proof)
      observeDirectAccess(proof)
    }
    if (owner.agentId && readOnly) this.remember(owner.assignmentId, owner.agentId, [proof])
    return reply(saved.value!)
  }
  remember(run: string, job: string, proofs: readonly ConnectorAccess[]) {
    const relevant = proofs.filter((p) => containsAppAccess([p]))
    if (!relevant.length) return
    const item = this.host.store.get<WorkItem>('work', job)
    if (!item || item.assignmentId !== run || item.kind !== 'agent') throw rejected()
    const previous = item.appEvidence ?? []
    const unique = new Map(previous.map((proof) => [stableDigest(proof), proof]))
    const saved = unique.size
    for (const proof of relevant) unique.set(stableDigest(proof), proof)
    if (unique.size > saved || saved < previous.length) this.host.store.put('work', job, { ...item, appEvidence: [...unique.values()] })
  }
  async close() {
    await Promise.allSettled([...this.bound.values()].map((app) => app.provider.close?.()))
  }
}
