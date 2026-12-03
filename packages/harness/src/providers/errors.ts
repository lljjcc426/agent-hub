import type { JsonObject, ModelUsage } from '../contracts/index.js'

export type ModelErrorCategory =
  | 'rate_limit'
  | 'transient'
  | 'context_length'
  | 'authentication'
  | 'invalid_request'
  | 'stream_interrupted'
  | 'protocol'
  | 'quota_exhausted'

export interface ModelErrorDetails {
  status?: number
  requestId?: string
  retryAfterMs?: number
  partialOutput?: boolean
  usage?: ModelUsage
}

/** Only bounded, public diagnostics are placed in events. Provider error bodies can contain prompt or key material. */
export class ModelProviderError extends Error {
  override name = 'ModelProviderError'
  constructor(
    readonly category: ModelErrorCategory,
    message: string,
    readonly details: ModelErrorDetails = {},
  ) {
    super(message)
  }
  get retryable() {
    return ['rate_limit', 'transient', 'stream_interrupted'].includes(this.category)
  }
  diagnostic(): JsonObject {
    const { usage, ...details } = this.details
    return {
      category: this.category,
      ...details,
      partialOutput: !!details.partialOutput,
      retryable: this.retryable,
      recovery: this.category === 'context_length' ? 'reproject' : this.retryable ? 'retry' : 'stop',
      usageKnown: !!usage,
    }
  }
}

function retryAfter(value: string | null) {
  if (!value) return undefined
  const delay = /^\d+$/.test(value)
    ? Math.min(Number.MAX_SAFE_INTEGER, Number(value) * 1000)
    : /^[A-Za-z]{3,9}[ ,]/.test(value)
      ? Date.parse(value) - Date.now()
      : NaN
  return Number.isFinite(delay) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, delay)) : undefined
}

export function responseDetails(headers: Headers): ModelErrorDetails {
  const id = headers.get('x-request-id') ?? headers.get('request-id') ?? headers.get('x-goog-request-id')
  const delay = retryAfter(headers.get('retry-after'))
  return {
    ...(id && /^[\w.:/-]{1,160}$/.test(id) && { requestId: id }),
    ...(delay !== undefined && { retryAfterMs: delay }),
  }
}

export function providerError(status?: number, body?: unknown, details: ModelErrorDetails = {}) {
  const error = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const codes = [error.code, error.type, error.status]
    .filter((s) => typeof s === 'string')
    .join(' ')
    .toLowerCase()
  const message = typeof error.message === 'string' ? error.message.slice(0, 4096).toLowerCase() : ''
  let category: ModelErrorCategory
  if (
    status === 401 ||
    status === 403 ||
    /authentication_error|permission_denied|unauthenticated/.test(codes)
  )
    category = 'authentication'
  else if (
    status === 413 ||
    /context_length_exceeded|context_window_exceeded|prompt_too_long|input_too_long/.test(codes) ||
    /maximum context length|prompt is too long|exceeds? (?:the )?(?:maximum |model.s )?(?:context (?:length|window)|.*input token limit)|input token count.*exceeds/.test(
      message,
    )
  )
    category = 'context_length'
  else if (/insufficient_quota|billing_hard_limit_reached/.test(codes)) category = 'quota_exhausted'
  else if (status === 429 || /rate_limit|resource_exhausted/.test(codes)) category = 'rate_limit'
  else if (
    status === 408 ||
    status === 409 ||
    (status !== undefined && status >= 500) ||
    /overloaded|server_error|api_error|unavailable|internal_error/.test(codes)
  )
    category = 'transient'
  else
    category =
      (status !== undefined && status >= 400 && status < 500) ||
      /invalid_request|invalid_argument/.test(codes)
        ? 'invalid_request'
        : 'protocol'
  return new ModelProviderError(
    category,
    status ? 'Model provider returned HTTP ' + status : 'Model provider reported ' + category,
    { ...(status !== undefined && { status }), ...details },
  )
}

export const incompleteStream = (message: string) => new ModelProviderError('stream_interrupted', message)
