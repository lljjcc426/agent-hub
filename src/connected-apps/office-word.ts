import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { ToolNotExecutedError, type JsonObject, type ToolContext } from '#roppo-harness'
import { z } from 'zod'
import { chatUploadLimits } from '../execution-limits.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import type { WorkItem, WorkOwner } from '../work.ts'
import type { AppConnection } from './contract.ts'
import { fileBytes } from '../direct-files.ts'
import { localFiles } from '../local-files.ts'
import { documentSource, editCommand, isDeletion, isInsertion, officeContract, officeDocumentSource, officeRevision,
  type OfficeDocumentSource, type OfficeEdit, type OfficeKind } from './office-operations.ts'
import { createSharedWord, queueSharedWord, recordSharedWordEdit, saveSharedWord, sharedWord } from './shared-word.ts'
import { assistantIdentity } from '../direct-assistant-sessions.ts'
import type { WordPreview } from './word-preview.ts'

const exec = promisify(execFile)
interface DocxArchive {
  getEntry(name: string): { header: { size: number }; getData(): Buffer } | null
  updateFile(name: string, content: Buffer): void
  toBuffer(): Buffer
}
const openZip: new (bytes: Buffer) => DocxArchive = createRequire(import.meta.url)('adm-zip')
const proofInput = z.object({
  source:officeDocumentSource,revision:officeRevision,sharedPath:z.string().optional(),sourceDeliveryId:z.string().uuid().optional(),
  file:z.object({path:z.string(),workspace:z.string()}).strict().optional(),
}).strict()
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function documentId(conversationId: string, identity: string) {
  const hex = stableDigest([conversationId, identity])
  return [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'8'+hex.slice(17,20),hex.slice(20,32)].join('-')
}
const activeWrites = new WeakMap<Runtime, Set<string>>()
const maxPreviewImageBytes = 1024 * 1024
const cliNode = z.object({
  path: z.string(), type: z.string(), text: z.string().optional(), childCount: z.number().optional(),
  format: z.record(z.string(), z.unknown()).optional(),
})
type WordNode = z.infer<typeof cliNode> & { children?: WordNode[] }
const node: z.ZodType<WordNode> = cliNode.extend({ children: z.lazy(() => node.array()).optional() })
const blockPage = z.object({ totalElements: z.number().int().nonnegative(), elements: cliNode.array() })
const addressed = z.object({ results: node.array() })
const batchResults = z.object({
  results: z.array(z.object({index:z.number().int(),success:z.literal(true),output:z.unknown().optional()})),
  outputFile: z.string().optional(),
  outputSize: z.number().int().nonnegative().optional(),
})
const maxBatchBytes = 2 * 1024 * 1024
const failure = (message: string) => new ToolNotExecutedError(message)

const sheetPage = z.object({ sheets: z.array(z.object({
  name: z.string(), totalRows: z.number(), rows: z.json().array(),
})), totalSheets: z.number() })
const slidePage = z.object({ slides: z.array(z.object({
  index: z.number(), path: z.string(), texts: z.json().array(),
})), totalSlides: z.number() })

function summarize(element: WordNode, maxText: number, left: { count: number }): JsonObject {
  left.count--
  const summary: JsonObject = { path: element.path, type: element.type }
  if (element.text !== undefined) {
    summary.text = element.text.slice(0, maxText)
    if (element.text.length > maxText) summary.textTruncated = true
  }
  if (element.format) summary.format = Object.fromEntries(Object.entries(element.format)
    .filter(([, value]) => typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string')
    .slice(0, 24).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 240) : value])) as JsonObject
  if (element.childCount !== undefined) summary.childCount = element.childCount
  if (element.children?.length) {
    const children = []
    for (const child of element.children) {
      if (left.count <= 0) break
      children.push(summarize(child, maxText, left))
    }
    summary.children = children
    if (children.length < element.children.length) summary.childrenTruncated = true
  }
  return summary
}

