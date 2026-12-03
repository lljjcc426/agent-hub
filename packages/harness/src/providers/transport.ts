import { ModelProviderError, providerError, responseDetails } from './errors.js'
import { createHash } from 'node:crypto'
import { createParser } from 'eventsource-parser'
import type {
  Json,
  JsonObject,
  Message,
  ModelProvider,
  ModelInput,
  ModelMeasurement,
  ModelUsage,
  InputTokenCount,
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
  /** Deployment limits; declaring a token window requires a counter for this exact model/template. */
  contextWindowTokens?: number
  maxInputTokens?: number
  tokenCounter?: {
    id: string
    count(body: JsonObject, signal: AbortSignal): InputTokenCount | Promise<InputTokenCount>
  }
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
  const counter = options.tokenCounter
  if (counter && !counter.id.trim()) throw new Error('Token counter requires a stable identity')
  for (const limit of [options.contextWindowTokens, options.maxInputTokens])
    if (limit !== undefined) positive(limit, Number.MAX_SAFE_INTEGER, 'model input capacity')
  if ((options.contextWindowTokens !== undefined || options.maxInputTokens !== undefined) && !counter)
    throw new Error('A declared model token window requires a token counter')
  if (options.contextWindowTokens !== undefined && options.contextWindowTokens <= maxOutput)
    throw new Error('Model window must leave room for input after the output reservation')
  const capacity = Object.freeze({
    maxOutputTokens: maxOutput,
    maxRequestBytes: maximumBytes,
    ...(options.contextWindowTokens && { contextWindowTokens: options.contextWindowTokens }),
    ...(options.maxInputTokens && { maxInputTokens: options.maxInputTokens }),
  })
  const binding = [
    url.href,
    model,
    maxOutput,
    ...(stream ? ['sse'] : []),
    ...(counter ? [counter.id, options.contextWindowTokens ?? null, options.maxInputTokens ?? null] : []),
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
    metering(encode: (request: ModelInput) => JsonObject) {
      return {
        capacity,
        ...(counter && {
          quote: ({ measurement }: ModelInput & { measurement?: ModelMeasurement }) =>
            measurement?.input && { tokens: measurement.input.tokens + maxOutput },
        }),
        async measure(request: ModelInput, signal: AbortSignal) {
          signal.throwIfAborted()
          const body = encode(request)
          const serialized = JSON.stringify(body)
          const wireBytes = Buffer.byteLength(serialized)
          // Oversized wire bodies are projected locally before calling a host tokenizer.
          const input =
            counter && wireBytes <= maximumBytes
              ? await counter.count(JSON.parse(serialized), signal)
              : undefined
          return { wireBytes, ...(input && { input }) }
        },
      }
    },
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
      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: data,
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        })
      } catch {
        signal.throwIfAborted()
        throw new ModelProviderError('transient', 'Model provider connection failed or timed out')
      }
      if (!response.ok) {
        const parts: Uint8Array[] = []
        try {
          for await (const part of chunks(response, 16384)) parts.push(part)
        } catch {
          /* The status is authoritative even for a malformed or oversized error body. */
        }
        signal.throwIfAborted()
        let detail
        try {
          detail = JSON.parse(Buffer.concat(parts).toString('utf8')).error
        } catch {}
        throw providerError(response.status, detail, responseDetails(response.headers))
      }
      return response
    },
  }
}

async function* chunks(response: Response, maxBytes = maximumBytes) {
  if (!response.body) throw new Error('Provider returned an empty response')
  const reader = response.body.getReader()
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => {
        throw new ModelProviderError(
          'stream_interrupted',
          'Model provider response body was interrupted',
          responseDetails(response.headers),
        )
      })
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('Provider response exceeds the size limit')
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

const streamed = new WeakSet<Response>()
const reportedUsage = new WeakMap<Response, ModelUsage>()
/** Only record final counters provided by the service, even if its terminal frame is later lost. */
export function noteUsage(response: Response, usage?: ModelUsage) {
  if (usage) reportedUsage.set(response, usage)
  return usage
}

/** Measure and send the same protocol envelope, including provider-private replay items. */
export function wireProvider(
  api: ReturnType<typeof connection>,
  encode: (request: ModelInput) => JsonObject,
  decode: (response: Response, onText: (delta: string) => void) => Promise<ModelStepResult>,
  beforeRequest?: (body: JsonObject) => void | Promise<void>,
): ModelProvider {
  return {
    id: api.id,
    ...api.metering(encode),
    async step(request) {
      request.signal.throwIfAborted()
      const body = encode(request)
      if (beforeRequest) await beforeRequest(structuredClone(body))
      const response = await api.post(body, request.signal)
      let partial = false
      try {
        return await decode(response, (delta) => {
          if (delta.length) partial = true
          request.onText?.(delta)
        })
      } catch (error) {
        request.signal.throwIfAborted()
        const failure =
          error instanceof ModelProviderError
            ? error
            : new ModelProviderError(
                'protocol',
                error instanceof Error ? error.message : 'Invalid model response',
              )
        throw new ModelProviderError(failure.category, failure.message, {
          status: response.status,
          ...responseDetails(response.headers),
          ...failure.details,
          ...(reportedUsage.has(response) && { usage: reportedUsage.get(response) }),
          partialOutput: partial || streamed.has(response) || !!failure.details.partialOutput,
        })
      }
    },
  }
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
    for (const data of queue.splice(0)) {
      streamed.add(response)
      yield data
    }
  }
  parser.feed(decoder.decode())
  for (const data of queue) {
    streamed.add(response)
    yield data
  }
}

export function eventObject(data: string): JsonObject {
  const value = object(parseJson(data))
  if (value.error || value.type === 'error') throw providerError(undefined, value.error)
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
