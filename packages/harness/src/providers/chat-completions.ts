import { incompleteStream } from './errors.js'
import type { JsonObject, Message, ModelProvider, ModelStepResult, ToolCall } from '../contracts/index.js'
import { modelUsage } from '../contracts/usage.js'
import {
  wireProvider,
  noteUsage,
  array,
  connection,
  eventObject,
  events,
  object,
  readJson,
  replay,
  result,
  text,
  type ConnectionOptions,
} from './transport.js'

export type ChatCompletionsOptions = ConnectionOptions & {
  /** Request a non-stored completion on endpoints that support the store field. */
  store?: false
}

function wireMessage(message: Message, id: string): JsonObject {
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.content }
  if (message.role === 'assistant' && message.calls.length) {
    const native = replay(message, id)
    const reasoning = native?.length ? object(native[0]).reasoning_content : undefined
    return {
      role: 'assistant',
      content: message.content || null,
      ...(typeof reasoning === 'string' ? { reasoning_content: reasoning } : {}),
      tool_calls: message.calls.map((call) => ({
        type: 'function',
        id: call.id,
        function: { name: call.name, arguments: call.arguments },
      })),
    }
  }
  return { role: message.role, content: message.content }
}

function chatUsage(counts?: JsonObject) {
  const detail = counts?.prompt_tokens_details == null ? undefined : object(counts.prompt_tokens_details)
  return (
    counts &&
    modelUsage({
      inputTokens: counts.prompt_tokens,
      outputTokens: counts.completion_tokens,
      cachedInputTokens: detail?.cached_tokens,
      totalTokens: counts.total_tokens,
    })
  )
}

function parseCompletion(value: JsonObject, id: string, response: Response): ModelStepResult {
  const usage = noteUsage(response, chatUsage(value.usage == null ? undefined : object(value.usage)))
  const choice = object(array(value.choices)[0])
  const finish = choice.finish_reason
  if (finish !== 'stop' && finish !== 'tool_calls') throw new Error('Provider response was incomplete')
  const message = object(choice.message)
  if (message.role !== 'assistant' || message.refusal)
    throw new Error('Provider returned an invalid or refused assistant message')
  const output = text(message.content ?? '')
  const calls: ToolCall[] = array(message.tool_calls ?? []).map((raw) => {
    const item = object(raw)
    if (item.type !== 'function') throw new Error('Provider returned an invalid tool call')
    const fn = object(item.function)
    return { id: text(item.id), name: text(fn.name), arguments: text(fn.arguments) }
  })
  if ((finish === 'tool_calls') !== calls.length > 0)
    throw new Error('Provider finish reason does not match its tool calls')
  return {
    ...result(output, calls),
    ...(usage && { usage }),
    ...(calls.length && typeof message.reasoning_content === 'string'
      ? { providerState: { providerId: id, items: [{ reasoning_content: message.reasoning_content }] } }
      : {}),
  }
}

async function readStream(response: Response, onText?: (delta: string) => void): Promise<JsonObject> {
  let content = '',
    reasoning = ''
  let finish: string | undefined
  let usage: JsonObject | undefined
  const calls = new Map<number, { type: string; id: string; function: { name: string; arguments: string } }>()
  for await (const data of events(response)) {
    if (data === '[DONE]') {
      if (!finish) break
      const ordered = [...calls].sort(([left], [right]) => left - right).map(([, call]) => call)
      return {
        choices: [
          {
            finish_reason: finish,
            message: {
              role: 'assistant',
              content,
              tool_calls: ordered,
              ...(reasoning && { reasoning_content: reasoning }),
            },
          },
        ],
        ...(usage && { usage }),
      }
    }
    const value = eventObject(data)
    if (value.usage != null) {
      usage = object(value.usage)
      noteUsage(response, chatUsage(usage))
    }
    const choices = array(value.choices)
    if (!choices.length) continue
    if (choices.length !== 1 || finish) throw new Error('Unexpected Chat Completions stream choice')
    const choice = object(choices[0])
    if (choice.index != null && choice.index !== 0)
      throw new Error('Unexpected Chat Completions choice index')
    const delta = object(choice.delta)
    if (delta.refusal) throw new Error('Model refused the request')
    if (delta.content != null) {
      const fragment = text(delta.content)
      content += fragment
      onText?.(fragment)
    }
    if (delta.reasoning_content != null) reasoning += text(delta.reasoning_content)
    for (const item of array(delta.tool_calls ?? [])) {
      const part = object(item)
      const index = part.index
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 128)
        throw new Error('Invalid streamed tool index')
      const call = calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } }
      if (part.type != null && part.type !== 'function') throw new Error('Invalid streamed tool type')
      if (part.id != null) call.id += text(part.id)
      if (part.function != null) {
        const fn = object(part.function)
        if (fn.name != null) call.function.name += text(fn.name)
        if (fn.arguments != null) call.function.arguments += text(fn.arguments)
      }
      calls.set(index, call)
    }
    if (choice.finish_reason != null) finish = text(choice.finish_reason)
  }
  throw incompleteStream('Chat Completions stream ended before a complete response and DONE')
}

/** One inference per step. Dispatch, retries and durable tool receipts belong to the runtime. */
export function createChatCompletionsProvider(options: ChatCompletionsOptions): ModelProvider {
  const retention = options.store === false ? { store: false } : undefined
  const api = connection('chat-completions', 'chat/completions', options, retention)
  return wireProvider(
    api,
    ({ messages, tools }) => ({
      model: api.model,
      ...retention,
      messages: messages.map((message) => wireMessage(message, api.id)),
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
            })),
          }
        : {}),
      max_completion_tokens: api.maxOutput,
      stream: api.stream,
      ...(api.stream && { stream_options: { include_usage: true } }),
    }),
    async (response, onText) => {
      const value = api.stream ? await readStream(response, onText) : object(await readJson(response))
      const reply = parseCompletion(value, api.id, response)
      if (!api.stream && reply.text) onText?.(reply.text)
      return reply
    },
  )
}
