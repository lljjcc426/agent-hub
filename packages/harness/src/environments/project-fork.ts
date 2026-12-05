import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { sandboxEnvironment } from './command-launch.js'

const execute = promisify(execFile)
/** Copy the authorized workspace with the product-owned, fixed snapshot program. */
export async function populateProjectFork(source: {cwd:string;privatePaths?:string[]},
  destination:string, signal:AbortSignal, runtimeInput=false) {
  signal.throwIfAborted()
  const [root, target]=await Promise.all([realpath(source.cwd),realpath(destination)])
  const privatePaths=(source.privatePaths??[]).filter(path=>path===root || path.startsWith(root+sep))
  const targetIsExcluded=privatePaths.some(path=>path!==root && target.startsWith(path+sep))
  if(root===target || privatePaths.includes(root) || root.startsWith(target+sep) ||
    (target.startsWith(root+sep) && !targetIsExcluded) || (await readdir(target)).length)
    throw Error('A project copy requires a separate empty destination.')
  const program=await readFile(new URL('./copy-working-tree.cjs',import.meta.url),'utf8')
  const scratch=await mkdtemp(join(tmpdir(),'roppo-project-copy-'))
  try {
    await execute(process.execPath,['-e',program,'--',target,...privatePaths],
      {cwd:root,env:{...sandboxEnvironment(scratch),...(runtimeInput && {ROPPO_FILES_ONLY:'1',ROPPO_RUNTIME_INPUT:'1'})},signal})
  } catch(error) {
    signal.throwIfAborted()
    const stderr=error && typeof error==='object' && 'stderr' in error ? String(error.stderr) : ''
    if(stderr.includes('changed during workspace preparation'))
      throw Error('The parent workspace changed while copying. Retry delegation against the current version.')
    const detail=stderr.match(/^(?:Error|fatal): (.+)$/m)?.[1]
    throw Error('Could not prepare the private workspace'+(detail?' ('+detail.slice(0,320)+')':'.'))
  } finally { await rm(scratch,{force:true,recursive:true}) }
}