function retainDocumentParts(originalBytes: Buffer, editedBytes: Buffer) {
  const mainPart = 'word/document.xml'
  try {
    const original = new openZip(originalBytes)
    const edited = new openZip(editedBytes).getEntry(mainPart)
    if (!original.getEntry(mainPart) || !edited || edited.header.size > chatUploadLimits.maxBytes)
      throw failure('Unsupported Word document structure')
    // These Word operations only modify the main document part. Keep the original theme, styles, media and relationships.
    original.updateFile(mainPart, edited.getData())
    return original.toBuffer()
  } catch {
    throw failure('The original Word document parts could not be preserved')
  }
}

// The caller gets file identities and typed selections. Only this adapter constructs OfficeCLI arguments.
export function officeConnection(host: Runtime, owner: WorkOwner, principal: string, kind: OfficeKind): AppConnection | undefined {
  const configured = host.config.officeCliPath
  if (!configured) return
  const binary = configured
  const { name: label, extension, description, read: readInput, edit: editInput } = officeContract(kind)
  const id = 'office-' + kind
  const readSource = readInput.pick({attachmentId:true,filePath:true,deliveryId:true})
  const isCurrent = () => host.config.officeCliPath === binary && host.direct.valid(owner)
  const attachment = (fileId: string) => {
    if (!isCurrent()) throw failure(label + ' attachment access ended')
    try {
      const file = host.chat.uploads.authorize(fileId, { chatTriggerId: owner.assignmentId })
      if (extname(file.name).toLowerCase() !== extension || !file.sha256 ||
          file.bytes < 4 || file.bytes > chatUploadLimits.maxBytes)
        throw failure('Use a sent ' + extension + ' attachment with a known revision')
      return { ...file, sha256: file.sha256 }
    } catch (error) {
      if (error instanceof ToolNotExecutedError) throw error
      throw failure(label + ' attachment is unavailable in this conversation')
    }
  }
  async function invoke(args: string[], directory: string, signal: AbortSignal, temporary = process.env.TMPDIR): Promise<unknown> {
    try {
      const { stdout } = await exec(binary, args, {
        cwd: directory, signal, timeout: 30000, maxBuffer: maxBatchBytes,
        env: { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: temporary, OFFICECLI_SKIP_UPDATE: '1' },
      })
      const value = z.object({ success: z.literal(true), data: z.unknown().optional() }).parse(JSON.parse(stdout))
      return value.data
    } catch {
      signal.throwIfAborted()
      throw failure('OfficeCLI could not process this ' + label + ' document or selection')
    }
  }
  async function loadDocument(source: OfficeDocumentSource, taskId=owner.assignmentId) {
    if (!isCurrent()) throw failure(label + ' document access ended')
    if(taskId!==owner.assignmentId && !('filePath' in source)) throw failure('Assistant Office access requires a file path')
    try {
      const scope = 'filePath' in source ? host.direct.officeFileScope(owner,taskId,source.filePath) : undefined
      const conversationId = (scope?.conversation ?? host.direct.fileConversation(owner)).id
      let bytes: Buffer
      let name: string
      let document: { id: string; sourceFilePath?: string; sourceDeliveryId?:string; baseRevision?:string; shared?:boolean }
      if ('attachmentId' in source) {
        const file = attachment(source.attachmentId)
        name = file.name
        document = { id:file.id }
        bytes = host.chat.uploads.downloadVersion(conversationId,principal,file.id,file.sha256).content
      } else if ('filePath' in source) {
        const path = source.filePath
        const root = scope!.cwd
        const sourceFilePath = resolve(root,path)
        name = basename(sourceFilePath)
        if (extname(name).toLowerCase() !== extension) throw failure('Choose a ' + extension + ' file')
        try {
          bytes = isAbsolute(path) ? await localFiles(host.config.stateDir,scope!.shared ? dirname(path) : root)
            .fileBytes('',path,chatUploadLimits.maxBytes) :
            await fileBytes(root,path,chatUploadLimits.maxBytes)
        } catch {
          throw failure('Can’t open ' + label + ' file in the granted local or workspace scope')
        }
        // Project assistants see private copies of the same logical workspace path.
        const identity=isAbsolute(path)?sourceFilePath:resolve(owner.cwd,path)
        document = { id:documentId(conversationId,identity),sourceFilePath,baseRevision:digest(bytes),shared:scope!.shared }
      } else {
        const delivery = host.chat.delivery(conversationId,principal,source.deliveryId)
        name = delivery.item.name
        bytes = Buffer.from(delivery.bytes)
        document = { id:source.deliveryId,sourceDeliveryId:source.deliveryId }
      }
      if (extname(name).toLowerCase() !== extension || bytes.length>chatUploadLimits.maxBytes ||
          bytes.subarray(0,4).toString('hex')!=='504b0304') throw failure('Choose a valid ' + extension + ' file within the upload size limit')
      const copy = !document.shared && taskId===owner.assignmentId ? host.chat.officeCopy(conversationId,principal,document.id,document.baseRevision) : undefined
      if (copy) {
        bytes = Buffer.from(host.chat.delivery(conversationId,principal,copy.deliveryId).bytes)
        if (digest(bytes)!==copy.revision) throw failure('The saved Office copy changed')
        document.sourceDeliveryId = copy.deliveryId
      }
      return { ...document,name,conversationId,bytes,sha256:digest(bytes) }
    } catch(error) {
      if(error instanceof ToolNotExecutedError)throw error
      throw failure('Can’t open ' + label + ' file in the granted local or conversation scope')
    }
  }
  async function withDocument<T>(source: Awaited<ReturnType<typeof loadDocument>>, signal: AbortSignal,
    work: (path: string, directory: string, file: Awaited<ReturnType<typeof loadDocument>>, originalBytes: Buffer) => Promise<T>) {
    signal.throwIfAborted()
    const bytes = source.bytes
    const parent = join(host.config.stateDir, 'office-word')
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const directory = await mkdtemp(join(parent, 'operation-'))
    try {
      signal.throwIfAborted()
      const path = join(directory, 'document' + extension)
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
      return await work(path, directory, source, bytes)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  async function batch(path: string, directory: string, commands: JsonObject[], signal: AbortSignal) {
    // Use a private argument file so user text never becomes command syntax or a CLI option.
    const input = join(directory, 'batch.json')
    await writeFile(input, JSON.stringify(commands), { mode: 0o600 })
    // OfficeCLI puts detailed results in TMPDIR, but falls back to a global directory
    // when TMPDIR is too long for its resident socket. Use a short, private directory.
    const temporaryRoot = await realpath('/tmp').catch(()=>realpath(tmpdir()))
    const temporary = await mkdtemp(join(temporaryRoot,'roppo-office-'))
    try {
      let result = batchResults.safeParse(await invoke(['batch',path,'--input',input,'--stop-on-error','--json'],
        directory,signal,temporary))
      if (result.success && result.data.outputFile !== undefined) {
        const name = basename(result.data.outputFile)
        if (!/^officecli_batch_[a-f0-9]{32}\.json$/u.test(name) || (result.data.outputSize ?? 0)>maxBatchBytes)
          throw failure('OfficeCLI batch output is outside the allowed size or file naming convention')
        try {
          const details = await fileBytes(temporary,name,maxBatchBytes)
          result = batchResults.safeParse(JSON.parse(details.toString('utf8')))
        } catch {
          signal.throwIfAborted()
          throw failure('OfficeCLI did not return readable details for the ' + label + ' batch')
        }
      }
      if (!result.success || result.data.results.length !== commands.length ||
        result.data.results.some((item, index) => item.index !== index))
        throw failure('OfficeCLI did not complete the full ' + label + ' batch')
      return result.data.results
    } finally {
      await rm(temporary, { recursive:true, force:true })
    }
  }

  async function inspect(path: string, directory: string, edits: OfficeEdit[], signal: AbortSignal) {
    const results = await batch(path, directory, edits.map(edit => ({ command: 'get', path: edit.target, depth: 0 })), signal)
    return results.map((result, index) => {
      const selection = addressed.safeParse(result.output)
      if (!selection.success) throw failure('OfficeCLI did not return a selection at ' + edits[index]!.target)
      if (selection.data.results.length !== 1) throw failure('Selection is ambiguous at ' + edits[index]!.target)
      return selection.data.results[0]!
    })
  }
  function checkEdits(edits: OfficeEdit[], nodes: WordNode[]): OfficeEdit[] {
    const ordered = edits.map((edit, index) => {
      const node = nodes[index]!
      if ('oldText' in edit && (node.text !== edit.oldText || edit.oldText === edit.newText))
        throw failure(label + ' text did not match at ' + edit.target + '. Read the exact selection before editing.')
      if (kind === 'word') {
        const type = isInsertion(edit) ? 'paragraph' : edit.kind === 'delete_table' ? 'table' :
          edit.kind === 'delete_row' ? 'row' : edit.kind === 'delete_image' ? 'drawing' : 'run'
        if (node.type !== type) throw failure('Unsupported Word selection at ' + edit.target)
      }
      if (edit.kind === 'format' && !Object.keys(edit.format).length) throw failure('Provide at least one format property')
      return { ...edit, target: node.path }
    })
    for (const [index, edit] of ordered.entries()) {
      if (ordered.slice(index + 1).some(other => other.target === edit.target ||
        (isDeletion(edit) && other.target.startsWith(edit.target + '/')) ||
        (isDeletion(other) && edit.target.startsWith(other.target + '/'))))
        throw failure('Multiple edits overlap at ' + edit.target)
    }
    return ordered
  }

  async function imagesFor(edits: OfficeEdit[], taskId: string, directory: string, signal: AbortSignal) {
    const images = new Map<string,{ path:string; source:string; description:string }>()
    for (const edit of edits) {
      if (edit.kind!=='insert_image') continue
      signal.throwIfAborted()
      const scope=host.direct.officeFileScope(owner,taskId,edit.imagePath)
      const bytes=isAbsolute(edit.imagePath) ? await localFiles(host.config.stateDir,scope.cwd)
        .fileBytes('',edit.imagePath,maxPreviewImageBytes) : await fileBytes(scope.cwd,edit.imagePath,maxPreviewImageBytes)
      const format=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' ? 'png' :
        bytes.subarray(0,3).toString('hex')==='ffd8ff' ? 'jpeg' : undefined
      if (!format) throw failure('Use a local PNG or JPEG of at most 1 MiB')
      const path=join(directory,`image-${images.size}.${format}`)
      await writeFile(path,bytes,{mode:0o600,flag:'wx'})
      images.set(edit.target,{path,source:`data:image/${format};base64,${bytes.toString('base64')}`,description:edit.description??''})
    }
    return images
  }

  async function addWordElements(path: string, directory: string, edits: OfficeEdit[],
    images: Awaited<ReturnType<typeof imagesFor>>, signal: AbortSignal) {
    for (const edit of edits) {
      if (!isInsertion(edit)) continue
      const result=await batch(path,directory,[{
        command:'add',parent:'/body',after:edit.target,type:edit.kind==='insert_image'?'paragraph':'table',
        props:edit.kind==='insert_image'?{}:{rows:edit.rows.length,cols:Math.max(...edit.rows.map(row=>row.length)),
          ...Object.fromEntries(edit.rows.flatMap((row,index)=>row.map((cell,col)=>[`r${index+1}c${col+1}`,cell])))},
      }],signal)
      const added=typeof result[0]?.output==='string' ? result[0].output.match(/ at (\/body\/(?:p|tbl)\[[^\]\r\n]+\])$/u)?.[1] : undefined
      if (!added) throw failure('OfficeCLI did not identify the added Word element')
      if (edit.kind==='insert_image') {
        const image=images.get(edit.target)!
        await batch(path,directory,[{command:'add',parent:added,type:'picture',props:{src:image.path,alt:image.description,width:edit.widthMm+'mm'}}],signal)
        const selection=addressed.parse(await invoke(['get',path,added,'--depth','3','--json'],directory,signal))
        if (!selection.results[0]?.children?.some(run=>run.type==='picture' || run.children?.some(child=>child.type==='drawing')))
          throw failure('The embedded Word image could not be verified')
      } else {
        const selection=addressed.parse(await invoke(['get',path,added,'--depth','2','--json'],directory,signal))
        const rows=selection.results[0]?.children
        if (rows?.length!==edit.rows.length || edit.rows.some((row,index)=>row.some((cell,col)=>rows[index]?.children?.[col]?.text!==cell)))
          throw failure('The inserted Word table could not be verified')
      }
    }
  }
  return {
    id, principal, revision: stableDigest([binary, id + '-document-sources-v3']), isCurrent, shareReads: true,
    accessResource(tool, args, result, context) {
      const version = z.object({
        revision: officeRevision.optional(), sourceRevision: officeRevision.optional(), sourceDeliveryId: z.string().uuid().optional(), filePath:z.string().optional(),
      }).parse(result)
      const source = tool==='word_create_copy' ? {filePath:version.filePath!} : documentSource(args)
      const scope = 'filePath' in source ? host.direct.officeFileScope(owner,context?.taskId??owner.assignmentId,source.filePath) : undefined
      return JSON.stringify({
        source, revision:version.revision ?? version.sourceRevision, sourceDeliveryId:version.sourceDeliveryId,
        ...(scope?.shared && 'filePath' in source && {sharedPath:source.filePath}),
        ...('filePath' in source && scope && !scope.shared && {file:{path:resolve(scope.cwd,source.filePath),workspace:scope.cwd}}),
      })
    },
    async verifyResource(_tool, key) {
      const expected = proofInput.parse(JSON.parse(key))
      const conversation = host.direct.fileConversation(owner)
      if (expected.sharedPath) {
        if (sharedWord(host,conversation.id,expected.sharedPath)) return
        throw failure('The shared Word copy is unavailable')
      }
      if (expected.sourceDeliveryId) {
        if ('attachmentId' in expected.source) attachment(expected.source.attachmentId)
        const bytes = host.chat.delivery(conversation.id,principal,expected.sourceDeliveryId).bytes
        if (digest(bytes)===expected.revision) return
      } else if ('attachmentId' in expected.source) {
        if (attachment(expected.source.attachmentId).sha256===expected.revision) return
      } else if (expected.file) {
        const bytes = await localFiles(host.config.stateDir,expected.file.workspace)
          .fileBytes('',expected.file.path,chatUploadLimits.maxBytes)
        if (digest(bytes)===expected.revision) return
      }
      throw failure(label + ' document revision changed')
    },
    tools: [
      ...(kind==='word' ? [{
        name:'word_create_copy', effect:'write' as const,
        description:'Create a writable Word copy for concurrent edits. The original is preserved. Give each assistant the returned absolute path in the sharedWord field of direct_delegate.',
        inputSchema:z.toJSONSchema(readSource, {target:'draft-7',io:'input'}) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          if (ctx.taskId!==owner.assignmentId) throw failure('The primary agent creates shared Word copies')
          const source=await loadDocument(documentSource(readSource.parse(args)))
          const path=await createSharedWord(host,source.conversationId,source.name,source.bytes,()=>{
            ctx.signal.throwIfAborted()
            if (!isCurrent()) throw failure('Word document access ended')
          })
          return {filePath:path, name:basename(path), revision:source.sha256}
        },
      }] : []),
      {
        name: kind + '_read', effect: 'read',
        description: 'Read a ' + label + ' (' + extension + ') document. Supply one of filePath (local or workspace), attachmentId, or published deliveryId. List by offset and limit, or inspect a target path and its descendants. Reuse the document revision for edits. ' + description,
        inputSchema: z.toJSONSchema(readInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = readInput.parse(args)
          if (input.target ? input.offset !== undefined || input.limit !== undefined : input.depth !== undefined)
            throw failure('Use target and depth for a selection, or offset and limit for the body')
          const reference = documentSource(input)
          return withDocument(await loadDocument(reference,ctx.taskId), ctx.signal, async (path, directory, file) => {
            const identity = { ...reference,name:file.name,revision:file.sha256,
              ...(file.sourceDeliveryId && { sourceDeliveryId: file.sourceDeliveryId }) }
            if (input.target) {
              const value = addressed.parse(await invoke(['get', path, input.target, '--depth',
                String(input.depth ?? 2), '--json'], directory, ctx.signal))
              if (value.results.length !== 1) throw failure(label + ' selection is not available')
              return { ...identity, selection: summarize(value.results[0]!, 8000, { count: 32 }) }
            }
            const offset = input.offset ?? 0, limit = input.limit ?? 16
            const viewed = await invoke(['view', path, 'text', '--start',
              String(offset + 1), '--end', String(offset + limit), '--json'], directory, ctx.signal)
            if (kind === 'excel') {
              const page = sheetPage.parse(viewed)
              return { ...identity, totalSheets: page.totalSheets, offset,
                sheets: page.sheets.slice(0, 40).map(sheet => ({ ...sheet, path: '/' + sheet.name })),
                nextOffset: page.sheets.some(sheet => sheet.totalRows > offset + limit) ? offset + limit : null }
            }
            if (kind === 'powerpoint') {
              const page = slidePage.parse(viewed)
              return { ...identity, ...page, nextOffset: offset + limit < page.totalSlides ? offset + limit : null }
            }
            const page = blockPage.parse(viewed)
            const blocks = page.elements.map(element => summarize(element, 500, { count: 1 }))
            return { ...identity, blocks, total: page.totalElements,
              nextOffset: offset + blocks.length < page.totalElements && blocks.length ? offset + blocks.length : null }
          })
        },
      },
      {
        name: kind + '_batch_edit', effect: 'write',
        description: 'Edit a local, attached, or published ' + label + ' document in one batch. Use the revision and paths from ' + kind + '_read. Returns an edited copy. A granted shared Word copy is saved at its existing path. ' + description,
        inputSchema: z.toJSONSchema(editInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = editInput.parse(args)
          const assistant = ctx.taskId !== owner.assignmentId
          const reference = documentSource(input)
          if(assistant && (!('filePath' in reference) || !host.direct.officeFileScope(owner,ctx.taskId,reference.filePath).writable))
            throw failure('A writable assistant workspace is required to edit Office files')
          const conversation = host.direct.fileConversation(owner)
          const sharedPath = kind==='word' && 'filePath' in reference &&
            sharedWord(host,conversation.id,reference.filePath) ? reference.filePath : undefined
          const child=assistant ? host.store.get<WorkItem>('work',ctx.taskId) : undefined
          const task=child?.prompt ? JSON.parse(child.prompt).task as unknown : undefined
          const actor=assistant ? (child?.timelineTitle || (typeof task==='string' && task.trim() ? task.trim().slice(0,24) : '助手 '+ctx.taskId.slice(0,4))) : undefined
          const makePreview = (file: Awaited<ReturnType<typeof loadDocument>>, edits: WordPreview['edits']): WordPreview => ({
            key:ctx.operationId, attachmentId:file.id, name:file.name,
            revision:file.sha256, startedAt:Date.now(), phase:'applying', sourceFilePath:file.sourceFilePath,
            sourceDeliveryId:file.sourceDeliveryId??(assistant || sharedPath ?
              host.chat.officePreviewSource(owner.assignmentId,file.id,file.sha256,file.name,file.bytes) : undefined),
            ...(assistant && {actor,actorId:child ? assistantIdentity(child) : ctx.taskId}),
            ...(sharedPath && {shared:true}),
            edits,
          })
          const textOnly = input.edits.every(edit=>'oldText' in edit)
          // Announce submitted text intent independently of the document's disk-write queue.
          const beforeSave = sharedPath && textOnly ? makePreview(await loadDocument(reference,ctx.taskId),
            input.edits.flatMap(edit=>'oldText' in edit ?
              [{target:edit.target,kind:'replace_text',oldText:edit.oldText,newText:edit.newText}] : [])) : undefined
          if (beforeSave) host.chat.setWordPreview(owner.assignmentId,beforeSave)
          const perform = async (): Promise<JsonObject> => {
            ctx.signal.throwIfAborted()
            const source = await loadDocument(reference,ctx.taskId)
            const shared = sharedPath ? sharedWord(host,conversation.id,sharedPath) : undefined
            if (sharedPath && !shared) throw failure('The shared Word copy is unavailable')
            const canRebase = shared?.revision===source.sha256 &&
              shared.priorTextRevisions?.includes(input.revision) && textOnly &&
              input.edits.every(edit=>/^\/body\/p\[@paraId=[a-f0-9]{8}\]\/r\[\d+\]$/i.test(edit.target))
            let locks = activeWrites.get(host)
            if (!locks) activeWrites.set(host, locks = new Set())
            const lockKey = assistant ? ctx.taskId + ':' + source.id : source.id
            if (locks.has(lockKey)) throw failure('An edit is already in progress for this document. Read its revision after it finishes.')
            locks.add(lockKey)
            let preview: WordPreview | undefined = beforeSave
            try {
              const { file, output } = await withDocument(source, ctx.signal, async (path, directory, file, original) => {
                if (file.sha256 !== input.revision && !canRebase) throw failure(label + ' document revision changed. Read it again.')
                const nodes = await inspect(path, directory, input.edits, ctx.signal)
                const edits = checkEdits(input.edits, nodes)
                const images=await imagesFor(edits,ctx.taskId,directory,ctx.signal)
                preview ??= makePreview(file, edits.map((edit, index) => ({
                    target: kind === 'word' ? input.edits[index]!.target : edit.target,
                    kind: edit.kind ?? 'replace_text',
                    ...('format' in edit && { format: edit.format }),
                    ...(edit.kind==='insert_image' && {image:{ source:images.get(edit.target)!.source,
                      description:images.get(edit.target)!.description }}),
                    ...(edit.kind==='insert_table' && {table:edit.rows}),
                    oldText: 'oldText' in edit ? edit.oldText : nodes[index]?.text?.slice(0, 1000) ?? '',
                    newText: 'newText' in edit ? edit.newText : edit.kind === 'set_formula' ? edit.formula :
                      edit.kind === 'set_value' ? String(edit.value) : '',
                })))
                if (!beforeSave) host.chat.setWordPreview(owner.assignmentId,preview)
                const compareTargets = new Intl.Collator('en', { numeric: true })
                const deletions = edits.filter(isDeletion).sort((a, b) => compareTargets.compare(b.target, a.target))
                const updates = edits.filter(edit => !isDeletion(edit) && !isInsertion(edit))
                if (updates.length) {
                  await batch(path, directory, updates.map(edit => editCommand(kind, edit)), ctx.signal)
                  const after = await inspect(path, directory, updates, ctx.signal)
                  for (const [index, edit] of updates.entries()) {
                    if ('newText' in edit && after[index]?.text !== edit.newText)
                      throw failure(label + ' text edit could not be verified at ' + edit.target)
                  }
                }
                if (deletions.length)
                  await batch(path, directory, deletions.map(edit => editCommand(kind, edit)), ctx.signal)
                if (kind==='word') await addWordElements(path,directory,edits,images,ctx.signal)
                // A successful batch can still be resident-only until OfficeCLI flushes it.
                await invoke(['save',path,'--json'],directory,ctx.signal)
                const changed = await readFile(path)
                const output = kind === 'word' && !images.size ? retainDocumentParts(original, changed) : changed
                if (output.length > chatUploadLimits.maxBytes || output.equals(original))
                  throw failure('Edited document exceeds the upload limit or has no changes')
                return { file, output }
              })
              ctx.signal.throwIfAborted()
              const checkVersion = async () => {
                if ((await loadDocument(reference,ctx.taskId)).sha256!==file.sha256)
                  throw failure('The source document changed while editing')
                ctx.signal.throwIfAborted()
              }
              if (shared) {
                const revision=digest(output)
                await saveSharedWord(shared.path,output,checkVersion)
                const copy=host.store.atomic(()=>{
                  recordSharedWordEdit(host,shared,file.sha256,revision,textOnly)
                  const delivery=host.chat.officePreviewVersion(owner.assignmentId,file.name,output)
                  host.chat.setWordPreview(owner.assignmentId,{...preview!,phase:'applied',deliveryId:delivery.id,
                    appliedCopy:{deliveryId:delivery.id,revision,savedAt:Date.now()}})
                  return delivery
                })
                return {filePath:shared.path,name:file.name,revision,sourceRevision:file.sha256,
                  appliedEdits:input.edits.length,url:'/api/chat/conversations/'+file.conversationId+'/deliveries/'+copy.id}
              }
              await checkVersion()
              const name = file.name.slice(0, -5).slice(0, 235) + '-edited' + extension
              if (assistant && 'filePath' in reference) {
                const scope = host.direct.officeFileScope(owner,ctx.taskId,reference.filePath)
                if(!scope.writable||await realpath(scope.cwd)!==scope.cwd) throw failure('Assistant workspace changed')
                const path = 'office-' + ctx.operationId.slice(0,16) + extension
                await writeFile(join(scope.cwd,path),output,{flag:'wx',mode:0o600})
                host.store.atomic(()=>{
                  const copy=host.chat.officePreviewVersion(owner.assignmentId,name,output)
                  host.chat.setWordPreview(owner.assignmentId,{...preview!,phase:'applied',deliveryId:copy.id})
                })
                return { name,path,sha256:digest(output),appliedEdits:input.edits.length,sourceRevision:file.sha256,
                  ...(file.sourceDeliveryId && {sourceDeliveryId:file.sourceDeliveryId}) }
              }
              const delivery = host.store.atomic(() => {
                const result = host.chat.deliverDirect(owner.assignmentId, name, output)
                const deliveryId = result.url.split('/').at(-1)!
                host.chat.setWordPreview(owner.assignmentId, {
                  ...preview!, phase: 'applied', deliveryId,
                  appliedCopy: { deliveryId, revision:result.sha256,savedAt:Date.now(),baseRevision:file.baseRevision },
                })
                return result
              })
              return { ...delivery, appliedEdits: input.edits.length, sourceRevision: file.sha256,
                ...(file.sourceDeliveryId && { sourceDeliveryId: file.sourceDeliveryId }) }
            } catch (error) {
              if (preview && !beforeSave) host.chat.setWordPreview(owner.assignmentId, { ...preview, phase: 'failed' })
              throw error
            } finally {
              locks.delete(lockKey)
            }
          }
          if (!sharedPath) return await perform()
          return await queueSharedWord(sharedPath,async()=>{
            try { return await perform() }
            catch (error) {
              if (beforeSave) host.chat.setWordPreview(owner.assignmentId,{...beforeSave,phase:'failed'})
              throw error
            }
          },()=>host.chat.sharedWordDrained(conversation.id))
        },
      },
    ],
  }
}
