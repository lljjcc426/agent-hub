import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { SettingsError } from './settings.ts'
import { stableDigest } from './sources.ts'

// This write-only input must never be merged into device metadata, receipts, or the model context.
export const deviceAuth = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('key') }),
  z.strictObject({ kind: z.literal('keychain'), password: z.string().min(1).max(768)
    .refine(value => !/[\0\r\n]/.test(value) && Buffer.byteLength(value) <= 768).optional() }),
  z.strictObject({ kind: z.literal('onepassword'), reference: z.string().max(1024)
    .regex(/^op:\/\/[^/?#\x00-\x1f\x7f]+(?:\/[^/?#\x00-\x1f\x7f]+){2,3}$/).optional() }),
])
type KeychainEntry = { kind: 'keychain'; nonce: string }
export type Credential = KeychainEntry | { kind: 'onepassword'; reference: string }
type Endpoint = { hostAlias: string; username?: string; port?: number }
export const login = ({ hostAlias, username, port }: Endpoint) => [hostAlias, username, port]
export const binding = (owner: string, id: string, target: Endpoint) => stableDigest([owner, id, ...login(target)])

const service = 'Roppo.SSH'
const security = '/usr/bin/security'
const onePassword = () => process.platform !== 'win32' &&
  ['/opt/homebrew/bin/op', '/usr/local/bin/op', '/usr/bin/op'].find(path => existsSync(path))
const keychainError = () => new SettingsError('device_keychain', 'Cannot access the local macOS Keychain.')
const opError = () => new SettingsError('device_onepassword', 'Cannot read the 1Password field.')

// Suppress raw provider diagnostics. Do not pass the host environment's tokens or a shell.
function run(file: string, args: string[], signal?: AbortSignal, input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      encoding: 'buffer', signal, timeout: 25_000, killSignal: 'SIGKILL', maxBuffer: 16_384,
      env: { HOME: process.env.HOME, USER: process.env.USER, PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin' },
    }, (error, stdout) => {
      if (error) { stdout?.fill(0); reject(new Error('Credential provider failed')); return }
      resolve(stdout)
    })
    child.stdin?.on('error', () => {}).end(input)
  })
}

export const deviceCredentials = {
  availability() {
    return { keychain: process.platform === 'darwin' && existsSync(security), onePassword: !!onePassword() }
  },
  async save(binding: string, password: string, signal?: AbortSignal): Promise<KeychainEntry> {
    if (!this.availability().keychain) throw keychainError()
    const nonce = randomUUID()
    const account = stableDigest([binding, nonce])
    const bytes = Buffer.from(password)
    try {
      // Interactive command input travels over a private stdin pipe. Only fixed tokens, a digest
      // and base64 enter this parser. Never put the password on the process command line.
      const command = 'add-generic-password -s ' + service + ' -a ' + account + ' -w ' + bytes.toString('base64') + '\n'
      const output = await run(security, ['-i'], signal, command)
      output.fill(0)
      const credential = { kind: 'keychain' as const, nonce }
      const stored = await this.read(binding, credential, signal)
      const verified = stored.equals(bytes)
      stored.fill(0)
      if (!verified) throw keychainError()
      return credential
    } catch {
      await this.remove(binding, nonce).catch(() => {})
      throw keychainError()
    } finally { bytes.fill(0) }
  },
  async remove(binding: string, nonce: string) {
    await run(security, ['delete-generic-password', '-s', service, '-a', stableDigest([binding, nonce])])
  },
  async read(binding: string, credential: Credential, signal?: AbortSignal): Promise<Buffer> {
    if (credential.kind === 'onepassword') {
      const op = onePassword()
      if (!op) throw opError()
      try { return await run(op, ['read', '--no-newline', credential.reference], signal) }
      catch { throw opError() }
    }
    try {
      const account = stableDigest([binding, credential.nonce])
      const encoded = await run(security, ['find-generic-password', '-s', service, '-a', account, '-w'], signal)
      try { return Buffer.from(encoded.toString('ascii').trim(), 'base64') }
      finally { encoded.fill(0) }
    } catch { throw keychainError() }
  },
}
