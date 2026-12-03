import { createHash } from 'node:crypto'
import type { HarnessTool, Json, JsonObject, ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { InFlight } from '../environments/in-flight.js'
import { canonical, schemaCompiler } from '../runtime/registry.js'
import { openMcpConnection, type McpConnectionOptions } from './mcp.js'

/** Credential resolution and business ACLs stay inside this host-owned connection. */
export interface ConnectorConnection {
  id: string
  revision: string
  principal: string
  tools: readonly HarnessTool[]
  shareReads?: boolean
  isCurrent?(): boolean
  authorize?(name: string, args: JsonObject, context: ToolContext): void | Promise<void>
  close?(): Promise<void>
}
export interface ConnectorGrant {
  connection: string
  tool: string
  /** Exact, canonical argument values such as repository or channel. */
  where?: JsonObject
}
export interface ConnectorScope {
  readonly principal: string
  readonly key: string
  readonly tools: readonly HarnessTool[]
  has(name: string): boolean
  hasPolicy(name: string): boolean
  narrow(grants: readonly ConnectorGrant[]): ConnectorScope
  assertCurrent(): void
  check(name: string, args: JsonObject, context: ToolContext): Promise<void>
}
const alias = (connection: string, tool: string) => connection + '__' + tool.replaceAll('.', '_')
const deny = (): never => {
  throw new ToolNotExecutedError('Connector action outside the current task grant')
}
interface BoundAction {
  connection: ConnectorConnection
  tool: HarnessTool
  name: string
  where: JsonObject
}

export class ConnectorManager {
  private readonly compile = schemaCompiler()
  private readonly connections = new Map<string, ConnectorConnection>()
  private readonly actions = new WeakMap<ConnectorConnection, Map<string, HarnessTool>>()
  private readonly reads = new WeakMap<ConnectorConnection, InFlight<Json>>()

  register(connection: ConnectorConnection) {
    if (
      !/^[A-Za-z0-9_-]{1,40}$/.test(connection.id) ||
      !connection.revision.trim() ||
      !connection.principal.trim() ||
      this.connections.has(connection.id)
    )
      throw new Error('Invalid or duplicate connector binding')
    const actions = new Set<string>()
    const tools = connection.tools.map((tool) => {
      if (
        !/^[A-Za-z0-9_-]{1,64}$/.test(alias(connection.id, tool.name)) ||
        actions.has(alias(connection.id, tool.name)) ||
        !['read', 'write'].includes(tool.effect)
      )
        throw new Error('Invalid or duplicate connector action')
      actions.add(alias(connection.id, tool.name))
      const inputSchema = structuredClone(tool.inputSchema),
        validate = this.compile(inputSchema),
        execute = tool.execute.bind(tool)
      return {
        ...tool,
        inputSchema,
        async execute(args: JsonObject, ctx: ToolContext) {
          if (!validate(args)) throw new ToolNotExecutedError('Invalid connector arguments')
          return execute(args, ctx)
        },
      }
    })
    const bound = {
      ...connection,
      tools,
      isCurrent: connection.isCurrent?.bind(connection),
      authorize: connection.authorize?.bind(connection),
      close: connection.close?.bind(connection),
    }
    this.connections.set(connection.id, bound)
    this.actions.set(bound, new Map(tools.map((tool) => [tool.name, tool])))
    if (bound.shareReads) this.reads.set(bound, new InFlight<Json>())
  }

  async connectMcp(
    id: string,
    revision: string,
    options: Omit<McpConnectionOptions, 'namespace'> & { shareReads?: boolean },
  ) {
    const remoteNames = new Map(Object.keys(options.allowTools).map((name) => [alias(id, name), name]))
    const opened = await openMcpConnection({ ...options, namespace: id }, false)
    try {
      this.register({
        id,
        revision,
        principal: options.principal,
        shareReads: options.shareReads,
        isCurrent: opened.isCurrent,
        close: opened.close,
        tools: opened.tools.map((tool) => ({
          ...tool,
          name: remoteNames.get(tool.name)!,
        })),
      })
    } catch (error) {
      await opened.close()
      throw error
    }
  }

  async disconnect(id: string) {
    const connection = this.connections.get(id)
    this.connections.delete(id)
    await connection?.close?.()
  }

  bind(principal: string, grants: readonly ConnectorGrant[]): ConnectorScope {
    const actions = grants.map((grant) => {
      const connection = this.connections.get(grant.connection)
      const tool = connection && this.actions.get(connection)?.get(grant.tool)
      if (!connection || connection.principal !== principal || !tool) return deny()
      return {
        connection,
        tool,
        name: alias(connection.id, tool.name),
        where: structuredClone(grant.where ?? {}),
      }
    })
    return this.scope(principal, actions)
  }

  private scope(principal: string, actions: BoundAction[]): ConnectorScope {
    const reads = this.reads
    const boundConnections = [...new Set(actions.map((action) => action.connection))]
    const byName = new Map(actions.map((action) => [action.name, action]))
    if (byName.size !== actions.length) throw new Error('Duplicate connector grant')
    const key = createHash('sha256').update(canonical(principal)).update('\0')
      .update(
        canonical(
          actions
            .map(({ name, connection, tool, where }) => [
              name,
              connection.revision,
              tool.effect,
              where,
              tool.inputSchema,
            ])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        ),
      )
      .digest('hex')
    const check = async (name: string, args: JsonObject, context: ToolContext) => {
      const action = byName.get(name)
      if (
        !action ||
        context.principal !== principal ||
        action.connection.isCurrent?.() === false ||
        this.connections.get(action.connection.id) !== action.connection
      )
        return deny()
      for (const [field, value] of Object.entries(action.where))
        if (!Object.hasOwn(args, field) || canonical(args[field]!) !== canonical(value)) return deny()
      context.signal.throwIfAborted()
      try {
        await action.connection.authorize?.(action.tool.name, args, context)
      } catch {
        context.signal.throwIfAborted()
        return deny()
      }
      context.signal.throwIfAborted()
      if (
        action.connection.isCurrent?.() === false ||
        this.connections.get(action.connection.id) !== action.connection
      )
        return deny()
    }
    return {
      principal,
      key,
      check,
      has: (name) => byName.has(name),
      hasPolicy: (name) => !!byName.get(name)?.connection.authorize,
      assertCurrent: () => {
        for (const connection of boundConnections)
          if (connection.isCurrent?.() === false || this.connections.get(connection.id) !== connection) deny()
      },
      tools: actions.map(({ name, tool, where, connection }) => ({
        ...tool,
        name,
        async execute(args, context) {
          await check(name, args, context)
          if (tool.effect === 'write') {
            const result = await tool.execute(args, context)
            try {
              await check(name, args, context)
            } catch {
              return { executed: true, withheld: true }
            }
            return result
          }
          // Dynamic, task-dependent ACLs may also affect provider output. Share only explicit equivalent bindings.
          const flight = reads.get(connection)
          if (!flight || connection.authorize)
            return tool.execute(args, context).then(async (value) => {
              await check(name, args, context)
              return value
            })
          const partition = canonical([principal, context.runId, connection.revision, name, where, args])
          const result = await flight.read(partition, context.signal, (signal) =>
            tool.execute(args, { ...context, signal }),
          )
          await check(name, args, context)
          return structuredClone(result)
        },
      })),
      narrow: (grants) =>
        this.scope(
          principal,
          grants.map((grant) => {
            const action = byName.get(alias(grant.connection, grant.tool))
            if (
              !action ||
              action.connection.id !== grant.connection ||
              action.tool.name !== grant.tool ||
              action.tool.effect !== 'read'
            )
              return deny()
            for (const [field, value] of Object.entries(grant.where ?? {}))
              if (Object.hasOwn(action.where, field) && canonical(action.where[field]!) !== canonical(value))
                return deny()
            return { ...action, where: { ...action.where, ...structuredClone(grant.where ?? {}) } }
          }),
        ),
    }
  }
}
