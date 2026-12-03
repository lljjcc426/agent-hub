import { ToolNotExecutedError, type McpTransport } from '#roppo-harness'
import type { ToolConnection } from './connector-config.ts'
import { stableDigest } from './sources.ts'
import { OperationError } from './operation-errors.ts'

export function environmentRevision(config: ToolConnection) {
  const t = config.transport
  if (t.kind !== 'http' && t.kind !== 'stdio') return undefined
  const refs = t.kind === 'http' ? t.headerEnv : t.env
  const variables = [...new Set(Object.values(refs))].sort()
  return variables.length
    ? stableDigest(variables.map((name) => [name, process.env[name] ?? null]))
    : undefined
}
export function configuredMcpTransport(
  config: ToolConnection,
  headers?: Record<string, string>,
): McpTransport {
  const t = config.transport
  if (t.kind !== 'http' && t.kind !== 'stdio')
    throw new ToolNotExecutedError('Direct MCP transport unavailable')
  const refs = t.kind === 'http' ? t.headerEnv : t.env
  const values =
    (t.kind === 'http' && headers) ||
    Object.fromEntries(
      Object.entries(refs).map(([key, ref]) => {
        const value = process.env[ref]
        if (!value) throw new OperationError('tool_initialize', 'configuration_invalid')
        return [key, value]
      }),
    )
  return t.kind === 'http'
    ? { kind: 'http', url: t.url, headers: values }
    : { kind: 'stdio', command: t.command, args: t.args, cwd: t.cwd, env: values }
}
