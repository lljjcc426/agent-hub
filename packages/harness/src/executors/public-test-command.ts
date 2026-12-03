import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'

/** For trusted projects, or a host-owned executable that runs tests in an existing isolated environment. */
export async function createPublicTestCommand(workspace: string, arguments_: readonly string[], timeoutMs = 60_000) {
  if (!Array.isArray(arguments_) || !arguments_.length || arguments_.some(arg => typeof arg !== 'string' || arg.includes('\0')) || !arguments_[0]?.trim())
    throw new Error('Public test command must be a non-empty JSON array of argv strings')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error('Invalid public test timeout')
  const cwd = await realpath(workspace)
  const [command, ...args] = arguments_
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot }
  const id = createHash('sha256').update(JSON.stringify([cwd, command, args, timeoutMs, env])).digest('hex')
  return {
    id,
    async run({ signal }: ToolContext) {
      if (signal.aborted) throw new ToolNotExecutedError('Public tests cancelled before launch')
      return new Promise<{ passed: boolean; output: string; exitCode: number | null }>((resolve, reject) => {
        const grouped = process.platform !== 'win32'
        const child = spawn(command!, args, { cwd, env, shell: false, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] })
        // Retain the final assertion/traceback even for verbose suites.
        let tail: Buffer = Buffer.alloc(0), bytes = 0, timedOut = false
        function add(chunk: Buffer) {
          bytes += chunk.length
          tail = Buffer.concat([tail, chunk.subarray(-4500)]).subarray(-4500)
        }
        function terminate() {
          if (!child.pid) return
          try {
            if (grouped) process.kill(-child.pid, 'SIGKILL')
            else child.kill('SIGKILL')
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(error)
          }
        }
        const timer = setTimeout(() => { timedOut = true; terminate() }, timeoutMs)
        signal.addEventListener('abort', terminate, { once: true })
        child.once('spawn', () => { if (signal.aborted || timedOut) terminate() })
        child.stdout.on('data', add)
        child.stderr.on('data', add)
        child.once('error', error => {
          if (child.pid) reject(error)
          else reject(new ToolNotExecutedError('Could not start public tests: ' + error.message))
        })
        // A test launcher may exit while descendants still hold its pipes or workspace.
        if (grouped) child.once('exit', terminate)
        child.once('close', (code, term) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', terminate)
          const status = timedOut ? 'Timed out after ' + timeoutMs + ' ms' : term ? 'Signal ' + term : 'Exit ' + code
          const output = status + '\n' + (bytes > tail.length ? '[earlier output omitted]\n' : '') + tail.toString('utf8')
          resolve({ passed: !signal.aborted && !timedOut && code === 0, output, exitCode: signal.aborted || timedOut ? null : code })
        })
      })
    },
  }
}
