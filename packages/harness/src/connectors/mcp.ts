import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  CallToolResultSchema, ListToolsResultSchema, ToolListChangedNotificationSchema,
  type CallToolResult, type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import type { HarnessTool, Json, JsonObject } from '../contracts/index.js'

export interface McpConnectionOptions {
  /** Bind this host-provided connection to one principal and a tool-name prefix. */
  principal: string
  namespace: string
  allowTools: Readonly<Record<string, HarnessTool['effect']>>
  transport:
    | { kind: 'stdio'; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
    | { kind: 'http'; url: string; headers?: Record<string, string> }
  timeoutMs?: number
  /** Cancellation during initialization and tool discovery. Call close() to dispose a ready connection. */
  signal?: AbortSignal
}

export interface McpConnection {
  isCurrent():boolean
  tools: HarnessTool[]
  close(): Promise<void>
}

const maxWireBytes = 4 * 1024 * 1024

// Apply the cap before the SDK buffers JSON or assembles a call's SSE response.
function boundResponse(response: Response): Response {
  if (!response.body) return response
  let total = 0
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > maxWireBytes) throw new Error('MCP response exceeds the size limit')
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

function makeTransport(config: McpConnectionOptions['transport'], timeout: number) {
  if (config.kind === 'stdio') {
    if (!config.command?.trim()) throw new Error('Missing trusted MCP server command')
    // The SDK adds its minimal platform environment. Do not pass the host environment wholesale.
    return new StdioClientTransport({
      command: config.command, args: config.args, cwd: config.cwd, env: config.env,
      stderr: 'ignore', maxBufferSize: maxWireBytes,
    })
  }
  const url = new URL(config.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected an HTTP(S) MCP endpoint without embedded credentials')
  }
  return new StreamableHTTPClientTransport(url, {
    requestInit: { headers: config.headers, redirect: 'error' },
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 },
    fetch: async (input, init) => {
      // The optional GET carries catalog invalidations throughout the connection lifetime.
      if (init?.method === 'GET') return fetch(input, { ...init, redirect: 'error' })
      const deadline = AbortSignal.timeout(timeout)
      const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      return boundResponse(await fetch(input, { ...init, signal, redirect: 'error' }))
    },
  })
}

function resultContent(result: CallToolResult): JsonObject {
  const content: Json[] = result.content.map((block): Json => {
    switch (block.type) {
      case 'text': return { type: 'text', text: block.text }
      case 'resource_link': return { type: block.type, uri: block.uri, name: block.name }
      case 'resource':
        if ('text' in block.resource) return { type: block.type, uri: block.resource.uri, text: block.resource.text }
        return { type: block.type, uri: block.resource.uri, binaryOmitted: true }
      case 'audio':
      case 'image': return { type: block.type, mimeType: block.mimeType, binaryOmitted: true }
    }
  })
  return result.structuredContent ? { content, structuredContent: result.structuredContent as JsonObject } : { content }
}

/** Open one explicitly granted connection. Remote readOnlyHint and titles do not grant capabilities. */
export async function connectMcpTools(options: McpConnectionOptions): Promise<McpConnection> {
  return openMcpConnection(options, true)
}

