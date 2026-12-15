import { constants } from 'node:fs'
import { link, lstat, open, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createPagedWorkspace, fileDigest, pathSchema, ToolNotExecutedError } from '#roppo-harness'
import { openWorkbenchFile, withinWorkspace } from './chat-workbench-files.ts'
import { hostPrivateFiles } from './private-files.ts'

export const absoluteFilePath = z.string().max(4096).regex(/^\/[^\x00-\x1f\x7f]*$/u)
export const localFilePath = z.union([pathSchema, absoluteFilePath])

function permitted(path: string, stateDir: string, workspace?: string, privatePaths=new Set(hostPrivateFiles())) {
  if (privatePaths.has(path)) return false
  if (path !== stateDir && !withinWorkspace(stateDir, path)) return true
  return !!workspace && (path === workspace || withinWorkspace(workspace, path))
}

function unavailable() {
  return Error('Local file is unavailable to this task')
}

export async function resolveLocalPath(path: string, stateDir: string, workspace?: string) {
  const selected = absoluteFilePath.parse(path)
  const actual = await realpath(selected).catch((error:NodeJS.ErrnoException) => {
    if (error.code==='EPERM' || error.code==='EACCES') throw error
    return undefined
  })
  const state = await realpath(stateDir).catch(() => resolve(stateDir))
  if (!actual || !permitted(actual, state, workspace)) throw unavailable()
  return actual
}

export async function openLocalFile(stateDir: string, selected: string, workspace?: string) {
  const path = await resolveLocalPath(selected, stateDir, workspace)
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw unavailable()
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await handle.stat({ bigint: true })
    const verify = async () => {
      const live = await lstat(path, { bigint:true }).catch(() => undefined)
      if (await realpath(selected).catch(() => undefined) !== path || !live?.isFile() ||
          !opened.isFile() || live.dev !== opened.dev || live.ino !== opened.ino ||
          live.ctimeNs !== opened.ctimeNs || opened.dev !== stat.dev || opened.ino !== stat.ino)
        throw unavailable()
    }
    await verify()
    return { path, handle, verify, size:Number(opened.size), mode:Number(opened.mode & 0o777n), links:opened.nlink,
      device:opened.dev,inode:opened.ino }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export function localFiles(stateDir: string, workspace?: string) {
  return createPagedWorkspace({
    async open(root, path) {
      return isAbsolute(path) || root ? openLocalFile(stateDir, isAbsolute(path) ? path : join(root, path), workspace) :
        workspace ? openWorkbenchFile(workspace, path) : Promise.reject(unavailable())
    },
    async list(root, directory) {
      const path = await resolveLocalPath(join(root, directory), stateDir, workspace)
      const entries = await readdir(path, { withFileTypes:true })
      const state = await realpath(stateDir).catch(() => resolve(stateDir))
      if (await realpath(path) !== path) throw unavailable()
      const privatePaths=new Set(hostPrivateFiles())
      return entries.flatMap(entry =>
        permitted(join(path, entry.name),state,workspace,privatePaths) && (entry.isDirectory() || entry.isFile()) ?
          [{name:entry.name,directory:entry.isDirectory()}] : [])
    },
  })
}

export async function localMutationTarget(stateDir:string,path:string,exists:boolean,workspace?:string) {
  if(exists)return resolveLocalPath(path,stateDir,workspace)
  const directory = await resolveLocalPath(dirname(path),stateDir,workspace)
  const target = join(directory,basename(path))
  const state = await realpath(stateDir).catch(()=>resolve(stateDir))
  if(!permitted(target,state,workspace))throw unavailable()
  return target
}

const localChange = z.object({
  action:z.enum(['move','delete']),path:absoluteFilePath,revision:z.string().regex(/^[a-f0-9]{64}$/),
  to:absoluteFilePath.optional(),
}).strict()
const activeMutations = new Set<string>()
export async function withLocalMutation<T>(paths: string[], work: () => Promise<T>) {
  const keys = paths.map(path => path.normalize('NFC').toLowerCase())
  if (keys.some(key => activeMutations.has(key)))
    throw new ToolNotExecutedError('Another edit is in progress. Read the latest revision and retry.')
  for (const key of keys) activeMutations.add(key)
  try {
    return await work()
  } finally {
    for (const key of keys) activeMutations.delete(key)
  }
}

export function parseLocalChange(args:unknown) {
  const input=localChange.parse(args)
  if((input.action==='move')!==!!input.to || input.to===input.path)
    throw Error('Supply a different absolute destination for a move, and omit it for deletion')
  return input
}

export async function changeLocalFile(stateDir:string,change:z.infer<typeof localChange>,check:()=>void,workspace?:string) {
  const file=await openLocalFile(stateDir,change.path,workspace)
  let linked=false
  const sameFile=async(path:string)=>{
    const entry=await lstat(path,{bigint:true}).catch(()=>undefined)
    return entry?.dev===file.device && entry.ino===file.inode
  }
  try {
    if(file.path!==change.path || file.links!==1n || file.size>512*1024)throw unavailable()
    if(fileDigest(await file.handle.readFile())!==change.revision)throw Error('Revision conflict')
    if(change.to && await localMutationTarget(stateDir,change.to,false,workspace)!==change.to)throw unavailable()
    await file.verify()
    check()
    if(change.to){
      await link(file.path,change.to)
      linked=true
      if(!await sameFile(change.to)||!await sameFile(file.path))throw unavailable()
      check()
    }
    await unlink(file.path)
    linked=false
    return change.to ? {moved:change.path,path:change.to,revision:change.revision} : {deleted:change.path}
  } finally {
    try {
      if(linked && change.to && await sameFile(change.to))await unlink(change.to)
    } finally {
      await file.handle.close()
    }
  }
}

export async function saveLocalText(stateDir: string, selected: string, expected: string, content: string,
  check: () => void, workspace?: string) {
  const path = absoluteFilePath.parse(selected)
  const existing = expected === 'new' ? undefined : await openLocalFile(stateDir, path, workspace)
  const parent = existing ? dirname(existing.path) : await resolveLocalPath(dirname(path), stateDir, workspace)
  const destination = existing?.path ?? join(parent, basename(path))
  const state = await realpath(stateDir).catch(() => resolve(stateDir))
  const temporary = join(parent, '.roppo-edit-' + randomUUID())
  let created = false
  try {
    if (destination!==path || !permitted(destination,state,workspace)) throw unavailable()
    if (existing) {
      if (existing.links !== 1n || existing.size > 512 * 1024) throw Error('Local edit requires a regular, singly linked text file of at most 512 KiB')
      if (fileDigest(await existing.handle.readFile()) !== expected) throw Error('Revision conflict')
    }
    await writeFile(temporary, content, { flag:'wx', mode:existing?.mode ?? 0o600 })
    created = true
    if (existing) await existing.verify()
    if (await realpath(parent) !== parent) throw unavailable()
    check()
    if (existing) await rename(temporary, destination)
    else await link(temporary, destination)
    return { path:destination, revision:fileDigest(content) }
  } finally {
    if (created) await unlink(temporary).catch(() => {})
    await existing?.handle.close()
  }
}
