import {
  ConnectorReceipts,
  McpSessionPool,
  discoverConnectorTools,
  openScopedMcp,
  ToolNotExecutedError,
  type CatalogSelection,
  type Json,
  type JsonObject,
  type ScopedMcp,
  type ToolContext,
} from '#roppo-harness'
import type { Runtime } from './runtime.ts'
import type { AppToolGrant } from './office-mcp.ts'
import { kaggleConnection, kaggleResult } from './kaggle-mcp.ts'
import type { WorkOwner } from './work.ts'
import { environmentRevision, configuredMcpTransport } from './connector-transport.ts'
import type { ToolResult } from './chat-permissions.ts'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { bodyDigest, stableDigest } from './sources.ts'
import { toolFailure } from './connector-errors.ts'
import type { ProductConnectorReceipt as DirectReceipt } from './connector-records.ts'
import { maxMcpResultBytes, maxWireBytes } from './execution-limits.ts'
import { openManagedSshWorkspace, sshWorkspaceConnection, sshWorkspaceTarget, type DirectConnectorConfig } from './ssh-workspaces.ts'

export interface ConnectorAccess {
  connection: string
  tool: string
  revision: string
  resource?: string
}
export interface ConnectorCall {
  connection: string
  tool: string
  arguments: JsonObject
  requestId: string
}

function connectionEnvironment(config: DirectConnectorConfig) {
  if ('sshWorkspace' in config) {
    const agent = process.env.SSH_AUTH_SOCK
    return agent ? stableDigest([['SSH_AUTH_SOCK', agent]]) : undefined
  }
  return environmentRevision(config)
}

// Only the host's pinned read classification can rule out a lost write.
function readFailure(tool: string, reason: string): Json {
  const text = JSON.stringify({ status: 'read_failed', tool, reason,
    message: 'No result. Try another authorized source or a narrower read with a new request ID.' })
  return { isError: true, content: [{ type: 'text', text }] }
}

export function presentMcpReceipt(row: DirectReceipt): ToolResult {
  const result = row.result as CallToolResult | undefined
  if (row.state !== 'complete' || !result || result.withheld)
    return {
      success: false,
      ...(row.state === 'uncertain' && { permission: 'uncertain' as const }),
      contentItems: [
        {
          type: 'inputText',
          text: JSON.stringify({
            status: result?.withheld ? 'withheld' : row.state,
            receipt: row.id,
            reason: row.reason,
          }),
        },
      ],
    }
  const contentItems: ToolResult['contentItems'] = (result.content ?? []).map((block) => {
    if (block.type === 'text') return { type: 'inputText', text: block.text }
    if (block.type === 'image')
      return { type: 'inputImage', imageUrl: 'data:' + block.mimeType + ';base64,' + block.data }
    return { type: 'inputText', text: JSON.stringify(block) }
  })
  if (result.structuredContent)
    contentItems.push({
      type: 'inputText',
      text: JSON.stringify({ structuredContent: result.structuredContent }),
    })
  if (!contentItems.length) contentItems.push({ type: 'inputText', text: JSON.stringify(result) })
  return { success: !result.isError, contentItems }
}

/** One Direct activation owns its MCP sessions. The host supplies trusted configuration, principal and storage. */
export class DirectMcp {
  private readonly sessions = new McpSessionPool<ScopedMcp & { sshRelease?: string }>()
  private readonly kaggle?: AppToolGrant
  constructor(
    private readonly host: Runtime,
    private readonly root: WorkOwner,
    private readonly principal: string,
    private readonly receipts: ConnectorReceipts<DirectReceipt>,
    private readonly lifetime: AbortSignal,
  ) {
    if (root.network !== false && host.config.work.network) {
      this.kaggle = host.officeMcp.access('kaggle', principal)
    }
  }
  personalGrant(id: string) {
    if (id === kaggleConnection && this.kaggle && this.host.config.work.network &&
      this.host.officeMcp.access('kaggle', this.principal)?.id === this.kaggle.id)
      return this.kaggle
  }
  personalConnections() {
    return this.personalGrant(kaggleConnection) ? [kaggleConnection] : []
  }

