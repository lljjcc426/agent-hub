import { incompleteStream } from './errors.js'
import type { Json, JsonObject, Message, ModelProvider, ToolCall } from '../contracts/index.js'
import { modelUsage } from '../contracts/usage.js'
import {
  wireProvider,
  noteUsage,
  array,
  connection,
  eventObject,
  events,
  history,
  object,
  parseJson,
  readJson,
  replay,
  result,
  text,
  type ConnectionOptions,
} from './transport.js'

function messagesForClaude(messages: readonly Message[], providerId: string) {
  const system: { type: string; text: string }[] = []
  const turns: { role: string; content: Json }[] = []
  for (const entry of history(messages)) {
    if (entry.role === 'system') system.push({ type: 'text', text: entry.content })
    else if (entry.role === 'user') turns.push({ role: 'user', content: entry.content })
    else if (entry.role === 'assistant') {
      const content = replay(entry, providerId) ?? [
        ...(entry.content ? [{ type: 'text', text: entry.content }] : []),
        ...entry.calls.map((call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: object(parseJson(call.arguments)),
        })),
      ]
      turns.push({ role: 'assistant', content })
    } else if (entry.role === 'results') {
      turns.push({
        role: 'user',
        content: entry.results.map((reply) => ({
          type: 'tool_result',
          tool_use_id: reply.callId,
          content: reply.content,
        })),
      })
    }
  }
  return { messages: turns, ...(system.length ? { system } : {}) }
}

function claudeUsage(counts?: JsonObject) {
  return (
    counts &&
    modelUsage({
      inputTokens:
        tokenCount(counts.input_tokens) +
        tokenCount(counts.cache_creation_input_tokens ?? 0) +
        tokenCount(counts.cache_read_input_tokens ?? 0),
      outputTokens: counts.output_tokens,
      cachedInputTokens: counts.cache_read_input_tokens,
    })
  )
}

async function readStream(response: Response, onText?: (delta: string) => void) {
  let message: JsonObject | undefined
  let stop: string | undefined
  let usage: JsonObject = {}
  const blocks: JsonObject[] = []
  let current: { block: JsonObject; index: number; args: string } | undefined
  for await (const data of events(response)) {
    const value = eventObject(data)
    if (value.type === 'ping') continue
    if (value.type === 'message_start') {
      if (message) throw new Error('Repeated Claude message start')
      message = object(value.message)
      if (message.usage != null) usage = object(message.usage)
      continue
    }
    if (!message) throw new Error('Missing Claude message start')
    if (value.type === 'content_block_start') {
      if (stop || current || value.index !== blocks.length) throw new Error('Unexpected Claude content block')
      const block = object(value.content_block)
      current = { block, index: blocks.length, args: '' }
      blocks.push(block)
      if (block.type === 'text' && block.text) onText?.(text(block.text))
    } else if (value.type === 'content_block_delta') {
      if (!current || value.index !== current.index) throw new Error('Unexpected Claude content delta')
      const { block } = current
      const delta = object(value.delta)
      if (delta.type === 'text_delta' && block.type === 'text') {
        const fragment = text(delta.text)
        block.text = text(block.text) + fragment
        onText?.(fragment)
      } else if (delta.type === 'input_json_delta' && block.type === 'tool_use') {
        current.args += text(delta.partial_json)
      } else if (delta.type === 'thinking_delta' && block.type === 'thinking') {
        block.thinking = text(block.thinking ?? '') + text(delta.thinking)
      } else if (delta.type === 'signature_delta' && block.type === 'thinking') {
        block.signature = text(block.signature ?? '') + text(delta.signature)
      } else throw new Error('Unsupported Claude content delta')
    } else if (value.type === 'content_block_stop') {
      if (!current || value.index !== current.index) throw new Error('Unexpected Claude content block end')
      if (current.args) current.block.input = object(parseJson(current.args))
      current = undefined
    } else if (value.type === 'message_delta') {
      if (current) throw new Error('Incomplete Claude content block')
      if (value.usage != null) usage = { ...usage, ...object(value.usage) }
      const delta = object(value.delta)
      if (delta.stop_reason != null) {
        stop = text(delta.stop_reason)
        if (usage.input_tokens != null && usage.output_tokens != null) noteUsage(response, claudeUsage(usage))
      }
    } else if (value.type === 'message_stop') {
      if (!stop || current) throw new Error('Incomplete Claude message')
      return { ...message, stop_reason: stop, content: blocks, usage }
    }
  }
  throw incompleteStream('Claude stream ended before message_stop')
}

function tokenCount(value: Json | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid Claude token usage')
  return value
}

export function createAnthropicProvider(options: ConnectionOptions): ModelProvider {
  const api = connection('anthropic', 'messages', options)
  return wireProvider(
    api,
    ({ messages, tools }) => ({
      ...messagesForClaude(messages, api.id),
      model: api.model,
      max_tokens: api.maxOutput,
      stream: api.stream,
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema,
            })),
          }
        : {}),
    }),
    async (response, onText) => {
      const value: JsonObject = api.stream
        ? await readStream(response, onText)
        : object(await readJson(response))
      const usage = noteUsage(response, claudeUsage(value.usage == null ? undefined : object(value.usage)))
      if (
        value.role !== 'assistant' ||
        !['tool_use', 'end_turn', 'stop_sequence'].includes(text(value.stop_reason))
      ) {
        throw new Error('Claude returned an incomplete response')
      }
      let answer = ''
      const calls: ToolCall[] = []
      const items = array(value.content)
      for (const raw of items) {
        const block = object(raw)
        if (block.type === 'tool_use')
          calls.push({
            id: text(block.id),
            name: text(block.name),
            arguments: JSON.stringify(object(block.input)),
          })
        else if (block.type === 'text') answer += text(block.text)
        else if (block.type !== 'thinking' && block.type !== 'redacted_thinking')
          throw new Error('Unsupported Claude output block')
      }
      if ((value.stop_reason === 'tool_use') !== calls.length > 0)
        throw new Error('Claude stop reason does not match tool calls')
      if (!api.stream && answer) onText?.(answer)
      return {
        ...result(answer, calls),
        ...(usage && { usage }),
        ...(calls.length || items.some((item) => object(item).type !== 'text')
          ? { providerState: { providerId: api.id, items } }
          : {}),
      }
    },
  )
}
