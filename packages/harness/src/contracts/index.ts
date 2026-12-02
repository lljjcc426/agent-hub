import type { ModelUsage } from './usage.js'
export type { ModelUsage } from './usage.js'

/** Values that can be durably recorded or sent to another process. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type JsonObject = { [key: string]: Json }

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: JsonObject
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; calls: ToolCall[] }
  | { role: 'tool'; callId: string; content: string }

export interface ModelStepResult {
  text: string
  calls: ToolCall[]
  usage?: ModelUsage
}

export interface ModelProvider {
  /** Non-secret binding identity used when checking repeated requests. */
  readonly id: string
  step(request: {
    messages: readonly Message[]
    tools: readonly ToolDefinition[]
    signal: AbortSignal
  }): Promise<ModelStepResult>
}

export interface ToolContext {
  principal: string
  runId: string
  taskId: string
  operationId: string
  signal: AbortSignal
}

export interface HarnessTool extends ToolDefinition {
  effect: 'read' | 'write'
  /** Validate arguments before performing any effect. */
  execute(args: JsonObject, context: ToolContext): Promise<Json>
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export interface RunRecord {
  runId: string
  principal: string
  requestId: string
  status: RunStatus
  output: string | null
}

export interface EventInput {
  taskId: string
  type: string
  data: JsonObject
}
export interface RunEvent extends EventInput {
  sequence: number
}

export interface RunStore {
  claim(principal: string, requestId: string, fingerprint: string): { fresh: boolean; run: RunRecord }
  get(principal: string, runId: string): RunRecord | undefined
  append(principal: string, runId: string, event: EventInput): void
  finish(principal: string, runId: string, status: Exclude<RunStatus, 'running'>, output: string): RunRecord
  events(principal: string, runId: string, after?: number, limit?: number): RunEvent[]
}

/** Bind root capabilities and per-task input snapshots to one filesystem/workspace grant. */
export interface WorkspaceBinding {
  readonly scopeKey: string
  readonly tools: readonly HarnessTool[]
  childTools(files: readonly string[], owner: ToolContext): Promise<readonly HarnessTool[]>
}

export interface RunOptions {
  provider: ModelProvider
  /** Use a host-selected provider for delegated tasks. Defaults to the root provider. */
  childProvider?: ModelProvider
  store: RunStore
  tools?: readonly HarnessTool[]
  prompt: string
  instructions?: string
  principal: string
  requestId: string
  /** Bind requests to the host's workspace, grant and configuration revision. */
  scopeKey: string
  signal?: AbortSignal
  /** Reports admission (including duplicate requests) before inference starts. */
  onClaimed?: (run: RunRecord) => void
  allowDelegation?: boolean
  limits?: { maxSteps?: number; maxChildren?: number; concurrency?: number; maxToolCalls?: number }
  /** Return read tools restricted to the requested immutable material. */
  childTools?: WorkspaceBinding['childTools']
}