  private receiptId(owner: WorkOwner, requestId: string) {
    return bodyDigest([owner.ticketId, owner.agentId ?? '', requestId])
  }
  hasReceipt(owner: WorkOwner, requestId: string) {
    return !!this.host.store.db.prepare("SELECT 1 FROM records WHERE kind='tool-receipt' AND id=?")
      .get(this.receiptId(owner, requestId))
  }
  private configuration(id: string) {
    this.lifetime.throwIfAborted()
    const grant = this.personalGrant(id)
    const config = grant
      ? { ...grant.config, grantId: grant.id }
      : sshWorkspaceConnection(this.host, this.principal, id) ?? this.host.config.toolConnections[id]
    if (!config?.enabled || !this.host.direct.connections(this.root).includes(id))
      throw new ToolNotExecutedError('MCP connection was not granted')
    return config
  }
  private async session(id: string, signal: AbortSignal) {
    const config = this.configuration(id)
    const key = stableDigest([config, connectionEnvironment(config)])
    return this.sessions.get(
      id,
      key,
      async (stop) => {
        const workspace = sshWorkspaceTarget(this.host, this.principal, id)
        const lifetime = AbortSignal.any([this.lifetime, stop, ...(workspace ? [this.host.devices.signal(workspace)] : [])])
        const current = () => {
          try {
            const live = this.configuration(id)
            return !lifetime.aborted && stableDigest([live, connectionEnvironment(live)]) === key
          } catch {
            return false
          }
        }
        const grant = this.personalGrant(id)
        const prepared = 'sshWorkspace' in config
          ? await openManagedSshWorkspace(config.sshWorkspace, lifetime)
          : grant
          ? { transport: () => this.host.officeMcp.transport(grant), release: undefined }
          : { transport: configuredMcpTransport(config), release: undefined }
        if (!current()) throw new ToolNotExecutedError('MCP binding changed during initialization')
        const session = await openScopedMcp({
          transport: prepared.transport,
          allowTools: config.allowedTools,
          readOnlyTools: config.readOnlyTools ?? [],
          timeoutMs: config.timeoutMs,
          maxWireBytes,
          signal: lifetime,
          failure: (phase, e, status) =>
            toolFailure(phase === 'catalog' ? 'tool_catalog' : 'tool_initialize', e, this.lifetime, status),
          principal: this.principal,
          revision: prepared.release ? stableDigest([key, prepared.release]) : key,
          isCurrent: current,
        })
        return prepared.release ? { ...session, sshRelease: prepared.release } : session
      },
      signal,
    )
  }

  async catalog(selection: CatalogSelection, apps?: import('./connected-apps/session.ts').AppSession) {
    const grants = new Map(
      this.host.direct.connections(this.root).map((id) => [id, this.configuration(id).allowedTools]),
    )
    for (const [id,names] of apps?.entries() ?? []) grants.set(id,names)
    // Discovery may omit the @ prefix. Always return the exact granted ID for calls.
    if (selection.connection === 'kaggle' && !grants.has('kaggle') && grants.has(kaggleConnection))
      selection = { ...selection, connection: kaggleConnection }
    const devices = apps?.remoteDevices() ?? []
    const deviceFor = (id: string) => devices.find(device => device.connection === id || device.workspace === id)
    const rows=await discoverConnectorTools(grants, selection, async id =>
      id.startsWith('app:') && apps ? apps.catalog(id) : this.session(id,this.lifetime), id => {
        const device = deviceFor(id)
        if (device) return [device.name, device.purpose, ...device.tags].join(' ')
        if (id === kaggleConnection) return 'Kaggle 竞赛 比赛 数据集 模型 Notebook 代码 笔记本 排行榜 评测'
      })
    return rows.map(row=>{
      const target = sshWorkspaceTarget(this.host, this.principal, row.connection)
      const resource = apps?.label(row.connection) ?? (target && target.hostAlias + ' ' + target.directory)
      const device = deviceFor(row.connection)
      return { ...row, ...(resource && { resource }), ...(device && { device }) }
    })
  }

