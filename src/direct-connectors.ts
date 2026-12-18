import {
  ConnectorManager,
  ToolNotExecutedError,
  githubIssueConnection,
  type ConnectorScope,
  type JsonObject,
  type ToolContext,
} from '#roppo-harness'
import { z } from 'zod'
import type { Runtime } from './runtime.ts'
import { isPersonalMcp } from './connected-apps/visibility.ts'
import type { WorkOwner } from './work.ts'
import type { ToolSpec } from './model.ts'
import type { ToolResult } from './chat-permissions.ts'
import { AppSession } from './connected-apps/session.ts'
import { DirectMcp, type ConnectorAccess, type ConnectorCall } from './direct-mcp.ts'
import type { connectorJournal } from './connector-records.ts'
import { observeDirectAccess } from './direct-tool-results.ts'
import { stableDigest } from './sources.ts'
import { recordWebActivity } from './web-activity.ts'

import { modelReadArguments, namedWebRead, readArguments, type AssignedRead, type DirectAssignedRead, type PinnedRead, type WebReadTool } from './connector-read-grants.ts'

const readIndex = z.object({ index: z.number().int().nonnegative() }).strict()
const assignedCall = readIndex.extend({ arguments: readArguments.optional() })
export const readAssigned: ToolSpec = {
  type: 'function',
  name: 'direct_connector_read',
  description: 'Read the assigned connection request at its zero-based index.',
  inputSchema: z.toJSONSchema(readIndex, { target: 'draft-7' }),
}
export const readWithAssistantArguments: ToolSpec = {
  ...readAssigned,
  description: 'Call an assigned read by index. For arguments="assistant", pass your own arguments using that read’s inputSchema. For fixed reads pass only the index.',
  inputSchema: z.toJSONSchema(assignedCall, { target: 'draft-7' }),
  modelInputSchema: z.toJSONSchema(readIndex.extend({arguments: modelReadArguments.optional()}), {target:'draft-7',io:'input'}) as JsonObject,
}

const webDescriptions: Record<WebReadTool, string> = {
  web_search: 'Search public sources. Batch distinct queries and return short candidates for reading. Limit applies per query.',
  web_read: 'Read public sources by URL, DOI, arXiv ID or snapshot. For more paragraphs pass the snapshot in sources and next_start as start. Use query to match passages. Cite links are for attribution.',
}

export function scopedWebTool(name: WebReadTool, inputSchema: Record<string, unknown>): ToolSpec {
  const { $schema, title, ...parameters } = inputSchema
  const encoded = JSON.stringify(parameters)
  if (parameters.type !== 'object' || /"\$(?:ref|dynamicRef|recursiveRef)"\s*:/.test(encoded))
    throw new ToolNotExecutedError('The web tool cannot be advertised with a compatible schema.', {
      status:'tool_schema_unsupported', tool:name, retryable:false,
    })
  const properties = parameters.properties as Record<string,unknown> | undefined
  const hint = name==='web_read' && properties?.quote && properties.claim
    ? ' With one snapshot and start, quote checks literal text and claim checks numbers. Verify context yourself.'
    : name==='web_search' && properties?.scope
      ? ' Use scope academic for papers. Partial results may omit unavailable sources.' : ''
  return {
    type:'function', name, description:webDescriptions[name]+hint,
    inputSchema:{...parameters,additionalProperties:false},
  }
}

