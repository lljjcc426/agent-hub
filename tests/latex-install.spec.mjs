import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { fetchRanges, planRanges } from '../bin/latex/bundle.mjs'
import { cached, DownloadError, publish, sha256 } from '../bin/latex/download.mjs'

const roots = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'roppo-latex-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive:true, force:true})
})

const index = 'a.tex 512 3\nb.tex 1024 3\nc.tex 900000 3'
const manifest = ['a','b','c'].map(s => sha256(s.repeat(3)) + '  ' + s + '.tex').join('\n')

it('coalesces nearby files and retries only the missing or damaged files', async () => {
  const root = fixture()
  const plan = () => planRanges(index, manifest, (name, digest) => cached(join(root, name), digest))
  const ranges = plan()
  expect(ranges.map(r => [r.start,r.end])).toEqual([[512,1027],[900000,900003]])
  const save = (name, bytes) => publish(join(root,name), bytes)
  await expect(fetchRanges(ranges, async range => {
    if (range.start === 900000) throw Error('interrupted')
    await new Promise(resolve => setTimeout(resolve, 5))
    return Buffer.from('aaa' + ' '.repeat(509) + 'bbb')
  }, save)).rejects.toThrow('interrupted')
  expect(plan().map(r => r.start)).toEqual([900000])
  writeFileSync(join(root,'a.tex'), 'bad')
  expect(plan().map(r => r.start)).toEqual([512,900000])
  await fetchRanges(plan(), async range => Buffer.from(range.start === 512 ? 'aaa' : 'ccc'), save)
  expect(plan()).toEqual([])
})

it('rejects invalid manifests, missing entries and unverified response bytes', async () => {
  expect(() => planRanges(index, manifest.replace('a.tex','../a.tex'), () => false)).toThrow('manifest')
  expect(() => planRanges('', manifest, () => false)).toThrow('Missing')
  const ranges = planRanges(index, manifest, name => name !== 'c.tex')
  const saved = []
  for (const bytes of ['cc','bad']) {
    await expect(fetchRanges(ranges, async () => Buffer.from(bytes), name => saved.push(name)))
      .rejects.toThrow(bytes.length === 3 ? /checksum/ : /length/)
  }
  expect(saved).toEqual([])
})

it.skipIf(!['darwin','linux'].includes(process.platform) || !['x64','arm64'].includes(process.arch))(
  'defers only download errors during postinstall and keeps strict setup and integrity failures fatal', () => {
    const root = fixture()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    cpSync('bin/latex', join(bin,'latex'), {recursive:true})
    writeFileSync(join(bin,'curl'), '#!/bin/sh\nexit 35\n', {mode:0o755})
    const env = {...process.env, PATH:bin, ROPPO_TECTONIC_CACHE:join(root,'downloads'), ROPPO_TECTONIC_ARCHIVE:''}
    const run = (...args) => spawnSync(process.execPath, ['bin/latex/install.mjs',...args], {cwd:root,env,encoding:'utf8'})
    const optional = run('--optional')
    expect(optional.status).toBe(0)
    expect(optional.stderr).toContain('npm run setup:latex')
    expect(run().status).not.toBe(0)
    env.ROPPO_TECTONIC_ARCHIVE = join(root,'bad.tar.gz')
    writeFileSync(env.ROPPO_TECTONIC_ARCHIVE,'invalid')
    const corrupted = run('--optional')
    expect(corrupted.status).not.toBe(0)
    expect(corrupted.stderr).toContain('checksum mismatch')
    expect(readdirSync(join(root,'dist','tectonic'))).toEqual([])
    expect(existsSync(join(root,'downloads'))).toBe(false)
  })

it('retries only unfinished ranges with a single worker after a transport failure', async () => {
  const calls = []
  const ranges = planRanges(index, manifest, name => name === 'b.tex')
  const saved = []
  await fetchRanges(ranges, async (range, serial) => {
    calls.push([range.start,serial])
    if (range.start === 900000 && !serial) throw new DownloadError('reset')
    return Buffer.from(range.start === 512 ? 'aaa' : 'ccc')
  }, name => saved.push(name))
  expect(calls).toEqual([[512,false],[900000,false],[900000,true]])
  expect(saved).toEqual(['a.tex','c.tex'])
  let attempts = 0
  await expect(fetchRanges(ranges.slice(0,1), async () => {
    attempts++
    throw new DownloadError('unavailable')
  }, () => {})).rejects.toThrow('unavailable')
  expect(attempts).toBe(2)
})

it('keeps integrity failures fatal when another worker loses its connection', async () => {
  const ranges = planRanges(index, manifest, name => name === 'b.tex')
  await expect(fetchRanges(ranges, async range => {
    if (range.start === 512) throw new DownloadError('reset')
    return Buffer.from('bad')
  }, () => {})).rejects.toThrow('checksum')
})
