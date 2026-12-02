import { createHash } from 'node:crypto'
import type { HarnessTool, JsonObject, ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'

export interface SandboxJob {
  state: 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  exitCode: number | null
  output: string
  /** Byte cursor for the next output page, if available. */
  nextOffset: number | null
}

export type SandboxAction =
  | { type: 'start'; jobId: string; command: string }
  | { type: 'inspect' | 'stop'; jobId: string }

/** A host-owned isolated environment bound to one workspace/grant. */
export interface SandboxDriver {
  /** Probe the actual execution environment. A disabled driver returns false. */
  probe(): Promise<boolean>
  authorize(action: SandboxAction, context: ToolContext): Promise<boolean>
  /** Reserve jobId durably before launching; the same ID and payload must never start a second process. */
  start(jobId: string, command: string, context: ToolContext): Promise<SandboxJob>
  inspect(jobId: string, offset: number, byteLimit: number, context: ToolContext): Promise<SandboxJob | null>
  /** May return stopping. Only report cancelled after observing termination. */
  stop(jobId: string, context: ToolContext): Promise<SandboxJob>
}

const outputPageBytes = 8192
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const ownerKey = (context: ToolContext) => hash(JSON.stringify([context.principal, context.runId, context.taskId]))
export function sandboxJobId(context: ToolContext): string {
  return ownerKey(context) + '.' + hash(context.operationId)
}

function ownedJob(value: unknown, context: ToolContext): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(value)
    || !value.startsWith(ownerKey(context) + '.')) throw new ToolNotExecutedError('Job is outside this task')
  return value
}

function receipt(jobId: string, record: SandboxJob, offset = 0): JsonObject {
  const { state, exitCode, output, nextOffset } = record
  if (!['running', 'stopping', 'completed', 'failed', 'cancelled', 'unknown'].includes(state)
    || (exitCode !== null && !Number.isSafeInteger(exitCode))
    || typeof output !== 'string' || Buffer.byteLength(output) > outputPageBytes
    || (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset))) {
    throw new Error('Sandbox returned an invalid job receipt')
  }
  return { jobId, state, exitCode, output, nextOffset }
}

/** Enable job tools only on explicit host injection. No local shell fallback. */
export async function createSandboxTools(driver: SandboxDriver): Promise<HarnessTool[]> {
  if (!await driver.probe()) return []
  const jobIdField = { type: 'string', pattern: '^[0-9a-f]{64}\\.[0-9a-f]{64}$' }
  async function permit(action: SandboxAction, context: ToolContext) {
    if (context.signal.aborted) throw new ToolNotExecutedError('Sandbox operation cancelled before dispatch')
    const authorized = await driver.authorize(action, context).catch(() => {
      throw new ToolNotExecutedError('Sandbox authorization unavailable')
    })
    if (!authorized) throw new ToolNotExecutedError('Sandbox operation is not authorized')
    if (context.signal.aborted) throw new ToolNotExecutedError('Sandbox operation cancelled before dispatch')
  }
  return [
    {
      name: 'job_start', effect: 'write',
      description: 'Start a command in the authorized sandbox. Use its jobId to read output and confirm the final exit state.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { command: { type: 'string', minLength: 1, maxLength: 8000 } }, required: ['command'] },
      async execute({ command }, context) {
        if (typeof command !== 'string' || !command.trim() || command.includes('\0') || command.length > 8000) {
          throw new ToolNotExecutedError('Invalid command')
        }
        const jobId = sandboxJobId(context)
        await permit({ type: 'start', jobId, command }, context)
        try {
          const result = await driver.start(jobId, command, context)
          if (result.state === 'unknown') throw new Error('Unconfirmed start')
          return receipt(jobId, result)
        } catch {
          // The transport can lose the response after starting the command. Retain the
          // address for read-only reconciliation and let the runtime hold the write.
          throw new Error('Job start is unconfirmed. Inspect job ' + jobId)
        }
      }
    },
    {
      name: 'job_status', effect: 'read',
      description: 'Read a job state and a bounded output page, continuing from nextOffset.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { jobId: jobIdField, offset: { type: 'integer', minimum: 0 } }, required: ['jobId'] },
      async execute(args, context) {
        const jobId = ownedJob(args.jobId, context)
        const offset = args.offset ?? 0
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid job output offset')
        await permit({ type: 'inspect', jobId }, context)
        const job = await driver.inspect(jobId, offset, outputPageBytes, context)
        if (!job) throw new Error('Job record is unavailable')
        return receipt(jobId, job, offset)
      }
    },
    {
      name: 'job_stop', effect: 'write',
      description: 'Request cancellation of a job. Poll job_status until the sandbox observes a terminal state.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { jobId: jobIdField }, required: ['jobId'] },
      async execute(args, context) {
        const jobId = ownedJob(args.jobId, context)
        await permit({ type: 'stop', jobId }, context)
        try {
          const job = await driver.stop(jobId, context)
          if (job.state === 'unknown') throw new Error('Unconfirmed stop')
          return receipt(jobId, job)
        } catch {
          throw new Error('Job stop is unconfirmed. Inspect job ' + jobId)
        }
      }
    }
  ]
}
