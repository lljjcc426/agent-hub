import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'roppo-harness-install-'))
try {
  const packed = execFileSync('npm', ['pack', '--json', '--silent', '--pack-destination', dir],
    { cwd: root, encoding: 'utf8' })
  // npm prints lifecycle output before JSON on some versions.
  const filename = packed.match(/"filename"\s*:\s*"([^"]+\.tgz)"/)?.[1]
  assert.ok(filename, 'npm pack must return a tarball')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  execFileSync('npm', ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', join(dir, filename)],
    { cwd: dir, stdio: 'inherit' })
  const bin = join(dir, 'node_modules/.bin/roppo-harness')
  assert.match(execFileSync(bin, ['--help'], { encoding: 'utf8' }), /roppo-harness run/)
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "import {ConnectorManager} from '@roppo/harness/connectors'; import { runHarness, connectMcpTools, SqliteRunStore } from '@roppo/harness'; new ConnectorManager(); new SqliteRunStore(':memory:').close(); if (!runHarness || !connectMcpTools) process.exit(1)"],
    { cwd: dir, stdio: 'inherit' })
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "import {createNativeExecutor, createExternalExecutorTool} from '@roppo/harness/native'; if (!createNativeExecutor || !createExternalExecutorTool) process.exit(1)"],
    { cwd: dir, stdio: 'inherit' })
  execFileSync(process.execPath, ['--test', join(root, 'test/cli.test.mjs')],
    { cwd: dir, stdio: 'inherit', env: { ...process.env, HARNESS_TEST_BIN: bin } })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
