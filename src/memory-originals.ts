import type { AgentMemory } from './agent-memory.ts'
import type { ScopeContext } from './router-scope.ts'
import type { MemoryEvidence } from './router-memory.ts'
import { assertNoMemorySecret } from './memory-policy.ts'
import { stableDigest } from './sources.ts'
import { EvidenceIndex, evidenceTerms, passages, type EvidencePassage } from '#roppo-harness'

export interface OriginalRef {
  id: string
  version: number
}
export interface OriginalQuote extends OriginalRef {
  text: string
  part: number
  occurredAt?: string
  capturedAt: number
  origin: 'historical_statement'
}

/** Only original human observations in the current audience can enter the fallback.
 * The index contains scoped term digests and source IDs. The canonical evidence owns every byte of text.
 */
export class MemoryOriginals {
  constructor(private readonly agent: AgentMemory) {
    agent.host.store.db.exec(
      'CREATE TABLE IF NOT EXISTS original_indexed(space TEXT,generation INTEGER,source TEXT,version INTEGER,PRIMARY KEY(space,generation,source)) WITHOUT ROWID;' +
        'CREATE TABLE IF NOT EXISTS original_terms(space TEXT,generation INTEGER,term TEXT,source TEXT,PRIMARY KEY(space,generation,term,source)) WITHOUT ROWID;' +
        'CREATE INDEX IF NOT EXISTS original_terms_source ON original_terms(source);' +
        'CREATE INDEX IF NOT EXISTS original_indexed_source ON original_indexed(source);' +
        'CREATE TABLE IF NOT EXISTS original_ready(space TEXT,generation INTEGER,PRIMARY KEY(space,generation)) WITHOUT ROWID;' +
        'CREATE TABLE IF NOT EXISTS original_pending(space TEXT,generation INTEGER,source TEXT,PRIMARY KEY(space,generation,source)) WITHOUT ROWID;' +
        "CREATE TRIGGER IF NOT EXISTS original_observed AFTER INSERT ON records WHEN NEW.kind='memory-observation' AND json_extract(NEW.body,'$.kind') IS NULL BEGIN INSERT OR IGNORE INTO original_pending VALUES(json_extract(NEW.body,'$.space'),json_extract(NEW.body,'$.generation'),json_extract(NEW.body,'$.sourceId')); END;" +
        "CREATE INDEX IF NOT EXISTS original_observation ON records(json_extract(body,'$.space'),json_extract(body,'$.generation'),json_extract(body,'$.sourceId')) WHERE kind='memory-observation';" +
        "CREATE TRIGGER IF NOT EXISTS original_source_update AFTER UPDATE OF body ON records WHEN OLD.kind='memory-evidence' BEGIN INSERT OR IGNORE INTO original_pending SELECT space,generation,source FROM original_indexed WHERE source=OLD.id; DELETE FROM original_terms WHERE source=OLD.id; DELETE FROM original_indexed WHERE source=OLD.id; END;" +
        "CREATE TRIGGER IF NOT EXISTS original_source_delete AFTER DELETE ON records WHEN OLD.kind='memory-evidence' BEGIN DELETE FROM original_terms WHERE source=OLD.id; DELETE FROM original_indexed WHERE source=OLD.id; END;",
    )
  }

  private allowed(c: ScopeContext) {
    const p = this.agent.policy(c)
    return (
      this.agent.enabled(c) &&
      p.recallOriginals &&
      p.writeMode !== 'explicit_only' &&
      !p.verifyRelevance &&
      !p.reranker
    )
  }

  private audience(c: ScopeContext, e: MemoryEvidence) {
    const cutoff = this.agent.host.store.get<number>('memory-event-first-seen', c.trigger.id)
    // Several human messages can already be queued when a router starts answering the oldest one.
    if (cutoff === undefined || e.capturedAt >= cutoff) return false
    if (
      e.scopeId !== c.route.scopeId ||
      e.actor !== c.actor ||
      e.parentId ||
      !this.agent.host.memory.originalVisible(e, c)
    )
      return false
    if (!e.locator.startsWith('trigger:') || e.locator === 'trigger:' + c.trigger.id) return false
    const original = this.agent.host.store.triggers.get(e.locator.slice('trigger:'.length))
    if (!original?.human) return false
    const scopes = this.agent.host.scopes
    try {
      scopes.assertTrigger(original)
    } catch {
      return false
    }
    return true
  }

  private observations(c: ScopeContext, source: string) {
    const { store, memory, scopes } = this.agent.host
    return !!store.db
      .prepare(
        "SELECT 1 FROM records WHERE kind='memory-observation' AND json_extract(body,'$.space')=? AND json_extract(body,'$.generation')=? AND json_extract(body,'$.sourceId')=? AND json_extract(body,'$.kind') IS NULL AND json_extract(body,'$.state') IN ('pending','running','done') AND (? OR json_extract(body,'$.discussion')=?) LIMIT 1",
      )
      .get(
        this.agent.space(c),
        memory.generation(c.route.scopeId),
        source,
        Number(scopes.binding(c.route.entryId).privateActor === c.actor),
        c.route.discussion,
      )
  }

