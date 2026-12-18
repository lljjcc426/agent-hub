export type * from './contracts/index.js'
export { ToolNotExecutedError, ToolArgumentError, ToolOutcomeUnknownError } from './contracts/errors.js'
export { EvidenceIndex, evidenceTerms, passages, type EvidencePassage, type SessionEvidence } from './context/evidence.js'
export { PeerInbox } from './runtime/peer-inbox.js'
export { PeerTeam, peerBoard, peerInput, peerInstructions, type PeerLetter, type PeerMember, type PeerState } from './runtime/peer-team.js'
export { writeTodos, readTodos, todoTools, todoReceipt, todoGuidance, type TodoBoard, type TodoItem } from './runtime/todos.js'
export { questionTools, questionGuidance, parseAskUser, type UserQuestion, type QuestionOption, type AskUserArgs } from './runtime/questions.js'
export { questionForm, formOption, validateFields, checkQuestionAnswer, type QuestionForm, type FormView, type FormField, type FormValue, type FormAnswers } from './runtime/form.js'
export { formAnswers } from './runtime/form-values.js'
export { awaitQuestion } from './runtime/question.js'
export { TaskTeam, type TeamStore } from './runtime/team.js'
export { parseDelegation, schedule as scheduleDelegation, withDependencyProposals } from './runtime/delegate.js'
export { runHarness } from './runtime/run.js'
export { planTextReplacements, applyTextReplacements } from './environments/text-operations.js'
export { createArtifactReader, type ArtifactPage } from './runtime/artifact-reader.js'
export { reviewProposal } from './runtime/proposal-review.js'
export { readReportText } from './runtime/handoff.js'
export { SqliteRunStore } from './storage/sqlite.js'
export { createChatCompletionsProvider, type ChatCompletionsOptions } from './providers/chat-completions.js'
export {
  createModelProvider,
  defaultModelBaseUrl,
  parseModelProtocol,
  type ModelProtocol,
  type ModelConnectionOptions,
} from './providers/model-provider.js'
export { createGeminiProvider, type GeminiOptions } from './providers/gemini.js'
export { createAnthropicProvider } from './providers/anthropic.js'
export { createResponsesProvider } from './providers/responses.js'
export { createProposalWorkspace } from './environments/proposals.js'
export { createWorkspace } from './environments/workspace.js'
export {
  createSandboxTools,
  sandboxJobId,
  type SandboxDriver,
  type SandboxAction,
  type SandboxJob,
} from './environments/sandbox.js'
export { connectMcpTools, type McpConnectionOptions, type McpConnection } from './connectors/mcp.js'
export {
  createNativeExecutor,
  type NativeExecutorOptions,
  type ExternalExecutor,
  type ExternalGrant,
  type ExternalRequest,
  type ExternalResult,
} from './executors/native-cli.js'
export { createExternalExecutorTool } from './executors/tool.js'
export { utf8TokenUpperBound } from './providers/capacity.js'
export { ModelProviderError, rejectsImageInput, type ModelErrorCategory, type ModelErrorDetails } from './providers/errors.js'
export { meteredProvider, type ProviderTariff } from './providers/metered.js'
export {
  capabilities,
  wireVersion,
  wireEvent,
  parseRunEvent,
  eventEnvelopeSchema,
  type EventEnvelope,
} from './contracts/protocol.js'

export { subscribeRun } from './runtime/subscribe.js'
export { createFileSystemWorkspace, type FileSystemDriver, type FilePage } from './environments/filesystem.js'
export { createMemoryWorkspace } from './environments/memory-files.js'
export { createGitWorkspace } from './environments/git-files.js'
export { runMetrics } from './runtime/metrics.js'
export { admitObjectiveStep, appendReportCheckpoint, checkpointReport, ObjectiveBudgetExhausted, reportInstruction,
  createReportCheckpointTool, checkpointDescription, reportCheckpointInput,
  type ObjectiveAdmission, type ObjectiveBudget, type ReportCheckpoint } from './runtime/work-objective.js'