  async prepare(connection: string, tool: string, signal = this.lifetime) {
    if (!this.host.direct.toolAllowed(this.root, 'connector_tool_call'))
      throw new ToolNotExecutedError('MCP calls are not granted')
    const config = this.configuration(connection)
    if (!config.allowedTools.includes(tool))
      throw new ToolNotExecutedError('Tool is not allowed on this connection')
    const session = await this.session(connection, signal)
    const action = session.actions.get(tool)
    if (!action) throw new ToolNotExecutedError('Tool is not advertised by the configured MCP server')
    const env = connectionEnvironment(config)
    // Bind the business classification, credential revision and remote contract reviewed by this task.
    const revision = stableDigest([
      config,
      ...(session.sshRelease ? [session.sshRelease] : []),
      action.definition.inputSchema,
      action.definition.outputSchema,
      action.definition.description,
      action.definition.execution,
      ...(env ? [env] : []),
    ])
    // Old product versions derived the external receipt ID from this input contract.
    const receiptVersion = stableDigest([config, action.definition.inputSchema, ...(env ? [env] : [])])
    return {
      config,
      env,
      session,
      revision,
      receiptVersion,
      readOnly: config.readOnlyTools?.includes(tool) === true,
    }
  }

  async call(
    owner: WorkOwner,
    input: ConnectorCall,
    ctx: ToolContext,
    expected: string,
    exactRead?: JsonObject,
  ) {
    if (!this.host.direct.valid(owner)) throw new ToolNotExecutedError('Direct task authorization ended')
    if (Buffer.byteLength(JSON.stringify(input.arguments)) > 100_000)
      throw new ToolNotExecutedError('Tool arguments exceed 100 KB')
    const { config, env, session, revision, readOnly } = await this.prepare(input.connection, input.tool, ctx.signal)
    if (revision !== expected)
      throw new ToolNotExecutedError('The MCP tool changed during approval or delegation')
    if (!session.actions.get(input.tool)!.accepts(input.arguments))
      throw new ToolNotExecutedError('Invalid tool arguments')
    const scope = session.bind(input.tool, exactRead)
    const action = scope.tools[0]!
    await scope.check(action.name, input.arguments, ctx)
    const row: DirectReceipt = {
      id: this.receiptId(owner, input.requestId),
      ticketId: owner.ticketId,
      agentId: owner.agentId,
      connection: input.connection,
      tool: input.tool,
      fingerprint: stableDigest([
        input.connection,
        config,
        input.tool,
        input.arguments,
        ...(env ? [env] : []),
      ]),
      revision,
      state: 'running',
    }
    const receipt = await this.receipts.run(row, async () => {
      if (!this.host.direct.valid(owner)) throw new ToolNotExecutedError('Direct task authorization ended')
      try {
        const data = await action.execute(input.arguments, ctx)
        if (Buffer.byteLength(JSON.stringify(data)) > maxMcpResultBytes) {
          if (readOnly) return readFailure(input.tool, 'result_too_large')
          throw Error('Result exceeds the durable receipt limit')
        }
        return input.connection === kaggleConnection
          ? kaggleResult(input.tool, data as CallToolResult) as Json
          : data as Json
      } catch (error) {
        if (!readOnly || error instanceof ToolNotExecutedError) throw error
        const reason = ctx.signal.aborted ? 'cancelled'
          : error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'connection_or_provider_failure'
        return readFailure(input.tool, reason)
      }
    })
    if (receipt.revision && receipt.revision !== revision)
      throw new ToolNotExecutedError('Recorded MCP tool binding changed')
    if (!this.host.direct.valid(owner)) throw new ToolNotExecutedError('Direct task authorization ended')
    if (!receipt.revision && receipt.state === 'complete')
      return {
        success: false,
        contentItems: [
          {
            type: 'inputText' as const,
            text: JSON.stringify({
              status: 'recorded_before_upgrade',
              receipt: receipt.id,
              state: receipt.state,
              replayed: false,
            }),
          },
        ],
      }
    if (receipt.state === 'uncertain' && readOnly && receipt.revision === revision) {
      this.configuration(input.connection)
      return presentMcpReceipt({ ...receipt, state: 'complete', result: readFailure(input.tool, 'unconfirmed_read') })
    }
    if (receipt.state === 'uncertain') {
      // No provider content to disclose. A disconnected transport must still report the lost acknowledgement.
      this.configuration(input.connection)
    } else {
      await scope.check(action.name, input.arguments, ctx)
    }
    return presentMcpReceipt(receipt)
  }
  close() {
    return this.sessions.close()
  }
}
