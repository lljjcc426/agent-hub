import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import type { AgentRole, JsonObject } from '../contracts/index.js'
import { ConnectorManager, type ConnectorGrant } from '../connectors/manager.js'
import { connectGithubIssueMcp } from '../connectors/github-issue.js'
import type { McpConnectionOptions } from '../connectors/mcp.js'
import { canonical, schemaCompiler } from '../runtime/registry.js'

type Transport =
  | { kind: 'stdio'; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { kind: 'http'; url: string; headerEnv?: Record<string, string> }
type Entry = {
  id: string
  revision: string
  transport: Transport
  allowTools?: McpConnectionOptions['allowTools']
  githubIssue?: { account: string; repository: string }
  shareReads?: boolean
}
interface Profile {
  connections: Entry[]
  grants: ConnectorGrant[]
  toolExposure?: { rootActions?: string[]; inline?: string[]; threshold?: number }
  roles?: Record<string, ConnectorGrant[]>
}

const string = { type: 'string', minLength: 1 }
const dictionary = (value: JsonObject): JsonObject => ({ type: 'object', additionalProperties: value })
const array = (items: JsonObject): JsonObject => ({ type: 'array', items, maxItems: 256 })
const shape = (properties: JsonObject, required: string[]): JsonObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const env = dictionary({ type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' })
const grant = shape({ connection: string, tool: string, where: { type: 'object' } }, ['connection', 'tool'])
const transport = {
  oneOf: [
    shape({ kind: { const: 'stdio' }, command: string, args: array({ type: 'string' }), cwd: string, env }, [
      'kind',
      'command',
    ]),
    shape({ kind: { const: 'http' }, url: string, headerEnv: env }, ['kind', 'url']),
  ],
}
const entry = shape(
  {
    id: string,
    revision: string,
    transport,
    shareReads: { type: 'boolean' },
    githubIssue: shape({ account: string, repository: string }, ['account', 'repository']),
    allowTools: dictionary({ enum: ['read', 'write'] }),
  },
  ['id', 'revision', 'transport'],
)
const validate = schemaCompiler()(
  shape(
    {
      connections: array(entry),
      grants: array(grant),
      roles: dictionary(array(grant)),
      toolExposure: shape(
        {
          rootActions: array(string),
          inline: array(string),
          threshold: { type: 'integer', minimum: 0, maximum: 256 },
        },
        [],
      ),
    },
    ['connections', 'grants'],
  ),
)

function resolveEnv(refs?: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(refs ?? {}).map(([key, ref]) => {
      const value = process.env[ref]
      if (!value) throw new Error('Missing connector environment variable ' + ref)
      return [key, value]
    }),
  )
}
export async function loadConnectorProfile(file: string, principal: string, signal: AbortSignal) {
  const raw = await readFile(file, 'utf8')
  if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error('Connector profile too large')
  const parsed: unknown = JSON.parse(raw)
  if (!validate(parsed)) throw new Error('Invalid connector profile')
  const profile = parsed as Profile,
    manager = new ConnectorManager(),
    opened: string[] = []
  const close = async () => {
    await Promise.allSettled(opened.map((id) => manager.disconnect(id)))
  }
  try {
    for (const entry of profile.connections) {
      const t = entry.transport
      const transport =
        t.kind === 'http'
          ? { kind: t.kind, url: t.url, headers: resolveEnv(t.headerEnv) }
          : { kind: t.kind, command: t.command, args: t.args, cwd: t.cwd, env: resolveEnv(t.env) }
      // Pin declarative endpoints and account configuration as well as the host's authorization epoch.
      const revision = createHash('sha256')
        .update(canonical([entry, transport] as unknown as JsonObject))
        .digest('hex')
      if (!!entry.githubIssue === !!entry.allowTools)
        throw new Error('Choose githubIssue or allowTools for a connector')
      if (entry.githubIssue)
        await connectGithubIssueMcp(
          manager,
          { id: entry.id, revision, principal, ...entry.githubIssue },
          { transport, signal, shareReads: entry.shareReads },
        )
      else
        await manager.connectMcp(entry.id, revision, {
          principal,
          allowTools: entry.allowTools!,
          transport,
          signal,
          shareReads: entry.shareReads,
        })
      opened.push(entry.id)
    }
    const connectors = manager.bind(principal, profile.grants)
    const roles: Record<string, AgentRole> = Object.create(null)
    for (const [name, connectorGrants] of Object.entries(profile.roles ?? {})) {
      connectors.narrow(connectorGrants)
      roles[name] = { connectorGrants }
    }
    return { connectors, roles, toolExposure: profile.toolExposure, close }
  } catch (error) {
    await close()
    throw error
  }
}
