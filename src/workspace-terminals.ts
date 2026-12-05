import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { TerminalSessions, type TerminalProcess, type TerminalScope } from '#roppo-harness'
import type { Config } from './config.ts'
import { ChatError } from './chat-errors.ts'
import { hostPrivateFiles } from './private-files.ts'
import { hostShellCommand, sandboxCommand, sandboxEnvironment } from '#roppo-harness'
import { linkedGitDirectory } from './work.ts'
export type { TerminalScope } from '#roppo-harness'
function endShell(pty: TerminalProcess) {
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

export class WorkspaceTerminals extends TerminalSessions {
  get sandboxedEnabled() { return this.enabled && this.config.work.sandboxDriver!=='disabled' }
  constructor(private config: Config, current:(scope:TerminalScope)=>TerminalScope, enabled:boolean) {
    const require = createRequire(import.meta.url)
    super({
      screen(cols,rows) {
        const {Terminal} = require('@xterm/headless') as typeof import('@xterm/headless')
        const {SerializeAddon} = require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize')
        const terminal = new Terminal({cols,rows,scrollback:600,allowProposedApi:true,logLevel:'off'})
        const addon = new SerializeAddon()
        terminal.loadAddon(addon)
        return {terminal,serialize:()=>addon.serialize({scrollback:300})}
      },
      spawn(command,args,options) {
        return (require('node-pty') as typeof import('node-pty')).spawn(command,args,options)
      },
      available:scope=>scope.localCommands ?? config.work.sandboxDriver!=='disabled',
      network:()=>config.work.network, kill:endShell,
      error:(code,message,status)=>new ChatError(code,message,status),
      launch(scope,scratch,network,shell,isZsh,isBash) {
        const command = 'exec ' + shell + (isZsh ? ' -d' : isBash ? ' --noprofile --rcfile "$HOME/.bashrc"' : '') + ' -i'
        if (scope.localCommands !== undefined && (!scope.localCommands || !network || !config.work.network))
          throw new ChatError('terminal_unavailable', 'Host terminals require a writable, network-enabled workspace.',403)
        const launch = scope.localCommands ? hostShellCommand(command) : sandboxCommand({
          sandboxDriver: config.work.sandboxDriver === 'codex' && process.platform === 'darwin' ? 'seatbelt' : config.work.sandboxDriver,
          codex:config.codex,cwd:scope.cwd,scratch,sandbox:scope.sandbox,network,interactive:true,
          privateState:config.stateDir,privatePaths:hostPrivateFiles(),gitDirectory:linkedGitDirectory(scope.cwd),command })
        return {...launch, env:sandboxEnvironment(scratch, launch.developerBin, network)}
      }
    }, current, enabled)
  }
}
