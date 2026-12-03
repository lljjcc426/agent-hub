import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IPty } from 'node-pty'
import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import type { Config } from './config.ts'
import { ChatError } from './chat-errors.ts'
import { hostPrivateFiles } from './private-files.ts'
import { sandboxCommand, sandboxEnvironment } from './sandbox.ts'
import { linkedGitDirectory } from './work.ts'
import { terminalInput } from './terminal-contract.ts'

const require = createRequire(import.meta.url)
export interface TerminalScope { conversation: string; owner: string; source: string; cwd: string; sandbox: 'read-only'|'workspace-write' }
type Author = 'user' | 'agent'
type Session = {
  id: string; scope: TerminalScope; author: Author; agentKey?: string; label?: string; request: string; number: number; shell: string
  pty: IPty; screen: Terminal; serialize: SerializeAddon; scratch: string
  tail: string; cursor: number; pending: number; ready: boolean; startupInput: string; released: boolean; ended?: number
  writes: Set<string>; waiters: Set<() => void>
}
const unavailable = () => new ChatError('terminal_missing', 'Terminal is no longer available in this conversation.', 404)
const equalScope = (a: TerminalScope, b: TerminalScope) => a.conversation === b.conversation && a.owner === b.owner && a.source === b.source && a.cwd === b.cwd && a.sandbox === b.sandbox
const tailSize = 128 * 1024
// OSC 133 B identifies the end of a shell prompt and occupies no screen columns.
const promptReady = '\x1b]133;B\x07'
const info = (s: Session) => ({ id: s.id, number: s.number, label: s.label, shell: s.shell, author: s.author, exited: s.ended !== undefined, exitCode: s.ended })
function endShell(pty: IPty) {
  // A foreground job has its own process group. Killing only the shell can leave it running.
  try {
    const table = execFileSync('/bin/ps',['-A','-o','pid=,ppid='],{encoding:'utf8',timeout:1000,maxBuffer:4*1024*1024})
    const children = new Map<number,number[]>()
    for (const row of table.trim().split('\n')) {
      const [pid, parent] = row.trim().split(/\s+/).map(Number)
      if (pid && parent) { const list = children.get(parent) ?? []; list.push(pid); children.set(parent,list) }
    }
    const descendants = [...(children.get(pty.pid) ?? [])]
    for (const pid of descendants) descendants.push(...(children.get(pid) ?? []))
    for (const pid of descendants.reverse()) { try { process.kill(pid,'SIGKILL') } catch {} }
  } catch {}
  pty.kill('SIGKILL')
}
function systemShell() {
  const allowed = ['/bin/zsh', '/bin/bash', '/bin/sh']
  return allowed.find(path => path === process.env.SHELL && existsSync(path)) ?? allowed.find(existsSync)!
}

