import { incompleteStream } from './errors.js'
import { createHash, randomUUID } from 'node:crypto'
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

function toolOutput(content: string): Json {
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}

function contents(messages: readonly Message[], historyBinding: string, toolImages: GeminiOptions['toolImages']) {
  const system: { text: string }[] = []
  const turns: { role: string; parts: Json[] }[] = []
  for (const entry of history(messages)) {
    if (entry.role === 'system') system.push({ text: entry.content })
    else if (entry.role === 'user') turns.push({ role: 'user', parts: [{ text: entry.content }] })
    else if (entry.role === 'assistant') {
      if (entry.providerState?.providerId.startsWith('gemini:'))
        throw new Error('Legacy Gemini signature history has no credential binding. Start a new session.')
      const parts = replay(entry, historyBinding) ?? [
        ...(entry.content ? [{ text: entry.content }] : []),
        ...entry.calls.map((call) => ({
          functionCall: { id: call.id, name: call.name, args: object(parseJson(call.arguments)) },
        })),
      ]
      turns.push({ role: 'model', parts })
    } else if (entry.role === 'results') {
      const previous = turns.at(-1)!.parts
      const emitted = previous
        .map(object)
        .filter((part) => part.functionCall)
        .map((part) => object(part.functionCall))
      // Unsigned calls on older Gemini models may omit a wire ID. The runtime supplies
      // its own stable correlation ID, which must not be echoed as a Gemini-issued ID.
      if (emitted.length !== entry.results.length) throw new Error('Gemini tool history mismatch')
      turns.push({
        role: 'user',
        parts: entry.results.map((reply, index) => {
          const call = emitted[index]!
          const images = toolImages?.get(reply.callId)
          if (call.name !== entry.assistant.calls[index]!.name) throw new Error('Gemini tool name mismatch')
          return {
            functionResponse: {
              name: text(call.name),
              ...(call.id ? { id: text(call.id) } : {}),
              response: { output: toolOutput(reply.content) },
              ...(images?.length && { parts: images.map(({ mimeType, data }) => ({ inlineData: { mimeType, data } })) }),
            },
          }
        }),
      })
    }
  }
  return { contents: turns, ...(system.length ? { systemInstruction: { parts: system } } : {}) }
}

function usage(metadata: JsonObject) {
  const generated = metadata.candidatesTokenCount
  const thoughts = metadata.thoughtsTokenCount ?? 0
  if (
    typeof generated !== 'number' ||
    typeof thoughts !== 'number' ||
    !Number.isSafeInteger(generated) ||
    generated < 0 ||
    !Number.isSafeInteger(thoughts) ||
    thoughts < 0
  )
    throw new Error('Invalid Gemini token usage')
  return modelUsage({
    inputTokens: metadata.promptTokenCount,
    outputTokens: generated + thoughts,
    cachedInputTokens: metadata.cachedContentTokenCount,
    totalTokens: metadata.totalTokenCount,
  })
}

export interface GeminiOptions extends ConnectionOptions {
  /** Inline bytes for matching tool results in the current request only. */
  toolImages?: ReadonlyMap<string, readonly { mimeType: string; data: string }[]>
  /** A host may reject the fully encoded request. Mutations to this copy do not reach the provider. */
  beforeRequest?: (wire: JsonObject) => void | Promise<void>
  generationConfig?: JsonObject
}