/** Internal transport primitive. Managed connections wrap it in a task grant. */
export async function openMcpConnection(options: McpConnectionOptions, rootOnly: boolean): Promise<McpConnection> {
  const { namespace, principal } = options
  const timeout = options.timeoutMs ?? 30_000
  if (!principal?.trim() || !/^[A-Za-z0-9_-]+$/.test(namespace)) throw new Error('Invalid MCP principal or namespace')
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new RangeError('Invalid MCP timeout')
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
  options.signal?.throwIfAborted()
  const transport = makeTransport(options.transport, timeout)
  const client = new Client({ name: 'roppo-harness', version: '0.2.0' }, { capabilities: {} })
  const lifetime = new AbortController()
  let closePromise: Promise<void> | undefined
  function close(): Promise<void> {
    lifetime.abort()
    closePromise ??= (async () => {
      try {
        if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) await transport.terminateSession()
      } finally {
        await client.close()
      }
    })()
    return closePromise
  }
  let catalogChanged = false
  client.onclose = () => lifetime.abort()
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { catalogChanged = true })
  const discovery = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout), ...(options.signal ? [options.signal] : [])])
  try {
    await client.connect(transport, { signal: discovery, timeout })
    const tools: HarnessTool[] = []
    const cursors = new Set<string>()
    const seen = new Set<string>()
    const validatorOptions = { ownProperties: true, strict: false, validateFormats: false, addUsedSchema: false }
    const draft7 = new Ajv(validatorOptions)
    const draft2020 = new Ajv2020(validatorOptions)
    const compile = (schema: Tool['inputSchema']) => {
      const dialect = schema.$schema ?? 'https://json-schema.org/draft/2020-12/schema'
      if (dialect !== 'https://json-schema.org/draft/2020-12/schema' && dialect !== 'http://json-schema.org/draft-07/schema#') {
        throw new Error('Unsupported MCP schema dialect')
      }
      const validate = (dialect === 'http://json-schema.org/draft-07/schema#' ? draft7 : draft2020).compile(schema)
      if ('$async' in validate && validate.$async) throw new Error('Async MCP tool schemas are unsupported')
      return validate
    }
    let cursor: string | undefined
    do {
      // Pin schemas for granted tools across all pages; SDK listTools() resets its metadata cache per page.
      const page = await client.request({ method: 'tools/list', params: { cursor } }, ListToolsResultSchema, { signal: discovery, timeout })
      for (const tool of page.tools) {
        const effect = grants.get(tool.name)
        if (!effect) continue
        if (seen.has(tool.name) || tool.execution?.taskSupport === 'required') throw new Error('Duplicate or task-only MCP tool')
        seen.add(tool.name)
        const inputSchema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...tool.inputSchema } as JsonObject
        const validateInput = compile(tool.inputSchema)
        const validateOutput = tool.outputSchema && compile(tool.outputSchema)
        tools.push({
          name: `${namespace}__${tool.name.replaceAll('.', '_')}`,
          description: tool.description ?? tool.name,
          inputSchema, effect,
          async execute(args, context) {
            if (context.principal !== principal || (rootOnly && context.runId !== context.taskId)) throw new ToolNotExecutedError('MCP tool is outside this task grant')
            if (catalogChanged) throw new ToolNotExecutedError('MCP tool catalog changed; reopen the connection')
            const signal = AbortSignal.any([context.signal, lifetime.signal, AbortSignal.timeout(timeout)])
            if (signal.aborted) throw new ToolNotExecutedError('MCP call cancelled before dispatch')
            if (!validateInput(args)) throw new ToolNotExecutedError('Invalid MCP tool arguments')
            let result: CallToolResult
            try {
              result = await client.request({ method: 'tools/call', params: { name: tool.name, arguments: args } },
                CallToolResultSchema, { signal, timeout })
            } catch {
              throw new Error('MCP call ended without a confirmed tool result')
            }
            if (result.isError) throw new Error('MCP server reported tool failure')
            if (validateOutput && (!result.structuredContent || !validateOutput(result.structuredContent))) throw new Error('Invalid MCP tool output')
            return resultContent(result)
          },
        })
      }
      cursor = page.nextCursor
      if (cursor !== undefined) {
        if (cursors.has(cursor)) throw new Error('MCP catalog repeated a cursor')
        cursors.add(cursor)
      }
    } while (cursor !== undefined)
    if (catalogChanged || seen.size !== grants.size) throw new Error('Incomplete or changed MCP tool catalog')
    return {tools,close,isCurrent:()=>!lifetime.signal.aborted && !catalogChanged}
  } catch (cause) {
    await close().catch(() => {})
    throw new Error('Unable to initialize the explicitly granted MCP tools', { cause })
  }
}
