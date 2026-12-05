import type { SnapshotFile } from './workspace-contract.js'
import { createHash } from 'node:crypto'
import { isAbsolute, posix, relative, sep } from 'node:path'
import { linePage, searchText } from './paged-text.js'
import { searchMatcher } from './text-location.js'

export interface ListInput { directory:string; pattern?:string; glob?:string; offset:number; limit:number }
export interface SearchInput extends Omit<ListInput,'limit'> { path?:string; paths?:string[]; limit?:number; query:string; regex?:boolean; contextLines?:number; lineOffset:number }
interface OpenFile {
  size:number
  snapshotRevision?: string
  handle:{ read(buffer:Buffer, offset:number, length:number, position:number):Promise<{bytesRead:number}>; close():Promise<void> }
  verify():Promise<void>
}
export interface PagedWorkspaceDriver {
  list(root:string, directory:string):Promise<{name:string; directory:boolean}[]>
  open(root:string, path:string):Promise<OpenFile>
}
const editableBytes = 512 * 1024
export const fileDigest = (value:Buffer|string) => createHash('sha256').update(value).digest('hex')

async function readBytes(file: OpenFile, start: number, length: number) {
  const bytes = Buffer.alloc(length)
  let offset = 0
  while (offset < bytes.length) {
    const part = await file.handle.read(bytes, offset, bytes.length - offset, start + offset)
    if (!part.bytesRead) throw Error('File changed during the read')
    offset += part.bytesRead
  }
  return bytes
}
export interface ReadInput { path:string; offset:number; limit:number; revision?:string; startLine?:number; lineCount?:number }
async function* decodeFile(file: OpenFile, signal?: AbortSignal) {
  const buffer = Buffer.allocUnsafe(64 * 1024)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  for (let offset = 0; offset < file.size; ) {
    signal?.throwIfAborted()
    const { bytesRead } = await file.handle.read(
      buffer,
      0,
      Math.min(buffer.length, file.size - offset),
      offset
    )
    if (!bytesRead) throw Error('File changed during the read')
    const bytes = buffer.subarray(0, bytesRead)
    if (bytes.includes(0)) throw Error('Binary file; choose a text file')
    yield decoder.decode(bytes, { stream: true })
    offset += bytesRead
  }
  yield decoder.decode()
}

function byLine(input: ReadInput) {
  const use = input.startLine !== undefined || input.lineCount !== undefined
  if (use && input.offset) throw Error('Use a line number or byte offset, not both')
  return use
}
function bytePage(bytes: Buffer, input: ReadInput, size: number) {
  const end = input.offset + bytes.length
  if (bytes.includes(0)) throw Error('Binary file; use a file delivery or an appropriate reader')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
    stream: end < size
  })
  const next = input.offset + Buffer.byteLength(text)
  return { text, nextOffset: next < size ? next : null }
}
export async function readSnapshot(file: { path: string; revision: string; text: string }, input: ReadInput) {
  if (input.revision && input.revision !== file.revision) throw Error('revision_conflict: Read the current version.')
  const bytes = Buffer.from(file.text)
  if (input.offset > bytes.length) throw Error('Offset is beyond the end of the file')
  const page = byLine(input)
    ? await linePage([file.text], bytes.length, input.startLine ?? 1, input.lineCount ?? 100, input.limit)
    : bytePage(bytes.subarray(input.offset, input.offset + input.limit), input, bytes.length)
  return { path: file.path, revision: file.revision, size: bytes.length, ...page }
}


