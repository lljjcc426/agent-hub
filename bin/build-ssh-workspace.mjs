import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { createGzip } from 'node:zlib'
import { build } from 'esbuild'

const exec = promisify(execFile)
const repo = fileURLToPath(new URL('../', import.meta.url))
const version = 'v24.23.0'
const sourceChecksums = {
  'darwin-arm64': 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
  'darwin-x64': 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
  'linux-arm64': 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
  'linux-x64': '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
}
const archiveLimit = 80 * 1024 * 1024
const { values } = parseArgs({ options: { output: { type: 'string' }, cache: { type: 'string' } } })
const output = resolve(values.output ?? join(repo, 'dist/ssh-workspace'))
const cache = resolve(values.cache ?? join(repo, '.local/ssh-node-cache'))

async function sha256(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

async function nodeArchive(platform, stage) {
  const basename = 'node-' + version + '-' + platform
  const name = basename + '.tar.gz'
  const path = join(cache, name)
  const expected = sourceChecksums[platform]
  if (await stat(path).catch(error => { if (error.code !== 'ENOENT') throw error })) {
    if (await sha256(path) !== expected) throw new Error('Cached Node.js archive failed SHA-256 verification: ' + name)
    return { path, basename }
  }

  const transient = join(stage, name)
  const signal = AbortSignal.timeout(180_000)
  const response = await fetch('https://nodejs.org/dist/' + version + '/' + name, { signal, redirect: 'error' })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Could not download ' + name + ' (HTTP ' + response.status + ')')
  }
  await pipeline(response.body, async function* (chunks) {
    let size = 0
    for await (const chunk of chunks) {
      size += chunk.length
      if (size > archiveLimit) throw new Error('Node.js archive exceeds the size limit')
      yield chunk
    }
  }, createWriteStream(transient, { mode: 0o600 }), { signal })
  if (await sha256(transient) !== expected) throw new Error('Node.js archive failed SHA-256 verification: ' + name)
  // Copy on the cache filesystem before publishing so custom cache and output paths can be on separate volumes.
  const cacheStage = await mkdtemp(join(cache, '.download-'))
  try {
    const verified = join(cacheStage, name)
    await copyFile(transient, verified)
    await rename(verified, path)
  } finally {
    await rm(cacheStage, { recursive: true, force: true })
  }
  return { path, basename }
}

async function dependencyLicenses(inputs) {
  const packages = new Set()
  for (const path of Object.keys(inputs)) {
    const packagePaths = path.matchAll(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/g)
    const last = [...packagePaths].at(-1)
    if (last) packages.add(resolve(repo, path.slice(0, last.index + last[0].length)))
  }
  const licenses = []
  for (const path of [...packages].sort()) {
    const { name, version, license } = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))
    const files = (await readdir(path)).filter(file => /^(licen[cs]e|copying|notice)([.-]|$)/i.test(file)).sort()
    licenses.push([name + '@' + version + ' (' + license + ')', ...await Promise.all(
      files.map(file => readFile(join(path, file), 'utf8')),
    )].join('\n\n'))
  }
  return licenses.join('\n\n' + '-'.repeat(72) + '\n\n')
}

await mkdir(output, { recursive: true })
await mkdir(cache, { recursive: true, mode: 0o700 })
const stage = await mkdtemp(join(output, '.build-'))
try {
  const workspace = join(stage, 'workspace.mjs')
  const bundled = await build({
    absWorkingDir: repo,
    entryPoints: ['packages/harness/src/remote/workspace-bin.ts'],
    outfile: workspace,
    bundle: true,
    minify: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    metafile: true,
  })
  const imports = Object.values(bundled.metafile.outputs).flatMap(file => file.imports)
  if (imports.some(item => item.external && (!item.path.startsWith('node:') || item.path === 'node:sqlite')))
    throw new Error('SSH workspace executable must be independent of local Harness services and npm modules')
  const { stdout: protocol } = await exec(process.execPath, [workspace, '--protocol'], { timeout: 10_000 })
  const notices = await dependencyLicenses(bundled.metafile.inputs)
  const manifest = { format: 1, protocol: protocol.trim(), node: version, archives: {} }
  const env = { ...process.env, COPYFILE_DISABLE: '1' }
  const tarOptions = { env, timeout: 180_000 }
  const sources = await Promise.allSettled(Object.keys(sourceChecksums).map(
    async platform => [platform, await nodeArchive(platform, stage)],
  ))
  for (const result of sources) if (result.status === 'rejected') throw result.reason
  for (const { value: [platform, source] } of sources) {
    const payload = join(stage, platform)
    await mkdir(payload, { mode: 0o700 })
    await exec('tar', ['-xzf', source.path, '-C', payload, source.basename + '/bin/node', source.basename + '/LICENSE'], tarOptions)
    await rename(join(payload, source.basename, 'bin/node'), join(payload, 'node'))
    await rename(join(payload, source.basename, 'LICENSE'), join(payload, 'NODE-LICENSE'))
    await chmod(join(payload, 'node'), 0o755)
    await copyFile(workspace, join(payload, 'workspace.mjs'))
    await copyFile(join(repo, 'packages/harness/LICENSE'), join(payload, 'LICENSE'))
    await copyFile(join(repo, 'packages/harness/NOTICE'), join(payload, 'NOTICE'))
    await writeFile(join(payload, 'THIRD-PARTY-LICENSES.txt'), notices)
    const files = ['node', 'workspace.mjs', 'NODE-LICENSE', 'LICENSE', 'NOTICE', 'THIRD-PARTY-LICENSES.txt']
    const timestamp = new Date('2000-01-01T00:00:00Z')
    await Promise.all(files.map(file => utimes(join(payload, file), timestamp, timestamp)))
    const tar = join(stage, platform + '.tar')
    const archive = join(stage, platform + '.tar.gz')
    await exec('tar', ['--format=ustar', '-cf', tar, '-C', payload, ...files], tarOptions)
    await pipeline(createReadStream(tar), createGzip(), createWriteStream(archive))
    await rm(tar)
    const { size: bytes } = await stat(archive)
    if (bytes > archiveLimit) throw new Error('SSH workspace bundle exceeds the size limit')
    const digest = await sha256(archive)
    await rename(archive, join(output, digest + '.tar.gz'))
    manifest.archives[platform] = { sha256: digest, bytes }
    await rm(payload, { recursive: true, force: true })
    console.log(platform + ': ' + bytes + ' bytes')
  }
  const manifestPath = join(stage, 'manifest.json')
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  await rename(manifestPath, join(output, 'manifest.json'))
} finally {
  await rm(stage, { recursive: true, force: true })
}
