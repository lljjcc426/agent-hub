import type { JsonObject } from './index.js'

/** An adapter may throw this only if it knows the requested mutation did not occur. */
export class ToolNotExecutedError extends Error {
  constructor(message: string, readonly details?: JsonObject) { super(message) }
  override name = 'ToolNotExecutedError'
}
