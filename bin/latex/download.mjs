import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const sha256 = data => createHash('sha256').update(data).digest('hex')
export class DownloadError extends Error {}

// Only completed, verified files persist across interrupted installs. Never
// execute or extract directly from a user-supplied download cache.
export function cached(path, digest) {
  try {
    const data = readFileSync(path)
    if (sha256(data) === digest) return data
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export function publish(path, data) {
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, data, {flag:'wx'})
    renameSync(tmp, path)
  } finally { rmSync(tmp, {force:true}) }
}

export async function download(url, stage, {range, limit, serial = false}) {
  const tmp = join(stage, randomUUID())
  try {
    await exec('curl', ['-q', '--fail', '--location', '--silent', '--show-error',
      '--proto', '=https', '--connect-timeout', '10', '--max-time', '90',
      '--retry', '3', ...(serial ? ['--http1.1'] : []), '--retry-max-time', '90', '--retry-all-errors',
      '--max-filesize', String(limit), ...(range ? ['--range', range] : []), '--output', tmp, url],
      {timeout: 120_000})
    return readFileSync(tmp)
  } catch (error) {
    // A broken local toolchain, write failure or oversized response must not
    // silently turn into an optional network failure.
    if (!error.killed && ![5,6,7,16,18,22,28,35,52,55,56,60,92].includes(error.code)) throw error
    throw new DownloadError('Could not download ' + url + ' (' + (error.stderr?.trim().split('\n').at(-1) || 'timeout') + ')')
  } finally { rmSync(tmp, {force:true}) }
}

export async function verifiedDownload(url, stage, cache, name, digest, limit) {
  const path = join(cache, name)
  const hit = cached(path, digest)
  if (hit) return hit
  const data = await download(url, stage, {limit})
  if (sha256(data) !== digest) throw Error('Tectonic checksum mismatch: ' + name)
  mkdirSync(cache, {recursive:true})
  publish(path, data)
  return data
}
