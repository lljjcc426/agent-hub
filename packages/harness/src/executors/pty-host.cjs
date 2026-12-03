// Keep the native PTY and its descriptors in the host. The payload is the caller's
// already-authorized executable and argv, including the sandbox launcher in Direct.
const pty = require('@lydell/node-pty')
const [command, ...args] = process.argv.slice(2)
const term = pty.spawn(command, args, { cwd: process.cwd(), env: process.env, cols: 100, rows: 30,
  name: 'xterm-256color' })
process.stdin.setEncoding('utf8')
process.stdin.on('data', data => term.write(data))
process.stdin.on('end', () => term.write('\x04'))
term.onData(data => {
  if (!process.stdout.write(data)) {
    term.pause()
    process.stdout.once('drain', () => term.resume())
  }
})
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  if (process.platform !== 'win32') {
    try { process.kill(-term.pid, 'SIGKILL') } catch {}
  }
  try { term.kill() } catch {}
}
process.on('SIGHUP', stop)
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
process.stdout.on('error', stop)
term.onExit(({exitCode, signal}) => {
  if (process.platform !== 'win32') {
    try { process.kill(-term.pid, 'SIGKILL') } catch {}
  }
  process.stdin.destroy()
  process.exitCode = signal ? 128 + signal : exitCode
})
