import { realpathSync } from 'node:fs'
import { setupWorkspace } from './onboarding.ts'
import { projectWorkspace } from './project-code.ts'
import type { Runtime } from './runtime.ts'
import type { Run } from './store.ts'
import type { WorkOwner } from './work.ts'
import { boundRetainedWorkspace, usesSourceWorkspace } from './workspace.ts'

/** Resolve the same source, shared goal checkout or code-project checkout bound by Runtime.execute. */
export function workerFileWorkspace(host: Runtime, owner: WorkOwner): string {
  const run = host.store.get<Run>('run', owner.ticketId)
  const ticket = host.store.tickets.get(owner.ticketId)
  const source = ticket && host.sources.get(ticket.mandate.actor.source)?.config
  if (
    !ticket ||
    !run ||
    run.assignmentId !== owner.assignmentId ||
    run.cwd !== owner.cwd ||
    !source?.enabled ||
    source.kind !== 'local' ||
    !source.allowedActors.includes(ticket.mandate.actor.id) ||
    (owner.sandbox === 'workspace-write' && source.sandbox !== 'workspace-write')
  )
    throw Error('Workspace assignment changed')

  const goal = host.goals.forTask(owner.ticketId)
  if (goal?.project && goal.nodes?.some((node) => node.ticketId === owner.ticketId)) {
    const canonical = projectWorkspace(realpathSync(host.config.stateDir), owner.ticketId)
    if (host.projectCode.workspace(owner.ticketId) !== run.cwd || realpathSync(run.cwd) !== canonical)
      throw Error('Code project workspace changed')
    return canonical
  }

  const workspace = host.goals.workspaceForTask(owner.ticketId)
  if (
    workspace &&
    (usesSourceWorkspace(source) ||
      run.workspaceId !== workspace.id ||
      (workspace.mode === 'read-only' && owner.sandbox === 'workspace-write'))
  )
    throw Error('Goal workspace assignment changed')
  if (workspace || !usesSourceWorkspace(source)) {
    if (workspace?.workspace.source)
      host.goals.checkWorkspaceSource(workspace.workspace.source, host.goals.context(workspace.goal))
    return boundRetainedWorkspace(host.config.stateDir, workspace?.id ?? owner.ticketId, run.cwd)
  }

  // prepareWorkspace stores the canonical source directory. Resolving the grant first
  // would silently follow a replacement symlink to a different, otherwise valid project.
  const expected = setupWorkspace(host.config, source.cwd)
  if (expected !== run.cwd) throw Error('Source workspace assignment changed')
  return expected
}
