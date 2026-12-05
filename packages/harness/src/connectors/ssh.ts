import { spawn } from 'node:child_process'
import { isAbsolute, win32 } from 'node:path'
import { z } from 'zod'
import { ToolArgumentError, ToolNotExecutedError, ToolOutcomeUnknownError } from '../contracts/errors.js'
import type { JsonObject } from '../contracts/index.js'
import type { ConnectorConnection } from './manager.js'

export const sshTargetAddress = z.strictObject({
  hostAlias: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/),
  directory: z.string().max(1024).regex(/^\/[^\0\r\n]*$/),
  configFile: z.string().max(2048).regex(/^[^\0\r\n]+$/).refine(isAbsolute, 'Use an absolute path to the OpenSSH config').optional(),
})

type SshConnectionOptions = z.infer<typeof sshTargetAddress> & {
  id: string
  principal: string
  revision: string
  isCurrent(): boolean
}

const checkInput = z.strictObject({})
const execInput = z.strictObject({
  command: z.string().min(1).max(12_000).describe('A POSIX shell command to run on the selected SSH host.'),
  timeoutMs: z.number().int().min(1_000).max(120_000).optional().describe('Local deadline. Defaults to 60 seconds.'),
  outputMode: z.enum(['summary', 'full']).optional().describe('Return short output tails by default. Use full for longer tails.'),
})

const summaryBytes = 1024
const fullBytes = 8 * 1024
export const quoteSshArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

export function sshLaunch(address: Pick<SshConnectionOptions, 'hostAlias' | 'configFile'>, remote: string) {
  const { hostAlias, configFile } = sshTargetAddress.omit({ directory: true }).parse(address)
  const windows = process.platform === 'win32'
  const command = windows ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh'
  const args = [
    ...(configFile ? ['-F', configFile] : []), '-T', '-e', 'none',
    '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oUpdateHostKeys=no',
    '-oClearAllForwardings=yes', '-oForwardAgent=no', '-oForwardX11=no',
    '-oPermitLocalCommand=no', '-oRemoteCommand=none', '-oControlPath=none',
    '-oConnectTimeout=10', '-oServerAliveInterval=5', '-oServerAliveCountMax=2',
    '--', hostAlias, remote,
  ]
  return { command, args }
}

function captureOutput(limit: number) {
  let size = 0
  let tail = Buffer.alloc(0)
  return {
    append(chunk: Buffer) {
      size += chunk.length
      tail = Buffer.concat([tail, chunk.subarray(-limit)]).subarray(-limit)
    },
    get text() { return tail.toString('utf8') },
    get truncated() { return size > tail.length },
  }
}

function runSsh(options: SshConnectionOptions, command: string, timeoutMs: number, outputBytes: number, signal: AbortSignal) {
  if (signal.aborted || !options.isCurrent()) throw new ToolNotExecutedError('SSH access ended before launch')
  const windows = process.platform === 'win32'
  const remote = `cd ${quoteSshArgument(options.directory)} && exec /bin/sh -c ${quoteSshArgument(command)}`
  const launch = sshLaunch({ hostAlias: options.hostAlias, configFile: options.configFile }, remote)
  return new Promise<{ exitCode: number; stdout: string; stderr: string; stdoutTruncated: boolean; stderrTruncated: boolean }>((resolve, reject) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    const child = spawn(launch.command, launch.args, {
      detached: !windows,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
        LANG: process.env.LANG,
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
      },
    })
    const stdout = captureOutput(outputBytes)
    const stderr = captureOutput(outputBytes)
    const terminate = () => {
      if (!child.pid) return
      try {
        if (windows) child.kill('SIGKILL')
        else process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(new ToolOutcomeUnknownError())
      }
    }

    deadline.addEventListener('abort', terminate, { once: true })
    child.once('spawn', () => { if (deadline.aborted) terminate() })
    child.stdout.on('data', stdout.append)
    child.stderr.on('data', stderr.append)
    child.once('error', () => {
      deadline.removeEventListener('abort', terminate)
      reject(child.pid ? new ToolOutcomeUnknownError() : new ToolNotExecutedError('Cannot start the system OpenSSH client'))
    })
    child.once('close', (exitCode) => {
      deadline.removeEventListener('abort', terminate)
      if (deadline.aborted || exitCode === null || !options.isCurrent()) {
        reject(new ToolOutcomeUnknownError())
        return
      }
      resolve({ exitCode, stdout: stdout.text, stderr: stderr.text, stdoutTruncated: stdout.truncated, stderrTruncated: stderr.truncated })
    })
  })
}

/** Bind the system OpenSSH client to a target supplied by the host. */
export function createSshConnection(options: SshConnectionOptions): ConnectorConnection {
  const { id, principal, revision, isCurrent, ...address } = options
  const target = { id, principal, revision, isCurrent, ...sshTargetAddress.parse(address) }
  const identity = { host: target.hostAlias, directory: target.directory }
  return {
    id: target.id,
    principal: target.principal,
    revision: target.revision,
    isCurrent: target.isCurrent,
    shareReads: true,
    tools: [
      {
        name: 'ssh_check',
        description: 'Check SSH access and the configured remote directory without modifying the host.',
        effect: 'read',
        inputSchema: z.toJSONSchema(checkInput, { target: 'draft-7' }) as JsonObject,
        async execute(_args, { signal }) {
          const result = await runSsh(target, 'pwd', 20_000, summaryBytes, signal)
          return { ...identity, ...result, ready: result.exitCode === 0 }
        },
      },
      {
        name: 'ssh_exec',
        description: 'Run a command in the configured remote directory. Use one command for related steps. A disconnect may leave the remote result unknown.',
        effect: 'write',
        inputSchema: z.toJSONSchema(execInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args, { signal }) {
          const parsed = execInput.safeParse(args)
          if (!parsed.success || !parsed.data.command.trim() || parsed.data.command.includes('\0')) {
            throw new ToolArgumentError('Supply a non-empty SSH command without NUL characters')
          }
          const { command, timeoutMs, outputMode } = parsed.data
          const result = await runSsh(target, command, timeoutMs ?? 60_000, outputMode === 'full' ? fullBytes : summaryBytes, signal)
          if (result.exitCode === 255) throw new ToolOutcomeUnknownError()
          return { ...identity, ...result }
        },
      },
    ],
  }
}
