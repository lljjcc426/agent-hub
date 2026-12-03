import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Writable } from 'node:stream'

export type InputMode = 'pipe' | 'terminal'
export function hasSystemTerminal() {
  try { return typeof createRequire(import.meta.url)('@lydell/node-pty').spawn === 'function' } catch { return false }
}

/** Allocate a controlling tty around the exact launch supplied by the caller (including its sandbox). */
export function terminalCommand(command: string, args: string[], mode?: InputMode) {
  if (mode !== 'terminal') return { command, args }
  if (!hasSystemTerminal()) throw Error('terminal_unavailable: Use inputMode=pipe on this host.')
  return { command: process.execPath, args: [fileURLToPath(new URL('./pty-host.cjs', import.meta.url)), command, ...args] }
}

export async function writeCommandInput(stream: Writable | null, mode: InputMode | undefined, text: string, eof: boolean) {
  if (!mode || !stream?.writable || stream.writableEnded) throw Error('stdin_closed: Start the job with inputMode.')
  await new Promise<void>((resolve, reject) => {
    const done = (e?: Error | null) => e ? reject(e) : resolve()
    if (eof && mode === 'pipe') stream.end(text, done)
    else stream.write(text + (eof ? '\x04' : ''), done)
  })
}
