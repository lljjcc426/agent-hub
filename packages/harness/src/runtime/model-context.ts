import type { ModelMeasurement, ModelProvider } from '../contracts/index.js'
import type { projectContext } from '../context/projection.js'
import { capacityRatio } from '../providers/capacity.js'
import { ModelProviderError } from '../providers/errors.js'

export type ContextView = ReturnType<typeof projectContext>
export type Project = (targetBytes?: number) => ContextView

function viewBytes(view: ContextView) {
  return view.receipt?.afterBytes ?? view.serializedBytes!
}

/** Byte targets select history. Only measurements of the actual candidate admit inference. */
export async function fitModelContext(
  provider: ModelProvider,
  project: Project,
  signal: AbortSignal,
  targetBytes?: number,
  rejectedInput?: number,
) {
  let prior = Infinity
  for (let count = 0; count < 16; count++) {
    signal.throwIfAborted()
    const view = project(targetBytes)
    const bytes = viewBytes(view)
    let measurement: ModelMeasurement | undefined
    let ratio: number
    try {
      measurement = await provider.measure?.({ messages: view.messages, tools: view.tools }, signal)
      ratio = capacityRatio(provider.capacity, measurement)
    } catch (error) {
      if (!(error instanceof ModelProviderError) || error.category !== 'context_length' || targetBytes === 1)
        throw error
      ratio = 0.5
    }
    signal.throwIfAborted()
    const inputSize = measurement?.input?.tokens ?? measurement?.wireBytes ?? bytes
    if (ratio >= 1 && (rejectedInput === undefined || inputSize < rejectedInput))
      return { view, measurement, targetBytes, bytes, inputSize }
    if (targetBytes === 1) {
      const size = measurement?.input
        ? measurement.input.tokens + ' input tokens'
        : (measurement?.wireBytes ?? bytes) + ' bytes'
      throw new ModelProviderError(
        'context_length',
        'Model context cannot fit the required instructions, task, tool schemas and replay state (' +
          size +
          ', output reserve ' +
          (provider.capacity?.maxOutputTokens ?? 'unknown') +
          '). Reduce required input or select a larger model.',
      )
    }
    targetBytes =
      bytes >= prior || count === 14 ? 1 : Math.max(1, Math.floor(bytes * Math.min(0.75, ratio * 0.94)))
    prior = bytes
  }
  throw new ModelProviderError('context_length', 'Model context projection exhausted')
}
