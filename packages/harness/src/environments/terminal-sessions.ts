import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { terminalInput } from './terminal-contract.js'

export interface TerminalProcess {
  readonly pid:number
  kill(signal:string):void
  resize(cols:number,rows:number):void
  pause():void
  resume():void
  write(text:string):void
  onData(handler:(text:string)=>void):void
  onExit(handler:(event:{exitCode:number})=>void):void
}
interface TerminalScreen {
  readonly cols:number
  readonly rows:number
  readonly buffer:{active:{length:number; baseY:number; cursorY:number;
    getLine(index:number):{isWrapped:boolean; translateToString(trim:boolean):string} | undefined}}
  write(text:string,done:()=>void):void
  resize(cols:number,rows:number):void
  dispose():void
}
export interface TerminalDriver {
  available?(scope:TerminalScope): boolean
  temporaryDirectory?(scope:TerminalScope): string | undefined
  network(): boolean
  error(code:string, message:string, status?:number):Error
  screen(cols:number,rows:number):{terminal:TerminalScreen; serialize:()=>string}
  spawn(command:string,args:string[],options:{name:string;cols:number;rows:number;cwd:string;env:Record<string,string>}):TerminalProcess
  kill(pty: TerminalProcess):void
  resized?(scope:TerminalScope,pty:TerminalProcess):void
  launch(scope:TerminalScope, scratch:string, network:boolean, shell:string, zsh:boolean, bash:boolean):{
    command:string; args:string[]; env:Record<string,string>
  }
}
export interface TerminalScope { taskId?: string; localCommands?:boolean; localFileAccess?:boolean; commandMode?:'host'|'srt'; conversation: string; owner: string; source: string; cwd: string; sandbox: 'read-only'|'workspace-write' }
type Author = 'user' | 'agent'
type Session = {
  id: string; scope: TerminalScope; author: Author; agentKey?: string; label?: string; request: string; number: number; shell: string
  pty: TerminalProcess; screen: TerminalScreen; serialize: ()=>string; scratch: string
  tail: string; cursor: number; pending: number; ready: boolean; startupInput: string; released: boolean; ended?: number
  writes: Set<string>; waiters: Set<() => void>
}
const equalScope = (a: TerminalScope, b: TerminalScope) => a.taskId === b.taskId && a.localCommands === b.localCommands && a.conversation === b.conversation && a.owner === b.owner && a.source === b.source && a.cwd === b.cwd && a.sandbox === b.sandbox
const tailSize = 128 * 1024
// OSC 133 B identifies the end of a shell prompt and occupies no screen columns.
const promptReady = '\x1b]133;B\x07'
const info = (s: Session) => ({ id: s.id, number: s.number, label: s.label, shell: s.shell, author: s.author, exited: s.ended !== undefined, exitCode: s.ended })
function systemShell() {
  const allowed = ['/bin/zsh', '/bin/bash', '/bin/sh']
  return allowed.find(path => path === process.env.SHELL && existsSync(path)) ?? allowed.find(existsSync)!
}

