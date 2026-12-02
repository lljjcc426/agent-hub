/** Counters reported by one inference. Cached input is a subset of inputTokens. */
export type ModelUsage = {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  totalTokens?: number
  costMicros?: number
}

function count(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid model usage counter: ' + name)
  }
  return value
}

/** Retain only known counters, with no estimates for unreported usage. */
export function modelUsage(value: unknown): ModelUsage | undefined {
  if (value == null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid model usage')
  const fields = value as Record<string, unknown>
  const usage: ModelUsage = {
    inputTokens: count('inputTokens', fields.inputTokens),
    outputTokens: count('outputTokens', fields.outputTokens),
  }
  if (fields.cachedInputTokens != null)
    usage.cachedInputTokens = count('cachedInputTokens', fields.cachedInputTokens)
  if (fields.totalTokens != null) usage.totalTokens = count('totalTokens', fields.totalTokens)
  if (fields.costMicros != null) usage.costMicros = count('costMicros', fields.costMicros)
  return usage
}
