import { applyTextReplacements, planTextReplacements, patchMismatch, createPagedWorkspace, workspaceReadDefinitions, fileDefinition, pathSchema } from '#roppo-harness'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { openWorkbenchFile, visibleWorkbenchPath, workbenchDirectory } from './chat-workbench-files.ts'
import { listInput as workspaceListInput, readInput as workspaceReadInput, searchInput as workspaceSearchInput } from '#roppo-harness'
import { localFilePath } from './local-files.ts'
import { isHostPrivateFile } from './private-files.ts'

export const listInput = workspaceListInput
export const readInput = workspaceReadInput.extend({ path:localFilePath })
export const searchInput = workspaceSearchInput.extend({ path:localFilePath.optional(), paths:z.array(localFilePath).max(24).optional() })

const lineBounds = { startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional() }
const editBlock = z.object({ ...lineBounds, oldText: z.string().max(48000), newText: z.string().max(48000) }).strict()
const validPatchText = (text: string) => !/[\u0000\uD800-\uDFFF]/u.test(text)
const patchBlock = z.object({
  ...lineBounds,
  oldText: editBlock.shape.oldText.refine(validPatchText, 'Expected UTF-8 text without NUL'),
  newText: editBlock.shape.newText.refine(validPatchText, 'Expected UTF-8 text without NUL')
}).strict()
export const patchInput = z.object({
  path: localFilePath,
  revision: z.string().regex(/^(new|[a-f0-9]{64})$/),
  edits: z.array(patchBlock).min(1).max(32)
}).strict()
export const editInput = z
  .object({
    path: localFilePath,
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
export const workspaceFileDefinitions = {
  ...workspaceReadDefinitions,
  edit: fileDefinition(
    'direct_edit',
    'Apply oldText/newText or an edits array atomically to one file at the revision returned by direct_read. Every oldText must match exactly once in the original. For a new file use revision new and one empty oldText.',
    editInput.safeExtend({ path: pathSchema })
  )
} as const
export const localWorkspaceFileDefinitions = {
  list: fileDefinition('direct_list', workspaceReadDefinitions.list.description +
    ' Supply an absolute directory to list local files when granted.', listInput),
  read: fileDefinition('direct_read', workspaceReadDefinitions.read.description +
    ' Accepts workspace-relative paths and, when granted, absolute paths on this computer.', readInput),
  search: fileDefinition('direct_search', workspaceReadDefinitions.search.description +
    ' Accepts absolute local paths and directories when granted.', searchInput),
  edit: fileDefinition(
    'direct_edit',
    workspaceFileDefinitions.edit.description,
    editInput
  )
} as const
export const workspaceFileNames = new Set(Object.values(workspaceFileDefinitions).map((tool) => tool.name))
export type EditInput = z.infer<typeof editInput>
export { fileDigest, readSnapshot } from '#roppo-harness'
const workspace = createPagedWorkspace({
  list: async (root, directory) => (await workbenchDirectory(root, directory)).map(entry => ({
    name: entry.name, directory: entry.resource.startsWith('chat-directory/')
  })),
  open: openWorkbenchFile
})
export const { listPage, readPage, searchFiles, fileBytes, sourceText } = workspace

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
  return (await prepareEdit(root,input)).command
}
export async function prepareEdit(root:string,input:EditInput){
  if (input.revision === 'new') await workbenchDirectory(root, input.path.split('/').slice(0, -1).join('/'))
  const current=input.revision==='new'?undefined:await sourceText(root,input.path)
  const operations=editPlan(input,current)
  return {
    command:versionedEditCommand(root,input.path,input.revision,operations),
    output:()=>applyTextReplacements(current?.text??'',operations),
  }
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
