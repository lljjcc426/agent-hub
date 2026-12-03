import {
  ConnectorManager,
  githubIssueConnection,
  type ConnectorScope,
  type JsonObject,
  type ToolContext,
} from '#roppo-harness'
import { z } from 'zod'
import type { Runtime } from './runtime.ts'
import type { WorkOwner } from './work.ts'
import type { ToolSpec } from './model.ts'
import type { ToolResult } from './chat-permissions.ts'
import { stableDigest } from './sources.ts'

import type { AssignedRead, PinnedRead } from './connector-read-grants.ts'

const readIndex = z.object({ index: z.number().int().nonnegative() }).strict()
export const readAssigned: ToolSpec = {
  type: 'function',
  name: 'direct_connector_read',
  description: 'Read the assigned connection request at its zero-based index.',
  inputSchema: z.toJSONSchema(readIndex, { target: 'draft-7' }),
}

/** Host-owned, one activation. A child holds fixed read requests and never acquires the parent's account or connection catalog. */
export class DirectConnectors {
  readonly github?: ConnectorScope
  readonly revision?: string
  constructor(
    private readonly host: Runtime,
    private readonly parent: WorkOwner,
    private readonly principal: string,
    private readonly current: () => void,
    githubAllowed: boolean,
  ) {
    const currentConfig = host.config.execution.direct?.githubIssues
    const cfg = currentConfig && { ...currentConfig }
    const revision = cfg && cfg.owner === principal && githubAllowed && host.github.issueBinding(cfg.account)
    if (!cfg || !revision) return
    const stillBound = () => {
      const policy = host.config.execution.direct?.githubIssues
      return (
        policy?.owner === principal &&
        policy.account === cfg.account &&
        policy.repository === cfg.repository &&
        host.github.issueBinding(cfg.account) === revision
      )
    }
    this.revision = revision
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
  async pin(read: AssignedRead): Promise<PinnedRead> {
    this.current()
    if (read.connection === 'github' && read.tool === 'issue_get' && this.github) {
      this.github.assertCurrent()
      const args = z
        .object({ number: z.number().int().positive().max(2147483647) })
        .strict()
        .parse(read.arguments)
      return { ...read, arguments: args, revision: this.revision! }
    }
    return this.host.toolConnections.pinRead(this.parent, read)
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
    assigned?: PinnedRead,
  ): Promise<ToolResult> {
    this.current()
    const cfg = this.host.config.execution.direct?.githubIssues
    if (
      !this.github ||
      !cfg ||
      cfg.owner !== this.principal ||
      this.host.github.issueBinding(cfg.account) !== this.revision
    )
      throw Error('GitHub binding ended')
    const scope = assigned
      ? this.github.narrow([
          { connection: 'github', tool: 'issue_get', where: assigned.arguments as JsonObject },
        ])
      : this.github
    const data = await scope.tools[0]!.execute(args, this.context(owner, id, signal))
    this.current()
    if (this.host.github.issueBinding(cfg.account) !== this.revision) throw Error('GitHub binding ended')
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(data) }] }
  }
  async read(
    reads: PinnedRead[],
    args: unknown,
    owner: WorkOwner,
    id: string,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    const read = reads[readIndex.parse(args).index]
    if (!read || !owner.agentId || !this.host.direct.valid(owner)) throw Error('Read outside assistant grant')
    const pinned = await this.pin(read)
    if (pinned.revision !== read.revision) throw Error('Assigned connection changed')
    const ctx = this.context(owner, id, signal)
    const result =
      read.connection === 'github' && read.tool === 'issue_get' && this.github
        ? await this.issue(read.arguments as JsonObject, owner, id, signal, read)
        : await this.host.toolConnections.call(
            this.parent,
            {
              connection: read.connection,
              tool: read.tool,
              arguments: read.arguments,
              requestId: ctx.operationId,
            },
            signal,
          )
    if (!this.host.direct.valid(owner) || (await this.pin(read)).revision !== read.revision)
      throw Error('Assigned connection ended')
    return result
  }
}