export function createPagedWorkspace(driver:PagedWorkspaceDriver) {
  async function* pathsIn(
    root: string,
    directory: string,
    pattern?: string,
    glob?: string,
    signal?: AbortSignal
  ) {
    if (isAbsolute(directory)) {
      if (!root) throw Error('Choose a directory in the assigned snapshot.')
      directory = relative(root, directory).split(sep).join('/')
      if (directory === '..' || directory.startsWith('../') || isAbsolute(directory))
        throw Error('Choose a directory inside this workspace. Omit directory to use its root.')
    }
    if (directory === '.') directory = ''
    const patternGlob = pattern && /[*?{}\[\]]/.test(pattern) ? pattern : undefined
    async function* visit(dir: string): AsyncGenerator<string> {
      signal?.throwIfAborted()
      let entries
      try {
        entries = await driver.list(root, dir)
      } catch (error) {
        if (dir === directory) throw error
        return
      }
      const names = entries
        .map((entry) => entry.name + (entry.directory ? '/' : ''))
        .sort()
      for (const name of names) {
        signal?.throwIfAborted()
        const path = dir ? dir + '/' + name : name
        if (name.endsWith('/')) {
          yield* visit(path.slice(0, -1))
          continue
        }
        const relative = directory ? path.slice(directory.length + 1) : path
        const matches = (matcher: string) => posix.matchesGlob(matcher.includes('/') ? relative : name, matcher)
        if (glob && !matches(glob)) continue
        if (pattern && !path.includes(pattern) && !(patternGlob && matches(patternGlob))) continue
        yield path
      }
    }
    yield* visit(directory)
  }

  async function listPage(root: string, input: ListInput, signal?: AbortSignal) {
    const files: string[] = []
    let offset = 0
    for await (const path of pathsIn(root, input.directory, input.pattern, input.glob, signal)) {
      if (offset++ < input.offset) continue
      if (files.length === input.limit)
        return { files, truncated: false, nextOffset: input.offset + files.length }
      files.push(path)
    }
    return { files, truncated: false, nextOffset: null }
  }

  async function fileBytes(root: string, path: string, max: number) {
    const file = await driver.open(root, path)
    try {
      if (file.size > max) throw Error('File exceeds the size limit for this operation')
      const bytes = await readBytes(file, 0, file.size)
      await file.verify()
      return bytes
    } finally {
      await file.handle.close()
    }
  }
  async function sourceText(root: string, path: string) {
    const bytes = await fileBytes(root, path, editableBytes)
    if (bytes.includes(0)) throw Error('Binary file; choose a text file')
    return {
      path,
      revision: fileDigest(bytes),
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    }
  }


  async function readPage(root: string, input: ReadInput, signal?: AbortSignal) {
    const file = await driver.open(root, input.path)
    try {
      if (input.offset > file.size) throw Error('Offset is beyond the end of the file')
      if (file.size <= editableBytes) {
        const bytes = await readBytes(file, 0, file.size)
        await file.verify()
        const revision = file.snapshotRevision ?? fileDigest(bytes)
        if (input.revision && input.revision !== revision) throw Error('revision_conflict: Read the current version.')
        if (byLine(input)) {
          if (bytes.includes(0)) throw Error('Binary file; choose a text file')
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
          return readSnapshot({ path: input.path, revision, text }, input)
        }
        return {
          path: input.path,
          revision,
          size: file.size,
          ...bytePage(bytes.subarray(input.offset, input.offset + input.limit), input, file.size)
        }
      }
      if (input.revision) throw Error('This large file has no editable revision.')
      if (byLine(input)) {
        const page = await linePage(
          decodeFile(file, signal),
          file.size,
          input.startLine ?? 1,
          input.lineCount ?? 100,
          input.limit
        )
        await file.verify()
        return { path: input.path, size: file.size, ...page }
      }
      const buffer = await readBytes(file, input.offset, Math.min(input.limit, file.size - input.offset))
      await file.verify()
      return { path: input.path, size: file.size, ...bytePage(buffer, input, file.size) }
    } finally {
      await file.handle.close()
    }
  }

  async function searchFiles(root: string, input: SearchInput, signal?: AbortSignal) {
    const match = searchMatcher(input.query, input.regex)
    const matches: { path: string; line: number; text: string }[] = []
    const revisions: Record<string, string> = Object.create(null)
    const pageLimit = Math.min(input.limit ?? 60, input.contextLines ? 8 : 60)
    if (input.path && input.paths) throw Error('Supply path or paths, not both.')
    const selected = input.path ? [input.path] : input.paths?.length ? [...new Set(input.paths)] : undefined
    if (selected && (input.directory || input.glob || input.pattern)) throw Error('Use exact paths or directory filters separately.')
    let scanned = 0,
      unreadable = 0,
      offset = 0
    for await (const path of selected ?? pathsIn(root, input.directory, input.pattern, input.glob, signal)) {
      signal?.throwIfAborted()
      if (offset++ < input.offset) continue
      if (scanned === 64 || matches.length === pageLimit)
        return { matches, revisions, scanned, unreadable, truncated: false, nextOffset: offset - 1, nextLineOffset: 0 }
      scanned++
      try {
        const file = await driver.open(root, path)
        try {
          // Editable results can be read or patched at exactly the returned revision.
          const hash = file.size <= editableBytes ? createHash('sha256') : undefined
          async function* chunks() {
            for await (const chunk of decodeFile(file, signal)) { hash?.update(chunk); yield chunk }
          }
          const result = await searchText(
            chunks(),
            input.query,
            scanned === 1 ? input.lineOffset : 0,
            pageLimit - matches.length,
            input.regex || input.contextLines ? { match, radius: input.contextLines ?? 0 } : undefined
          )
          await file.verify()
          const revision = hash?.digest('hex')
          if (revision && result.matches.length) revisions[path] = revision
          matches.push(...result.matches.map(match => ({ path, ...match })))
          if (result.nextLine)
            return {
              matches, revisions,
              scanned,
              unreadable,
              truncated: false,
              nextOffset: offset - 1,
              nextLineOffset: result.nextLine
            }
        } finally {
          await file.handle.close()
        }
      } catch (error) {
        if (selected) throw error
        signal?.throwIfAborted()
        unreadable++
      }
    }
    return { matches, revisions, scanned, unreadable, truncated: false, nextOffset: null, nextLineOffset: 0 }
  }

  return { listPage, readPage, searchFiles, fileBytes, sourceText }
}

// Use the same ordered traversal, glob filtering and page cursors as a live mount.
export function createSnapshotMount(paths:readonly string[], read:(path:string)=>SnapshotFile) {
  return createPagedWorkspace({
    async list(_, directory) {
      const prefix = directory ? directory + '/' : ''
      const found = new Map<string,boolean>()
      for (const path of paths) {
        if (!path.startsWith(prefix)) continue
        const [name,...rest] = path.slice(prefix.length).split('/')
        if (name) found.set(name,rest.length > 0)
      }
      return Array.from(found, ([name,directory])=>({name,directory}))
    },
    async open(_,path) {
      const file = read(path)
      const bytes = Buffer.from(file.text)
      return {size:bytes.length, snapshotRevision:file.revision, verify:async()=>{}, handle:{
        async read(target, offset, length, position) { return {bytesRead:bytes.copy(target,offset,position,position+length)} },
        async close() {}
      }}
    }
  })
}
