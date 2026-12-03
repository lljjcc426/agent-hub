import { createHash } from 'node:crypto'
import { ConnectorManager } from './manager.js'
import { openMcpCatalog, type McpCatalogOptions } from './mcp-session.js'
import { findTools, toolSummary } from '../tools/catalog.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import type { HarnessTool, Json, JsonObject } from '../contracts/index.js'

export interface McpBinding extends McpCatalogOptions {
  principal: string
  revision: string
  readOnlyTools: readonly string[]
  isCurrent(): boolean
}

/** Keeps remote names in discovery, including names that cannot be exposed as provider function names. */
export async function openScopedMcp(binding: McpBinding) {
  const remote = await openMcpCatalog(binding)
  try {
    const manager = new ConnectorManager()
    const names = new Map<string, string>()
    const reads = new Set(binding.readOnlyTools)
    const tools: HarnessTool[] = []
    for (const [name, action] of remote.actions) {
      const key = 't' + createHash('sha256').update(name).digest('hex').slice(0, 40)
      names.set(name, key)
      tools.push({
        name: key,
        description: action.definition.description ?? name,
        inputSchema: action.inputSchema,
        effect: reads.has(name) ? 'read' : 'write',
        execute: async (args, ctx) => (await action.invoke(args, ctx.signal)) as Json,
      })
    }
    const current = () => binding.isCurrent() && remote.isCurrent()
    manager.register({
      id: 'mcp',
      principal: binding.principal,
      revision: binding.revision,
      isCurrent: current,
      tools,
      shareReads: true,
    })
    return {
      actions: remote.actions,
      close: remote.close,
      isCurrent: current,
      bind(name: string, exactRead?: JsonObject) {
        const tool = names.get(name)
        if (!tool || !current()) throw new ToolNotExecutedError('MCP tool unavailable in this binding')
        const grant = { connection: 'mcp', tool }
        const scope = manager.bind(binding.principal, [grant])
        return exactRead ? scope.narrow([{ ...grant, where: exactRead }]) : scope
      },
    }
  } catch (error) {
    await remote.close()
    throw error
  }
}
export type ScopedMcp = Awaited<ReturnType<typeof openScopedMcp>>

export interface CatalogSelection {
  connection?: string
  tool?: string
  query?: string
  offset?: number
}

/** Search granted names locally. Connect only when remote metadata or an exact action is needed. */
export async function discoverConnectorTools(
  grants: ReadonlyMap<string, readonly string[]>,
  selection: CatalogSelection,
  open: (id: string) => Promise<Pick<ScopedMcp, 'actions'>>,
) {
  const { connection, tool, query, offset = 0 } = selection
  if (connection === undefined) {
    if (tool || selection.offset !== undefined)
      throw new Error('Select a connection for an exact tool or catalog page')
    if (query)
      return findTools(
        [...grants].flatMap(([id, names]) =>
          names.map((name) => ({ name, connection: id, description: id })),
        ),
        query,
        5,
      ).map(({ connection, name }) => ({ connection, tools: [{ name }] }))
    if (grants.size > 8)
      return [...grants].map(([id, names]) => ({ connection: id, count: names.length, tools: [] }))
    return [...grants].map(([id, names]) => ({
      connection: id,
      verified: false,
      tools: names.slice(0, 12).map((name) => ({ name })),
      ...(names.length > 12 && { nextOffset: 12, total: names.length }),
    }))
  }
  if (!grants.has(connection)) throw new ToolNotExecutedError('MCP connection was not granted')
  const { actions } = await open(connection)
  if (tool !== undefined) {
    const action = actions.get(tool)
    if (!action) throw new ToolNotExecutedError('Tool is not advertised by the configured MCP server')
    const { name, description, annotations } = action.definition
    return [{ connection, tools: [{ name, description, inputSchema: action.inputSchema, annotations }] }]
  }
  const available = [...actions.values()].map((action) => action.definition)
  if (query)
    return [
      {
        connection,
        tools: findTools(available, query, 5).map(({ name, description }) => ({
          name,
          description: toolSummary(description ?? name),
        })),
      },
    ]
  const tools = available.slice(offset, offset + 12).map(({ name }) => ({ name }))
  return [
    {
      connection,
      tools,
      ...(offset + tools.length < available.length && {
        nextOffset: offset + tools.length,
        total: available.length,
      }),
    },
  ]
}
