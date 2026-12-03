import { applyTextReplacements, planTextReplacements, patchMismatch, searchMatcher } from '#roppo-harness'
import { lstat, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isAbsolute, join, posix, relative, sep } from 'node:path'
import { linePage, searchText } from './workspace-text.ts'
import { z } from 'zod'
import { openWorkbenchFile, visibleWorkbenchPath, workbenchDirectory } from './chat-workbench-files.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { isHostPrivateFile } from './private-files.ts'

const pathSchema = z.string().refine(validRetainedPath, 'Choose a relative workspace file')
const directoryInput = z.string().default('').describe('Workspace directory. Omit for the root. Prefer workspace-relative paths.')
const pageOffset = z.number().int().nonnegative().default(0)
const limit = z.number().int().min(1).max(200).default(60)
export const listInput = z
  .object({
    directory: directoryInput,
    pattern: z.string().max(200).optional(),
    glob: z.string().min(1).max(200).optional(),
    offset: pageOffset,
    limit
  })
  .strict()
export const searchInput = z
  .object({
    directory: directoryInput,
    query: z.string().min(1).max(200),
    regex: z.boolean().optional(), contextLines: z.number().int().min(0).max(3).optional(),
    pattern: z.string().max(200).optional(),
    glob: z.string().min(1).max(200).optional(),
    offset: pageOffset,
    lineOffset: pageOffset
  })
  .strict()
export const readInput = z
  .object({
    path: pathSchema,
    offset: pageOffset,
    limit: z.number().int().min(4).max(20000).default(10000),
    revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    startLine: z.number().int().positive().optional(),
    lineCount: z.number().int().min(1).max(1000).optional()
  })
  .strict()
const lineBounds = { startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional() }
const editBlock = z.object({ ...lineBounds, oldText: z.string().max(48000), newText: z.string().max(48000) }).strict()
const validPatchText = (text: string) => !/[\u0000\uD800-\uDFFF]/u.test(text)
const patchBlock = z.object({
  ...lineBounds,
  oldText: editBlock.shape.oldText.refine(validPatchText, 'Expected UTF-8 text without NUL'),
  newText: editBlock.shape.newText.refine(validPatchText, 'Expected UTF-8 text without NUL')
}).strict()
export const patchInput = z.object({
  path: pathSchema,
  revision: z.string().regex(/^(new|[a-f0-9]{64})$/),
  edits: z.array(patchBlock).min(1).max(32)
}).strict()
export const editInput = z
  .object({
    path: pathSchema,
    revision: z.string().regex(/^(new|[a-f0-9]{64})$/),
    oldText: editBlock.shape.oldText.optional(),
    newText: editBlock.shape.newText.optional(),
    edits: z.array(editBlock).min(1).max(48).optional()
  })
  .strict()
  .refine(
    (input) =>
      input.edits
        ? input.oldText === undefined && input.newText === undefined
        : input.oldText !== undefined && input.newText !== undefined,
    'Use oldText and newText, or an edits array'
  )
function fileDefinition<S extends z.ZodObject>(name: string, description: string, validator: S) {
  const { $schema, ...schema } = z.toJSONSchema(validator, { target: 'draft-7', io: 'input' })
  return {
    name,
    description,
    validator,
    schema,
    spec: { type: 'function' as const, name, description, inputSchema: schema }
  }
}
export const workspaceFileDefinitions = {
  list: fileDefinition(
    'direct_list',
    'List visible workspace files. Use glob for shell-style patterns (e.g. src/**/*.ts); plain pattern is a path substring. Continue with nextOffset.',
    listInput
  ),
  read: fileDefinition(
    'direct_read',
    'Read UTF-8 text. Use startLine (1-based) and lineCount, or offset in bytes. Continue with nextLine or nextOffset. Editable files include a revision.',
    readInput
  ),
  search: fileDefinition(
    'direct_search',
    'Search visible UTF-8 files. revisions maps matched editable paths to versions. Set regex for RE2 or contextLines for nearby lines. Restrict by directory and glob. Results include line numbers. Continue with nextOffset and nextLineOffset.',
    searchInput
  ),
  edit: fileDefinition(
    'direct_edit',
    'Apply oldText/newText or an edits array atomically to one file at the revision returned by direct_read. Every oldText must match exactly once in the original. For a new file use revision new and one empty oldText.',
    editInput
  )
} as const
export const workspaceFileNames = new Set(Object.values(workspaceFileDefinitions).map((tool) => tool.name))
export type EditInput = z.infer<typeof editInput>
export const fileDigest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const editableBytes = 512 * 1024

