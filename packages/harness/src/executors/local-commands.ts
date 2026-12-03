import { createHash, randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'node:path'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { createSandboxTools, type SandboxJob } from '../environments/sandbox.js'
import { hasSystemTerminal, terminalCommand, writeCommandInput, type InputMode } from './terminal.js'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
type Info = { state: SandboxJob['state']; exitCode: number | null; request: string; mode?: InputMode; background?: true }
type Live = { child: ChildProcess; closed: Promise<void>; inputClosed: boolean; stop(): void }

/** Explicit trusted local CLI adapter. State lives beside the private run ledger; children never inherit its tools. */
export async function localCommands(workspace: string, directory: string) {
  const cwd = realpathSync(workspace)
  directory = join(realpathSync(dirname(directory)), basename(directory))
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (realpathSync(directory) !== directory) throw Error('Command journal must be a private directory beside the database')
  const live = new Map<string, Live>()
  const meta = (id: string) => join(directory, id + '.json')
  const log = (id: string) => join(directory, id + '.out')
  const load = (id: string): Info | undefined => existsSync(meta(id)) ? JSON.parse(readFileSync(meta(id), 'utf8')) : undefined
  const save = (id: string, info: Info) => {
    const temp = meta(id) + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(info), { flag: 'wx', mode: 0o600 })
    renameSync(temp, meta(id))
  }
  function observedState(id: string, info: Info): SandboxJob['state'] {
    if (info.state !== 'running' && info.state !== 'stopping') return info.state
    const alive = info.background ? Date.now() - statSync(meta(id)).mtimeMs < 15_000 : live.has(id)
    if (!alive) return 'unknown'
    return info.background && existsSync(meta(id) + '.stop') ? 'stopping' : info.state
  }
  function inspect(id: string, offset: number, limit: number): SandboxJob | null {
    const info = load(id)
    if (!info) return null
    const state = observedState(id, info)
    let page: Buffer = Buffer.alloc(0), size = 0
    if (existsSync(log(id))) {
      const fd = openSync(log(id), 'r')
      try {
        size = fstatSync(fd).size
        // One lookahead byte prevents a split multibyte character at the page boundary.
        const bytes = Buffer.alloc(Math.min(limit + 1, Math.max(0, size - offset)))
        const count = bytes.length ? readSync(fd, bytes, 0, bytes.length, offset) : 0
        let length = Math.min(limit, count)
        if (length < count) while (length > 0 && (bytes[length]! & 0xc0) === 0x80) length--
        // Invalid/binary data must still advance the byte cursor.
        page = bytes.subarray(0, length || Math.min(limit, count))
      } finally { closeSync(fd) }
    }
    const output = page.toString('utf8'), end = offset + page.length
    const bounded = Buffer.byteLength(output) > limit ? '[binary command output omitted]' : output
    return { state, exitCode: info.exitCode, output: bounded, nextOffset: end < size ? end : null }
  }
  const tools = await createSandboxTools({
    sessionJobs: true,
    probe: async () => true, authorize: async (_action, ctx) => ctx.taskId === ctx.runId,
    inputModes: hasSystemTerminal() ? ['pipe', 'terminal'] : ['pipe'],
    async start(id, command, context, mode, background) {
      const request = hash(JSON.stringify([cwd, command, mode, ...(background ? ['session'] : [])]))
      const existing = load(id)
      if (existing) {
        if (existing.request !== request) throw new ToolNotExecutedError('Job ID reused with different arguments')
        return inspect(id, 0, 8192)!
      }
      let activeCount = live.size
      if (background) {
        const prefix = id.split('.')[0] + '.'
        for (const name of readdirSync(directory)) {
          if (!name.startsWith(prefix) || !/^[a-f0-9]{64}\.[a-f0-9]{64}\.json$/.test(name)) continue
          const job = name.slice(0, -5)
          const prior = load(job)
          if (prior && ['running', 'stopping'].includes(observedState(job, prior))) activeCount++
        }
      }
      if (activeCount >= 8) throw new ToolNotExecutedError('Finish an active command before starting another (limit 8).')
      const windows = process.platform === 'win32'
      const launch = terminalCommand(windows ? 'cmd.exe' : '/bin/sh', windows ? ['/d', '/s', '/c', command] : ['-c', command], mode)
      const info: Info = { state: background ? 'unknown' : 'running', exitCode: null, request, mode, ...(background && {background}) }
      writeFileSync(meta(id), JSON.stringify(info), { flag: 'wx', mode: 0o600 })
      if (background) {
        // A separate monitor owns the exit receipt. Closing this CLI must not kill an explicitly retained job.
        const host = fileURLToPath(new URL('./session-command-host.cjs', import.meta.url))
        const monitor = spawn(process.execPath, [host, meta(id), log(id), launch.command, ...launch.args], {
          cwd, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
          env: {PATH:process.env.PATH, LANG:process.env.LANG, TMPDIR:process.env.TMPDIR, SystemRoot:process.env.SystemRoot},
        })
        await new Promise<void>((resolve, reject) => {
          // The monitor acknowledges the actual shell spawn or a recorded launch failure.
          // An exit without either receipt leaves the reserved operation unconfirmed.
          const onExit = () => reject(new Error('Background command monitor exited before acknowledging launch'))
          monitor.once('exit', onExit)
          monitor.once('error', error => { save(id, {...info, state:'failed'}); reject(error) })
          monitor.once('message', message => {
            if (message !== 'started' && message !== 'failed') return
            monitor.off('exit', onExit)
            resolve()
          })
        })
        monitor.unref()
        return inspect(id, 0, 8192)!
      }
      const fd = openSync(log(id), 'wx', 0o600)
      const env = { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot }
      const host = fileURLToPath(new URL('./local-command-host.cjs', import.meta.url))
      const child = spawn(process.execPath, [host, launch.command, ...launch.args], {
        cwd, env, detached: !windows, stdio: [mode ? 'pipe' : 'ignore', 'pipe', 'pipe', 'ipc'],
      })
      let retained = 0, timer: NodeJS.Timeout | undefined, failed = false
      const cap = 1024 * 1024
      const append = (chunk: Buffer) => {
        if (retained >= cap) return
        const part = chunk.subarray(0, cap - retained)
        writeSync(fd, part); retained += part.length
        if (retained === cap) writeSync(fd, '\n[output limit reached]\n')
      }
      child.stdout!.on('data', append); child.stderr!.on('data', append)
      child.stdin?.on('error', () => {})
      child.once('error', err => { failed = true; append(Buffer.from(err.message)) })
      const kill = (signal: NodeJS.Signals) => {
        if (child.pid) try {
          if (windows) spawnSync(join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
          else process.kill(-child.pid, signal)
        }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e }
      }
      const stop = () => {
        if (info.state !== 'running') return
        info.state = 'stopping'; save(id, info); kill('SIGTERM')
        timer = setTimeout(() => kill('SIGKILL'), 750)
      }
      if (!windows) child.once('exit', () => kill('SIGKILL'))
      const closed = new Promise<void>(resolve => child.once('close', code => {
        clearTimeout(timer); closeSync(fd)
        info.exitCode = code
        info.state = info.state === 'stopping' ? 'cancelled' : !failed && code === 0 ? 'completed' : 'failed'
        save(id, info); live.delete(id); context.signal.removeEventListener('abort', stop); resolve()
      }))
      live.set(id, { child, closed, inputClosed: false, stop })
      context.signal.addEventListener('abort', stop, { once: true })
      if (context.signal.aborted) stop()
      return inspect(id, 0, 8192)!
    },
    inspect: async (id, offset, limit) => inspect(id, offset, limit),
    async stop(id) {
      const job = load(id)
      if (job?.background && ['running','stopping','unknown'].includes(job.state))
        writeFileSync(meta(id) + '.stop', '', {flag:'a', mode:0o600})
      else live.get(id)?.stop()
      const result = inspect(id, 0, 8192)
      if (!result) throw new ToolNotExecutedError('Unknown job')
      return result
    },
    async input(id, text, eof, ctx) {
      const liveJob = live.get(id), mode = load(id)?.mode
      const key = join(directory, id + '.input-' + hash(ctx.operationId)), digest = hash(JSON.stringify([text, eof]))
      if (existsSync(key)) {
        const saved = readFileSync(key, 'utf8')
        if (saved === digest + ':done') return
        throw Error('Input outcome unknown or ID reused. Inspect the job before sending more.')
      }
      if (!liveJob || !mode || liveJob.inputClosed || !liveJob.child.stdin?.writable) throw new ToolNotExecutedError('stdin_closed: Start an interactive job.')
      writeFileSync(key, digest, { flag: 'wx', mode: 0o600 })
      if (eof) liveJob.inputClosed = true
      await writeCommandInput(liveJob.child.stdin, mode, text, eof)
      writeFileSync(key, digest + ':done')
    },
  })
  return { tools, async close() { const jobs = [...live.values()]; jobs.forEach(job => job.stop()); await Promise.all(jobs.map(job => job.closed)) } }
}
