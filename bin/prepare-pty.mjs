import { accessSync, chmodSync, constants, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// node-pty 1.1 ships the macOS prebuilt launcher without its executable bit.
if (process.platform === 'darwin') {
  const root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  const helper = join(root, 'prebuilds', 'darwin-' + process.arch, 'spawn-helper')
  if (existsSync(helper)) {
    try { accessSync(helper, constants.X_OK) }
    catch { chmodSync(helper, statSync(helper).mode | 0o111) }
  }
}