export class TerminalSessions {
  private sessions = new Map<string, Session>()
  private selected = new Map<string, string>()
  private stopped = false
  private sweep: NodeJS.Timeout
  constructor(private driver: TerminalDriver, private current: (scope: TerminalScope) => TerminalScope, readonly enabled: boolean) {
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
  available(scope: TerminalScope) {
    return this.enabled && !this.stopped && (this.driver.available?.(scope) ?? true)
  }
  list(scope: TerminalScope) {
    const sessions = this.view(scope)
    const selected = sessions.find(s => s.id === this.selected.get(scope.taskId ?? scope.conversation)) ?? sessions[0]
    return { enabled: this.available(scope), directory: basename(scope.cwd), selectedId: selected?.id, sessions: sessions.map(info) }
  }
  private get(scope: TerminalScope, id?: string) {
    const s = this.sessions.get(id ?? this.list(scope).selectedId ?? '')
    if (!s || !equalScope(s.scope, scope)) throw this.driver.error('terminal_missing', 'Terminal is no longer available in this conversation.', 404)
    return s
  }
  private wake(s: Session) { for (const wake of [...s.waiters]) wake() }
  open(scope: TerminalScope, author: Author, request: string, agentKey?: string, label?: string, network = author === 'user' && this.driver.network()) {
    if (!this.available(scope)) throw this.driver.error('terminal_disabled', 'Interactive terminals are unavailable on this host.')
    if (network && !this.driver.network()) throw this.driver.error('terminal_network_disabled', 'Network access is disabled on this host.',403)
    const sessions = this.view(scope)
    const duplicate = sessions.find(s => s.author === author && s.agentKey === agentKey && s.request === request)
    if (duplicate) return info(duplicate)
    if (sessions.length >= 8 || this.sessions.size >= 32)
      throw this.driver.error('terminal_limit', 'Close an existing terminal before opening another.', 429)
    const shell = systemShell()
    if (!shell) throw this.driver.error('terminal_unavailable', 'No supported system shell was found.')
    const scratch = mkdtempSync(join(this.driver.temporaryDirectory?.(scope) ?? tmpdir(), 'roppo-terminal-'))
    let screen: TerminalScreen | undefined
    try {
      const isZsh=shell.endsWith('/zsh'), isBash=shell.endsWith('/bash')
      if(isZsh)writeFileSync(join(scratch,'.zshrc'),"PROMPT='%1~ %# %{"+promptReady+"%}'\n",{mode:0o600})
      if(isBash)writeFileSync(join(scratch,'.bashrc'),"PS1='\\W \\$ \\["+promptReady+"\\]'\n",{mode:0o600})
      if(!isZsh && !isBash)writeFileSync(join(scratch,'.shrc'),"PS1='$ "+promptReady+"'\n",{mode:0o600})
      const launch = this.driver.launch(scope,scratch,network,shell,isZsh,isBash)
      const cols = 80, rows = 24
      const display = this.driver.screen(cols,rows)
      screen = display.terminal
      const serialize = display.serialize
      const env = launch.env
      const utf8 = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
      const pty = this.driver.spawn(launch.command, launch.args, { name: 'xterm-256color', cols, rows, cwd: scope.cwd,
        env: { ...env, LANG: env.LANG || utf8, LC_CTYPE: /utf-?8/i.test(env.LANG ?? '') ? (env.LANG ?? utf8) : utf8,
          ...(env.LC_ALL && !/utf-?8/i.test(env.LC_ALL) ? { LC_ALL: utf8 } : {}), LESSCHARSET: 'utf-8',
          SHELL: shell, TERM: 'xterm-256color',
          ZDOTDIR:scratch, ENV:join(scratch,'.shrc'), BASH_SILENCE_DEPRECATION_WARNING:'1', HISTFILE: '/dev/null' } })
      const s: Session = { id: randomUUID(), scope, author, agentKey, label, request, number: Math.max(0, ...sessions.map(s => s.number)) + 1,
        pty, screen, serialize, scratch, shell: basename(shell), tail: '', cursor: 0, pending: 0, ready: false, startupInput: '', released: false, writes: new Set(), waiters: new Set() }
      this.sessions.set(s.id, s)
      if (author === 'user' || !this.selected.has(scope.taskId ?? scope.conversation)) this.selected.set(scope.taskId ?? scope.conversation, s.id)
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
  select(scope: TerminalScope, id: string) { this.selected.set(scope.taskId ?? scope.conversation, this.get(scope, id).id) }
  resize(scope: TerminalScope, id: string, cols: number, rows: number) {
    const s = this.get(scope, id)
    if (s.ended !== undefined || s.screen.cols === cols && s.screen.rows === rows) return
    s.pty.resize(cols, rows)
    this.driver.resized?.(s.scope,s.pty)
    s.screen.resize(cols, rows)
  }
  write(scope: TerminalScope, id: string, data: string, request: string) {
    const s = this.get(scope, id)
    if (s.writes.has(request)) return
    if (s.ended !== undefined) throw this.driver.error('terminal_exited', 'This shell has exited.')
    if (s.ready) s.pty.write(data)
    else {
      if (s.startupInput.length + data.length > 65536) throw this.driver.error('terminal_starting', 'Wait for the shell prompt before pasting more input.', 429)
      s.startupInput += data
    }
    s.writes.add(request)
    if (s.writes.size > 512) s.writes.delete(s.writes.values().next().value!)
  }
  private async waitForChange(s: Session, after: number | undefined, signal: AbortSignal, timeout: number) {
    if (after === s.cursor && (s.ended === undefined || s.pending) && !signal.aborted) {
      if (s.waiters.size >= 12) throw this.driver.error('terminal_connections', 'Too many viewers for this terminal.', 429)
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); s.waiters.delete(wake); signal.removeEventListener('abort', wake); resolve() }
        const timer = setTimeout(wake, timeout)
        s.waiters.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
    signal.throwIfAborted()
    if (s.released || !equalScope(s.scope, this.current(s.scope))) throw this.driver.error('terminal_missing', 'Terminal is no longer available in this conversation.', 404)
  }
  async output(scope: TerminalScope, id: string, after: number | undefined, signal: AbortSignal) {
    const s = this.get(scope, id)
    await this.waitForChange(s, after, signal, 12000)
    const reset = after === undefined || after < s.cursor - s.tail.length || after > s.cursor
    return { reset, data: reset ? s.serialize() : s.tail.slice(after - (s.cursor - s.tail.length)),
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
    if (s.author !== 'agent' || s.agentKey !== agentKey) throw this.driver.error('terminal_user_input', 'Read this terminal or open your own terminal for commands.', 403)
    if (input.action === 'run' && s.scope.commandMode !== scope.commandMode)
      throw this.driver.error('terminal_mode_changed', 'Open a terminal for the current request’s execution mode.', 409)
    if (input.action === 'close') this.release(s)
    else this.write(scope, s.id, input.action === 'interrupt' ? '\x03' : input.command! + '\r', operation)
    return { id: s.id, action: input.action, cursor: s.cursor }
  }
  closeSession(scope: TerminalScope, id: string) { this.release(this.get(scope, id)) }
  private release(s: Session) {
    s.released = true
    this.sessions.delete(s.id)
    if (this.selected.get(s.scope.taskId ?? s.scope.conversation) === s.id) this.selected.delete(s.scope.taskId ?? s.scope.conversation)
    this.wake(s)
    if (s.ended === undefined) this.driver.kill(s.pty)
    s.screen.dispose()
    rmSync(s.scratch, { recursive: true, force: true })
  }
  closeTask(id:string) {
    for (const session of this.sessions.values()) if (session.scope.taskId === id) this.release(session)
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
