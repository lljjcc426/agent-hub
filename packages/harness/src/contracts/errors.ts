import type { JsonObject } from './index.js'

/** An adapter may throw this only if it knows the requested mutation did not occur. */
export class ToolNotExecutedError extends Error {
  constructor(message: string, readonly details?: JsonObject) { super(message) }
  override name = 'ToolNotExecutedError'
}

/** The adapter identified invalid input before performing a tool operation. */
export class ToolArgumentError extends ToolNotExecutedError {
  override name = 'ToolArgumentError'
}

/** The host has a durable submission without a confirmed outcome. Halt the dependent program. */
export class ToolOutcomeUnknownError extends Error {
  constructor() { super('A tool outcome is uncertain. Inspect its recorded operation before retrying.') }
  override name = 'ToolOutcomeUnknownError'
}
