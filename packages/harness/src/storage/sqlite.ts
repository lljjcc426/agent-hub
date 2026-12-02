import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { EventInput, JsonObject, RunEvent, RunRecord, RunStatus, RunStore } from '../contracts/index.js'

const applicationId = 0x52484152 // RHAR
const schemaVersion = 1
const terminalStatuses = new Set<RunStatus>(['completed', 'failed', 'cancelled'])
type RunRow = Omit<RunRecord, 'output'> & { terminal: string | null }
// The terminal event is JSON-escaped. node:sqlite on Node 22 truncates raw TEXT at an
// embedded NUL and UTF-8 encoding replaces unpaired surrogates in a model response.
const runFields = `id AS runId, principal, request_id AS requestId, status,
  CASE WHEN status != 'running' THEN (
    SELECT data FROM events WHERE run_id = runs.id ORDER BY sequence DESC LIMIT 1
  ) END AS terminal`

function decodeRun({ runId, principal, requestId, status, terminal }: RunRow): RunRecord {
  if (status === 'running') return { runId, principal, requestId, status, output: null }
  const output: unknown = terminal && JSON.parse(terminal).output
  if (typeof output !== 'string') throw new Error('Terminal run receipt is missing')
  return { runId, principal, requestId, status, output }
}

function nonempty(value: string, field: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} must be a nonempty string`)
  if (/[\u0000\ud800-\udfff]/u.test(value)) throw new TypeError(`${field} must be valid Unicode without NUL`)
}

function encodeData(data: JsonObject): string {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new TypeError('Event data must be an object')
  return JSON.stringify(data, (_key, value: unknown) => {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol' ||
        (typeof value === 'number' && !Number.isFinite(value))) throw new TypeError('Event data must contain JSON values')
    return value
  })
}

/** Each open handle may write only the runs that it freshly claimed. */
export class SqliteRunStore implements RunStore {
  private readonly db: DatabaseSync
  private readonly writer = randomUUID()

  constructor(filename: string) {
    nonempty(filename, 'filename')
    if (filename !== ':memory:') {
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
      closeSync(openSync(filename, 'a', 0o600))
    }
    this.db = new DatabaseSync(filename)
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON')
      this.transaction(() => {
        const id = this.db.prepare('PRAGMA application_id').get()!.application_id
        const version = this.db.prepare('PRAGMA user_version').get()!.user_version
        if (id === applicationId && version === schemaVersion) return
        const existing = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()
        if (id !== 0 || version !== 0 || existing) throw new Error('Unrecognized harness database or schema version')
        this.db.exec(`
          CREATE TABLE runs (
            id TEXT PRIMARY KEY, principal TEXT NOT NULL, request_id TEXT NOT NULL,
            fingerprint TEXT NOT NULL, writer TEXT, status TEXT NOT NULL, output TEXT,
            UNIQUE (principal, request_id),
            CHECK ((status = 'running' AND writer IS NOT NULL AND output IS NULL) OR
              (status IN ('completed','failed','cancelled') AND writer IS NULL AND output IS NOT NULL))
          ) STRICT;
          CREATE TABLE events (
            run_id TEXT NOT NULL REFERENCES runs(id), sequence INTEGER NOT NULL CHECK(sequence > 0),
            task_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL CHECK(json_type(data) = 'object'),
            PRIMARY KEY (run_id, sequence)
          ) STRICT;
          PRAGMA application_id = ${applicationId};
          PRAGMA user_version = ${schemaVersion};
        `)
      })
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  claim(principal: string, requestId: string, fingerprint: string): { fresh: boolean; run: RunRecord } {
    nonempty(principal, 'principal')
    nonempty(requestId, 'requestId')
    nonempty(fingerprint, 'fingerprint')
    return this.transaction(() => {
      const existing = this.db.prepare(`SELECT ${runFields}, fingerprint FROM runs WHERE principal = ? AND request_id = ?`)
        .get(principal, requestId) as (RunRow & { fingerprint: string }) | undefined
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Request ID is already bound to a different request')
        return { fresh: false, run: decodeRun(existing) }
      }
      const runId = randomUUID()
      this.db.prepare("INSERT INTO runs(id,principal,request_id,fingerprint,writer,status) VALUES(?,?,?,?,?,'running')")
        .run(runId, principal, requestId, fingerprint, this.writer)
      this.insertEvent(runId, { type: 'run.started', taskId: runId, data: {} })
      return { fresh: true, run: { runId, principal, requestId, status: 'running', output: null } }
    })
  }

  get(principal: string, runId: string): RunRecord | undefined {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    const row = this.db.prepare(`SELECT ${runFields} FROM runs WHERE principal = ? AND id = ?`).get(principal, runId)
    return row ? decodeRun(row as RunRow) : undefined
  }

  private insertEvent(runId: string, event: EventInput): void {
    nonempty(event.taskId, 'taskId')
    nonempty(event.type, 'event type')
    this.db.prepare(`INSERT INTO events(run_id,sequence,task_id,type,data)
      SELECT ?, COALESCE(MAX(sequence),0)+1, ?, ?, ? FROM events WHERE run_id = ?`)
      .run(runId, event.taskId, event.type, encodeData(event.data), runId)
  }

  append(principal: string, runId: string, event: EventInput): void {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (event.type.startsWith('run.')) throw new Error('Run lifecycle events are owned by the store')
    this.transaction(() => {
      const active = this.db.prepare("SELECT 1 FROM runs WHERE id = ? AND principal = ? AND writer = ? AND status = 'running'")
        .get(runId, principal, this.writer)
      if (!active) throw new Error('Run is not writable by this handle')
      this.insertEvent(runId, event)
    })
  }

  finish(principal: string, runId: string, status: Exclude<RunStatus, 'running'>, output: string): RunRecord {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (!terminalStatuses.has(status) || typeof output !== 'string') throw new TypeError('Invalid terminal run result')
    return this.transaction(() => {
      const row = this.db.prepare(`UPDATE runs SET status = ?, output = ?, writer = NULL
        WHERE id = ? AND principal = ? AND writer = ? AND status = 'running' RETURNING request_id`)
        .get(status, output, runId, principal, this.writer)
      if (!row) throw new Error('Run is not writable by this handle')
      this.insertEvent(runId, { type: `run.${status}`, taskId: runId, data: { output } })
      return { runId, principal, requestId: String(row.request_id), status, output }
    })
  }

  events(principal: string, runId: string, after = 0, limit = 100): RunEvent[] {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (!Number.isSafeInteger(after) || after < 0) throw new RangeError('after must be a nonnegative integer')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be an integer from 1 to 1000')
    const rows = this.db.prepare(`SELECT sequence, task_id, type, data FROM events
      JOIN runs ON runs.id = events.run_id
      WHERE principal = ? AND run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?`)
      .all(principal, runId, after, limit)
    return rows.map(row => ({
      sequence: Number(row.sequence), taskId: String(row.task_id), type: String(row.type),
      data: JSON.parse(String(row.data)) as JsonObject,
    }))
  }

  close(): void { this.db.close() }
}
