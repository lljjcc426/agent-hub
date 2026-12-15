import { createHash } from 'node:crypto'
import { OperationError, operationErrorCode } from '../operation-errors.ts'

// Never persist upstream prose, arbitrary identifiers or raw request headers.
const aliases = new Map([
  ...['server_error','internal_server_error','overloaded_error','service_unavailable','api_error',
    'temporarily_unavailable','request_timeout'].map(code => [code,'transient'] as const),
  ['rate_limit_exceeded','rate_limited'], ['rate_limit_error','rate_limited'],
  ['insufficient_quota','quota_exhausted'], ['billing_hard_limit_reached','quota_exhausted'],
  ['unauthorized','auth_required'], ['invalid_token','auth_required'], ['invalid_request','provider_rejected'],
  ['invalid_api_key','auth_required'], ['authentication_error','auth_required'],
  ['context_length_exceeded','context_budget_exceeded'], ['invalid_request_error','provider_rejected'],
  ['invalid_prompt','provider_rejected'], ['bad_request','provider_rejected'], ['permission_denied','provider_rejected'],
  ['permission_error','provider_rejected'], ['content_filter','provider_rejected'],
  ['content_policy_violation','provider_rejected'], ['model_not_found','configuration_invalid'],
] as const)

function known(value: unknown) {
  if (typeof value !== 'string') return
  const mapped = operationErrorCode(aliases.get(value) ?? value)
  if (mapped !== 'operation_failed') return mapped
}

function fingerprint(value: unknown) {
  return typeof value === 'string' && value.length
    ? createHash('sha256').update(value).digest('hex').slice(0, 16) : undefined
}

export class StreamFailure extends OperationError {
  readonly event: 'response.failed' | 'error' | 'embedded_error'
  readonly providerCode?: string
  readonly providerType?: string
  readonly unknownCodeHash?: string
  readonly requestIdHash?: string

  constructor(value: any, error: any) {
    const code = error?.code ?? value.code
    const type = error?.type
    const candidates = [known(code), known(value.code), known(type)]
    // Explicit authorization, quota and request errors override a transient hint.
    const terminal = candidates.find(c => c && c !== 'transient' && c !== 'rate_limited')
    super('backend_stream', terminal ?? candidates.find(Boolean))
    this.event = value.type === 'response.failed' || value.type === 'error' ? value.type : 'embedded_error'
    this.providerCode = known(code) ? code : undefined
    this.providerType = known(type) ? type : undefined
    this.unknownCodeHash = this.providerCode ? undefined : fingerprint(code ?? type)
    this.requestIdHash = fingerprint(value.request_id ?? error?.request_id ?? value.response?.id)
  }
}

export function providerError(value: any) {
  const error = value.error ?? (value.type === 'response.failed' ? value.response?.error : undefined)
  if (error || value.type === 'error' || value.type === 'response.failed')
    throw new StreamFailure(value, error)
}
