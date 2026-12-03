// This trusted job owns the command process group. IPC closure also fires if the
// CLI is killed before it can run its normal shutdown hook.
const { spawn, spawnSync } = require('node:child_process')
const { join } = require('node:path')
const [command, ...args] = process.argv.slice(2)
let finished = false, stopping = false, timer
const child = spawn(command, args, { stdio: 'inherit', shell: false })
function stop() {
  if (stopping || finished) return
  stopping = true
  if (process.platform === 'win32') {
    if (child.pid) spawnSync(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {stdio:'ignore'})
    return
  }
  try { process.kill(-process.pid, 'SIGTERM') } catch {}
  timer = setTimeout(() => { try { process.kill(-process.pid, 'SIGKILL') } catch {} }, 400)
}
process.once('disconnect', stop)
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
child.once('error', error => { process.stderr.write(error.message + '\n') })
child.once('close', (code, signal) => {
  // The shell can exit on TERM while a descendant ignores it. Keep this group
  // alive until the escalation timer has fired even after the CLI disappears.
  if (!process.connected) stop()
  if (stopping && process.platform !== 'win32') return
  finished = true
  clearTimeout(timer)
  if (process.connected) process.disconnect()
  process.exitCode = signal ? 128 + (require('node:os').constants.signals[signal] || 1) : code ?? 1
})
if (!process.connected) stop()
