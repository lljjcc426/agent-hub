import { execFileSync } from 'node:child_process'
import { constants, closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { ToolNotExecutedError } from '../contracts/errors.js'

export class SshCredentialError extends ToolNotExecutedError {
  constructor() { super('SSH password unavailable. Check the credential on the Roppo host.') }
}
export type SshPassword = (signal: AbortSignal) => Promise<Buffer>

// OpenSSH closes inherited file descriptors before running SSH_ASKPASS. A private,
// one-use FIFO keeps the secret out of files, argv, environment and remote stdin.
const helper = [
  '#!/bin/sh',
  'case "$1" in *"password:"*) ;; *) exit 1 ;; esac',
  'IFS= read -r answer < "$0.pipe" || exit 1',
  'printf "%s\\n" "$answer"',
  '',
].join('\n')

export async function prepareAskpass(read: SshPassword, signal: AbortSignal) {
  let directory: string | undefined
  let fd: number | undefined
  let password: Buffer | undefined
  const close = () => {
    password?.fill(0)
    if (fd !== undefined) closeSync(fd)
    if (directory) rmSync(directory, { recursive: true, force: true })
  }
  try {
    if (process.platform === 'win32') throw new SshCredentialError()
    signal.throwIfAborted()
    const bytes = password = await read(signal)
    signal.throwIfAborted()
    if (!bytes.length || bytes.length > 768 || bytes.includes(0) || bytes.includes(10) || bytes.includes(13)) throw new SshCredentialError()
    directory = mkdtempSync('/tmp/roppo-ssh-')
    const path = directory + '/askpass'
    const pipe = path + '.pipe'
    writeFileSync(path, helper, { mode: 0o700, flag: 'wx' })
    execFileSync('/usr/bin/mkfifo', ['-m', '600', pipe], { stdio: 'ignore', timeout: 2000 })
    fd = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    if (writeSync(fd, bytes) !== bytes.length || writeSync(fd, '\n') !== 1) throw new SshCredentialError()
    return {
      env: { SSH_ASKPASS: path, SSH_ASKPASS_REQUIRE: 'force', LC_ALL: 'C' },
      bytes, close,
    }
  } catch {
    close()
    throw new SshCredentialError()
  }
}
