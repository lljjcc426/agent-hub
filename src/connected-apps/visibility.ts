import type { WorkItem } from '../work.ts'

export function isPersonalMcp(id: string) {
  return id === '@kaggle'
}

/** Generic resource readers have no Direct account or delegated read grant. */
export function containsAppAccess(
  proofs: readonly { connection: string; tool?: string; resource?: string }[] | undefined,
) {
  return (
    proofs?.some(
      (proof) =>
        proof.connection.startsWith('app:') ||
        isPersonalMcp(proof.connection) ||
        (proof.connection === 'github' && proof.tool === 'issue_get' && proof.resource !== undefined),
    ) === true
  )
}

export function hasAppWork(item: WorkItem | undefined) {
  return item && (containsAppAccess(item.appEvidence) || containsAppAccess(item.connectorReads))
}

export function visibleWork(item: WorkItem): WorkItem {
  if (!hasAppWork(item)) return item
  const {
    id,
    kind,
    state,
    ticketId,
    assignmentId,
    agentId,
    cwd,
    depth,
    sandbox,
    createdAt,
    endedAt,
    notify,
  } = item
  return { id, kind, state, ticketId, assignmentId, agentId, cwd, depth, sandbox, createdAt, endedAt, notify }
}
