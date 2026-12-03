import { createHash } from 'node:crypto'
import type { ModelProvider } from '../contracts/index.js'

export interface ProviderTariff {
  /** Upper bounds guaranteed by the deployment's tokenizer and serving configuration. */
  contextTokens: number
  maxOutputTokens: number
  inputMicrosPerMillion?: number
  outputMicrosPerMillion?: number
}

/** Use only for deployments with a known context cap. Cost is based on the host-supplied tariff. */
export function meteredProvider(provider: ModelProvider, config: ProviderTariff): ModelProvider {
  for (const n of [config.contextTokens, config.maxOutputTokens])
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('Invalid context or completion cap')
  const priced = config.inputMicrosPerMillion !== undefined || config.outputMicrosPerMillion !== undefined
  if (
    priced &&
    [config.inputMicrosPerMillion, config.outputMicrosPerMillion].some(
      (n) => !Number.isSafeInteger(n) || Number(n) < 0,
    )
  )
    throw new Error('Supply both nonnegative integer prices in micros per million tokens')
  const price = (input: number, output: number) => {
    const micros =
      (BigInt(input) * BigInt(config.inputMicrosPerMillion!) +
        BigInt(output) * BigInt(config.outputMicrosPerMillion!) +
        999999n) /
      1000000n
    if (micros > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Price outside supported range')
    return Number(micros)
  }
  const tokens = config.contextTokens + config.maxOutputTokens
  if (!Number.isSafeInteger(tokens)) throw new Error('Token cap outside supported range')
  const upper = priced
    ? { tokens, costMicros: price(config.contextTokens, config.maxOutputTokens) }
    : { tokens }
  return {
    id:
      provider.id +
      '/tariff/' +
      createHash('sha256')
        .update(
          JSON.stringify([
            config.contextTokens,
            config.maxOutputTokens,
            config.inputMicrosPerMillion,
            config.outputMicrosPerMillion,
          ]),
        )
        .digest('hex'),
    quote: () => upper,
    async step(req) {
      // Provider-private signed state is bound to the underlying transport identity, which is unchanged by metering.
      const reply = await provider.step(req)
      if (!priced || !reply.usage) return reply
      return {
        ...reply,
        usage: { ...reply.usage, costMicros: price(reply.usage.inputTokens, reply.usage.outputTokens) },
      }
    },
  }
}
