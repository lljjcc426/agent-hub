import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { rgPath } from '@vscode/ripgrep'
import type { FilesystemPathEntry, SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'

const require = createRequire(import.meta.url)
const canonical = (path: string) => existsSync(path) ? realpathSync(path) : resolve(path)
const linuxPty = '/usr/bin/script'
function literals(paths: string[]): FilesystemPathEntry[] {
  return [...new Set(paths.flatMap(path => [resolve(path),canonical(path)]))].map(path => ({path,literal:true}))
}

export function directSandboxCli() {
  return join(dirname(require.resolve('@anthropic-ai/sandbox-runtime')), 'cli.js')
}

export function directSandboxTempRoot() {
  // SRT places its Unix mux socket in TMPDIR. macOS limits socket paths to 103 bytes.
  return process.platform === 'darwin' ? '/tmp' : tmpdir()
}

export function directSandboxCommand(spec: {
  cwd: string
  command: string
  scratch: string
  privateState: string
  privatePaths?: string[]
  gitDirectory?: string
  attachments?: string[]
  interactive?: boolean
}) {
  if (lstatSync(spec.cwd).isSymbolicLink()) throw Error('Sandbox workspace root was replaced with a symbolic link')
  const settings = join(spec.scratch, 'sandbox.json')
  const privatePaths = spec.privatePaths ?? []
  const workspace = canonical(spec.cwd)
  const scratch = canonical(spec.scratch)
  const readOnly = [dirname(canonical(process.execPath)), ...(spec.attachments ?? []), ...(spec.gitDirectory ? [spec.gitDirectory] : [])]
  let command = spec.command
  if (process.platform === 'linux' && spec.interactive) {
    if (!existsSync(linuxPty)) throw Error('The sandboxed Linux terminal requires script from util-linux.')
    // Bubblewrap starts a new session. Allocate its controlling PTY inside it.
    command = "exec " + linuxPty + " -qefc '" + command.replaceAll("'", "'\\''") + "' /dev/null"
  }
  const config: SandboxRuntimeConfig = {
    network: { allowedDomains: [], deniedDomains: [] },
    filesystem: {
      denyRead: literals([homedir(),spec.privateState,...privatePaths]),
      allowRead: literals([workspace,scratch,...readOnly]),
      allowWrite: literals([workspace,scratch]),
      denyWrite: literals([...privatePaths,...(spec.attachments ?? [])]),
    },
    ripgrep: { command: rgPath },
    allowPty: spec.interactive === true,
  }
  writeFileSync(settings, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
  return { command: process.execPath, args: [directSandboxCli(),'--settings',settings,'-c',command] }
}
