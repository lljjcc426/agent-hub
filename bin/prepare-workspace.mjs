import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The workspace uses its own pinned React and Vite versions. Reuse the
// installation for local starts and offline releases when the lock matches.
const cwd = new URL('../web/workspace-ui/', import.meta.url)
const read = path => JSON.parse(readFileSync(new URL(path, cwd), 'utf8')).packages
const required = read('package-lock.json')
let installed
try { installed = read('node_modules/.package-lock.json') }
catch (error) { if (error.code !== 'ENOENT') throw error }
if (!installed || Object.entries(required).some(([name, pkg]) =>
  name && (!pkg.optional || installed[name]) && installed[name]?.integrity !== pkg.integrity)) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'],
    { cwd: fileURLToPath(cwd), stdio: 'inherit' })
}
