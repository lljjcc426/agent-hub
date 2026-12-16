import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  CallToolResultSchema,
  ListToolsResultSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import type { JsonObject } from '../contracts/index.js'

export type McpTransport =
  | { kind: 'stdio'; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { kind: 'http'; url: string; headers?: Record<string, string> }

export interface McpCatalogOptions {
  transport: McpTransport | (() => Transport)
  failure?(phase: 'initialize' | 'catalog', error: unknown, httpStatus?: number): Error
  allowTools: readonly string[]
  timeoutMs?: number
  maxWireBytes?: number
  signal?: AbortSignal
}
export interface McpAction {
  definition: Tool
  inputSchema: JsonObject
  accepts(args: JsonObject): boolean
  invoke(args: JsonObject, signal: AbortSignal, timeoutMs?: number): Promise<CallToolResult>
}
export interface McpCatalog {
  actions: ReadonlyMap<string, McpAction>
  isCurrent(): boolean
  close(): Promise<void>
}

const defaultWireBytes = 4 * 1024 * 1024

// The SDK keeps its abort listener after a reply. Disconnect it when the request settles
// so closing a session doesn't send cancellation notices for every completed call.
async function withRequestSignal<T>(signal: AbortSignal, run: (pending: AbortSignal) => Promise<T>) {
  signal.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  signal.addEventListener('abort', abort)
  try {
    return await run(controller.signal)
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// Apply the cap before the SDK buffers JSON or assembles a call's SSE response.
function boundResponse(response: Response, maxWireBytes: number): Response {
  if (!response.body) return response
  let total = 0
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength
        if (total > maxWireBytes) throw new Error('MCP response exceeds the size limit')
        controller.enqueue(chunk)
      },
    }),
  )
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

function makeTransport(config: McpTransport, timeout: number, maxWireBytes: number) {
  if (config.kind === 'stdio') {
    if (!config.command?.trim()) throw new Error('Missing trusted MCP server command')
    // The SDK adds its minimal platform environment. Do not pass the host environment wholesale.
    return new StdioClientTransport({
      command: config.command,
      args: config.args,
      cwd: config.cwd,
      env: config.env,
      stderr: 'ignore',
      maxBufferSize: maxWireBytes,
    })
  }
  const url = new URL(config.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Expected an HTTP(S) MCP endpoint without embedded credentials')
  }
  return new StreamableHTTPClientTransport(url, {
    requestInit: { headers: config.headers, redirect: 'error' },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 0,
      maxReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
    fetch: async (input, init) => {
      // The optional GET carries catalog invalidations throughout the connection lifetime.
      if (init?.method === 'GET') return fetch(input, { ...init, redirect: 'error' })
      const deadline = AbortSignal.timeout(timeout)
      const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      return boundResponse(await fetch(input, { ...init, signal, redirect: 'error' }), maxWireBytes)
    },
  })
}

// Transport, catalog generation and complete input/output validation are shared by all hosts.
export async function openMcpCatalog(options: McpCatalogOptions): Promise<McpCatalog> {
  return openCatalog(options)
}

/** Inspect a proposed transport without granting or constructing any callable actions. */
export async function discoverMcpToolNames(options: Omit<McpCatalogOptions, 'allowTools'>): Promise<string[]> {
  const names = new Set<string>()
  const session = await openCatalog({ ...options, allowTools: [] }, names)
  try {
    return [...names]
  } finally {
    await session.close()
  }
}

