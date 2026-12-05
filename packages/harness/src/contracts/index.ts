import type { ConnectorGrant, ConnectorScope } from '../connectors/manager.js'
import type { SessionEvidence } from '../context/evidence.js'
import type { ModelUsage } from './usage.js'
export type { ModelUsage } from './usage.js'

/** Maximum serialized tool-result bytes delivered intact to the model. */
export const maxResultBytes = 32 * 1024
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

export interface ProviderState {
  providerId: string
  items: Json[]
}

export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; calls: ToolCall[]; providerState?: ProviderState }
  | { role: 'tool'; callId: string; content: string }

export interface ModelStepResult {
  text: string
  calls: ToolCall[]
  providerState?: ProviderState
  usage?: ModelUsage
}

export interface ModelInput {
  messages: readonly Message[]
  tools: readonly ToolDefinition[]
}

export interface InputTokenCount {
  tokens: number
  kind: 'exact' | 'upper-bound'
}

export interface ModelMeasurement {
  input?: InputTokenCount
  wireBytes?: number
}

export interface ModelCapacity {
  /** Shared input + reserved output window; some deployments also impose a separate input limit. */
  contextWindowTokens?: number
  maxInputTokens?: number
  maxOutputTokens: number
  maxRequestBytes?: number
}

export interface ModelProvider {
  /** Non-secret binding identity used when checking repeated requests. */
  readonly id: string
  readonly capacity?: Readonly<ModelCapacity>
  measure?(request: ModelInput, signal: AbortSignal): ModelMeasurement | Promise<ModelMeasurement>
  /** Provider-guaranteed upper bound for an inference with these messages and tools. */
  quote?(request: ModelInput & { measurement?: ModelMeasurement }): {
    tokens: number
    costMicros?: number
  } | undefined
  step(request: {
    messages: readonly Message[]
    tools: readonly ToolDefinition[]
    signal: AbortSignal
    onText?: (delta: string) => void
  }): Promise<ModelStepResult>
}

export interface ToolContext {
  /** Host-bound session and environment for actions explicitly authorized across turns. */
  sessionId?: string
  scopeKey?: string
  principal: string
  runId: string
  taskId: string
  operationId: string
  /** Current task attempt. Selective retry advances it; process recovery retains it. */
  attemptId?: string
  grantDigest?: string
  callId?: string
  signal: AbortSignal
}

