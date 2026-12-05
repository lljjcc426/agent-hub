import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { ToolNotExecutedError, type JsonObject, type ToolContext } from '#roppo-harness'
import { z } from 'zod'
import { chatUploadLimits } from '../execution-limits.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import type { WorkOwner } from '../work.ts'
import type { AppConnection } from './contract.ts'
import { editCommand, isDeletion, officeAttachmentId, officeContract, officeRevision,
  type OfficeEdit, type OfficeKind } from './office-operations.ts'
import type { WordPreview } from './word-preview.ts'

const exec = promisify(execFile)
interface DocxArchive {
  getEntry(name: string): { header: { size: number }; getData(): Buffer } | null
  updateFile(name: string, content: Buffer): void
  toBuffer(): Buffer
}
const openZip: new (bytes: Buffer) => DocxArchive = createRequire(import.meta.url)('adm-zip')
const proofInput = z.object({
  attachmentId: officeAttachmentId, revision: officeRevision, sourceDeliveryId: z.string().uuid().optional(),
}).strict()
const activeWrites = new WeakMap<Runtime, Set<string>>()
const cliNode = z.object({
  path: z.string(), type: z.string(), text: z.string().optional(), childCount: z.number().optional(),
  format: z.record(z.string(), z.unknown()).optional(),
})
type WordNode = z.infer<typeof cliNode> & { children?: WordNode[] }
const node: z.ZodType<WordNode> = cliNode.extend({ children: z.lazy(() => node.array()).optional() })
const blockPage = z.object({ totalElements: z.number().int().nonnegative(), elements: cliNode.array() })
const addressed = z.object({ results: node.array() })
const batchResults = z.object({ results: z.array(z.object({
  index: z.number().int(), success: z.literal(true), output: z.unknown().optional(),
})) })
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
  async function invoke(args: string[], directory: string, signal: AbortSignal): Promise<unknown> {
    try {
      const { stdout } = await exec(binary, args, {
        cwd: directory, signal, timeout: 30000, maxBuffer: 2 * 1024 * 1024,
        env: { PATH: process.env.PATH, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR, OFFICECLI_SKIP_UPDATE: '1' },
      })
      const value = z.object({ success: z.literal(true), data: z.unknown().optional() }).parse(JSON.parse(stdout))
      return value.data
    } catch {
      signal.throwIfAborted()
      throw failure('OfficeCLI could not process this ' + label + ' document or selection')
    }
  }
  async function withDocument<T>(fileId: string, signal: AbortSignal,
    work: (path: string, directory: string, file: ReturnType<typeof attachment> & { sourceDeliveryId?: string }, originalBytes: Buffer) => Promise<T>) {
    signal.throwIfAborted()
    const file = attachment(fileId)
    const copy = host.chat.officeCopy(file.conversationId, principal, file.id)
    const source = { ...file, sha256: copy?.revision ?? file.sha256, sourceDeliveryId: copy?.deliveryId }
    let bytes: Buffer
    try {
      bytes = copy ? Buffer.from(host.chat.delivery(file.conversationId, principal, copy.deliveryId).bytes) :
        host.chat.uploads.downloadVersion(file.conversationId, principal, file.id, file.sha256).content
      if (bytes.subarray(0, 4).toString('hex') !== '504b0304' ||
          copy && createHash('sha256').update(bytes).digest('hex') !== copy.revision)
        throw failure('Invalid Office document version')
    } catch {
      throw failure('The Word attachment is invalid or changed')
    }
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
    const result = batchResults.safeParse(await invoke(['batch', path, '--input', input, '--stop-on-error', '--json'], directory, signal))
    if (!result.success || result.data.results.length !== commands.length ||
      result.data.results.some((item, index) => item.index !== index))
      throw failure('OfficeCLI did not complete the full ' + label + ' batch')
    return result.data.results
  }
  async function inspect(path: string, directory: string, edits: OfficeEdit[], signal: AbortSignal) {
    const results = await batch(path, directory, edits.map(edit => ({ command: 'get', path: edit.target, depth: 0 })), signal)
    return results.map((result, index) => {
      const selection = addressed.parse(result.output).results
      if (selection.length !== 1) throw failure('Selection is ambiguous at ' + edits[index]!.target)
      return selection[0]!
    })
  }
  function checkEdits(edits: OfficeEdit[], nodes: WordNode[]): OfficeEdit[] {
    const ordered = edits.map((edit, index) => {
      const node = nodes[index]!
      if ('oldText' in edit && (node.text !== edit.oldText || edit.oldText === edit.newText))
        throw failure(label + ' text did not match at ' + edit.target + '. Read the exact selection before editing.')
      if (kind === 'word') {
        const type = edit.kind === 'delete_row' ? 'row' : edit.kind === 'delete_image' ? 'drawing' : 'run'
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
  return {
    id, principal, revision: stableDigest([binary, id + '-attachments-v2']), isCurrent, shareReads: true,
    accessResource(_tool, args, result) {
      const file = attachment(officeAttachmentId.parse(args.attachmentId))
      const revision = z.object({
        revision: officeRevision.optional(), sourceRevision: officeRevision.optional(), sourceDeliveryId: z.string().uuid().optional(),
      }).parse(result)
      return JSON.stringify({
        attachmentId: file.id, revision: revision.revision ?? revision.sourceRevision ?? file.sha256,
        sourceDeliveryId: revision.sourceDeliveryId,
      })
    },
    async verifyResource(_tool, key) {
      const expected = proofInput.parse(JSON.parse(key))
      const file = attachment(expected.attachmentId)
      if (!expected.sourceDeliveryId) {
        if (file.sha256 !== expected.revision) throw failure(label + ' attachment revision changed')
        return
      }
      const bytes = host.chat.delivery(file.conversationId, principal, expected.sourceDeliveryId).bytes
      if (createHash('sha256').update(bytes).digest('hex') !== expected.revision)
        throw failure(label + ' attachment revision changed')
    },
    tools: [
      {
        name: kind + '_read', effect: 'read',
        description: 'Read a sent ' + label + ' (' + extension + ') attachment. List by offset and limit, or inspect a target path and its descendants. Reuse the attachment revision for edits. ' + description,
        inputSchema: z.toJSONSchema(readInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = readInput.parse(args)
          if (input.target ? input.offset !== undefined || input.limit !== undefined : input.depth !== undefined)
            throw failure('Use target and depth for a selection, or offset and limit for the body')
          return withDocument(input.attachmentId, ctx.signal, async (path, directory, file) => {
            const identity = { attachmentId: file.id, name: file.name, revision: file.sha256,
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
        description: 'Edit a sent ' + label + ' attachment in one batch. Use the revision and paths from ' + kind + '_read. Returns a downloadable edited copy. ' + description,
        inputSchema: z.toJSONSchema(editInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = editInput.parse(args)
          if (ctx.taskId !== owner.assignmentId) throw failure('Only the parent task may publish the Office copy')
          const source = attachment(input.attachmentId)
          let locks = activeWrites.get(host)
          if (!locks) activeWrites.set(host, locks = new Set())
          if (locks.has(source.id)) throw failure('An edit is already in progress for this attachment. Read its revision after it finishes.')
          locks.add(source.id)
          let preview: WordPreview | undefined
          try {
            const { file, output } = await withDocument(input.attachmentId, ctx.signal, async (path, directory, file, original) => {
              if (file.sha256 !== input.revision) throw failure(label + ' attachment revision changed. Read it again.')
              const nodes = await inspect(path, directory, input.edits, ctx.signal)
              const edits = checkEdits(input.edits, nodes)
              preview = {
                key: ctx.operationId, attachmentId: file.id, name: file.name,
                revision: file.sha256, startedAt: Date.now(), phase: 'applying', sourceDeliveryId: file.sourceDeliveryId,
                edits: edits.map((edit, index) => ({
                  target: kind === 'word' ? input.edits[index]!.target : edit.target,
                  kind: edit.kind,
                  ...('format' in edit && { format: edit.format }),
                  oldText: 'oldText' in edit ? edit.oldText : nodes[index]?.text?.slice(0, 1000) ?? '',
                  newText: 'newText' in edit ? edit.newText : edit.kind === 'set_formula' ? edit.formula :
                    edit.kind === 'set_value' ? String(edit.value) : '',
                })),
              }
              host.chat.setWordPreview(owner.assignmentId, preview)
              const compareTargets = new Intl.Collator('en', { numeric: true })
              const deletions = edits.filter(isDeletion).sort((a, b) => compareTargets.compare(b.target, a.target))
              const updates = edits.filter(edit => !isDeletion(edit))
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
              const changed = await readFile(path)
              const output = kind === 'word' ? retainDocumentParts(original, changed) : changed
              if (output.length > chatUploadLimits.maxBytes || output.equals(original))
                throw failure('Edited document exceeds the upload limit or has no changes')
              return { file, output }
            })
            ctx.signal.throwIfAborted()
            attachment(file.id)
            const name = file.name.slice(0, -5).slice(0, 235) + '-edited' + extension
            const delivery = host.store.atomic(() => {
              const result = host.chat.deliverDirect(owner.assignmentId, name, output)
              const deliveryId = result.url.split('/').at(-1)!
              host.chat.setWordPreview(owner.assignmentId, {
                ...preview!, phase: 'applied', deliveryId,
                appliedCopy: { deliveryId, revision: result.sha256, savedAt: Date.now() },
              })
              return result
            })
            return { ...delivery, appliedEdits: input.edits.length, sourceRevision: file.sha256,
              ...(file.sourceDeliveryId && { sourceDeliveryId: file.sourceDeliveryId }) }
          } catch (error) {
            if (preview) host.chat.setWordPreview(owner.assignmentId, { ...preview, phase: 'failed' })
            throw error
          } finally {
            locks.delete(source.id)
          }
        },
      },
    ],
  }
}
