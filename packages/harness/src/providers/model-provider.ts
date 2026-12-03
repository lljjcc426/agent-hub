import type { ModelProvider } from '../contracts/index.js'
import { createAnthropicProvider } from './anthropic.js'
import { createChatCompletionsProvider } from './chat-completions.js'
import { createGeminiProvider } from './gemini.js'
import { createResponsesProvider } from './responses.js'
import type { ConnectionOptions } from './transport.js'

const defaultEndpoints = {
  'chat-completions': 'https://api.openai.com/v1',
  responses: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
} as const

export type ModelProtocol = keyof typeof defaultEndpoints
export interface ModelConnectionOptions extends ConnectionOptions {
  protocol?: ModelProtocol
}

export function parseModelProtocol(value?: string): ModelProtocol {
  if (value === undefined) return 'chat-completions'
  if (!Object.hasOwn(defaultEndpoints, value))
    throw new Error('Expected chat-completions, responses, anthropic or gemini')
  return value as ModelProtocol
}

export function defaultModelBaseUrl(protocol: ModelProtocol): string {
  return defaultEndpoints[protocol]
}

export function createModelProvider(options: ModelConnectionOptions): ModelProvider {
  switch (parseModelProtocol(options.protocol)) {
    case 'chat-completions':
      return createChatCompletionsProvider(options)
    case 'responses':
      return createResponsesProvider(options)
    case 'anthropic':
      return createAnthropicProvider(options)
    case 'gemini':
      return createGeminiProvider(options)
  }
}
