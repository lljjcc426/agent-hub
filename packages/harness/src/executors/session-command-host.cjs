// One explicitly retained local job. Only this live monitor signals its own process group.
// A later CLI uses the job's stop file, never a PID from a previous process.
const { spawn, spawnSync } = require('node:child_process')
const { openSync, closeSync, writeSync, readFileSync, writeFileSync, renameSync, existsSync, utimesSync } = require('node:fs')
const { join } = require('node:path')
const [record, output, command, ...args] = process.argv.slice(2)
const info = JSON.parse(readFileSync(record, 'utf8'))
const fd = openSync(output, 'wx', 0o600)
const windows = process.platform === 'win32'
const child = spawn(command, args, { detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] })
let bytes = 0
let stopping = false
let failed = false
let escalation
let lastHeartbeat = 0
function acknowledge(message) {
  if (process.connected) process.send(message, () => { if (process.connected) process.disconnect() })
}
function save(state, exitCode) {
  const temp = record + '.' + process.pid
  writeFileSync(temp, JSON.stringify({...info, state, exitCode}), {flag:'wx', mode:0o600})
  renameSync(temp, record)
}
child.once('spawn', () => {
  save('running', null)
  acknowledge('started')
})
function append(chunk) {
  const part = chunk.subarray(0, 1024 * 1024 - bytes)
  if (!part.length) return
  bytes += writeSync(fd, part)
}
child.stdout.on('data', append)
child.stderr.on('data', append)
child.once('error', error => { failed = true; append(Buffer.from(error.message)) })
function terminate(signal) {
  if (!child.pid) return
  if (windows) {
    spawnSync(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {stdio:'ignore'})
  } else {
    try { process.kill(-child.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}
function stop() {
  if (stopping) return
  stopping = true
  terminate('SIGTERM')
  escalation = setTimeout(() => terminate('SIGKILL'), 750)
}
function check() {
  const now = Date.now()
  if (now - lastHeartbeat >= 2000) {
    const stamp = new Date(now)
    utimesSync(record, stamp, stamp)
    lastHeartbeat = now
  }
  if (existsSync(record + '.stop')) stop()
}
const timer = setInterval(check, 250)
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
check()
// A shell may exit while a descendant still has its stdout open.
child.once('exit', () => { if (!windows) terminate('SIGKILL') })
child.once('close', code => {
  clearInterval(timer)
  clearTimeout(escalation)
  closeSync(fd)
  save(stopping ? 'cancelled' : !failed && code === 0 ? 'completed' : 'failed', code)
  if (failed) acknowledge('failed')
})
