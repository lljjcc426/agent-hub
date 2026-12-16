import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { downloadNode } from '../bin/download-node.mjs'

vi.mock('node:timers/promises', () => ({setTimeout: async () => {}}))
let root, path, request
const url = 'https://nodejs.org/dist/example.tar.gz'
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'roppo-ssh-test-'))
  path = join(root, 'archive')
  request = vi.fn()
  vi.stubGlobal('fetch', request)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(root, {recursive:true,force:true})
})

it('retries connection resets and temporary server errors without following redirects', async () => {
  request.mockRejectedValueOnce(new TypeError('fetch failed', {cause:{code:'ECONNRESET'}}))
    .mockResolvedValueOnce(new Response('', {status:503}))
    .mockResolvedValueOnce(new Response('valid'))
  await downloadNode(url,path,5)
  expect(readFileSync(path,'utf8')).toBe('valid')
  expect(request).toHaveBeenCalledTimes(3)
  expect(request.mock.calls.every(([,options]) => options.redirect==='error')).toBe(true)
})

it('gives up after three attempts and fails immediately on permanent errors', async () => {
  request.mockImplementation(() => Promise.resolve(new Response('', {status:502})))
  await expect(downloadNode(url,path,5)).rejects.toThrow('502')
  expect(request).toHaveBeenCalledTimes(3)
  request.mockClear().mockResolvedValueOnce(new Response('', {status:404}))
  await expect(downloadNode(url,path,5)).rejects.toThrow('404')
  expect(request).toHaveBeenCalledTimes(1)
  request.mockClear().mockResolvedValueOnce(new Response('oversized'))
  await expect(downloadNode(url,path,5)).rejects.toThrow('size limit')
  expect(request).toHaveBeenCalledTimes(1)
})

it.skipIf(process.platform === 'win32')('uses curl only on persistent transport failures and rejects redirects', async () => {
  const {writeFileSync} = await import('node:fs')
  const shim = join(root,'curl')
  writeFileSync(shim, `#!/bin/sh
case " $* " in *" --location "*) exit 2;; esac
while test "$1" != "--output"; do shift; done
printf valid > "$2"
test "$5" = "${url}" || exit 3
printf %s "$STATUS"
`, {mode:0o755})
  vi.stubEnv('PATH',root)
  vi.stubEnv('STATUS','200')
  request.mockRejectedValue(new TypeError('fetch failed', {cause:{code:'ECONNRESET'}}))
  await downloadNode(url,path,5)
  expect(request).toHaveBeenCalledTimes(3)
  expect(readFileSync(path,'utf8')).toBe('valid')
  await expect(downloadNode(url,path,4)).rejects.toThrow('size limit')
  vi.stubEnv('STATUS','302')
  await expect(downloadNode(url,path,5)).rejects.toThrow('302')
})
