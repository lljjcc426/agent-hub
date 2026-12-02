import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import {
  listWorkbenchFiles,
  openWorkbenchFile,
  visibleWorkbenchPath,
  workbenchDirectory
} from './chat-workbench-files.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { isHostPrivateFile } from './private-files.ts'

const pathSchema = z.string().refine(validRetainedPath, 'Choose a relative workspace file')
const pageOffset = z.number().int().nonnegative().default(0)
const limit = z.number().int().min(1).max(200).default(60)
export const listInput = z
  .object({
    directory: z.string().default(''),
    pattern: z.string().max(200).optional(),
    offset: pageOffset,
    limit
  })
  .strict()
export const searchInput = z
  .object({
    directory: z.string().default(''),
    query: z.string().min(1).max(200),
    pattern: z.string().max(200).optional(),
    offset: pageOffset,
    lineOffset: pageOffset
  })
  .strict()
export const readInput = z
  .object({ path: pathSchema, offset: pageOffset, limit: z.number().int().min(4).max(20000).default(10000) })
  .strict()
export const editInput = z
  .object({
    path: pathSchema,
    revision: z.string().regex(/^(new|[a-f0-9]{64})$/),
    oldText: z.string().max(48000),
    newText: z.string().max(48000)
  })
  .strict()
export type EditInput = z.infer<typeof editInput>
export const fileDigest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const editableBytes = 512 * 1024

export async function filesIn(root: string, directory: string, pattern?: string) {
  if (directory) await workbenchDirectory(root, directory)
  const index = await listWorkbenchFiles(directory ? join(root, directory) : root)
  return {
    truncated: index.truncated,
    files: index.files
      .map((f) => (directory ? directory + '/' + f.path : f.path))
      .filter((path) => !pattern || path.includes(pattern))
      .sort()
  }
}

export async function fileBytes(root: string, path: string, max: number) {
  const file = await openWorkbenchFile(root, path)
  try {
    if (file.size > max) throw Error('File exceeds the size limit for this operation')
    const bytes = Buffer.alloc(file.size)
    let offset = 0
    while (offset < bytes.length) {
      const read = await file.handle.read(bytes, offset, bytes.length - offset, offset)
      if (!read.bytesRead) throw Error('File changed during the read')
      offset += read.bytesRead
    }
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

export async function readPage(root: string, input: z.infer<typeof readInput>) {
  const file = await openWorkbenchFile(root, input.path)
  try {
    if (input.offset > file.size) throw Error('Offset is beyond the end of the file')
    // A small file is read once to return a revision suitable for an exact edit.
    const full = file.size <= editableBytes
    const start = full ? 0 : input.offset,
      buffer = Buffer.alloc(full ? file.size : Math.min(input.limit, file.size - start))
    let read = 0
    while (read < buffer.length) {
      const part = await file.handle.read(buffer, read, buffer.length - read, start + read)
      if (!part.bytesRead) throw Error('File changed during the read')
      read += part.bytesRead
    }
    await file.verify()
    const bytes = full ? buffer.subarray(input.offset, input.offset + input.limit) : buffer
    const end = input.offset + bytes.length
    if (bytes.includes(0)) throw Error('Binary file; use a file delivery or an appropriate reader')
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: end < file.size
    })
    const nextOffset = input.offset + Buffer.byteLength(text)
    return {
      path: input.path,
      text,
      revision: full ? fileDigest(buffer) : undefined,
      nextOffset: nextOffset < file.size ? nextOffset : null,
      size: file.size
    }
  } finally {
    await file.handle.close()
  }
}

export async function searchFiles(root: string, input: z.infer<typeof searchInput>, signal: AbortSignal) {
  const { files, truncated } = await filesIn(root, input.directory, input.pattern)
  const matches: { path: string; line: number; text: string }[] = []
  let scanned = 0,
    unreadable = 0
  for (const path of files.slice(input.offset, input.offset + 64)) {
    signal.throwIfAborted()
    scanned++
    try {
      const { text } = await sourceText(root, path)
      const lines = text.split('\n'),
        first = scanned === 1 ? input.lineOffset : 0
      for (let i = first; i < lines.length; i++) {
        const line = lines[i]!
        const at = line.indexOf(input.query)
        if (at !== -1) matches.push({ path, line: i + 1, text: line.slice(Math.max(0, at - 90), at + 180) })
        if (matches.length === 60) {
          const file = input.offset + scanned - 1,
            next = i + 1 < lines.length ? file : file + 1
          return {
            matches,
            scanned,
            unreadable,
            truncated,
            nextOffset: next < files.length ? next : null,
            nextLineOffset: next === file ? i + 1 : 0
          }
        }
      }
    } catch {
      unreadable++
    }
  }
  return {
    matches,
    scanned,
    unreadable,
    truncated,
    nextLineOffset: 0,
    nextOffset: input.offset + scanned < files.length ? input.offset + scanned : null
  }
}

export function validateEdit(input: EditInput, current?: { revision: string; text: string }) {
  if (!current) {
    if (input.revision !== 'new' || input.oldText !== '')
      throw Error('Creating a file requires revision new and empty oldText')
    return input.newText
  }
  if (input.revision !== current.revision)
    throw Error('File changed. Read its current revision before editing')
  const at = current.text.indexOf(input.oldText)
  if (!input.oldText || at < 0 || current.text.indexOf(input.oldText, at + 1) !== -1)
    throw Error('oldText must match exactly once')
  return current.text.slice(0, at) + input.newText + current.text.slice(at + input.oldText.length)
}

// The mutation runs in the same OS sandbox as a project command. Check the revision
// again inside the sandbox, including after a human has spent time reviewing the edit.
export function editCommand(root: string, input: EditInput) {
  if (!visibleWorkbenchPath(input.path) || isHostPrivateFile(join(root, input.path)))
    throw Error('File is unavailable')
  const program = `
    const fs=require('node:fs'),crypto=require('node:crypto'),p=require('node:path')
    const {path,revision,oldText,newText}=JSON.parse(Buffer.from(process.argv[1],'base64'))
    const parent=p.dirname(path),file=p.resolve(path),root=fs.realpathSync('.')
    if(!file.startsWith(root+p.sep)||fs.realpathSync(parent)!==p.dirname(file))throw Error('Parent directory changed')
    if(revision==='new'){
      if(oldText!=='')throw Error('Expected empty oldText')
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
        const at=old.indexOf(oldText)
        if(!oldText||at<0||old.indexOf(oldText,at+1)!==-1)throw Error('Expected exactly one match')
        const temp=p.join(p.dirname(file),'.roppo-edit-'+crypto.randomUUID())
        try{
          fs.writeFileSync(temp,old.slice(0,at)+newText+old.slice(at+oldText.length),{flag:'wx',mode:Number(before.mode&511n)})
          const live=fs.lstatSync(file,{bigint:true})
          if(live.dev!==before.dev||live.ino!==before.ino||live.ctimeNs!==before.ctimeNs||fs.realpathSync(parent)!==p.dirname(file))throw Error('Revision conflict')
          fs.renameSync(temp,file)
        }finally{fs.rmSync(temp,{force:true})}
      }finally{fs.closeSync(fd)}
    }
    console.log(JSON.stringify({path,revision:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}))
  `
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  return [process.execPath, '-e', program, Buffer.from(JSON.stringify(input)).toString('base64')]
    .map(quote)
    .join(' ')
}
