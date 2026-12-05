import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { sandboxCommand, sandboxEnvironment, type CommandSpec } from './command-launch.js'

const execute = promisify(execFile)
const quote = (text:string) => "'"+text.replaceAll("'", "'\\''")+"'"
/** Copy the live authorized tree under the same OS read policy as a task shell. */
export async function populateProjectFork(source: Pick<CommandSpec,'cwd'|'sandboxDriver'|'codex'|'gitDirectory'|'privateState'|'privatePaths'>,
  destination:string, signal:AbortSignal) {
  signal.throwIfAborted()
  const [root, target]=await Promise.all([realpath(source.cwd),realpath(destination)])
  if(root===target || root.startsWith(target+sep) || target.startsWith(root+sep) || (await readdir(target)).length)
    throw Error('A project copy requires a separate empty destination.')
  const program=await readFile(new URL('./copy-working-tree.cjs',import.meta.url),'utf8')
  const scratch=await mkdtemp(join(tmpdir(),'roppo-project-copy-'))
  try {
    const command=[process.execPath,'-e',program,'--',destination,...(source.privatePaths??[])].map(quote).join(' ')
    const launch=sandboxCommand({...source,sandbox:'read-only',network:false,
      sandboxDriver:source.sandboxDriver==='codex'&&process.platform==='darwin'?'seatbelt':source.sandboxDriver,
      scratch,attachments:[process.execPath],command:'exec '+command,writablePaths:[destination]})
    await execute(launch.command,launch.args,{cwd:source.cwd,env:sandboxEnvironment(scratch,launch.developerBin),signal})
  } catch(error) {
    signal.throwIfAborted()
    const stderr=error && typeof error==='object' && 'stderr' in error ? String(error.stderr) : ''
    if(stderr.includes('changed during workspace preparation'))
      throw Error('The parent workspace changed while copying. Retry delegation against the current version.')
    const detail=stderr.match(/^(?:Error|fatal): (.+)$/m)?.[1]
    throw Error('Could not prepare the private workspace'+(detail?' ('+detail.slice(0,320)+')':'.'))
  } finally { await rm(scratch,{force:true,recursive:true}) }
}
