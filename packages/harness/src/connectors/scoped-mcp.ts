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
  includeSchema?: boolean
}

/** Search granted names locally. Connect only when remote metadata or an exact action is needed. */
export async function discoverConnectorTools(
  grants: ReadonlyMap<string, readonly string[]>,
  selection: CatalogSelection,
  open: (id: string) => Promise<{actions: ReadonlyMap<string, { definition: { name:string; description?:string; annotations?:unknown }; inputSchema:JsonObject }> }>,
  searchText?: (connection: string) => string | undefined,
) {
  const { connection, tool, query, offset = 0 } = selection
  if (connection === undefined) {
    if (tool !== undefined || (!query && selection.offset !== undefined))
      throw new Error('Supply a query or connection to continue a catalog page, or a connection to inspect an exact tool')
    if (query) {
      const candidates = [...grants].flatMap(([id, names]) => {
        const description = [id, searchText?.(id)].filter(Boolean).join(' ')
        return names.map((name) => ({ name, connection: id, description }))
      })
      const matches = findTools(candidates, query, candidates.length)
      const hits = matches.slice(offset, offset + 5).map(({ connection, name }) => ({ connection, tools: [{ name }] }))
      const top = hits[0]
      if (!top) return hits
      const match = selection.includeSchema ? (await open(top.connection)).actions.get(top.tools[0]!.name) : undefined
      const nextOffset = offset + hits.length
      return [{
        ...top,
        ...(match && { tools: [{ name: match.definition.name, description: match.definition.description, inputSchema: match.inputSchema }] }),
        ...(nextOffset < matches.length && { nextOffset, total: matches.length }),
      }, ...hits.slice(1)]
    }
    if (grants.size > 8)
      return [...grants].map(([id, names]) => ({ connection: id, count: names.length, tools: [] }))
    return [...grants].map(([id, names]) => ({
      connection: id,
      verified: false,
      tools: names.slice(0, 12).map((name) => ({ name })),
      ...(names.length > 12 && { nextOffset: 12, total: names.length }),
    }))
  }
  if (!grants.has(connection)) throw new ToolNotExecutedError('Connection was not granted')
  const { actions } = await open(connection)
  if (tool !== undefined) {
    const action = actions.get(tool)
    if (!action) throw new ToolNotExecutedError('Tool is not advertised by the configured connection')
    const { name, description, annotations } = action.definition
    return [{ connection, tools: [{ name, description, inputSchema: action.inputSchema, annotations }] }]
  }
  const available = [...actions.values()].map((action) => action.definition)
  if (query) {
    const candidates = available.map(({ name, description }) => ({ name, description: connection + ' ' + (description ?? '') }))
    const matches = findTools(candidates, query, candidates.length)
    const tools = matches.slice(offset, offset + 5).map(({ name }, index) => {
      const action = actions.get(name)!
      return {
        name,
        description: toolSummary(action.definition.description ?? name),
        ...(selection.includeSchema && index === 0 && { inputSchema: action.inputSchema }),
      }
    })
    const nextOffset = offset + tools.length
    return [
      {
        connection,
        tools,
        ...(nextOffset < matches.length && { nextOffset, total: matches.length }),
      },
    ]
  }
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
