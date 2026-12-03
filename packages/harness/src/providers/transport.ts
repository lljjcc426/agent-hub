import { createHash } from 'node:crypto'
import { createParser } from 'eventsource-parser'
import type {
  Json,
  JsonObject,
  Message,
  ModelProvider,
  ModelStepResult,
  ToolCall,
} from '../contracts/index.js'

export interface ConnectionOptions {
  /** API base URL including its version prefix. */
  baseUrl: string
  model: string
  apiKey?: string
  headers?: Readonly<Record<string, string>>
  timeoutMs?: number
  maxOutputTokens?: number
  stream?: boolean
}

export type StepRequest = Parameters<ModelProvider['step']>[0]
export type Assistant = Extract<Message, { role: 'assistant' }>
export const record = (v: unknown): v is JsonObject =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
export function object(value: unknown): JsonObject {
  if (!record(value)) throw new Error('Invalid provider response object')
  return value
}

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid provider text field')
  return value
}

export function array(value: unknown): Json[] {
  if (!Array.isArray(value)) throw new Error('Invalid provider array')
  return value
}

export function parseJson(value: string): Json {
  try {
    return JSON.parse(value)
  } catch {
    throw new Error('Provider returned invalid JSON')
  }
}

export function replay(message: Assistant, id: string): Json[] | undefined {
  if (!message.providerState) return undefined
  if (message.providerState.providerId !== id)
    throw new Error('Assistant history belongs to a different model binding')
  return message.providerState.items
}

export function result(assistantText: string, calls: ToolCall[]): ModelStepResult {
  if (!calls.length && !assistantText.trim()) throw new Error('Provider returned an empty completion')
  if (calls.length > 128) throw new Error('Provider returned too many tool calls')
  const ids = new Set<string>()
  for (const call of calls) {
    if (!call.id.trim() || !call.name.trim() || ids.has(call.id))
      throw new Error('Invalid or duplicate tool call')
    ids.add(call.id)
  }
  return { text: assistantText, calls }
}

const maximumBytes = 4 * 1024 * 1024
function positive(value: number, max: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error('Invalid ' + label)
  return value
}

export function connection(
  protocol: string,
  path: string,
  options: ConnectionOptions,
  parameters?: JsonObject,
) {
  const url = new URL(options.baseUrl)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Use a credential-free HTTPS base URL or a local HTTP endpoint')
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + path
  const model = options.model.trim()
  if (!model) throw new Error('A model name is required')
  const maxOutput = positive(options.maxOutputTokens ?? 4096, 1_000_000, 'output token limit')
  const timeout = positive(options.timeoutMs ?? 120_000, 3_600_000, 'request timeout')
  const stream = options.stream ?? false
  const extra = new Headers(options.headers)
  const reserved = [
    'host',
    'authorization',
    'content-type',
    'content-length',
    'connection',
    'transfer-encoding',
    'x-goog-api-key',
    'x-api-key',
    'anthropic-version',
  ]
  for (const name of reserved) if (extra.has(name)) throw new Error('Provider header is reserved: ' + name)
  const binding = [
    url.href,
    model,
    maxOutput,
    ...(stream ? ['sse'] : []),
    ...(parameters && Object.keys(parameters).length ? [parameters] : []),
    ...([...extra.keys()].length ? [[...extra.entries()]] : []),
  ]
  const id = protocol + ':' + createHash('sha256').update(JSON.stringify(binding)).digest('hex')
  if (protocol === 'gemini' && stream) url.searchParams.set('alt', 'sse')
  const apiKey = options.apiKey
  return {
    id,
    model,
    maxOutput,
    stream,
    async post(body: unknown, signal: AbortSignal) {
      signal.throwIfAborted()
      const data = JSON.stringify(body)
      if (Buffer.byteLength(data) > maximumBytes) throw new Error('Model request exceeds the size limit')
      const headers = new Headers(extra)
      headers.set('content-type', 'application/json')
      if (protocol === 'anthropic') headers.set('anthropic-version', '2023-06-01')
      if (apiKey) {
        if (protocol === 'gemini') headers.set('x-goog-api-key', apiKey)
        else if (protocol === 'anthropic') headers.set('x-api-key', apiKey)
        else headers.set('authorization', 'Bearer ' + apiKey)
      }
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: data,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Model provider returned HTTP ' + response.status)
      }
      return response
    },
  }
}

async function* chunks(response: Response) {
  if (!response.body) throw new Error('Provider returned an empty response')
  const reader = response.body.getReader()
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maximumBytes) throw new Error('Provider response exceeds the size limit')
      yield value
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function readJson(response: Response): Promise<Json> {
  const parts = []
  for await (const part of chunks(response)) parts.push(part)
  return parseJson(Buffer.concat(parts).toString('utf8'))
}

export async function* events(response: Response): AsyncGenerator<string> {
  const queue: string[] = []
  const parser = createParser({
    onEvent: (event) => {
      queue.push(event.data)
    },
  })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of chunks(response)) {
    parser.feed(decoder.decode(chunk, { stream: true }))
    yield* queue.splice(0)
  }
  parser.feed(decoder.decode())
  yield* queue
}

export function eventObject(data: string): JsonObject {
  const value = object(parseJson(data))
  if (value.error || value.type === 'error') throw new Error('Model provider reported a stream error')
  return value
}

type ToolResult = Extract<Message, { role: 'tool' }>
export type HistoryEntry =
  | Exclude<Message, ToolResult>
  | { role: 'results'; assistant: Assistant; results: ToolResult[] }

/** Keep parallel tool replies together. Both Gemini and Claude require one results turn. */
export function* history(messages: readonly Message[]): Generator<HistoryEntry> {
  let index = 0
  while (index < messages.length) {
    const message = messages[index++]!
    if (message.role === 'tool') throw new Error('Tool result without an assistant call')
    yield message
    if (message.role !== 'assistant' || !message.calls.length) continue
    const byId = new Map<string, ToolResult>()
    while (index < messages.length) {
      const next = messages[index]!
      if (next.role !== 'tool') break
      if (byId.has(next.callId)) throw new Error('Duplicate tool result in history')
      byId.set(next.callId, next)
      index++
    }
    if (byId.size !== message.calls.length) throw new Error('Missing or unexpected tool results in history')
    const results = message.calls.map((call) => {
      const item = byId.get(call.id)
      if (!item) throw new Error('Tool result does not match an assistant call')
      return item
    })
    yield { role: 'results', assistant: message, results }
  }
}
