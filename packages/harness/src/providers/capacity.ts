import type { JsonObject, ModelCapacity, ModelMeasurement } from '../contracts/index.js'
import { ModelProviderError } from './errors.js'

/** Opt in only when the deployment guarantees at most one token per wire byte plus this template overhead. */
export function utf8TokenUpperBound(templateOverheadTokens: number) {
  if (!Number.isSafeInteger(templateOverheadTokens) || templateOverheadTokens < 0)
    throw new Error('Invalid template token allowance')
  return {
    id: 'utf8-byte-bound/v1/' + templateOverheadTokens,
    count(body: JsonObject) {
      return {
        tokens: Buffer.byteLength(JSON.stringify(body)) + templateOverheadTokens,
        kind: 'upper-bound' as const,
      }
    },
  }
}

export function capacityRatio(capacity?: ModelCapacity, measured?: ModelMeasurement) {
  const input = measured?.input,
    wire = measured?.wireBytes
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (
    (input && (!valid(input.tokens) || !['exact', 'upper-bound'].includes(input.kind))) ||
    (wire !== undefined && !valid(wire))
  )
    throw new Error('Invalid model input measurement')
  if (!capacity) return 1
  if (
    !valid(capacity.maxOutputTokens) ||
    [capacity.maxRequestBytes, capacity.maxInputTokens, capacity.contextWindowTokens].some(
      (n) => n !== undefined && (!valid(n) || !n),
    )
  )
    throw new Error('Invalid model capacity')
  if (capacity.maxRequestBytes !== undefined) {
    if (wire === undefined) throw new Error('Model requires a wire byte measurement')
    if (wire > capacity.maxRequestBytes) return capacity.maxRequestBytes / wire
  }
  if (capacity.contextWindowTokens === undefined && capacity.maxInputTokens === undefined) return 1
  if (!input) throw new Error('Model requires an exact input token count or a guaranteed upper bound')
  const room = Math.min(
    capacity.maxInputTokens ?? Infinity,
    capacity.contextWindowTokens === undefined
      ? Infinity
      : capacity.contextWindowTokens - capacity.maxOutputTokens,
  )
  if (room < 1)
    throw new ModelProviderError('context_length', 'Model window has no room after the output reservation')
  return Math.min(1, room / Math.max(1, input.tokens))
}