  private populate(c: ScopeContext, space: string, generation: number) {
    const { store, memory } = this.agent.host
    const initialized = store.db
      .prepare('SELECT 1 FROM original_ready WHERE space=? AND generation=?')
      .get(space, generation)
    const pending = store.db.prepare('SELECT source FROM original_pending WHERE space=? AND generation=?')
    if (initialized && !pending.get(space, generation)) return
    const index = store.db.prepare('INSERT OR IGNORE INTO original_terms VALUES(?,?,?,?)')
    const mark = store.db.prepare('INSERT OR REPLACE INTO original_indexed VALUES(?,?,?,?)')
    store.atomic(() => {
      // One scoped backfill for pre-index databases. Every later ingestion queues its own source transactionally.
      if (!initialized) {
        store.db
          .prepare(
            "INSERT OR IGNORE INTO original_pending SELECT ?,?,json_extract(body,'$.sourceId') FROM records WHERE kind='memory-observation' AND json_extract(body,'$.space')=? AND json_extract(body,'$.generation')=? AND json_extract(body,'$.kind') IS NULL",
          )
          .run(space, generation, space, generation)
        store.db.prepare('INSERT OR IGNORE INTO original_ready VALUES(?,?)').run(space, generation)
      }
      for (const row of pending.all(space, generation)) {
        const e = memory.evidence(String(row.source))
        if (!e) continue
        mark.run(space, generation, e.id, e.version)
        if (
          e.scopeId !== c.route.scopeId ||
          e.entryId !== c.route.entryId ||
          e.actor !== c.actor ||
          e.revoked ||
          e.parentId
        )
          continue
        try {
          assertNoMemorySecret(e.text)
        } catch {
          continue
        }
        for (const term of new Set(evidenceTerms(e.text)))
          index.run(space, generation, stableDigest([space, term]), e.id)
      }
      store.db.prepare('DELETE FROM original_pending WHERE space=? AND generation=?').run(space, generation)
    })
  }

  recall(c: ScopeContext, query: string): OriginalQuote[] {
    if (!this.allowed(c)) return []
    const terms = [...new Set(evidenceTerms(query))].slice(0, 48)
    if (!terms.length) return []
    const { store, memory } = this.agent.host
    const space = this.agent.space(c),
      generation = memory.generation(c.route.scopeId)
    this.populate(c, space, generation)
    const ids = store.db
      .prepare(
        'SELECT source,COUNT(*) AS hits FROM original_terms WHERE space=? AND generation=? AND term IN (' +
          terms.map(() => '?').join(',') +
          ') GROUP BY source ORDER BY hits DESC,source',
      )
      .iterate(space, generation, ...terms.map((t) => stableDigest([space, t])))
    const records: EvidencePassage[] = [],
      quotes = new Map<string, OriginalQuote>()
    let blocked: ReturnType<typeof memory.excludedOriginals> | undefined
    let admitted = 0
    for (const row of ids) {
      const e = memory.evidence(String(row.source))
      if (!e || !this.audience(c, e) || !this.observations(c, e.id)) continue
      blocked ??= memory.excludedOriginals(c)
      if (blocked(e)) continue
      for (const [part, text] of passages(e.text).entries()) {
        // A previous unanswered question supplies no assertion. Preserve mixed statements with their provenance.
        if (!text.trim() || (/[?？]\s*$/u.test(text) && !/[.!。！](?:\s|$)/u.test(text))) continue
        const id = e.id + '.' + part
        records.push({ id, text, origin: 'human', date: e.occurredAt })
        quotes.set(id, {
          id: e.id,
          version: e.version,
          text,
          part,
          occurredAt: e.occurredAt,
          capturedAt: e.capturedAt,
          origin: 'historical_statement',
        })
      }
      if (++admitted >= 96) break
    }
    return new EvidenceIndex(records)
      .search(query, 5)
      .map((r) => quotes.get(r.id)!)
      .sort((a, b) => a.capturedAt - b.capturedAt)
  }

  validate(c: ScopeContext, refs: OriginalRef[]) {
    if (!refs.length) return
    if (!this.allowed(c)) throw Error('Original memory use disabled')
    const memory = this.agent.host.memory,
      blocked = memory.excludedOriginals(c)
    for (const ref of refs) {
      const e = memory.evidence(ref.id)
      if (
        !e ||
        e.version !== ref.version ||
        blocked(e) ||
        !this.audience(c, e) ||
        !this.observations(c, e.id)
      )
        throw Error('Original memory source changed')
    }
  }
}
