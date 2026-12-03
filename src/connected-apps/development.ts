import { ConnectorManager, ToolNotExecutedError, type Json, type JsonObject, type ToolContext } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { githubRepository } from '../github-read.ts'
import { githubReads } from './development-github.ts'
import { officeReads, officeResource } from './development-office.ts'
import type { AppConnection } from './contract.ts'

type Kind = 'github' | 'linear' | 'notion'

export function developmentBindingId(host: Runtime, kind: Kind, principal: string) {
  if (kind !== 'github') return host.officeMcp.access(kind)?.id
  return host.github.chatBinding(principal)
}

export function developmentConnection(
  host: Runtime,
  kind: Kind,
  principal: string,
  resource: string,
): AppConnection | undefined {
  const binding = developmentBindingId(host, kind, principal)
  if (!binding || !host.config.work.network) return
  const scope =
    kind === 'github'
      ? (resource ? githubRepository(resource) : '')
      : resource.trim()
        ? officeResource(kind, resource.trim())
        : ''
  if (scope === undefined) return
  const grant = kind === 'github' ? undefined : host.officeMcp.access(kind)
  if (kind !== 'github' && grant?.id !== binding) return
  const tools = grant
    ? officeReads(host, grant, scope)
    : githubReads(host, principal, host.github.snapshot().account!, binding, scope)
  if (!tools.length) return
  const isCurrent = () => host.config.work.network && developmentBindingId(host, kind, principal) === binding
  const lookup = new Map(tools.map((tool) => [tool.name, tool]))
  return {
    id: kind,
    principal,
    revision: stableDigest(['v1', kind, binding, scope]),
    tools,
    shareReads: true,
    isCurrent,
    accessResource(name, args, value) {
      if (lookup.get(name)?.effect === 'write') {
        // A mutation receipt contains the confirmed ID only. Verify its parent resource.
        const confirmed = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
        const linearId = name === 'issue_create' ? confirmed?.id : args.issueId
        const parent =
          kind === 'github'
            ? { number: args.number, ...(!scope && {repository:args.repository}) }
            : kind === 'linear'
              ? { id: linearId }
              : { id: args.id ?? scope }
        return JSON.stringify({ parent })
      }
      return JSON.stringify({ args, ...(value !== undefined && { digest: stableDigest(value) }) })
    },
    async verifyResource(name, key, signal) {
      if (!isCurrent()) throw new ToolNotExecutedError('The app connection changed')
      const proof = JSON.parse(key) as { args?: JsonObject; digest?: string; parent?: JsonObject }
      const requested = lookup.get(name)
      if (!requested) throw new ToolNotExecutedError('Application action unavailable')
      // The verifier never reissues a write. Use a known read to check the write target.
      let op = requested,
        args = proof.args
      if (requested.effect === 'write') {
        const parent = kind === 'github' ? 'issue_comments' : kind === 'linear' ? 'issue_get' : 'page_get'
        const reader = lookup.get(parent)
        if (!reader || !proof.parent) throw new ToolNotExecutedError('Cannot verify this write receipt')
        op = reader
        args = { ...proof.parent, ...(kind === 'github' && { limit: 1 }) }
      }
      if (op.effect !== 'read' || !args) throw new ToolNotExecutedError('Cannot verify application evidence')
      const ctx: ToolContext = {
        principal,
        operationId: 'verify',
        runId: 'verify',
        taskId: 'verify',
        callId: 'verify',
        signal,
      }
      const value: Json = await op.execute(args, ctx)
      if (!isCurrent() || (proof.digest && proof.digest !== stableDigest(value)))
        throw new ToolNotExecutedError('Application result changed. Read the current resource.')
    },
  }
}

/** The settings picker may discover team names before a chat is granted any team. */
export async function visibleLinearTeams(
  host: Runtime, principal: string, authorize: () => void, signal: AbortSignal,
): Promise<{ id: string; name: string; key?: string }[]> {
  authorize()
  signal.throwIfAborted()
  const app = developmentConnection(host, 'linear', principal, '')
  if (!app?.tools.some(tool => tool.name === 'teams_list')) return []
  const manager = new ConnectorManager()
  manager.register(app)
  const scope = manager.bind(principal, [{connection: app.id, tool: 'teams_list'}])
  const result = await scope.tools[0]!.execute({limit: 50}, {
    principal, runId:'settings', taskId:'settings', operationId:'linear-teams', callId:'teams-list', signal,
  })
  authorize()
  signal.throwIfAborted()
  scope.assertCurrent()
  if (!result || typeof result !== 'object' || Array.isArray(result) || !Array.isArray(result.items)) return []
  const teams = new Map<string, { id: string; name: string; key?: string }>()
  for (const row of result.items.slice(0, 50)) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || typeof row.name !== 'string') continue
    const id = officeResource('linear', row.id)
    const name = row.name.trim().slice(0, 160)
    if (!id || !name) continue
    const key = typeof row.key === 'string' ? row.key.trim().slice(0, 64) : ''
    teams.set(id, { id, name, ...(key && { key }) })
  }
  return [...teams.values()]
}
