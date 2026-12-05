import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { parseArgs } from 'node:util'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { ToolNotExecutedError, ToolOutcomeUnknownError } from '../contracts/errors.js'
import type { HarnessTool, JsonObject } from '../contracts/index.js'
import { createWorkspace } from '../environments/workspace.js'
import { createPublicTestCommand } from '../executors/public-test-command.js'
import { schemaCompiler } from '../runtime/registry.js'
import { remoteWorkspaceProtocol, remoteWorkspaceTools } from './workspace-profile.js'

const runInput = z.strictObject({
  command: z.string().min(1).max(12_000),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
})

export async function serveRemoteWorkspace(args: string[]) {
  const { values } = parseArgs({ args, options: {
    workspace: { type: 'string' },
    write: { type: 'boolean' },
    shell: { type: 'boolean' },
  } })
  if (!values.workspace || !isAbsolute(values.workspace) || (values.shell && !values.write)) {
    throw new Error('serve-workspace requires an absolute --workspace; --shell also requires --write')
  }
  const root = await realpath(values.workspace)
  const workspace = await createWorkspace(root, { writable: values.write, extendedTools: true })
  const advertised = remoteWorkspaceTools(values.write, values.shell).allowed
  const tools: HarnessTool[] = workspace.tools.filter(tool => advertised.includes(tool.name))
  tools.push({
    name: 'workspace_info', effect: 'read',
    description: 'Report the installed remote Harness protocol and the selected project directory.',
    inputSchema: { type: 'object', additionalProperties: false },
    async execute() {
      return { protocol: remoteWorkspaceProtocol, directory: root, write: !!values.write, shell: !!values.shell }
    },
  })
  if (values.shell) tools.push({
    name: 'workspace_run', effect: 'write',
    description: 'Run a noninteractive command in the remote workspace and return its exit code and bounded output.',
    inputSchema: z.toJSONSchema(runInput, { target: 'draft-7', io: 'input' }) as JsonObject,
    async execute(args, context) {
      const parsed = runInput.safeParse(args)
      if (!parsed.success || !parsed.data.command.trim() || parsed.data.command.includes('\0')) {
        throw new ToolNotExecutedError('Supply a non-empty command without NUL characters')
      }
      const run = await createPublicTestCommand(root, ['/bin/sh', '-c', parsed.data.command], parsed.data.timeoutMs ?? 60_000)
      const { exitCode, output } = await run.run(context)
      if (exitCode === null) throw new ToolOutcomeUnknownError()
      return { exitCode, output }
    },
  })

  const compile = schemaCompiler()
  const actions = new Map(tools.map(tool => [tool.name, { tool, accepts: compile(tool.inputSchema) }]))
  const sessionId = randomUUID()
  const lifetime = new AbortController()
  const server = new Server({ name: remoteWorkspaceProtocol, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.onclose = () => lifetime.abort()
  // The SSH pipe is this server's session. Ending it cancels work still owned by the session.
  const disconnect = () => {
    lifetime.abort()
    void server.close().catch(() => {})
  }
  process.stdin.once('end', disconnect)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, description, inputSchema, effect }) => ({
      name, description, inputSchema: inputSchema as { type: 'object' },
      annotations: { readOnlyHint: effect === 'read' },
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const action = actions.get(request.params.name)
    const args = (request.params.arguments ?? {}) as JsonObject
    if (!action || !action.accepts(args)) {
      return { isError: true, content: [{ type: 'text', text: 'Unknown remote workspace tool or invalid arguments' }] }
    }
    try {
      const result = await action.tool.execute(args, {
        principal: 'ssh-session', runId: sessionId, taskId: sessionId, callId: String(extra.requestId),
        operationId: String(extra.requestId), signal: AbortSignal.any([lifetime.signal, extra.signal]),
      })
      if (result === null || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error('Remote workspace tool returned invalid data')
      }
      return { content: [], structuredContent: result }
    } catch (error) {
      if (action.tool.effect === 'write' && !(error instanceof ToolNotExecutedError)) {
        throw new McpError(ErrorCode.InternalError, 'Remote operation ended without a confirmed result')
      }
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Remote workspace tool failed' }] }
    }
  })
  await server.connect(new StdioServerTransport())
}
