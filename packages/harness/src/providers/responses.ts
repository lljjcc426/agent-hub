import { incompleteStream, providerError } from './errors.js'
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
  readJson,
  replay,
  result,
  text,
  type ConnectionOptions,
} from './transport.js'

function input(messages: readonly Message[], providerId: string): Json[] {
  const items: Json[] = []
  for (const entry of history(messages)) {
    if (entry.role === 'results') {
      for (const reply of entry.results)
        items.push({ type: 'function_call_output', call_id: reply.callId, output: reply.content })
    } else if (entry.role === 'assistant') {
      const native = replay(entry, providerId)
      if (native) items.push(...native)
      else {
        if (entry.content) items.push({ role: 'assistant', content: entry.content })
        for (const call of entry.calls)
          items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments })
      }
    } else items.push({ role: entry.role, content: entry.content })
  }
  return items
}

function responsesUsage(rawUsage?: JsonObject) {
  const detail = rawUsage?.input_tokens_details == null ? undefined : object(rawUsage.input_tokens_details)
  return (
    rawUsage &&
    modelUsage({
      inputTokens: rawUsage.input_tokens,
      outputTokens: rawUsage.output_tokens,
      cachedInputTokens: detail?.cached_tokens,
      totalTokens: rawUsage.total_tokens,
    })
  )
}

async function readStream(response: Response, onText?: (delta: string) => void): Promise<JsonObject> {
  for await (const data of events(response)) {
    if (data === '[DONE]') break
    const value = eventObject(data)
    if (['response.completed', 'response.failed', 'response.incomplete'].includes(String(value.type))) {
      const usage = object(value.response).usage
      if (usage != null) noteUsage(response, responsesUsage(object(usage)))
    }
    if (value.type === 'response.failed') throw providerError(undefined, object(value.response).error)
    if (value.type === 'response.incomplete')
      throw new Error('Responses stream returned an incomplete response')
    if (value.type === 'response.output_text.delta') onText?.(text(value.delta))
    if (value.type === 'response.completed') return object(value.response)
  }
  throw incompleteStream('Responses stream ended before response.completed')
}

export function createResponsesProvider(options: ConnectionOptions): ModelProvider {
  let counter = options.tokenCounter
  if (!counter && (options.contextWindowTokens !== undefined || options.maxInputTokens !== undefined)) {
    const counts = connection('responses', 'responses/input_tokens', {
      ...options,
      stream: false,
      contextWindowTokens: undefined,
      maxInputTokens: undefined,
    })
    counter = {
      id: 'responses/input_tokens/v1',
      async count({ model, input, tools }, signal) {
        const response = await counts.post({ model, input, ...(tools && { tools }) }, signal)
        const value = object(await readJson(response))
        if (value.object !== 'response.input_tokens' || typeof value.input_tokens !== 'number')
          throw new Error('Invalid Responses input token count')
        return { tokens: value.input_tokens, kind: 'exact' }
      },
    }
  }
  const api = connection('responses', 'responses', { ...options, tokenCounter: counter })
  return wireProvider(
    api,
    ({ messages, tools }) => ({
      model: api.model,
      input: input(messages, api.id),
      stream: api.stream,
      store: false,
      max_output_tokens: api.maxOutput,
      include: ['reasoning.encrypted_content'],
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              type: 'function',
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              strict: false,
            })),
          }
        : {}),
    }),
    async (response, onText) => {
      const value = api.stream ? await readStream(response, onText) : object(await readJson(response))
      const usage = noteUsage(response, responsesUsage(value.usage == null ? undefined : object(value.usage)))
      if (value.error) throw providerError(undefined, value.error)
      if (value.status !== 'completed') throw new Error('Responses API returned an incomplete response')
      const output = array(value.output)
      const calls: ToolCall[] = []
      const items: Json[] = []
      let answer = ''
      for (const raw of output) {
        const item = object(raw)
        if (item.status != null && item.status !== 'completed')
          throw new Error('Incomplete Responses output item')
        if (item.type === 'function_call') {
          calls.push({ id: text(item.call_id), name: text(item.name), arguments: text(item.arguments) })
          items.push({
            type: 'function_call',
            call_id: item.call_id!,
            name: item.name!,
            arguments: item.arguments!,
          })
        } else if (item.type === 'message') {
          if (item.role !== 'assistant') throw new Error('Unexpected Responses message role')
          const content = array(item.content).map((rawPart) => {
            const part = object(rawPart)
            if (part.type !== 'output_text')
              throw new Error('Responses API refused or returned an unsupported part')
            if (item.phase !== 'commentary') answer += text(part.text)
            return { type: 'output_text', text: text(part.text), annotations: part.annotations ?? [] }
          })
          items.push({
            type: 'message',
            role: 'assistant',
            content,
            ...(item.phase ? { phase: item.phase } : {}),
          })
        } else if (item.type === 'reasoning') items.push(item)
        else throw new Error('Unsupported Responses output item')
      }
      if (!api.stream && answer) onText?.(answer)
      return {
        ...result(answer, calls),
        ...(usage && { usage }),
        ...(calls.length || items.some((item) => object(item).type === 'reasoning' || object(item).phase)
          ? { providerState: { providerId: api.id, items } }
          : {}),
      }
    },
  )
}
