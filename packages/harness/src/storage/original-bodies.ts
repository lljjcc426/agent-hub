import type { DatabaseSync } from 'node:sqlite'
import type { OriginalBodyStore } from '../contracts/index.js'

export const originalSchema = `
  CREATE TABLE IF NOT EXISTS original_bodies (
    run_id TEXT NOT NULL REFERENCES runs(id), ref TEXT NOT NULL, raw TEXT NOT NULL, expires_at INTEGER,
    PRIMARY KEY(run_id,ref)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS original_expiry ON original_bodies(expires_at) WHERE expires_at IS NOT NULL;
`

export function sqliteOriginals(
  db: DatabaseSync,
  memory: boolean,
  write: (principal: string, runId: string, operation: () => void) => void,
): OriginalBodyStore {
  const prune = db.prepare('DELETE FROM original_bodies WHERE expires_at <= ?')
  const put = db.prepare('INSERT OR REPLACE INTO original_bodies(run_id,ref,raw,expires_at) VALUES(?,?,?,?)')
  const page =
    db.prepare(`SELECT substr(o.raw, ?, ?) AS text FROM original_bodies o JOIN runs r ON r.id=o.run_id
    WHERE r.principal=? AND o.run_id=? AND o.ref=? AND (o.expires_at IS NULL OR o.expires_at>?)`)
  prune.run(Date.now())
  return {
    id: 'sqlite-originals/v1',
    durability: memory ? 'process' : 'durable',
    put(principal, runId, ref, raw, expiresAt) {
      write(principal, runId, () => {
        prune.run(Date.now())
        put.run(runId, ref, raw, expiresAt ?? null)
      })
    },
    page(principal, runId, ref, offset, length) {
      return page.get(offset + 1, length, principal, runId, ref, Date.now())?.text as string | undefined
    },
  }
}
