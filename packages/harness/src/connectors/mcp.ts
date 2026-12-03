import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import type { HarnessTool, Json, JsonObject } from '../contracts/index.js'
import { openMcpCatalog, type McpTransport } from './mcp-session.js'

export interface McpConnectionOptions {
  /** Bind this host-provided connection to one principal and a tool-name prefix. */
  principal: string
  namespace: string
  allowTools: Readonly<Record<string, HarnessTool['effect']>>
  transport: McpTransport
  timeoutMs?: number
  /** Cancellation during initialization and tool discovery. Call close() to dispose a ready connection. */
  signal?: AbortSignal
}

export interface McpConnection {
  isCurrent(): boolean
  tools: HarnessTool[]
  close(): Promise<void>
}

function resultContent(result: CallToolResult): JsonObject {
  const content: Json[] = result.content.map((block): Json => {
    switch (block.type) {
      case 'text':
        return { type: 'text', text: block.text }
      case 'resource_link':
        return { type: block.type, uri: block.uri, name: block.name }
      case 'resource':
        if ('text' in block.resource)
          return { type: block.type, uri: block.resource.uri, text: block.resource.text }
        return { type: block.type, uri: block.resource.uri, binaryOmitted: true }
      case 'audio':
      case 'image':
        return { type: block.type, mimeType: block.mimeType, binaryOmitted: true }
    }
  })
  return result.structuredContent
    ? { content, structuredContent: result.structuredContent as JsonObject }
    : { content }
}

/** Open one explicitly granted connection. Remote readOnlyHint and titles do not grant capabilities. */
export async function connectMcpTools(options: McpConnectionOptions): Promise<McpConnection> {
  return openMcpConnection(options, true)
}

/** Internal transport primitive. Managed connections wrap it in a task grant. */
export async function openMcpConnection(
  options: McpConnectionOptions,
  rootOnly: boolean,
): Promise<McpConnection> {
  const { namespace, principal } = options
  const timeout = options.timeoutMs ?? 30_000
  if (!principal?.trim() || !/^[A-Za-z0-9_-]+$/.test(namespace))
    throw new Error('Invalid MCP principal or namespace')
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)
    throw new RangeError('Invalid MCP timeout')
  const grants = new Map(Object.entries(options.allowTools))
  if (!grants.size) throw new Error('An explicit MCP tool allowlist is required')
  const aliases = new Set<string>()
  for (const [name, effect] of grants) {
    const alias = `${namespace}__${name.replaceAll('.', '_')}`
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(alias) || aliases.has(alias) || !['read', 'write'].includes(effect)) {
      throw new Error('Invalid, colliding or unclassified MCP tool grant')
    }
    aliases.add(alias)
  }
  let catalog
  try {
    catalog = await openMcpCatalog({ ...options, allowTools: [...grants.keys()] })
    if (catalog.actions.size !== grants.size) throw new Error('Incomplete MCP tool catalog')
    const tools: HarnessTool[] = [...catalog.actions].map(([name, action]) => ({
      name: namespace + '__' + name.replaceAll('.', '_'),
      description: action.definition.description ?? name,
      inputSchema: action.inputSchema,
      effect: grants.get(name)!,
      async execute(args, context) {
        if (context.principal !== principal || (rootOnly && context.runId !== context.taskId))
          throw new ToolNotExecutedError('MCP tool is outside this task grant')
        const result = await action.invoke(args, context.signal)
        if (result.isError) throw new Error('MCP server reported tool failure')
        return resultContent(result)
      },
    }))
    return { tools, close: catalog.close, isCurrent: catalog.isCurrent }
  } catch (cause) {
    await catalog?.close().catch(() => {})
    throw new Error('Unable to initialize the explicitly granted MCP tools', { cause })
  }
}
