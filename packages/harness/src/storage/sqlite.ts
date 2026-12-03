import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { originalSchema, sqliteOriginals } from './original-bodies.js'
import { evidenceSchema, indexSession, openSessionEvidence } from './session-evidence.js'
import { recordDecision } from './approvals.js'
import type { ApprovalDecision } from '../contracts/index.js'
import { planRetry } from './retry.js'
import { journalSchema, sessionSchema, released, writerHasExited, writerIdentity } from './execution.js'
import type {
  Message,
  ExecutionJournal,
  RunCommand,
  EventInput,
  JsonObject,
  RunEvent,
  RunRecord,
  RunStatus,
  RunStore,
} from '../contracts/index.js'

const applicationId = 0x52484152 // RHAR
const schemaVersion = 6
const terminalStatuses = new Set<RunStatus>(['completed', 'failed', 'cancelled'])
type RunRow = Omit<RunRecord, 'output'> & { terminal: string | null }
// The terminal event is JSON-escaped. node:sqlite on Node 22 truncates raw TEXT at an
// embedded NUL and UTF-8 encoding replaces unpaired surrogates in a model response.
const runFields = `id AS runId, principal, request_id AS requestId, status,
  (SELECT json_extract(value,'$.id') FROM checkpoints WHERE run_id=runs.id AND key='session') AS sessionId,
  CASE WHEN status != 'running' THEN (
    SELECT data FROM events WHERE run_id = runs.id ORDER BY sequence DESC LIMIT 1
  ) END AS terminal`

function decodeRun({ runId, principal, requestId, status, terminal, sessionId }: RunRow): RunRecord {
  if (status === 'running') return { runId, principal, requestId, status, output: null, ...(sessionId && {sessionId}) }
  const output: unknown = terminal && JSON.parse(terminal).output
  if (typeof output !== 'string') throw new Error('Terminal run receipt is missing')
  return { runId, principal, requestId, status, output, ...(sessionId && {sessionId}) }
}

