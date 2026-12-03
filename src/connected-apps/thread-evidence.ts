import { ToolNotExecutedError } from '#roppo-harness'
import type { ConnectorAccess } from '../direct-mcp.ts'
import type { Store } from '../store.ts'
import { stableDigest } from '../sources.ts'

type Evidence = { conversationId: string; threadId?: string; proofs: ConnectorAccess[]; overflow?: boolean }
const kind = 'direct-app-context'
const maxProofs = 32

/** Backend threads retain model-visible tool results even when the next turn has fewer grants. */
export class AppThreadEvidence {
  private row?: Evidence
  constructor(private readonly store: Store) {}
  async resume(
    conversationId: string,
    threadId: string | undefined,
    verify: (proof: ConnectorAccess) => Promise<void>,
    legacyGitHub = false,
  ) {
    const old = this.store.get<Evidence>(kind, conversationId)
    this.row = { conversationId, threadId, proofs: [] }
    if (!threadId) return true
    if (!old) return !legacyGitHub
    if (old.threadId === threadId && !old.overflow) {
      try {
        for (let offset = 0; offset < old.proofs.length; offset += 4)
          await Promise.all(old.proofs.slice(offset, offset + 4).map(verify))
        this.row = old
        return true
      } catch {
        /* A fresh backend thread can still operate with the remaining grants. */
      }
    }
    return false
  }
  /** A generated task or file proposal may carry any connector text the parent has seen. */
  forDelegation(): readonly ConnectorAccess[] {
    if (this.row?.overflow)
      throw new ToolNotExecutedError('Too many source results to verify a delegated task in this turn')
    return this.row?.proofs.slice() ?? []
  }
  attach(threadId: string) {
    if (!this.row) return
    this.row.threadId = threadId
    this.persist()
  }
  observe(proof: ConnectorAccess) {
    const row = this.row
    if (!row || row.overflow || row.proofs.some((p) => stableDigest(p) === stableDigest(proof))) return
    if (row.proofs.length === maxProofs) row.overflow = true
    else row.proofs.push(proof)
    this.persist()
  }
  private persist() {
    this.store.put(kind, this.row!.conversationId, this.row!)
  }
}
