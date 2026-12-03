import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { OperationError, type Operation } from './operation-errors.ts'

// Only host-owned types/status metadata are inspected. SDK messages may include
// provider response bodies; never carry them (including as Error.cause) outward.
export function toolFailure(operation: Operation, error: unknown, signal?: AbortSignal, httpStatus?: number) {
  if (signal?.aborted) return new OperationError(operation, 'cancelled')
  if (error instanceof OperationError) return new OperationError(operation, error.code)
  const code = httpStatus ?? (error instanceof StreamableHTTPError ? error.code : undefined)
  if (typeof code === 'number') {
    if (code === 401) return new OperationError(operation, 'auth_required')
    if (code === 403) return new OperationError(operation, 'provider_rejected')
    if (code === 429) return new OperationError(operation, 'rate_limited')
    if (code === 408 || (Number.isInteger(code) && code >= 500 && code <= 599))
      return new OperationError(operation, 'transient')
  }
  return new OperationError(operation, 'operation_failed')
}