/** Host-owned for one activation. A child receives individual read grants. */
export class DirectConnectors {
  readonly apps: AppSession
  readonly mcp: DirectMcp
  readonly github?: ConnectorScope
  readonly revision?: string
  constructor(
    private readonly host: Runtime,
    private readonly parent: WorkOwner,
    private readonly principal: string,
    private readonly current: () => void,
    githubAllowed: boolean,
    receipts: ReturnType<typeof connectorJournal>, private readonly lifetime: AbortSignal,
  ) {
    this.apps = new AppSession(host,parent,principal,receipts,lifetime)
    this.mcp = new DirectMcp(host, parent, principal, receipts, lifetime)
    const currentConfig = host.config.execution.direct?.githubIssues
    const cfg = currentConfig && { ...currentConfig }
    const revision = cfg && cfg.owner === principal && githubAllowed && host.github.chatBinding(principal) && host.github.issueBinding(cfg.account)
    if (!cfg || !revision) return
    const stillBound = () => {
      const policy = host.config.execution.direct?.githubIssues
      return (
        host.direct.toolAllowed(parent, 'github__issue_get') && policy?.owner === principal &&
        policy.account === cfg.account &&
        policy.repository === cfg.repository &&
        host.github.issueBinding(cfg.account) === revision
      )
    }
    this.revision = stableDigest(['github-issue', principal, cfg.account, cfg.repository, revision])
    const manager = new ConnectorManager()
    manager.register({
      ...githubIssueConnection(
        { id: 'github', principal, revision, account: cfg.account, repository: cfg.repository },
        async (number, ctx) => {
          current()
          return host.github.boundIssue(cfg.account, revision, cfg.repository, number, ctx.signal)
        },
      ),
      isCurrent: stillBound,
    })
    this.github = manager.bind(principal, [{ connection: 'github', tool: 'issue_get' }])
  }
  get rootTools(): ToolSpec[] {
    return (
      this.github?.tools.map(({ name, description, inputSchema }) => ({
        type: 'function',
        name,
        description,
        inputSchema,
      })) ?? []
    )
  }
  private async assistantReadBinding(read: DirectAssignedRead, signal?: AbortSignal) {
    const binding = await this.mcp.prepare(read.connection, read.tool, signal)
    if (!binding.readOnly || !binding.config.assistantReadTools?.includes(read.tool))
      throw new ToolNotExecutedError('This connector tool requires a fixed request from the parent')
    return binding
  }
  async pin(read: DirectAssignedRead, signal?: AbortSignal): Promise<PinnedRead> {
    this.current()
    const args = read.arguments
    if (args === 'assistant') {
      if (read.connection.startsWith('app:')) {
        const { readOnly, revision } = this.apps.prepare(read.connection, read.tool)
        if (!readOnly) throw new ToolNotExecutedError('Only a read tool can be delegated for assistants to call')
        return { ...read, revision }
      }
      const { revision, session } = await this.assistantReadBinding(read, signal)
      const name = namedWebRead(read)
      if (name) scopedWebTool(name,session.actions.get(read.tool)!.definition.inputSchema)
      return { ...read, revision }
    }
    if (read.connection.startsWith('app:')) return this.apps.pin({ ...read, arguments: args })
    if (read.connection === 'github' && read.tool === 'issue_get' && this.github) {
      this.github.assertCurrent()
      const issue = z
        .object({ number: z.number().int().positive().max(2147483647) })
        .strict()
        .parse(args)
      return { ...read, arguments: issue, revision: this.revision! }
    }
    const binding = await this.mcp.prepare(read.connection, read.tool, signal)
    if (!binding.readOnly || !binding.session.actions.get(read.tool)!.accepts(args))
      throw Error('Only a valid, host-declared read may be delegated')
    return { ...read, revision: binding.revision }
  }
  async describeRead(read: PinnedRead, signal: AbortSignal) {
    const { connection, tool, arguments: args } = read
    if (args !== 'assistant')
      return Buffer.byteLength(JSON.stringify(args)) <= 256 ? { connection, tool, arguments: args } : { connection, tool }
    this.current()
    if (connection.startsWith('app:')) {
      const prepared = this.apps.prepare(connection, tool)
      if (!prepared.readOnly || prepared.revision !== read.revision)
        throw new ToolNotExecutedError('Assigned connection changed')
      return { connection, tool, arguments: args, description: prepared.action.definition.description, inputSchema: prepared.action.inputSchema }
    }
    const binding = await this.assistantReadBinding(read, signal)
    if (binding.revision !== read.revision) throw new ToolNotExecutedError('Assigned connection changed')
    const { description, inputSchema } = binding.session.actions.get(tool)!.definition
    return { connection, tool, arguments: args, description, inputSchema }
  }
  private context(owner: WorkOwner, id: string, signal: AbortSignal): ToolContext {
    return {
      principal: this.principal,
      runId: this.parent.assignmentId,
      taskId: owner.agentId ?? this.parent.assignmentId,
      operationId: stableDigest([this.parent.assignmentId, owner.agentId, id]),
      callId: id,
      signal,
    }
  }
  async issue(
    args: JsonObject,
    owner: WorkOwner,
    id: string,
    signal: AbortSignal,
    assigned?: AssignedRead,
  ): Promise<ToolResult> {
    this.current()
    if (!this.github) throw Error('GitHub binding ended')
    try { this.github.assertCurrent() } catch { throw Error('GitHub binding ended') }
    const scope = assigned
      ? this.github.narrow([
          { connection: 'github', tool: 'issue_get', where: assigned.arguments },
        ])
      : this.github
    const data = await scope.tools[0]!.execute(args, this.context(owner, id, signal))
    this.current()
    this.github.assertCurrent()
    const proof={connection:'github',tool:'issue_get',revision:this.revision!,
      resource:JSON.stringify({number:args.number,digest:stableDigest(data)})}
    if (owner.agentId) this.apps.remember(owner.assignmentId,owner.agentId,[proof])
    else this.apps.thread.observe(proof)
    observeDirectAccess(proof)
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(data) }] }
  }
  async callMcp(owner: WorkOwner, input: ConnectorCall, revision: string, signal: AbortSignal, exactRead?: JsonObject) {
    const result = await this.mcp.call(owner, input, this.context(owner, input.requestId, signal), revision, exactRead)
    const proof = { connection: input.connection, tool: input.tool, revision }
    if (isPersonalMcp(input.connection)) {
      if (owner.agentId) this.apps.remember(owner.assignmentId, owner.agentId, [proof])
      else this.apps.thread.observe(proof)
    }
    observeDirectAccess(proof)
    recordWebActivity(input.connection, input.tool, result, async () => {
      await this.assertAccess(proof)
      if (!this.host.direct.valid(owner)) throw new ToolNotExecutedError('Direct task authorization ended')
    })
    return result
  }
  callApp(owner:WorkOwner, input:ConnectorCall, revision:string, signal:AbortSignal, assigned?:DirectAssignedRead['arguments']) {
    return this.apps.call(owner,input,revision,this.context(owner,input.requestId,signal),assigned)
  }
  async assertAccess(proof: ConnectorAccess, observe=true) {
    this.current()
    if (proof.connection.startsWith('app:')) return this.apps.verify(proof,observe)
    if (this.github && proof.connection === 'github' && proof.tool === 'issue_get' && proof.revision === this.revision) {
      this.github.assertCurrent()
      if (proof.resource!==undefined) {
        const {number,digest}=z.object({number:z.number().int().positive(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(JSON.parse(proof.resource))
        const value=await this.github.tools[0]!.execute({number},this.context(this.parent,'verify-issue',this.lifetime))
        this.current()
        this.github.assertCurrent()
        if (stableDigest(value)!==digest) throw Error('GitHub issue evidence changed')
        if (observe) this.apps.thread.observe(proof)
      }
    } else if ((await this.mcp.prepare(proof.connection, proof.tool)).revision !== proof.revision)
      throw Error('Recorded connector access expired')
    if (observe) {
      if (isPersonalMcp(proof.connection)) this.apps.thread.observe(proof)
      observeDirectAccess(proof)
    }
  }
  async read(
    reads: PinnedRead[],
    args: unknown,
    owner: WorkOwner,
    id: string,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    const requested = assignedCall.parse(args)
    const read = reads[requested.index]
    if (!read || !owner.agentId || !this.host.direct.valid(owner)) throw Error('Read outside assistant grant')
    const exact = read.arguments === 'assistant' ? undefined : read.arguments
    const argsForTool = exact ?? requested.arguments
    if (argsForTool === undefined) throw new ToolNotExecutedError('Supply arguments for this read grant')
    if (exact && requested.arguments !== undefined) throw new ToolNotExecutedError('This read has fixed arguments')
    const pinned = await this.pin(read, signal)
    if (pinned.revision !== read.revision) throw Error('Assigned connection changed')
    const ctx = this.context(owner, id, signal)
    const input = { connection: read.connection, tool: read.tool, arguments: argsForTool, requestId: ctx.operationId }
    const result = read.connection.startsWith('app:')
      ? await this.callApp(owner,input,read.revision,signal,read.arguments)
      : read.connection === 'github' && read.tool === 'issue_get' && this.github
        ? await this.issue(input.arguments, owner, id, signal, input)
        : await this.callMcp(owner, input, read.revision, signal, exact)
    if (!this.host.direct.valid(owner) || (await this.pin(read, signal)).revision !== read.revision)
      throw Error('Assigned connection ended')
    return result
  }
}
