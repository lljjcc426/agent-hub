import { createHash } from 'node:crypto'
import { isAbsolute, posix, relative, sep } from 'node:path'
import type { ListInput, PagedWorkspaceDriver } from './paged-workspace.js'

const pageTimeMs = 500
const maxDirectories = 128
const maxEntries = 16_384

export function workspaceDirectory(root:string, directory:string) {
  if (isAbsolute(directory)) {
    if (!root) throw Error('Choose a directory in the assigned snapshot.')
    directory = relative(root, directory).split(sep).join('/')
    if (directory === '..' || directory.startsWith('../') || isAbsolute(directory))
      throw Error('Choose a directory inside this workspace. Omit directory to use its root.')
  }
  return directory === '.' ? '' : directory
}

export function fileMatcher(directory:string, pattern?:string, glob?:string) {
  const patternGlob = pattern && /[*?{}\[\]]/.test(pattern) ? pattern : undefined
  return (path:string, name:string) => {
    const relative = directory ? path.slice(directory.length + 1) : path
    const matches = (matcher:string) => posix.matchesGlob(matcher.includes('/') ? relative : name, matcher)
    return (!glob || matches(glob)) && (!pattern || path.includes(pattern) || !!patternGlob && matches(patternGlob))
  }
}

interface Position { after: string; matched: number; skip: number }
type Outcome = 'complete' | 'complete-match' | 'full' | 'partial'
export interface WorkspaceListPage {
  files: string[]
  truncated: boolean
  nextOffset: number | null
  nextCursor?: string
  scannedDirectories?: number
  lastDirectory?: string
  reason?: string
}

function position(input: ListInput, scope: string): Position {
  if (!input.cursor) return { after: '', matched: 0, skip: input.offset }
  try {
    const [binding,after,matched,skip] = JSON.parse(Buffer.from(input.cursor,'base64url').toString())
    if (binding===scope && typeof after==='string' && Number.isSafeInteger(matched) && matched>=0 &&
        Number.isSafeInteger(skip) && skip>=0 && (!input.offset || input.offset===matched))
      return {after,matched,skip}
  } catch { /* Report a single invalid-cursor error. */ }
  throw Error('Invalid list cursor. Keep the directory and filters, or start a new listing.')
}

// A cursor stores only a sort position. Each page reopens its ancestors through the current
// driver and its current permissions. It neither retains directory handles nor rewalks completed subtrees.
export async function listWorkspace(driver:PagedWorkspaceDriver, root:string, input:ListInput, signal?:AbortSignal):Promise<WorkspaceListPage> {
  signal?.throwIfAborted()
  const directory=workspaceDirectory(root,input.directory)
  const matches=fileMatcher(directory,input.pattern,input.glob)
  const filters = JSON.stringify([root, directory, input.pattern, input.glob, !!input.firstMatch])
  const scope = createHash('sha256').update(filters).digest('base64url').slice(0, 20)
  const start = position(input, scope)
  let { after, matched, skip } = start
  const files: string[] = []
  let visited = 0, directories = 0, lastDirectory = directory
  const deadline = performance.now() + pageTimeMs
  const timedOut = Error('List page deadline')
  const controller = new AbortController()
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(timedOut), pageTimeMs)
  const bounded = () => visited >= maxEntries || directories >= maxDirectories || performance.now() >= deadline

  async function visit(dir:string, prefix:string):Promise<Outcome> {
    stop.throwIfAborted()
    lastDirectory=dir
    let entries
    try { entries=await driver.list(root,dir) }
    catch (error) {
      stop.throwIfAborted()
      if (dir===directory) throw error
      return 'complete'
    }
    stop.throwIfAborted()
    // Reopening ancestors of the cursor must not exhaust the directory budget on deep paths.
    if (!start.after || !start.after.startsWith(prefix) || start.after===prefix) directories++
    const ordered = entries.map(entry => {
      const typePrefix = input.firstMatch ? Number(entry.directory).toString() : ''
      const key = prefix + typePrefix + entry.name + (entry.directory ? '/' : '')
      return { ...entry, key }
    }).sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    for (const {name,directory:isDir,key} of ordered) {
      const onResumePath=isDir && start.after.startsWith(key)
      if (key<=start.after && !onResumePath) continue
      stop.throwIfAborted()
      const path=dir ? dir+'/'+name : name
      if (!onResumePath) {
        if (bounded()) return 'partial'
        visited++
        after=key
      }
      if (isDir) {
        const state=await visit(path,key)
        if (state!=='complete') return state
      } else if (matches(path,name)) {
        matched++
        if (skip) { skip--; continue }
        files.push(path)
        if (input.firstMatch) return 'complete-match'
        if (files.length>=input.limit) return 'full'
      }
    }
    return 'complete'
  }
  let rejectStop!:(reason:unknown)=>void
  const interrupted=new Promise<never>((_,reject)=>{rejectStop=reject})
  const onStop=()=>rejectStop(stop.reason)
  stop.addEventListener('abort',onStop,{once:true})
  try {
    let outcome: Outcome
    try {
      outcome = await Promise.race([visit(directory, ''), interrupted])
    } catch (error) {
      signal?.throwIfAborted()
      if (error !== timedOut) throw error
      outcome = 'partial'
    }
    if (outcome === 'complete' || outcome === 'complete-match') return { files, truncated: false, nextOffset: null }
    if (input.cursor && after === start.after) {
      // A stalled mount may take longer than a page just to reopen the same directory.
      return { files, truncated: true, nextOffset: null, scannedDirectories: directories, lastDirectory,
        reason: 'The directory did not advance within the scan budget. Choose a narrower directory.' }
    }
    const nextCursor = Buffer.from(JSON.stringify([scope, after, matched, skip])).toString('base64url')
    return {
      files, truncated: outcome === 'partial', nextOffset: files.length ? matched : null, nextCursor,
      ...(outcome === 'partial' && { scannedDirectories: directories, lastDirectory }),
    }
  } finally {
    clearTimeout(timer)
    stop.removeEventListener('abort',onStop)
  }
}