export class WorkspaceTerminals {
  private sessions = new Map<string, Session>()
  private selected = new Map<string, string>()
  private stopped = false
  private sweep: NodeJS.Timeout
  constructor(private config: Config, private current: (scope: TerminalScope) => TerminalScope, readonly enabled: boolean) {
    this.sweep = setInterval(() => {
      for (const s of this.sessions.values()) {
        try { if (equalScope(s.scope, this.current(s.scope))) continue } catch {}
        this.release(s)
      }
    }, 30_000)
    this.sweep.unref()
  }
  private view(scope: TerminalScope) {
    return [...this.sessions.values()].filter(s => equalScope(s.scope, scope))
  }
  list(scope: TerminalScope) {
    const sessions = this.view(scope)
    const selected = sessions.find(s => s.id === this.selected.get(scope.conversation)) ?? sessions[0]
    return { enabled: this.enabled, directory: basename(scope.cwd), selectedId: selected?.id, sessions: sessions.map(info) }
  }
  private get(scope: TerminalScope, id?: string) {
    const s = this.sessions.get(id ?? this.list(scope).selectedId ?? '')
    if (!s || !equalScope(s.scope, scope)) throw unavailable()
    return s
  }
  private wake(s: Session) { for (const wake of [...s.waiters]) wake() }
  open(scope: TerminalScope, author: Author, request: string, agentKey?: string, label?: string, network = author === 'user' && this.config.work.network) {
    if (!this.enabled || this.stopped) throw new ChatError('terminal_disabled', 'Interactive terminals are unavailable on this host.')
    if (network && !this.config.work.network) throw new ChatError('terminal_network_disabled', 'Network access is disabled on this host.',403)
    const sessions = this.view(scope)
    const duplicate = sessions.find(s => s.author === author && s.agentKey === agentKey && s.request === request)
    if (duplicate) return info(duplicate)
    if (sessions.length >= 8 || this.sessions.size >= 32)
      throw new ChatError('terminal_limit', 'Close an existing terminal before opening another.', 429)
    const shell = systemShell()
    if (!shell) throw new ChatError('terminal_unavailable', 'No supported system shell was found.')
    const scratch = mkdtempSync(join(tmpdir(), 'roppo-terminal-'))
    let screen: Terminal | undefined
    try {
      const isZsh=shell.endsWith('/zsh'), isBash=shell.endsWith('/bash')
      if(isZsh)writeFileSync(join(scratch,'.zshrc'),"PROMPT='%1~ %# %{"+promptReady+"%}'\n",{mode:0o600})
      if(isBash)writeFileSync(join(scratch,'.bashrc'),"PS1='\\W \\$ \\["+promptReady+"\\]'\n",{mode:0o600})
      if(!isZsh && !isBash)writeFileSync(join(scratch,'.shrc'),"PS1='$ "+promptReady+"'\n",{mode:0o600})
      // The native macOS profile can bind ioctls to the exact PTY allocated for this shell.
      const driver = this.config.work.sandboxDriver === 'codex' && process.platform === 'darwin' ? 'seatbelt' : this.config.work.sandboxDriver
      const launch = sandboxCommand({ sandboxDriver: driver, codex: this.config.codex,
        cwd: scope.cwd, scratch, sandbox: scope.sandbox, network, interactive: true,
        privateState: this.config.stateDir, privatePaths: hostPrivateFiles(), gitDirectory: linkedGitDirectory(scope.cwd),
        command: 'exec ' + shell + (isZsh ? ' -d' : isBash ? ' --noprofile --rcfile "$HOME/.bashrc"' : '') + ' -i' })
      const cols = 80, rows = 24
      const Headless = require('@xterm/headless') as typeof import('@xterm/headless')
      const Serializer = require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize')
      const ptyModule = require('node-pty') as typeof import('node-pty')
      screen = new Headless.Terminal({ cols, rows, scrollback: 600, allowProposedApi: true, logLevel: 'off' })
      const serialize = new Serializer.SerializeAddon()
      screen.loadAddon(serialize)
      const env = sandboxEnvironment(scratch, launch.developerBin, network)
      const utf8 = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
      const pty = ptyModule.spawn(launch.command, launch.args, { name: 'xterm-256color', cols, rows, cwd: scope.cwd,
        env: { ...env, LANG: env.LANG || utf8, LC_CTYPE: /utf-?8/i.test(env.LANG ?? '') ? env.LANG : utf8,
          ...(env.LC_ALL && !/utf-?8/i.test(env.LC_ALL) ? { LC_ALL: utf8 } : {}), LESSCHARSET: 'utf-8',
          SHELL: shell, TERM: 'xterm-256color',
          ZDOTDIR:scratch, ENV:join(scratch,'.shrc'), BASH_SILENCE_DEPRECATION_WARNING:'1', HISTFILE: '/dev/null' } })
      const s: Session = { id: randomUUID(), scope, author, agentKey, label, request, number: Math.max(0, ...sessions.map(s => s.number)) + 1,
        pty, screen, serialize, scratch, shell: basename(shell), tail: '', cursor: 0, pending: 0, ready: false, startupInput: '', released: false, writes: new Set(), waiters: new Set() }
      this.sessions.set(s.id, s)
      if (author === 'user' || !this.selected.has(scope.conversation)) this.selected.set(scope.conversation, s.id)
      pty.onData(data => {
        if (s.released) return
        s.pending += data.length
        if (s.pending > tailSize) pty.pause()
        s.screen.write(data, () => {
          if (s.released) return
          if (!s.ready) s.ready = (s.tail.slice(-promptReady.length) + data).includes(promptReady)
          s.tail = (s.tail + data).slice(-tailSize)
          s.cursor += data.length
          s.pending -= data.length
          // An interactive shell first configures the tty and paints its prompt. Sending
          // input before then can make the kernel and the shell both echo the first line.
          if (s.ready && s.startupInput && s.ended === undefined) {
            pty.write(s.startupInput)
            s.startupInput = ''
          }
          if (s.pending < tailSize / 2 && s.ended === undefined) pty.resume()
          this.wake(s)
        })
      })
      pty.onExit(({ exitCode }) => {
        if (s.released) return
        s.ended = exitCode
        rmSync(s.scratch, { recursive: true, force: true })
        this.wake(s)
      })
      return info(s)
    } catch (error) {
      screen?.dispose()
      rmSync(scratch, { recursive: true, force: true })
      throw error
    }
  }
  select(scope: TerminalScope, id: string) { this.selected.set(scope.conversation, this.get(scope, id).id) }
  resize(scope: TerminalScope, id: string, cols: number, rows: number) {
    const s = this.get(scope, id)
    if (s.ended !== undefined || s.screen.cols === cols && s.screen.rows === rows) return
    s.pty.resize(cols, rows)
    s.screen.resize(cols, rows)
  }
  write(scope: TerminalScope, id: string, data: string, request: string) {
    const s = this.get(scope, id)
    if (s.writes.has(request)) return
    if (s.ended !== undefined) throw new ChatError('terminal_exited', 'This shell has exited.')
    if (s.ready) s.pty.write(data)
    else {
      if (s.startupInput.length + data.length > 65536) throw new ChatError('terminal_starting', 'Wait for the shell prompt before pasting more input.', 429)
      s.startupInput += data
    }
    s.writes.add(request)
    if (s.writes.size > 512) s.writes.delete(s.writes.values().next().value!)
  }
  private async waitForChange(s: Session, after: number | undefined, signal: AbortSignal, timeout: number) {
    if (after === s.cursor && (s.ended === undefined || s.pending) && !signal.aborted) {
      if (s.waiters.size >= 12) throw new ChatError('terminal_connections', 'Too many viewers for this terminal.', 429)
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); s.waiters.delete(wake); signal.removeEventListener('abort', wake); resolve() }
        const timer = setTimeout(wake, timeout)
        s.waiters.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
    signal.throwIfAborted()
    if (s.released || !equalScope(s.scope, this.current(s.scope))) throw unavailable()
  }
  async output(scope: TerminalScope, id: string, after: number | undefined, signal: AbortSignal) {
    const s = this.get(scope, id)
    await this.waitForChange(s, after, signal, 12000)
    const reset = after === undefined || after < s.cursor - s.tail.length || after > s.cursor
    return { reset, data: reset ? s.serialize.serialize({ scrollback: 300 }) : s.tail.slice(after - (s.cursor - s.tail.length)),
      cursor: s.cursor, cols: s.screen.cols, rows: s.screen.rows, exited: s.ended !== undefined && s.pending === 0 }
  }
  private read(s: Session, lines: number) {
    const buffer = s.screen.buffer.active
    let end = buffer.length
    while (end > buffer.baseY + buffer.cursorY + 1 && !buffer.getLine(end - 1)?.translateToString(true)) end--
    let text = ''
    for (let i = Math.max(0, end - lines); i < end; i++) {
      const line = buffer.getLine(i)
      if (line) text += (text && !line.isWrapped ? '\n' : '') + line.translateToString(true)
    }
    return { ...info(s), cursor: s.cursor, text: text.slice(-20000) }
  }
  async agent(scope: TerminalScope, raw: unknown, operation: string = randomUUID(), agentKey = 'primary', signal = new AbortController().signal) {
    const input = terminalInput.parse(raw)
    if (input.action === 'list') return this.list(scope)
    if (input.action === 'open') return this.open(scope, 'agent', operation, agentKey, input.label, input.network ?? false)
    const s = this.get(scope, input.sessionId)
    if (input.action === 'read') {
      await this.waitForChange(s, input.after, signal, 1800)
      return this.read(s, input.lines ?? 60)
    }
    if (s.author !== 'agent' || s.agentKey !== agentKey) throw new ChatError('terminal_user_input', 'Read this terminal or open your own terminal for commands.', 403)
    if (input.action === 'close') this.release(s)
    else this.write(scope, s.id, input.action === 'interrupt' ? '\x03' : input.command! + '\r', operation)
    return { id: s.id, action: input.action, cursor: s.cursor }
  }
  closeSession(scope: TerminalScope, id: string) { this.release(this.get(scope, id)) }
  private release(s: Session) {
    s.released = true
    this.sessions.delete(s.id)
    if (this.selected.get(s.scope.conversation) === s.id) this.selected.delete(s.scope.conversation)
    this.wake(s)
    if (s.ended === undefined) endShell(s.pty)
    s.screen.dispose()
    rmSync(s.scratch, { recursive: true, force: true })
  }
  closeConversation(id: string, owner: string) {
    for (const s of this.sessions.values()) if (s.scope.conversation === id && s.scope.owner === owner) this.release(s)
  }
  close() {
    this.stopped = true
    clearInterval(this.sweep)
    for (const s of this.sessions.values()) this.release(s)
  }
}
