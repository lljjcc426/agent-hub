import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { validRetainedPath, type SnapshotFile } from './workspace-contract.js'

export const shellInput = z.object({
  command:z.string().trim().min(1).max(24000), network:z.boolean().default(false),
  inputMode:z.enum(['pipe','terminal']).optional(), background:z.boolean().optional()
    .describe('Return a job ID and allow this command to continue after this reply.'),
  yieldMs:z.number().int().min(0).max(120000).default(5000),
  outputMode:z.enum(['summary','full']).optional()
}).strict()

/** Prepare authority facts and schedule exactly one start via the host approval/receipt journal. */
export function executeWorkspaceShell<T>(args:unknown, scope:{cwd:string; network:boolean; background:boolean},
  dispatch:(action:Omit<z.infer<typeof shellInput>,'outputMode'>,facts:Record<string,string>,mode?:'summary'|'full')=>Promise<T>) {
  const {outputMode,...action}=shellInput.parse(args)
  if (action.network && !scope.network) throw Error('Network access is disabled on this host or task')
  if (action.background && !scope.background) throw Error('A delegated command must finish within its task')
  return dispatch(action,{command:action.command,cwd:scope.cwd,...(action.network && {access:'network'}),
    ...(action.background && {background:'conversation'})},outputMode)
}

/** A private mount for an isolated read-only process. Never point a delegated shell at its parent's workspace. */
export function createCommandSnapshot(parent:string, files:readonly SnapshotFile[]) {
  mkdirSync(parent,{recursive:true,mode:0o700})
  const cwd=mkdtempSync(join(parent,'mount-'))
  const granted=new Set(files.map(file=>file.path))
  const close=()=>rmSync(cwd,{recursive:true,force:true})
  function update(file:SnapshotFile) {
    if (!granted.has(file.path) || !validRetainedPath(file.path)) throw Error('Path outside command snapshot')
    const path=join(cwd,file.path)
    if(file.revision==='new') { rmSync(path,{force:true}); return }
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const tmp=join(dirname(path),'.snapshot-'+randomUUID())
    writeFileSync(tmp,file.text,{mode:0o600,flag:'wx'})
    renameSync(tmp,path)
  }
  try { for(const file of files) update(file) }
  catch(error) { close(); throw error }
  return {cwd,update,close}
}