export interface HarnessTool extends ToolDefinition {
  unmeteredInference?: true
  effect: 'read' | 'write'
  /** Validate arguments before performing any effect. */
  execute(args: JsonObject, context: ToolContext): Promise<Json>
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled'
/** A host may execute several provider turns inside one run, or one of its child tasks. */
export interface HarnessTaskRef {
  sessionId: string
  runId: string
  taskId: string
  parentTaskId?: string
}

export interface RunRecord {
  /** Set by a host store that binds this provider turn to an existing task. */
  taskId?: string
  sessionId?: string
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

export interface RunCommand {
  id: string
  taskId: string
  action: 'message' | 'stop'
  text: string
}

export interface ApprovalDecision {
  challenge: string
  decision: 'allow' | 'deny'
}

export type ResultDurability = 'invocation' | 'process' | 'durable' | 'unspecified'

/** Payload access is host scoped. The run journal retains ownership and enforces grants on every read. */
export interface OriginalBodyStore {
  readonly id: string
  readonly durability: ResultDurability
  put(principal: string, runId: string, ref: string, raw: string, expiresAt?: number): void | Promise<void>
  /** Offsets and lengths are Unicode code points in serialized JSON. */
  page(principal: string, runId: string, ref: string, offset: number, length: number): string | undefined | Promise<string | undefined>
}

export interface ExecutionJournal {
  readonly durability?: ResultDurability
  read(key: string): JsonObject | undefined
  put(key: string, value: JsonObject, event?: EventInput): void
  commands(): RunCommand[]
  sealTask(taskId: string, consumed: ReadonlySet<string>): boolean
}

export interface RunStore {
  /** Optional backing for retained original payloads (e.g. a SQLite file). */
  readonly originalBodies?: OriginalBodyStore
  decideApproval?(principal: string, runId: string, decision: ApprovalDecision): void
  command?(principal: string, runId: string, command: RunCommand): void
  attachSession?(principal: string, runId: string, sessionId: string, binding: string, recentTurns?: number, historyBytes?: number): Message[]
  sessionEvidence?(principal: string, runId: string): SessionEvidence | undefined
  journal?(principal: string, runId: string): ExecutionJournal
  takeOver?(principal: string, requestId: string, fingerprint: string): { fresh: boolean; run: RunRecord }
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
  captureFiles?: (files: readonly string[], context: ToolContext) => Promise<WorkspaceFiles>
  childTools(files: readonly string[], owner: ToolContext): Promise<readonly HarnessTool[]>
}

export interface AgentRole {
  connectorGrants?: readonly ConnectorGrant[]
  /** Optional narrower input window for this role. */
  contextBytes?: number
  /** Validate the delegated report before it can unblock a dependent task. */
  outputSchema?: JsonObject
  provider?: ModelProvider
  instructions?: string
  tools?: readonly string[]
  maxSteps?: number
}

export interface WorkspaceFile {
  text: string
  revision: string
}
export type WorkspaceFiles = Record<string, WorkspaceFile | null>

export interface PublicTestSuite {
  /** Host binding for the command, environment and public suite version. */
  readonly id: string
  run(context: ToolContext): Promise<{ passed: boolean; output: string }>
}

/** A host-owned, repeatable, read-only check of the requested behavior on one repository. */
export interface RepositoryRepairPolicy {
  readonly id: string
  snapshot(context: ToolContext): Promise<string>
  /** Return false for a reproduced issue. Throw when the check could not run. */
  verify(context: ToolContext): Promise<{ passed: boolean; output: string }>
}

export interface RunOptions {
  collaboration?: import('../runtime/collaboration.js').CollaborationBinding
  connectors?: ConnectorScope
  toolExposure?: { rootActions?: readonly string[]; inline?: readonly string[]; threshold?: number; maxActive?: number }
  resultRetention?: { inlineBytes?: number; maxBytes?: number; ttlMs?: number; store?: OriginalBodyStore }
  modelRetry?: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number }
  codeMode?: boolean
  repositoryRepair?: RepositoryRepairPolicy
  /** Serialized message and tool budget. Zero retains full history. */
  contextBytes?: number
  publicTests?: PublicTestSuite
  /** Take over a local journal only after its prior writer has exited. */
  resume?: boolean
  asyncTeam?: boolean
  /** Default to short previews of large team reports, with authorized lossless paging. */
  reportDelivery?: 'compact' | 'inline'
  sessionId?: string
  roles?: Readonly<Record<string, AgentRole>>
  /** Ask the principal to approve individual tool operations before admission. */
  approvals?: { tools: readonly string[]; timeoutMs: number }
  /** Capture the exact starting versions. Null means a new file may be proposed. */
  captureFiles?: (files: readonly string[], context: ToolContext) => Promise<WorkspaceFiles>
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
  /** Invalidate all streamed deltas from this inference attempt before a replacement can publish text. */
  onTextReset?: (taskId: string, step: number) => void
  onText?: (delta: string, taskId: string, step: number) => void
  /** Required root outputs. Re-read these from the host before accepting the run. */
  deliverables?: readonly { path: string; revision?: string; changed?: boolean }[]
  outputSchema?: JsonObject
  maxOutputRepairs?: number
  acceptOutput?: (
    text: string,
    context: ToolContext,
  ) => Promise<{ accepted: true } | { accepted: false; feedback: string }>
  onClaimed?: (run: RunRecord) => void
  allowDelegation?: boolean
  limits?: {
    maxSteps?: number
    maxChildren?: number
    concurrency?: number
    maxToolCalls?: number
    maxDepth?: number
    maxInputBytes?: number
    maxTokens?: number
    maxCostMicros?: number
    maxWallMs?: number
    /** Held back from child attempts for root synthesis. By default use the latest root reservation. */
    parentReserveTokens?: number
    parentReserveCostMicros?: number
  }
  /** Return read tools restricted to the requested immutable material. */
  childTools?: WorkspaceBinding['childTools']
}