// Use the same visibility, directory identity and credential checks as the workbench,
// but walk sorted entries a directory at a time. Its UI index has a separate 5,000 entry limit.
async function* pathsIn(
  root: string,
  directory: string,
  pattern?: string,
  glob?: string,
  signal?: AbortSignal
) {
  if (isAbsolute(directory)) {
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
      entries = await workbenchDirectory(root, dir)
    } catch (error) {
      if (dir === directory) throw error
      return
    }
    const names = entries
      .map((entry) => entry.name + (entry.resource.startsWith('chat-directory/') ? '/' : ''))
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

export async function listPage(root: string, input: z.infer<typeof listInput>, signal?: AbortSignal) {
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

export async function fileBytes(root: string, path: string, max: number) {
  const file = await openWorkbenchFile(root, path)
  try {
    if (file.size > max) throw Error('File exceeds the size limit for this operation')
    const bytes = await readBytes(file, 0, file.size)
    await file.verify()
    return bytes
  } finally {
    await file.handle.close()
  }
}
export async function sourceText(root: string, path: string) {
  const bytes = await fileBytes(root, path, editableBytes)
  if (bytes.includes(0)) throw Error('Binary file; choose a text file')
  return {
    path,
    revision: fileDigest(bytes),
    text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }
}

export async function newFileSnapshot(root: string, path: string) {
  if (!visibleWorkbenchPath(path) || isHostPrivateFile(join(root, path))) throw Error('File is unavailable')
  const parent = join(root, ...path.split('/').slice(0, -1))
  if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) throw Error('Choose an existing workspace directory')
  try { await lstat(join(root, path)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, revision: 'new', text: '' }
    throw error
  }
  throw Error('destination_exists: Select a new path or grant the existing file.')
}

type OpenFile = Awaited<ReturnType<typeof openWorkbenchFile>>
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
type ReadInput = z.infer<typeof readInput>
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

export async function readPage(root: string, input: ReadInput, signal?: AbortSignal) {
  const file = await openWorkbenchFile(root, input.path)
  try {
    if (input.offset > file.size) throw Error('Offset is beyond the end of the file')
    if (file.size <= editableBytes) {
      const bytes = await readBytes(file, 0, file.size)
      await file.verify()
      const revision = fileDigest(bytes)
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

export async function searchFiles(root: string, input: z.infer<typeof searchInput>, signal?: AbortSignal) {
  const match = searchMatcher(input.query, input.regex)
  const matches: { path: string; line: number; text: string }[] = []
  const revisions: Record<string, string> = Object.create(null)
  const pageLimit = input.contextLines ? 8 : 60
  let scanned = 0,
    unreadable = 0,
    offset = 0
  for await (const path of pathsIn(root, input.directory, input.pattern, input.glob, signal)) {
    if (offset++ < input.offset) continue
    if (scanned === 64 || matches.length === pageLimit)
      return { matches, revisions, scanned, unreadable, truncated: false, nextOffset: offset - 1, nextLineOffset: 0 }
    scanned++
    try {
      const file = await openWorkbenchFile(root, path)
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
    } catch {
      signal?.throwIfAborted()
      unreadable++
    }
  }
  return { matches, revisions, scanned, unreadable, truncated: false, nextOffset: null, nextLineOffset: 0 }
}

function editBlocks(input: EditInput) {
  return input.edits ?? [{ oldText: input.oldText!, newText: input.newText! }]
}
function editPlan(input: EditInput, current?: { revision: string; text: string }) {
  const blocks = editBlocks(input)
  if (!current) {
    if (input.revision !== 'new' || blocks.length !== 1 || blocks[0]!.oldText !== '' || blocks[0]!.startLine !== undefined || blocks[0]!.endLine !== undefined)
      throw Error('Creating a file requires revision new and one empty oldText')
    return [{ at: 0, end: 0, text: blocks[0]!.newText }]
  }
  if (input.revision !== current.revision)
    throw patchMismatch(current.text, blocks[0]!.oldText, 0, current.revision, 'revision-conflict')
  return planTextReplacements(current.text, blocks, current.revision)
}
export function validateEdit(input: EditInput, current?: { revision: string; text: string }) {
  return applyTextReplacements(current?.text ?? '', editPlan(input, current))
}
export function editFacts(input: EditInput) {
  return {
    path: input.path,
    revision: input.revision,
    change: JSON.stringify(editBlocks(input)).slice(0, 1000)
  }
}
// The mutation runs in the same OS sandbox as a project command. Check the revision
// again inside the sandbox, including after a human has spent time reviewing the edit.
export async function editCommand(root: string, input: EditInput) {
  if (input.revision === 'new') await workbenchDirectory(root, input.path.split('/').slice(0, -1).join('/'))
  const operations = editPlan(
    input,
    input.revision === 'new' ? undefined : await sourceText(root, input.path)
  )
  return versionedEditCommand(root, input.path, input.revision, operations)
}
export function versionedEditCommand(root: string, path: string, revision: string, operations: ReturnType<typeof planTextReplacements>) {
  if (!visibleWorkbenchPath(path) || isHostPrivateFile(join(root, path))) throw Error('File is unavailable')
  const program = `
    const fs=require('node:fs'),crypto=require('node:crypto'),p=require('node:path')
    const {expectedRoot,path,revision,operations}=JSON.parse(Buffer.from(process.argv[1],'base64'))
    const parent=p.dirname(path),file=p.resolve(path),root=fs.realpathSync('.')
    if(root!==expectedRoot||!file.startsWith(root+p.sep)||fs.realpathSync(parent)!==p.dirname(file))throw Error('Parent directory changed')
    const lock=p.join(p.dirname(file),'.roppo-lock-'+crypto.createHash('sha256').update(p.basename(file).normalize('NFC').toLowerCase()).digest('hex'))
    const lockFd=fs.openSync(lock,'wx',0o600)
    try{
    if(revision==='new'){
      const newText=operations[0].text
      const temp=p.join(p.dirname(file),'.roppo-edit-'+crypto.randomUUID())
      try{
        fs.writeFileSync(temp,newText,{flag:'wx'})
        if(fs.realpathSync(parent)!==p.dirname(file))throw Error('Parent directory changed')
        fs.linkSync(temp,file)
      }finally{fs.rmSync(temp,{force:true})}
    }else{
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
      try{
        const before=fs.fstatSync(fd,{bigint:true})
        if(!before.isFile()||before.nlink!==1n||before.size>524288n)throw Error('Not an editable file')
        const bytes=fs.readFileSync(fd),old=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
        if(crypto.createHash('sha256').update(bytes).digest('hex')!==revision)throw Error('Revision conflict')
        let updated=old
        for(const op of operations)updated=updated.slice(0,op.at)+op.text+updated.slice(op.end)
        const temp=p.join(p.dirname(file),'.roppo-edit-'+crypto.randomUUID())
        try{
          fs.writeFileSync(temp,updated,{flag:'wx',mode:Number(before.mode&511n)})
          const live=fs.lstatSync(file,{bigint:true})
          if(live.dev!==before.dev||live.ino!==before.ino||live.ctimeNs!==before.ctimeNs||fs.realpathSync(parent)!==p.dirname(file))throw Error('Revision conflict')
          fs.renameSync(temp,file)
        }finally{fs.rmSync(temp,{force:true})}
      }finally{fs.closeSync(fd)}
    }
    console.log(JSON.stringify({path,revision:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))
    }finally{fs.closeSync(lockFd);fs.unlinkSync(lock)}
  `
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  const encoded = Buffer.from(
    JSON.stringify({ expectedRoot: root, path, revision, operations })
  ).toString('base64')
  // WorkManager uses /bin/sh -c, whose single argument must fit in the host's exec limit.
  if (encoded.length + program.length > (process.platform === 'linux' ? 120_000 : 240_000))
    throw Error(
      'Edit exceeds one sandbox command. Split the change and read the new revision after each edit.'
    )
  return [process.execPath, '-e', program, encoded].map(quote).join(' ')
}