export { createPublicTestCommand } from './executors/public-test-command.js'

export { searchMatcher, hitContext } from './environments/text-location.js'
export { patchMismatch } from './environments/patch-diagnostic.js'
export { fileChangeCommand, parseFileChange, changeSchema, type FileChange } from './environments/file-change.js'
export { terminalCommand, writeCommandInput, hasSystemTerminal, type InputMode } from './executors/terminal.js'
export { InFlight } from './environments/in-flight.js'
export { createWorkingTreeSnapshot } from './environments/working-tree.js'

export { ConnectorManager, type ConnectorConnection, type ConnectorGrant, type ConnectorScope } from './connectors/manager.js'
export { checkSshAccess, createSshConnection, sshTargetAddress } from './connectors/ssh.js'
export { SshCredentialError } from './connectors/ssh-password.js'
export { remoteWorkspaceOptions, remoteWorkspaceTools, sshWorkspaceLaunch } from './remote/workspace-profile.js'
export { provisionSshWorkspace } from './remote/portable-workspace.js'
export { feishuThreadConnection, feishuReplyUuid } from './connectors/feishu-thread.js'
export { githubIssueConnection, connectGithubIssueMcp, type IssueBinding } from './connectors/github-issue.js'
export { runToolProgram, codeTool } from './tools/code-mode.js'
export { findTools, toolSummary, definitionJson } from './tools/catalog.js'
export { resultMetadata } from './tools/results.js'

export { schemaCompiler as createToolSchemaCompiler, schemaError as toolSchemaError } from './runtime/registry.js'
export { discoverMcpToolNames, openMcpCatalog, type McpAction, type McpCatalog, type McpCatalogOptions, type McpTransport } from './connectors/mcp-session.js'
export { ConnectorReceipts, type ConnectorReceipt, type ConnectorReceiptStore } from './connectors/receipts.js'
export { openScopedMcp, discoverConnectorTools, type ScopedMcp, type McpBinding, type CatalogSelection } from './connectors/scoped-mcp.js'
export { createHostedToolSurface, type HostedSurfaceOptions } from './tools/hosted-surface.js'
export { projectHostedResult, textPage, fitResourcePage, type HostedToolResult } from './tools/hosted-results.js'
export { HostedApprovalGate, type HostedApproval, type ApprovalClaim } from './tools/hosted-approval.js'
export { McpSessionPool } from './connectors/session-pool.js'

export { createPagedWorkspace, readSnapshot, fileDigest, type PagedWorkspaceDriver } from './environments/paged-workspace.js'
export type { WorkspaceListPage } from './environments/workspace-list.js'
export { linePage, searchText, textParts } from './environments/paged-text.js'
export { terminalInput, terminalRead, terminalFacts, workspaceTerminalTool } from './environments/terminal-contract.js'
export { TerminalSessions, type TerminalScope, type TerminalProcess, type TerminalDriver } from './environments/terminal-sessions.js'
export { hostShellCommand, sandboxCommand, sandboxEnvironment, networkEnvironment, type CommandSpec, type OsSandboxDriver } from './environments/command-launch.js'
export { workspaceReadDefinitions, validRetainedPath, pathSchema, fileDefinition, listInput, readInput, searchInput } from './environments/workspace-contract.js'
export { createSnapshotMount } from './environments/paged-workspace.js'
export { createCommandSnapshot, shellInput, executeWorkspaceShell } from './environments/workspace-command.js'
export { populateProjectFork } from './environments/project-fork.js'

export { WorkspaceManager, workspaceHistoryPaths, type WorkspaceRecord, type WorkspaceIntegration } from './environments/workspace-manager.js'
export { workspaceGitPath } from './environments/workspace-git.js'
export { type WorkspaceVersion } from './environments/workspace-git.js'
export { WorkingSet, observation, type Observation } from './context/working-set.js'
export { verificationSummary, type VerificationAttempt } from './environments/verification.js'

export * from './team/state.js'
