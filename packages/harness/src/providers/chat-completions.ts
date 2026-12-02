import { createHash } from 'node:crypto'
import type { Message, ModelProvider, ModelStepResult, ToolCall } from '../contracts/index.js'
import { modelUsage } from '../contracts/usage.js'

export interface ChatCompletionsOptions {
  /** OpenAI-compatible API base URL, including its version prefix. */
  baseUrl: string
  model: string
  apiKey?: string
  timeoutMs?: number
  maxOutputTokens?: number
}

const maxWireBytes = 4 * 1024 * 1024

function positive(value: number, max: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error('Invalid ' + label)
  return value
}

function wireMessage(message: Message) {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.callId, content: message.content }
  }
  if (message.role === 'assistant' && message.calls.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.calls.map(call => ({
        type: 'function', id: call.id, function: { name: call.name, arguments: call.arguments }
      }))
    }
  }
  return { role: message.role, content: message.content }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseCompletion(value: unknown): ModelStepResult {
  if (!record(value) || !Array.isArray(value.choices) || !record(value.choices[0])) {
    throw new Error('Provider returned no completion')
  }
  const { finish_reason: finish, message } = value.choices[0]
  if (finish !== 'stop' && finish !== 'tool_calls') throw new Error('Provider response was incomplete')
  if (!record(message) || message.role !== 'assistant' || (message.content != null && typeof message.content !== 'string')) {
    throw new Error('Provider returned an invalid assistant message')
  }
  const text = message.content ?? ''
  const items = message.tool_calls ?? []
  if (!Array.isArray(items) || items.length > 128) throw new Error('Provider returned invalid tool calls')
  const seen = new Set<string>()
  const calls: ToolCall[] = items.map(item => {
    if (!record(item) || item.type !== 'function' || !record(item.function)
      || typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id)
      || typeof item.function.name !== 'string' || !item.function.name.trim()
      || typeof item.function.arguments !== 'string') throw new Error('Provider returned an invalid tool call')
    seen.add(item.id)
    return { id: item.id, name: item.function.name, arguments: item.function.arguments }
  })
  if ((finish === 'tool_calls') !== (calls.length > 0)) {
    throw new Error('Provider finish reason does not match its tool calls')
  }
  if (!calls.length && !text.trim()) throw new Error('Provider returned an empty completion')
  if (value.usage == null) return { text, calls }
  if (!record(value.usage)) throw new Error('Invalid provider usage')
  const details = value.usage.prompt_tokens_details
  if (details != null && !record(details)) throw new Error('Invalid provider prompt token details')
  const usage = modelUsage({
    inputTokens: value.usage.prompt_tokens,
    outputTokens: value.usage.completion_tokens,
    cachedInputTokens: details?.cached_tokens,
    totalTokens: value.usage.total_tokens,
  })
  return { text, calls, usage }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Provider returned an empty response')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxWireBytes) {
        await reader.cancel()
        throw new Error('Provider response exceeds the size limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Provider returned invalid JSON')
  }
}

/** One inference per step. Dispatch, retries and durable tool receipts belong to the runtime. */
export function createChatCompletionsProvider(options: ChatCompletionsOptions): ModelProvider {
  const base = new URL(options.baseUrl)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback))
    || base.username || base.password || base.search || base.hash) {
    throw new Error('Use a credential-free HTTPS base URL or a local HTTP endpoint')
  }
  base.pathname = base.pathname.replace(/\/+$/, '') + '/chat/completions'
  const model = options.model.trim()
  if (!model) throw new Error('A model name is required')
  const timeout = positive(options.timeoutMs ?? 120_000, 3_600_000, 'request timeout')
  const maxOutput = positive(options.maxOutputTokens ?? 4096, 1_000_000, 'output token limit')
  const apiKey = options.apiKey
  const id = createHash('sha256').update(JSON.stringify([base.href, model, maxOutput])).digest('hex')
  return {
    id: 'chat-completions:' + id,
    async step({ messages, tools, signal }) {
      signal.throwIfAborted()
      const body = JSON.stringify({
        model, messages: messages.map(wireMessage),
        ...(tools.length ? { tools: tools.map(tool => ({
          type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
        })) } : {}),
        max_completion_tokens: maxOutput, stream: false
      })
      if (Buffer.byteLength(body) > maxWireBytes) throw new Error('Model request exceeds the size limit')
      const response = await fetch(base, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}) },
        body, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Model provider returned HTTP ' + response.status)
      }
      return parseCompletion(await readJson(response))
    }
  }
}
