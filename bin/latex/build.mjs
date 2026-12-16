import { spawnSync } from 'node:child_process'
import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { executable, runtimeDirectory, seedCache, release } from './runtime.mjs'

// Writable caches are private to a Roppo account. Concurrent first builds publish a
// complete copy by rename. A packaged or system-wide installation can remain read-only.
function resources(accountCache, offline) {
  const cache = join(accountCache, release)
  if (existsSync(cache)) return cache
  if (offline) return seedCache
  mkdirSync(accountCache, {recursive:true, mode:0o700})
  const stage = mkdtempSync(join(accountCache, '.seed-'))
  try {
    cpSync(seedCache, stage, {recursive:true, mode:constants.COPYFILE_FICLONE})
    try { renameSync(stage, cache) } catch (error) { if (!existsSync(cache)) throw error }
  } finally { rmSync(stage, {recursive:true,force:true}) }
  return cache
}

function compile() {
  const root = realpathSync(process.cwd())
  const input = process.env.ROPPO_LATEX_INPUT
  const file = resolve(root, input)
  if (!file.startsWith(root.endsWith(sep) ? root : root + sep) || realpathSync(file) !== file ||
      !lstatSync(file).isFile() || !/\.tex$/i.test(input)) throw Error('Choose a regular .tex file inside the workspace.')
  const binary = join(runtimeDirectory, executable)
  if (!existsSync(binary)) throw Error('The Roppo Tectonic runtime is missing. Run npm run setup:latex in the Roppo installation directory on a supported host.')
  const offline = process.env.ROPPO_LATEX_OFFLINE === '1'
  const accountCache = process.env.ROPPO_LATEX_ACCOUNT_CACHE
  const cache = resources(accountCache, true)
  const dir = dirname(file), stem = basename(file).slice(0,-4)
  const output = mkdtempSync(join(dir, '.roppo-latex-'))
  try {
    const invoke = (cacheDir, cachedOnly) => spawnSync(binary, ['--untrusted','--keep-logs', ...(cachedOnly ? ['--only-cached'] : []),
      '--outdir',output,'--','./' + basename(file)], {
      cwd:dir, env:{...process.env, TECTONIC_CACHE_DIR:cacheDir}, encoding:'utf8', maxBuffer:8*1024*1024,
    })
    let run = invoke(cache, true)
    // Extend a private cache only when trusted resources are missing and the request allows networking.
    const missing = /not found|not loadable|could(?:n't| not) open|failed to open|cache miss|not cached|cannot find|NFSS|can't find the format|format[^.\n]*not (?:loadable|found|cached)/i
    if (!offline && run.status !== 0 && missing.test(run.stdout+'\n'+run.stderr)) {
      run = invoke(resources(accountCache, false), false)
    }
    if (run.error) throw run.error
    const logFile = join(output,stem+'.log')
    const log = existsSync(logFile) ? readFileSync(logFile,'utf8') : ''
    const transcript = [run.stdout,run.stderr].filter(Boolean).join('\n')
    const pdf = join(output,stem+'.pdf')
    if (run.status !== 0 || !existsSync(pdf)) {
      const logfile = stem+'.build.log'
      writeFileSync(join(output,logfile),transcript+'\n'+log)
      renameSync(join(output,logfile),join(dir,logfile))
      const errors = transcript.split(/\r?\n/).filter(line=>/\berror:|^! /.test(line)).slice(0,3).map(line=>line.slice(0,360))
      throw Error((errors.join('\n') || 'Tectonic failed') + '\nLog: ' + input.slice(0,-4)+'.build.log')
    }
    const warnings = [...new Set(log.split(/\r?\n/).filter(line=>/\bWarning:|^Missing character:/.test(line)))]
    const unresolvedReferences = /There were undefined (?:references|citations)|(?:Citation|Reference) .+ undefined/i.test(log)
    const pages = /Output written on [\s\S]*?\((\d+) pages?[,) ]/.exec(log)?.[1]
    const bytes = statSync(pdf).size
    renameSync(pdf,join(dir,stem+'.pdf'))
    console.log(JSON.stringify({path:input.slice(0,-4)+'.pdf',bytes,...(pages && {pages:Number(pages)}),
      warnings:warnings.length,...(unresolvedReferences && {unresolvedReferences:true}),...(warnings.length && {firstWarning:warnings[0].slice(0,240)})}))
  } finally { rmSync(output, {recursive:true,force:true}) }
}

try { compile() } catch (error) { console.error(error.message); process.exitCode = 1 }
