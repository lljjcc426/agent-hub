import { McpSessionPool, openMcpCatalog, type McpCatalog, type JsonObject } from '#roppo-harness'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { ToolConnection } from './connector-config.ts'
import type { Runtime } from './runtime.ts'
import { ProcessSource } from './plugin-process.ts'
import { cliMcpTransport, verifyCliMcpGrant } from './cli-mcp-profile.ts'
import { configuredMcpTransport, environmentRevision } from './connector-transport.ts'
import { toolFailure } from './connector-errors.ts'
import { maxWireBytes } from './execution-limits.ts'
import { stableDigest } from './sources.ts'
import { OperationError } from './operation-errors.ts'
import type { OfficeMcp, AppToolGrant } from './office-mcp.ts'

/** Trusted product transports for operator inspection, account setup and approved service calls. */
export class HostMcpSessions {
  private readonly pool = new McpSessionPool<McpCatalog>()
  private readonly stopping = new AbortController()
  constructor(private readonly office?: OfficeMcp) {}

  async open(
    key: string,
    config: ToolConnection,
    signal?: AbortSignal,
    app?: AppToolGrant,
    headers?: Record<string, string>,
  ) {
    const bound = AbortSignal.any([
      this.stopping.signal,
      AbortSignal.timeout(config.timeoutMs),
      ...(signal ? [signal] : []),
    ])
    const revision = stableDigest([
      config.transport,
      config.allowedTools,
      environmentRevision(config),
      app?.id,
      headers,
    ])
    try {
      return await this.pool.get(
        key,
        revision,
        (lifetime) => {
          const t = config.transport
          const transport = app
            ? () => this.office!.transport(app)
            : t.kind === 'cli-mcp'
              ? () => cliMcpTransport(t, config.allowedTools)
              : configuredMcpTransport(config, headers)
          return openMcpCatalog({
            transport,
            allowTools: config.allowedTools,
            maxWireBytes,
            timeoutMs: config.timeoutMs,
            signal: lifetime,
            failure: (phase, e, status) =>
              toolFailure(phase === 'catalog' ? 'tool_catalog' : 'tool_initialize', e, lifetime, status),
          })
        },
        bound,
      )
    } catch (error) {
      if (error instanceof OperationError && !bound.aborted) throw error
      throw toolFailure('tool_initialize', error, bound)
    }
  }

  async listDeclared(
    host: Runtime,
    key: string,
    config: ToolConnection,
    authorize: () => void,
    signal?: AbortSignal,
    app?: AppToolGrant,
  ): Promise<Tool[]> {
    authorize()
    if (config.transport.kind === 'plugin') {
      const source = host.sources.get(config.transport.sourceId)
      if (
        !(source instanceof ProcessSource) ||
        !host.config.sources.find((s) => s.id === source.config.id)?.enabled
      )
        throw Error('Plugin connection is unavailable')
      return source.pkg.manifest.tools
        .filter((t) => config.allowedTools.includes(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema as Tool['inputSchema'],
        }))
    }
    const session = await this.open(key, config, signal, app)
    authorize()
    return [...session.actions.values()].map((action) => action.definition)
  }

  async inspectConfigured(host: Runtime, id: string) {
    const config = host.config.toolConnections[id]
    if (!config?.enabled) throw Error('Connection unavailable')
    const revision = stableDigest([config, environmentRevision(config)])
    const authorize = () => {
      const live = host.config.toolConnections[id]
      if (
        this.stopping.signal.aborted ||
        !live?.enabled ||
        stableDigest([live, environmentRevision(live)]) !== revision
      )
        throw Error('Connection unavailable')
      if (config.transport.kind === 'cli-mcp') verifyCliMcpGrant(config.transport, config.allowedTools)
    }
    return this.listDeclared(host, id, config, authorize)
  }

  async inspectManaged(
    id: string,
    config: ToolConnection,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ) {
    const session = await this.open('@managed:' + id, config, signal, undefined, headers)
    return [...session.actions.values()].map((a) => a.definition)
  }

  async invokeManaged(
    id: string,
    config: ToolConnection,
    headers: Record<string, string>,
    tool: Tool,
    input: Record<string, unknown>,
    beforeSend: () => void,
    signal?: AbortSignal,
  ) {
    if (!config.allowedTools.includes(tool.name) || tool.execution?.taskSupport === 'required')
      throw new OperationError('tool_initialize', 'unsupported')
    const key = '@managed:' + id
    const session = await this.open(key, config, signal, undefined, headers)
    const action = session.actions.get(tool.name)
    if (!action || stableDigest(tool) !== stableDigest(action.definition))
      throw new OperationError('tool_initialize', 'configuration_invalid')
    if (!action.accepts(input as JsonObject)) return { invalid: true } as const
    const bound = AbortSignal.any([
      this.stopping.signal,
      AbortSignal.timeout(config.timeoutMs),
      ...(signal ? [signal] : []),
    ])
    bound.throwIfAborted()
    beforeSend()
    try {
      return { result: await action.invoke(input as JsonObject, bound, config.timeoutMs) } as const
    } catch (error) {
      if (!signal?.aborted) void this.pool.remove(key, session)
      throw toolFailure('tool_initialize', error, bound)
    }
  }

  closeManaged(id: string) {
    return this.pool.remove('@managed:' + id)
  }
  remove(key: string, session?: McpCatalog) {
    return this.pool.remove(key, session)
  }
  close() {
    this.stopping.abort()
    return this.pool.close()
  }
}
