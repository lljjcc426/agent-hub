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
  /** Bounded provider error code, e.g. a Google RPC reason such as API_KEY_INVALID. */
  providerCode?: string
  requestId?: string
  retryAfterMs?: number
  partialOutput?: boolean
  imageInputRejected?: boolean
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

/** Inspect the bounded diagnostic in memory. Never expose the provider's message. */
export function rejectsImageInput(status: number | undefined, code: unknown, message: unknown) {
  if (status !== 400 && status !== 415 && status !== 422) return false
  const detail = [code, message].filter(value => typeof value === 'string')
    .map(value => value.slice(0, 4096).replace(/[_-]/g, ' ')).join(' ')
  return /(?:unsupported|does not support|doesn't support|cannot accept|invalid content type)[^.!?\n]{0,60}\b(?:images?|vision|input image|image url)\b|\b(?:images?|vision|input image|image url)\b[^.!?\n]{0,60}(?:not supported|unsupported|not allowed|not enabled|only supported)|\btext only model\b/i.test(detail)
}

export function providerError(status?: number, body?: unknown, details: ModelErrorDetails = {}) {
  const error = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  // Google-style error bodies carry the machine-readable reason in a nested
  // details array (e.g. { "@type": ".../ErrorInfo", "reason": "API_KEY_INVALID" }),
  // while the top-level code is numeric and the status is a generic RPC name.
  // Without the reason, a bad Gemini key (HTTP 400, not 401) is indistinguishable
  // from any other invalid request, and the host cannot classify it.
  const reason = (Array.isArray(error.details) ? error.details : [])
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).reason : undefined))
    .find((value): value is string => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,100}$/.test(value))
  const providerCode =
    reason ??
    (typeof error.status === 'string' && /^[A-Z][A-Z0-9_]{1,100}$/.test(error.status) ? error.status : undefined) ??
    (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,100}$/.test(error.code) ? error.code : undefined)
  const codes = [error.code, error.type, error.status, reason]
    .filter((s) => typeof s === 'string')
    .join(' ')
    .toLowerCase()
  const message = typeof error.message === 'string' ? error.message.slice(0, 4096).toLowerCase() : ''
  let category: ModelErrorCategory
  if (
    status === 401 ||
    status === 403 ||
    providerCode === 'API_KEY_INVALID' ||
    /authentication_error|permission_denied|unauthenticated|api_key_invalid/.test(codes)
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
    status
      ? 'Model provider returned HTTP ' + status + (providerCode ? ' · ' + providerCode : '')
      : 'Model provider reported ' + category + (providerCode ? ' · ' + providerCode : ''),
    { ...(status !== undefined && { status }), ...(providerCode && { providerCode }),
      ...(category === 'invalid_request' && rejectsImageInput(status, codes, message) && { imageInputRejected: true }), ...details },
  )
}

export const incompleteStream = (message: string) => new ModelProviderError('stream_interrupted', message)