export function createGeminiProvider(
  options: GeminiOptions,
): ModelProvider & { readonly historyBinding: string } {
  const beforeRequest = options.beforeRequest
  const settings = structuredClone(options.generationConfig ?? {})
  for (const key of ['maxOutputTokens', 'max_output_tokens', 'candidateCount', 'candidate_count']) {
    if (Object.hasOwn(settings, key))
      throw new Error('Gemini generation setting is owned by the runtime: ' + key)
  }
  const model = options.model.trim().replace(/^models\//, '')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)) throw new Error('Invalid Gemini model resource name')
  const method = options.stream ? 'streamGenerateContent' : 'generateContent'
  const api = connection('gemini', 'models/' + model + ':' + method, { ...options, model }, settings)
  // Output schemas, token limits and SSE framing apply to the current request. Signed
  // history belongs to the issuing model and credential scope across those turns.
  const issuer = new URL(options.baseUrl)
  const scope = [
    issuer.origin,
    issuer.pathname.replace(/\/+$/, ''),
    model,
    options.apiKey ?? null,
    [...new Headers(options.headers).entries()],
  ]
  const historyBinding =
    'gemini-history/v1:' + createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  const provider = wireProvider(
    api,
    ({ messages, tools }) => ({
      ...contents(messages, historyBinding, options.toolImages),
      generationConfig: { ...settings, maxOutputTokens: api.maxOutput, candidateCount: 1 },
      ...(tools.length
        ? {
            tools: [
              {
                functionDeclarations: tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parametersJsonSchema: tool.inputSchema,
                })),
              },
            ],
          }
        : {}),
    }),
    async (response, onText) => {
      const parts: JsonObject[] = []
      let finished = false
      let metadata: JsonObject | undefined
      function accept(value: JsonObject) {
        if (value.usageMetadata != null) {
          metadata = object(value.usageMetadata)
          if (finished && metadata.promptTokenCount != null && metadata.candidatesTokenCount != null)
            noteUsage(response, usage(metadata))
        }
        if (value.promptFeedback && object(value.promptFeedback).blockReason)
          throw new Error('Gemini blocked the request')
        if (value.candidates == null) return
        const candidates = array(value.candidates)
        if (!candidates.length) return
        if (candidates.length !== 1 || finished) throw new Error('Unexpected Gemini candidate')
        const candidate = object(candidates[0])
        if (candidate.index != null && candidate.index !== 0)
          throw new Error('Unexpected Gemini candidate index')
        if (candidate.finishReason != null && candidate.finishReason !== 'STOP')
          throw new Error('Gemini response was incomplete or blocked')
        if (candidate.content != null) {
          const content = object(candidate.content)
          if (content.role != null && content.role !== 'model') throw new Error('Invalid Gemini content role')
          for (const item of array(content.parts ?? [])) {
            const part = object(item)
            if (part.text !== undefined && part.thought !== true) onText?.(text(part.text))
            parts.push(part)
          }
        }
        finished = candidate.finishReason === 'STOP'
        if (finished && metadata?.promptTokenCount != null && metadata.candidatesTokenCount != null)
          noteUsage(response, usage(metadata))
      }
      if (api.stream) {
        for await (const data of events(response)) accept(eventObject(data))
      } else accept(object(await readJson(response)))
      if (!finished)
        throw api.stream
          ? incompleteStream('Gemini response ended before a STOP candidate')
          : new Error('Gemini response ended before a STOP candidate')
      let output = ''
      const calls: ToolCall[] = []
      for (const part of parts) {
        if (part.functionCall) {
          const call = object(part.functionCall)
          if (call.partialArgs || call.willContinue) throw new Error('Incomplete Gemini function arguments')
          calls.push({
            id: call.id == null ? randomUUID() : text(call.id),
            name: text(call.name),
            arguments: JSON.stringify(object(call.args ?? {})),
          })
        } else if (part.text !== undefined) {
          if (part.thought !== true) output += text(part.text)
        } else if (!part.thoughtSignature) throw new Error('Unsupported Gemini response part')
      }
      return {
        ...result(output, calls),
        ...(metadata && { usage: usage(metadata) }),
        ...(calls.length || parts.some((part) => part.thoughtSignature || part.thought === true)
          ? { providerState: { providerId: historyBinding, items: parts } }
          : {}),
      }
    },
    beforeRequest,
  )
  return { ...provider, id: api.id + '/' + historyBinding, historyBinding }
}
