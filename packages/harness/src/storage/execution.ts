import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'

export const released = 'released'
export function writerIdentity() {
  return JSON.stringify({ host: hostname(), pid: process.pid, nonce: randomUUID() })
}

/** A PID reused after a reboot may delay a takeover. Never displace a live process. */
export function writerHasExited(identity: string): boolean {
  if (identity === released) return true
  let state
  try { state = JSON.parse(identity) } catch { return false }
  if (state?.host !== hostname() || !Number.isSafeInteger(state.pid) || state.pid <= 0) return false
  try {
    process.kill(state.pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

export const journalSchema = `
  CREATE TABLE checkpoints (
    run_id TEXT NOT NULL REFERENCES runs(id), key TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY(run_id,key)
  ) STRICT;
  CREATE TABLE commands (
    seq INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), id TEXT NOT NULL,
    task_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('message','stop')), body TEXT NOT NULL,
    UNIQUE(run_id,id)
  ) STRICT;
`

export const sessionSchema = `
  CREATE TABLE sessions (
    principal TEXT NOT NULL, id TEXT NOT NULL, binding TEXT NOT NULL, revision INTEGER NOT NULL,
    active TEXT REFERENCES runs(id), PRIMARY KEY(principal,id)
  ) STRICT;
  CREATE TABLE session_turns (
    principal TEXT NOT NULL, session_id TEXT NOT NULL, revision INTEGER NOT NULL, run_id TEXT NOT NULL UNIQUE REFERENCES runs(id),
    PRIMARY KEY(principal,session_id,revision)
  ) STRICT;
`
