import type { DatabaseSync } from 'node:sqlite'
import type { Message } from '../contracts/index.js'
import {
  evidenceTerms,
  EvidenceIndex,
  passages,
  type EvidencePassage,
  type SessionEvidence,
} from '../context/evidence.js'

// Bodies stay in their original transactional transcript. All index lookups include the session principal.
export const evidenceSchema = [
  'CREATE TABLE IF NOT EXISTS session_index (principal TEXT NOT NULL, session TEXT NOT NULL, through INTEGER NOT NULL, PRIMARY KEY(principal,session)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS session_terms (principal TEXT NOT NULL, session TEXT NOT NULL, term TEXT NOT NULL, revision INTEGER NOT NULL, message INTEGER NOT NULL, part INTEGER NOT NULL, PRIMARY KEY(principal,session,term,revision,message,part)) WITHOUT ROWID',
].join(';')

const transcript =
  " FROM session_turns t JOIN checkpoints c ON c.run_id=t.run_id AND c.key='transcript' WHERE t.principal=? AND t.session_id=?"

function sourceBody(m: Message) {
  return m.content || (m.role === 'assistant' && m.calls.length ? JSON.stringify(m.calls) : '')
}

export function indexSession(db: DatabaseSync, principal: string, session: string, through: number) {
  const current = Number(
    db.prepare('SELECT through FROM session_index WHERE principal=? AND session=?').get(principal, session)
      ?.through ?? 0,
  )
  if (current >= through) return
  const insert = db.prepare('INSERT OR IGNORE INTO session_terms VALUES(?,?,?,?,?,?)')
  for (const row of db
    .prepare(
      'SELECT t.revision,c.value' + transcript + ' AND t.revision>? AND t.revision<=? ORDER BY t.revision',
    )
    .iterate(principal, session, current, through)) {
    const messages: Message[] = JSON.parse(String(row.value)).messages
    const recalls = new Set(
      messages.flatMap((m) =>
        m.role === 'assistant' ? m.calls.filter((c) => c.name === 'context_recall').map((c) => c.id) : [],
      ),
    )
    for (const [i, m] of messages.entries()) {
      if (m.role === 'tool' && recalls.has(m.callId)) continue
      for (const [part, body] of passages(sourceBody(m)).entries()) {
        for (const term of new Set(evidenceTerms(body)))
          insert.run(principal, session, term, row.revision!, i, part)
      }
    }
  }
  db.prepare('INSERT OR REPLACE INTO session_index VALUES(?,?,?)').run(principal, session, through)
}

export function openSessionEvidence(
  db: DatabaseSync,
  principal: string,
  runId: string,
  session: string,
  through: number,
): SessionEvidence {
  const active = () => {
    if (
      !db
        .prepare('SELECT 1 FROM sessions WHERE principal=? AND id=? AND active=?')
        .get(principal, session, runId)
    )
      throw Error('Session evidence grant expired')
  }
  // Cache transcript parsing only within this active grant. Each read checks the current lease first.
  const cached = new Map<number, Message[]>()
  function original(revision: number, message: number, part: number): EvidencePassage | undefined {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision > through) return
    let messages = cached.get(revision)
    if (!messages) {
      const row = db
        .prepare('SELECT c.value' + transcript + ' AND t.revision=?')
        .get(principal, session, revision)
      if (!row) return
      messages = JSON.parse(String(row.value)).messages as Message[]
      if (cached.size >= 12) cached.delete(cached.keys().next().value!)
      cached.set(revision, messages)
    }
    const m = messages[message]
    if (!m) return
    if (
      m.role === 'tool' &&
      messages.some(
        (a) =>
          a.role === 'assistant' && a.calls.some((c) => c.id === m.callId && c.name === 'context_recall'),
      )
    )
      return
    const text = passages(sourceBody(m))[part]
    return text === undefined
      ? undefined
      : { id: 'r' + revision + '.' + message + '.' + part, origin: m.role, text }
  }
  return {
    through,
    read(id) {
      active()
      const m = /^r(\d+)\.(\d+)\.(\d+)$/u.exec(id)
      return m ? original(Number(m[1]), Number(m[2]), Number(m[3])) : undefined
    },
    search(query, limit) {
      active()
      const terms = [...new Set(evidenceTerms(query))].slice(0, 64)
      if (!terms.length) return []
      const rows = db
        .prepare(
          'SELECT revision,message,part,COUNT(*) AS hits FROM session_terms WHERE principal=? AND session=? AND revision<=? AND term IN (' +
            terms.map(() => '?').join(',') +
            ') GROUP BY revision,message,part ORDER BY hits DESC,revision DESC,message DESC,part LIMIT ?',
        )
        .all(principal, session, through, ...terms, Math.min(128, Math.max(limit * 4, 24)))
      const found = rows
        .reverse()
        .flatMap((row) => original(Number(row.revision), Number(row.message), Number(row.part)) ?? [])
      return new EvidenceIndex(found).search(query, limit)
    },
  }
}
