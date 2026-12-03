import { Ajv } from 'ajv'
import type { JsonObject, RunEvent } from './index.js'

export const wireVersion = 1 as const
export interface EventEnvelope extends RunEvent {
  version: 1
  runId: string
}
export const eventEnvelopeSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'runId', 'sequence', 'taskId', 'type', 'data'],
  properties: {
    version: { const: 1 },
    runId: { type: 'string', minLength: 1 },
    sequence: { type: 'integer', minimum: 1 },
    taskId: { type: 'string', minLength: 1 },
    type: { type: 'string', minLength: 1 },
    data: { type: 'object' },
  },
} as const
const validate = new Ajv({ ownProperties: true }).compile(eventEnvelopeSchema)
export function parseRunEvent(value: unknown): EventEnvelope {
  if (!validate(value)) throw new Error('Invalid or unsupported harness event envelope')
  return value as unknown as EventEnvelope
}
export function wireEvent(runId: string, event: RunEvent) {
  return parseRunEvent({ ...event, runId, version: wireVersion })
}

/** Supported contracts; each run advertises only tools actually granted by its host. */
export function capabilities(): JsonObject {
  return {
    wireVersion,
    protocols: ['chat-completions', 'responses', 'anthropic', 'gemini'],
    coordination: ['batch', 'async'],
    storage: [
      'events',
      'subscribe-after',
      'checkpoints',
      'local-process-recovery',
      'explicit-reconciliation',
      'selective-retry',
      'sessions',
      'bound-approvals',
    ],
    environment: ['file-snapshots', 'private-proposals', 'artifact-acceptance', 'public-tests'],
    mcp: ['stdio', 'streamable-http'],
    toolMechanisms: ['scoped-connectors','progressive-discovery','code-mode','retained-results'],
  }
}