function nonempty(value: string, field: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} must be a nonempty string`)
  if (/[\u0000\ud800-\udfff]/u.test(value)) throw new TypeError(`${field} must be valid Unicode without NUL`)
}

function encodeData(data: JsonObject): string {
  if (typeof data !== 'object' || data === null || Array.isArray(data))
    throw new TypeError('Event data must be an object')
  return JSON.stringify(data, (_key, value: unknown) => {
    if (
      value === undefined ||
      typeof value === 'function' ||
      typeof value === 'symbol' ||
      (typeof value === 'number' && !Number.isFinite(value))
    )
      throw new TypeError('Event data must contain JSON values')
    return value
  })
}

/** Each open handle may write only the runs that it freshly claimed. */
export class SqliteRunStore implements RunStore {
  readonly originalBodies: ReturnType<typeof sqliteOriginals>
  private readonly db: DatabaseSync
  private readonly writer = writerIdentity()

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
        if (id === applicationId && (version === 1 || version === 2 || version === 3 || version === 4 || version === 5)) {
          if (version === 1) this.db.exec(journalSchema)
          if (version < 3) this.db.exec(sessionSchema)
          // Keep this conversion inside SQLite: node:sqlite's TEXT accessor truncates old bodies at NUL.
          if (version < 4) this.db.exec('UPDATE commands SET body = json_quote(body)')
          this.db.exec(evidenceSchema)
          this.db.exec(originalSchema)
          this.db.exec('PRAGMA user_version = 6')
          return
        }
        const existing = this.db
          .prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1")
          .get()
        if (id !== 0 || version !== 0 || existing)
          throw new Error('Unrecognized harness database or schema version')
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
          ${journalSchema}
          ${sessionSchema}
          ${evidenceSchema};
          ${originalSchema}
          PRAGMA application_id = ${applicationId};
          PRAGMA user_version = ${schemaVersion};
        `)
      })
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL')
      this.originalBodies = sqliteOriginals(this.db, filename === ':memory:', (principal, id, write) =>
        this.transaction(() => {
          this.requireWriter(principal, id)
          write()
        }),
      )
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
      const existing = this.db
        .prepare(`SELECT ${runFields}, fingerprint FROM runs WHERE principal = ? AND request_id = ?`)
        .get(principal, requestId) as (RunRow & { fingerprint: string }) | undefined
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new Error('Request ID is already bound to a different request')
        return { fresh: false, run: decodeRun(existing) }
      }
      const runId = randomUUID()
      this.db
        .prepare(
          "INSERT INTO runs(id,principal,request_id,fingerprint,writer,status) VALUES(?,?,?,?,?,'running')",
        )
        .run(runId, principal, requestId, fingerprint, this.writer)
      // A fresh writer may exit before the runtime even obtains its journal.
      this.db
        .prepare("INSERT INTO checkpoints(run_id,key,value) VALUES(?,'format',?)")
        .run(runId, encodeData({ version: 1, retryVersion: 1, startedAt: Date.now() }))
      this.insertEvent(runId, { type: 'run.started', taskId: runId, data: {} })
      return { fresh: true, run: { runId, principal, requestId, status: 'running', output: null } }
    })
  }

  takeOver(principal: string, requestId: string, fingerprint: string) {
    nonempty(principal, 'principal')
    nonempty(requestId, 'requestId')
    nonempty(fingerprint, 'fingerprint')
    return this.transaction(() => {
      // Resolve the current status, validate the binding and replace the owner in one write transaction.
      const row = this.db
        .prepare(`SELECT ${runFields},fingerprint,writer FROM runs WHERE principal=? AND request_id=?`)
        .get(principal, requestId) as (RunRow & { fingerprint: string; writer: string | null }) | undefined
      if (!row) throw new Error('No prior run for this request ID')
      if (row.fingerprint !== fingerprint)
        throw new Error('Request ID is already bound to a different request')
      const run = decodeRun(row)
      if (run.status !== 'running') return { fresh: false, run }
      const format = this.db
        .prepare("SELECT value FROM checkpoints WHERE run_id=? AND key='format'")
        .get(run.runId)
      if (!format || JSON.parse(String(format.value)).version !== 1)
        throw new Error('Run has no recoverable checkpoint')
      if (typeof row.writer !== 'string' || !writerHasExited(row.writer))
        throw new Error('Prior writer is live or its identity cannot be verified')
      this.db.prepare('UPDATE runs SET writer=? WHERE id=?').run(this.writer, run.runId)
      this.insertEvent(run.runId, { type: 'run.resumed', taskId: run.runId, data: {} })
      return { fresh: true, run }
    })
  }

  journal(principal: string, runId: string): ExecutionJournal {
    if (!this.get(principal, runId)) throw new Error('Run not found')
    const read = this.db.prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
    const write = this.db.prepare(
      'INSERT INTO checkpoints(run_id,key,value) VALUES(?,?,?) ON CONFLICT(run_id,key) DO UPDATE SET value=excluded.value',
    )
    const commands = this.db.prepare(
      'SELECT id,task_id AS taskId,action,body AS text FROM commands WHERE run_id=? ORDER BY seq',
    )
    return {
      durability: this.originalBodies.durability,
      read(key) {
        const data = read.get(runId, key)
        return data ? (JSON.parse(String(data.value)) as JsonObject) : undefined
      },
      put: (key, value, event) =>
        this.transaction(() => {
          if (event?.type.startsWith('run.')) throw new Error('Run lifecycle events are owned by the store')
          this.requireWriter(principal, runId)
          write.run(runId, key, encodeData(value))
          if (event) this.insertEvent(runId, event)
        }),
      commands: () =>
        commands.all(runId).map((row) => ({
          id: String(row.id),
          taskId: String(row.taskId),
          action: row.action as RunCommand['action'],
          text: JSON.parse(String(row.text)) as string,
        })),
      sealTask: (taskId, consumed) =>
        this.transaction(() => {
          this.requireWriter(principal, runId)
          if (read.get(runId, 'sealed/' + taskId)) return true
          const pending = this.db
            .prepare('SELECT id,action FROM commands WHERE run_id=? AND task_id=?')
            .all(runId, taskId)
          if (pending.some((c) => c.action === 'stop' || !consumed.has(String(c.id)))) return false
          write.run(runId, 'sealed/' + taskId, '{"sealed":true}')
          return true
        }),
    }
  }

  attachSession(principal: string, runId: string, sessionId: string, binding: string, recentTurns?: number, historyBytes?: number): Message[] {
    nonempty(sessionId, 'sessionId')
    return this.transaction(() => {
      this.requireWriter(principal, runId)
      this.db
        .prepare('INSERT INTO sessions(principal,id,binding,revision) VALUES(?,?,?,0) ON CONFLICT DO NOTHING')
        .run(principal, sessionId, binding)
      const session = this.db
        .prepare('SELECT binding,revision,active FROM sessions WHERE principal=? AND id=?')
        .get(principal, sessionId)!
      if (session.binding !== binding) throw new Error('Session is bound to another model or grant')
      if (session.active !== null && session.active !== runId)
        throw new Error('Session already has an active turn')
      const prior = this.db
        .prepare("SELECT value FROM checkpoints WHERE run_id=? AND key='session'")
        .get(runId)
      if (prior && JSON.parse(String(prior.value)).revision !== session.revision)
        throw new Error('Session advanced after this attempt')
      this.db
        .prepare("INSERT INTO checkpoints(run_id,key,value) VALUES(?,'session',?) ON CONFLICT DO NOTHING")
        .run(runId, JSON.stringify({ id: sessionId, revision: session.revision }))
      this.db
        .prepare('UPDATE sessions SET active=? WHERE principal=? AND id=?')
        .run(runId, principal, sessionId)
      if (recentTurns !== undefined && (!Number.isSafeInteger(recentTurns) || recentTurns < 1)) throw Error('Invalid recent turn count')
      let through = recentTurns ? Math.max(0, Number(session.revision) - recentTurns) : 0
      if (historyBytes !== undefined && (!Number.isSafeInteger(historyBytes) || historyBytes < 1)) throw Error('Invalid history byte budget')
      if (through && historyBytes) {
        // Small sessions keep their original messages without retrieval overhead. This reverse
        // cursor stops as soon as the window fills, even on a years-old session.
        let bytes = 0
        const sizes = this.db.prepare("SELECT t.revision,length(CAST(c.value AS BLOB)) AS bytes FROM session_turns t JOIN checkpoints c ON t.run_id=c.run_id AND c.key='transcript' WHERE t.principal=? AND t.session_id=? ORDER BY t.revision DESC")
        for (const row of sizes.iterate(principal,sessionId)) {
          bytes += Number(row.bytes)
          if (Number(row.revision) <= through) {
            if (bytes > historyBytes / 2) break
            through = Number(row.revision)-1
          }
        }
      }
      if (recentTurns) this.db.prepare("INSERT OR REPLACE INTO checkpoints(run_id,key,value) VALUES(?,'archive-boundary',?)").run(runId,JSON.stringify({through}))
      if (through) indexSession(this.db, principal, sessionId, through)
      const rows = this.db
        .prepare(
          "SELECT value FROM session_turns JOIN checkpoints ON session_turns.run_id=checkpoints.run_id AND checkpoints.key='transcript' WHERE principal=? AND session_id=? AND revision>? ORDER BY revision",
        )
        .all(principal, sessionId, through)
      return rows.flatMap((row) => JSON.parse(String(row.value)).messages as Message[])
    })
  }

  sessionEvidence(principal: string, runId: string) {
    this.requireWriter(principal,runId)
    const row = this.db.prepare("SELECT s.id, json_extract(c.value,'$.through') AS through FROM sessions s JOIN checkpoints c ON c.run_id=s.active AND c.key='archive-boundary' WHERE s.principal=? AND s.active=?").get(principal,runId)
    return row?.through ? openSessionEvidence(this.db,principal,runId,String(row.id),Number(row.through)) : undefined
  }

  private requireWriter(principal: string, runId: string) {
    const active = this.db
      .prepare("SELECT 1 FROM runs WHERE id=? AND principal=? AND writer=? AND status='running'")
      .get(runId, principal, this.writer)
    if (!active) throw new Error('Run is not writable by this handle')
  }

  command(principal: string, runId: string, cmd: RunCommand): void {
    nonempty(cmd.id, 'command ID')
    nonempty(cmd.taskId, 'target task')
    if (
      !['message', 'stop'].includes(cmd.action) ||
      typeof cmd.text !== 'string' ||
      !cmd.text.trim() ||
      Buffer.byteLength(cmd.text) > 32768
    )
      throw new Error('Invalid command')
    this.transaction(() => {
      const run = this.get(principal, runId)
      if (!run) throw new Error('Run not found')
      const old = this.db
        .prepare('SELECT task_id,action,body FROM commands WHERE run_id=? AND id=?')
        .get(runId, cmd.id)
      if (old) {
        if (
          old.task_id !== cmd.taskId ||
          old.action !== cmd.action ||
          JSON.parse(String(old.body)) !== cmd.text
        )
          throw new Error('Command ID conflict')
        return
      }
      if (
        this.db
          .prepare('SELECT 1 FROM checkpoints WHERE run_id=? AND key=?')
          .get(runId, 'sealed/' + cmd.taskId)
      )
        throw new Error('Task is already closed')
      const latest = this.db
        .prepare(
          "SELECT type FROM events WHERE run_id=? AND task_id=? AND type IN ('task.started','task.completed','task.failed','task.cancelled') ORDER BY sequence DESC LIMIT 1",
        )
        .get(runId, cmd.taskId)
      if (run.status !== 'running' || latest?.type !== 'task.started') throw new Error('Task is not running')
      this.db
        .prepare('INSERT INTO commands(run_id,id,task_id,action,body) VALUES(?,?,?,?,?)')
        .run(runId, cmd.id, cmd.taskId, cmd.action, JSON.stringify(cmd.text))
      this.insertEvent(runId, {
        type: 'command.queued',
        taskId: cmd.taskId,
        data: { id: cmd.id, action: cmd.action },
      })
    })
  }

  decideApproval(principal: string, runId: string, decision: ApprovalDecision): void {
    this.transaction(() =>
      recordDecision(this.db, principal, runId, decision, (event) => this.insertEvent(runId, event)),
    )
  }

  /** Explicit operator decision for one uncertain write, bound to its original operation. */
  reconcile(principal: string, runId: string, operationId: string, outcome: JsonObject) {
    nonempty(operationId, 'operationId')
    if (outcome.executed !== false && !(outcome.executed === true && 'result' in outcome))
      throw new Error('Supply executed:false or executed:true and result')
    return this.transaction(() => {
      const run = this.get(principal, runId)
      if (!run) throw new Error('Run not found')
      const stored = this.db
        .prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
        .get(runId, 'tool/' + operationId)
      const op = stored && JSON.parse(String(stored.value))
      const content =
        outcome.executed === true
          ? JSON.stringify(outcome.result)
          : JSON.stringify({ executed: false, error: 'Operator confirmed no effect' })
      if (Buffer.byteLength(content) > 32768) throw new Error('Reconciliation receipt exceeds 32 KiB')
      if (op?.reconciled && op.content === content) return run
      if (op?.phase !== 'started' || op.effect !== 'write')
        throw new Error('No unresolved write for this operation')
      if (run.status === 'running') {
        const row = this.db.prepare('SELECT writer FROM runs WHERE id=?').get(runId)
        if (typeof row?.writer !== 'string' || !writerHasExited(row.writer))
          throw new Error('Prior writer is live')
      } else if (run.status !== 'failed' && run.status !== 'cancelled')
        throw new Error('Run is already complete')
      this.db
        .prepare('UPDATE checkpoints SET value=? WHERE run_id=? AND key=?')
        .run(encodeData({ ...op, phase: 'done', reconciled: true, content }), runId, 'tool/' + operationId)
      this.db.prepare("UPDATE runs SET status='running',output=NULL,writer=? WHERE id=?").run(released, runId)
      this.insertEvent(runId, {
        type: 'tool.reconciled',
        taskId: op.taskId,
        data: { operationId, executed: outcome.executed! },
      })
      return this.get(principal, runId)!
    })
  }

  /** Prepare one terminal task for replay. resume() uses its original request and budget. */
  retryTask(principal: string, runId: string, taskId: string, requestKey: string): RunRecord {
    nonempty(taskId, 'taskId')
    nonempty(requestKey, 'retry request key')
    if (Buffer.byteLength(requestKey) > 1024) throw new Error('Retry request key is too long')
    return this.transaction(() => {
      const run = this.get(principal, runId)
      if (!run) throw new Error('Run not found')
      const key = 'retry/' + requestKey
      const previous = this.db
        .prepare('SELECT value FROM checkpoints WHERE run_id=? AND key=?')
        .get(runId, key)
      if (previous) {
        if (JSON.parse(String(previous.value)).taskId !== taskId)
          throw new Error('Retry request key conflicts with another task')
        return run
      }
      if (run.status !== 'failed' && run.status !== 'completed')
        throw new Error('Selective retry requires a terminal failed task')
      const records = new Map(
        this.db
          .prepare('SELECT key,value FROM checkpoints WHERE run_id=?')
          .all(runId)
          .map((row) => [String(row.key), JSON.parse(String(row.value)) as JsonObject]),
      )
      const attached = records.get('session')
      if (attached) {
        const reserved = this.db
          .prepare(
            'UPDATE sessions SET active=? WHERE principal=? AND id=? AND revision=? AND active IS NULL',
          )
          .run(runId, principal, String(attached.id), Number(attached.revision))
        if (!reserved.changes) throw new Error('Session already advanced or is in use')
      }
      const effects = new Map<string, { type: string; executed?: boolean }>()
      const outcomes = this.db
        .prepare(
          `SELECT type,json_extract(data,'$.operationId') AS op,
        json_extract(data,'$.executed') AS executed FROM events WHERE run_id=? AND
        type IN ('tool.completed','tool.rejected','tool.reconciled','tool.unknown','tool.failed') ORDER BY sequence`,
        )
        .all(runId)
      for (const row of outcomes)
        effects.set(String(row.op), {
          type: String(row.type),
          executed: row.executed == null ? undefined : !!row.executed,
        })
      const stops = new Set(
        this.db
          .prepare("SELECT task_id FROM commands WHERE run_id=? AND action='stop'")
          .all(runId)
          .map((row) => String(row.task_id)),
      )
      const plan = planRetry(runId, taskId, run.status, records, effects, stops)
      const erase = this.db.prepare('DELETE FROM checkpoints WHERE run_id=? AND key=?')
      for (const obsolete of plan.remove) erase.run(runId, obsolete)
      const storeAttempt = this.db.prepare(
        'INSERT INTO checkpoints(run_id,key,value) VALUES(?,?,?) ON CONFLICT(run_id,key) DO UPDATE SET value=excluded.value',
      )
      for (const affected of plan.tasks) {
        const attemptKey = 'attempt/' + affected
        const current = records.get(attemptKey)?.number ?? 1
        if (
          typeof current !== 'number' ||
          !Number.isSafeInteger(current) ||
          current < 1 ||
          current >= Number.MAX_SAFE_INTEGER
        )
          throw new Error('Invalid task attempt counter')
        storeAttempt.run(runId, attemptKey, encodeData({ number: current + 1 }))
      }
      this.db
        .prepare('INSERT INTO checkpoints(run_id,key,value) VALUES(?,?,?)')
        .run(runId, key, encodeData({ taskId }))
      this.db.prepare("UPDATE runs SET status='running',output=NULL,writer=? WHERE id=?").run(released, runId)
      this.insertEvent(runId, {
        type: 'run.retry_requested',
        taskId,
        data: { requestKey, affected: plan.tasks },
      })
      return this.get(principal, runId)!
    })
  }

  get(principal: string, runId: string): RunRecord | undefined {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    const row = this.db
      .prepare(`SELECT ${runFields} FROM runs WHERE principal = ? AND id = ?`)
      .get(principal, runId)
    return row ? decodeRun(row as RunRow) : undefined
  }

  private insertEvent(runId: string, event: EventInput): void {
    nonempty(event.taskId, 'taskId')
    nonempty(event.type, 'event type')
    this.db
      .prepare(
        `INSERT INTO events(run_id,sequence,task_id,type,data)
      SELECT ?, COALESCE(MAX(sequence),0)+1, ?, ?, ? FROM events WHERE run_id = ?`,
      )
      .run(runId, event.taskId, event.type, encodeData(event.data), runId)
  }

  append(principal: string, runId: string, event: EventInput): void {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (event.type.startsWith('run.')) throw new Error('Run lifecycle events are owned by the store')
    this.transaction(() => {
      const active = this.db
        .prepare("SELECT 1 FROM runs WHERE id = ? AND principal = ? AND writer = ? AND status = 'running'")
        .get(runId, principal, this.writer)
      if (!active) throw new Error('Run is not writable by this handle')
      this.insertEvent(runId, event)
    })
  }

  finish(principal: string, runId: string, status: Exclude<RunStatus, 'running'>, output: string): RunRecord {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (!terminalStatuses.has(status) || typeof output !== 'string')
      throw new TypeError('Invalid terminal run result')
    return this.transaction(() => {
      const row = this.db
        .prepare(
          `UPDATE runs SET status = ?, output = ?, writer = NULL
        WHERE id = ? AND principal = ? AND writer = ? AND status = 'running' RETURNING request_id`,
        )
        .get(status, output, runId, principal, this.writer)
      if (!row) throw new Error('Run is not writable by this handle')
      const session = this.db
        .prepare('SELECT id,revision FROM sessions WHERE principal=? AND active=?')
        .get(principal, runId)
      if (session) {
        let rev = Number(session.revision)
        if (status === 'completed') {
          if (!this.db.prepare("SELECT 1 FROM checkpoints WHERE run_id=? AND key='transcript'").get(runId))
            throw new Error('Missing completed turn transcript')
          this.db
            .prepare('INSERT INTO session_turns(principal,session_id,revision,run_id) VALUES(?,?,?,?)')
            .run(principal, session.id!, ++rev, runId)
        }
        this.db
          .prepare('UPDATE sessions SET revision=?,active=NULL WHERE principal=? AND id=?')
          .run(rev, principal, session.id!)
      }
      this.insertEvent(runId, { type: `run.${status}`, taskId: runId, data: { output } })
      return { runId, principal, requestId: String(row.request_id), status, output, ...(session && {sessionId:String(session.id)}) }
    })
  }

  events(principal: string, runId: string, after = 0, limit = 100): RunEvent[] {
    nonempty(principal, 'principal')
    nonempty(runId, 'runId')
    if (!Number.isSafeInteger(after) || after < 0) throw new RangeError('after must be a nonnegative integer')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new RangeError('limit must be an integer from 1 to 1000')
    const rows = this.db
      .prepare(
        `SELECT sequence, task_id, type, data FROM events
      JOIN runs ON runs.id = events.run_id
      WHERE principal = ? AND run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?`,
      )
      .all(principal, runId, after, limit)
    return rows.map((row) => ({
      sequence: Number(row.sequence),
      taskId: String(row.task_id),
      type: String(row.type),
      data: JSON.parse(String(row.data)) as JsonObject,
    }))
  }

  close(): void {
    this.db.close()
  }
}
