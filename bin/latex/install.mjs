import { execFileSync } from 'node:child_process'
import { prepareBundle } from './bundle.mjs'
import { DownloadError, sha256, verifiedDownload } from './download.mjs'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executable, runtimeDirectory, version } from './runtime.mjs'

// Digests published with the upstream tectonic@0.17.0 release.
const assets = {
  'darwin-arm64': ['aarch64-apple-darwin','a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667'],
  'darwin-x64': ['x86_64-apple-darwin','7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80'],
  'linux-arm64': ['aarch64-unknown-linux-musl','b10954a95404f3ab2328d2fa59a5ebab8e657f893fab096f98be8db7c0c979b8'],
  'linux-x64': ['x86_64-unknown-linux-musl','8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7'],
  'win32-x64': ['x86_64-pc-windows-msvc','f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f'],
}

async function install([target, digest]) {
  const downloads = process.env.ROPPO_TECTONIC_CACHE || fileURLToPath(new URL('../../.local/tectonic/', import.meta.url))
  const parent = dirname(runtimeDirectory)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.install-'))
  const payload = join(stage, 'payload'), sample = join(stage, 'paper')
  try {
    mkdirSync(payload)
    mkdirSync(sample)
    const archive = join(stage, 'release')
    const asset = 'tectonic-' + version + '-' + target + (process.platform === 'win32' ? '.zip' : '.tar.gz')
    const source = process.env.ROPPO_TECTONIC_ARCHIVE
    const bytes = source ? readFileSync(source) : await verifiedDownload(
      'https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40' + version + '/' + asset,
      stage, downloads, asset, digest, 80 * 1024 * 1024)
    if (sha256(bytes) !== digest) throw Error('Tectonic archive checksum mismatch: ' + asset)
    writeFileSync(archive, bytes)
    execFileSync('tar', ['-xf', archive, '-C', payload, executable])
    const binary = join(payload, executable)
    chmodSync(binary, 0o755)
    copyFileSync(fileURLToPath(new URL('seed.tex', import.meta.url)), join(sample,'paper.tex'))
    copyFileSync(fileURLToPath(new URL('seed.bib', import.meta.url)), join(sample,'references.bib'))
    // Only trusted installation input warms this shared, read-only-at-runtime baseline.
    const options = {cwd: sample, env: {...process.env, TECTONIC_CACHE_DIR:join(payload,'cache')}, stdio:'inherit'}
    const local = await prepareBundle(stage, downloads, options.env.TECTONIC_CACHE_DIR)
    execFileSync(binary, ['--untrusted','--only-cached','--bundle',local,'paper.tex'], {...options,timeout:90_000})
    if (!existsSync(join(sample,'paper.pdf'))) throw Error('Tectonic did not generate a sample PDF')
    // Tectonic creates the format image with mode 0600. A desktop installer or
    // container build may run as a different user from the eventual compiler.
    const cache = join(payload,'cache')
    for (const item of readdirSync(cache,{recursive:true,withFileTypes:true})) {
      chmodSync(join(item.parentPath,item.name),item.isDirectory() ? 0o755 : 0o644)
    }
    chmodSync(cache,0o755)
    chmodSync(payload,0o755)
    try { renameSync(payload, runtimeDirectory) } catch (error) {
      if (!existsSync(join(runtimeDirectory,executable))) throw error
    }
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

const target = assets[process.platform + '-' + process.arch]
const optional = process.argv.includes('--optional')
if (!target) {
  console.warn('Roppo: no managed Tectonic release for ' + process.platform + '-' + process.arch)
  if (!optional) process.exitCode = 1
} else if (!existsSync(join(runtimeDirectory, executable))) {
  try { await install(target) }
  catch (error) {
    if (!(error instanceof DownloadError) || !optional) throw error
    console.warn('Roppo: ' + error.message + '\nLaTeX setup deferred. Retry with npm run setup:latex.')
  }
}