async function openCatalog(options: McpCatalogOptions, listing?: Set<string>): Promise<McpCatalog> {
  const timeout = options.timeoutMs ?? 30_000
  const wireBytes = options.maxWireBytes ?? defaultWireBytes
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)
    throw new RangeError('Invalid MCP timeout')
  if (!Number.isSafeInteger(wireBytes) || wireBytes < 1) throw new RangeError('Invalid MCP wire limit')
  const grants = new Set(options.allowTools)
  if (!listing && !grants.size) throw new Error('An explicit MCP tool allowlist is required')
  options.signal?.throwIfAborted()
  const transport =
    typeof options.transport === 'function'
      ? options.transport()
      : makeTransport(options.transport, timeout, wireBytes)
  const client = new Client({ name: 'roppo-harness', version: '0.2.0' }, { capabilities: {} })
  const lifetime = new AbortController()
  let closePromise: Promise<void> | undefined
  function close(): Promise<void> {
    lifetime.abort()
    closePromise ??= (async () => {
      try {
        if (transport instanceof StreamableHTTPClientTransport && transport.sessionId)
          await transport.terminateSession()
      } finally {
        await client.close()
      }
    })()
    return closePromise
  }
  let catalogChanged = false
  client.onclose = () => lifetime.abort()
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    catalogChanged = true
  })
  const discovery = AbortSignal.any([
    lifetime.signal,
    AbortSignal.timeout(timeout),
    ...(options.signal ? [options.signal] : []),
  ])
  let phase: 'catalog' | 'initialize' = 'initialize'
  try {
    await withRequestSignal(discovery, signal => client.connect(transport, { signal, timeout }))
    phase = 'catalog'
    const actions = new Map<string, McpAction>()
    let advertised = 0
    const cursors = new Set<string>()
    const seen = new Set<string>()
    const validatorOptions = {
      ownProperties: true,
      strict: false,
      validateFormats: false,
      addUsedSchema: false,
    }
    const draft7 = new Ajv(validatorOptions)
    const draft2020 = new Ajv2020(validatorOptions)
    const compile = (schema: Tool['inputSchema']) => {
      const dialect = schema.$schema ?? 'https://json-schema.org/draft/2020-12/schema'
      if (
        dialect !== 'https://json-schema.org/draft/2020-12/schema' &&
        dialect !== 'http://json-schema.org/draft-07/schema#'
      ) {
        throw new Error('Unsupported MCP schema dialect')
      }
      const validate = (dialect === 'http://json-schema.org/draft-07/schema#' ? draft7 : draft2020).compile(
        schema,
      )
      if ('$async' in validate && validate.$async) throw new Error('Async MCP tool schemas are unsupported')
      return validate
    }
    let cursor: string | undefined
    do {
      // Pin schemas for granted tools across all pages; SDK listTools() resets its metadata cache per page.
      const page = await withRequestSignal(discovery, signal =>
        client.request({ method: 'tools/list', params: { cursor } }, ListToolsResultSchema, { signal, timeout }),
      )
      for (const tool of page.tools) {
        if (++advertised > 20_000) throw new Error('MCP catalog exceeds the tool limit')
        if (listing) {
          if (listing.has(tool.name)) throw new Error('Duplicate MCP tool')
          if (tool.execution?.taskSupport !== 'required') listing.add(tool.name)
          continue
        }
        if (!grants.has(tool.name)) continue
        if (seen.has(tool.name)) throw new Error('Duplicate MCP tool')
        seen.add(tool.name)
        if (tool.execution?.taskSupport === 'required') continue
        const inputSchema = {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          ...tool.inputSchema,
        } as JsonObject
        const validateInput = compile(tool.inputSchema)
        const validateOutput = tool.outputSchema && compile(tool.outputSchema)
        actions.set(tool.name, {
          definition: tool,
          inputSchema,
          accepts: (args) => !!validateInput(args),
          async invoke(args, caller, callTimeout = timeout) {
            if (catalogChanged)
              throw new ToolNotExecutedError('MCP tool catalog changed; reopen the connection')
            const signal = AbortSignal.any([caller, lifetime.signal, AbortSignal.timeout(callTimeout)])
            if (signal.aborted) throw new ToolNotExecutedError('MCP call cancelled before dispatch')
            if (!validateInput(args)) throw new ToolNotExecutedError('Invalid MCP tool arguments')
            let result: CallToolResult
            try {
              result = await withRequestSignal(signal, pending =>
                client.request(
                  { method: 'tools/call', params: { name: tool.name, arguments: args } },
                  CallToolResultSchema,
                  { signal: pending, timeout: callTimeout },
                ),
              )
            } catch {
              throw new Error('MCP call ended without a confirmed tool result')
            }
            if (
              !result.isError &&
              validateOutput &&
              (!result.structuredContent || !validateOutput(result.structuredContent))
            ) {
              throw new Error('Invalid MCP tool output')
            }
            return result
          },
        })
      }
      cursor = page.nextCursor
      if (cursor !== undefined) {
        if (cursors.has(cursor) || cursors.size >= 1_000)
          throw new Error('MCP catalog pagination did not finish')
        cursors.add(cursor)
      }
    } while (cursor !== undefined)
    if (catalogChanged || lifetime.signal.aborted) throw new Error('MCP catalog changed during discovery')
    return { actions, close, isCurrent: () => !lifetime.signal.aborted && !catalogChanged }
  } catch (error) {
    await close().catch(() => {})
    // SDK classes belong to the adapter's package instance. Pass only its verified HTTP status to hosts.
    const status = error instanceof StreamableHTTPError ? error.code : undefined
    throw options.failure?.(phase, error, status) ?? error
  }
}
