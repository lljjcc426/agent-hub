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
import type { WordPreview } from './word-preview.ts'

const exec = promisify(execFile)
interface DocxArchive {
  getEntry(name: string): { header: { size: number }; getData(): Buffer } | null
  updateFile(name: string, content: Buffer): void
  toBuffer(): Buffer
}
const openZip: new (bytes: Buffer) => DocxArchive = createRequire(import.meta.url)('adm-zip')
const attachmentId = z.string().uuid()
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const bodyTarget = /^\/body\/(?:p\[(?:[1-9]\d{0,5}|@paraId=[A-Fa-f0-9]{8})\](?:\/r\[[1-9]\d{0,5}\])?|tbl\[[1-9]\d{0,5}\](?:\/tr\[[1-9]\d{0,5}\](?:\/tc\[[1-9]\d{0,5}\](?:\/p\[(?:[1-9]\d{0,5}|@paraId=[A-Fa-f0-9]{8})\](?:\/r\[[1-9]\d{0,5}\])?)?)?)?)$/
const runTarget = z.string().max(100).regex(bodyTarget).regex(/\/r\[\d+\]$/)
const text = z.string().max(8000).regex(/^[^\x00-\x1f\ufffe\uffff]*(?![\s\S])/u)
const readInput = z.object({
  attachmentId,
  target: z.string().max(100).regex(bodyTarget).optional().describe('Exact path from this Word document. Read a paragraph or table cell to see formatted text runs.'),
  depth: z.number().int().min(0).max(3).optional(),
  offset: z.number().int().min(0).max(1000000).optional().describe('Body element offset for listing.'),
  limit: z.number().int().min(1).max(40).optional(),
}).strict()
const editInput = z.object({
  attachmentId,
  revision,
  edits: z.array(z.object({
    target: runTarget.describe('Exact text-run path returned by word_read, including /r[n]. Works inside a paragraph or a table cell.'),
    oldText: text.min(1),
    newText: text.min(1),
  }).strict()).min(1).max(24),
}).strict()
const proofInput = z.object({ attachmentId, revision }).strict()
const cliNode = z.object({
  path: z.string(), type: z.string(), text: z.string().optional(), childCount: z.number().optional(),
})
type WordNode = z.infer<typeof cliNode> & { children?: WordNode[] }
const node: z.ZodType<WordNode> = cliNode.extend({ children: z.lazy(() => node.array()).optional() })
const blockPage = z.object({ totalElements: z.number().int().nonnegative(), elements: cliNode.array() })
const addressed = z.object({ results: node.array() })
const batchResults = z.object({ results: z.array(z.object({
  index: z.number().int(), success: z.literal(true), output: z.unknown().optional(),
})) })
const failure = (message: string) => new ToolNotExecutedError(message)

function summarize(element: WordNode, maxText: number, left: { count: number }): JsonObject {
  left.count--
  const summary: JsonObject = { path: element.path, type: element.type }
  if (element.text !== undefined) {
    summary.text = element.text.slice(0, maxText)
    if (element.text.length > maxText) summary.textTruncated = true
  }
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
    // Text-run edits only need the body part. Keep the original theme, styles, media and relationships.
    original.updateFile(mainPart, edited.getData())
    return original.toBuffer()
  } catch {
    throw failure('The original Word document parts could not be preserved')
  }
}

// The caller gets file identities and typed selections. Only this adapter constructs OfficeCLI arguments.
export function wordConnection(host: Runtime, owner: WorkOwner, principal: string): AppConnection | undefined {
  const configured = host.config.officeCliPath
  if (!configured) return
  const binary = configured
  const id = 'office-word'
  const isCurrent = () => host.config.officeCliPath === binary && host.direct.valid(owner)
  const attachment = (fileId: string) => {
    if (!isCurrent()) throw failure('Word attachment access ended')
    try {
      const file = host.chat.uploads.authorize(fileId, { chatTriggerId: owner.assignmentId })
      if (extname(file.name).toLowerCase() !== '.docx' || !file.sha256 ||
          file.bytes < 4 || file.bytes > chatUploadLimits.maxBytes)
        throw failure('Use a sent .docx attachment with a known revision')
      return { ...file, sha256: file.sha256 }
    } catch (error) {
      if (error instanceof ToolNotExecutedError) throw error
      throw failure('Word attachment is unavailable in this conversation')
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
      throw failure('OfficeCLI could not process this Word document or selection')
    }
  }
  async function withDocument<T>(fileId: string, signal: AbortSignal,
    work: (path: string, directory: string, file: ReturnType<typeof attachment>, originalBytes: Buffer) => Promise<T>) {
    signal.throwIfAborted()
    const file = attachment(fileId)
    let bytes: Buffer
    try {
      bytes = host.chat.uploads.downloadVersion(file.conversationId, principal, file.id, file.sha256).content
      if (bytes.subarray(0, 4).toString('hex') !== '504b0304') throw failure('Invalid Word ZIP container')
    } catch {
      throw failure('The Word attachment is invalid or changed')
    }
    const parent = join(host.config.stateDir, 'office-word')
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const directory = await mkdtemp(join(parent, 'operation-'))
    try {
      signal.throwIfAborted()
      const path = join(directory, 'document.docx')
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
      return await work(path, directory, file, bytes)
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
      throw failure('OfficeCLI did not complete the full Word batch')
    return result.data.results
  }
  async function verifyRuns(path: string, directory: string, edits: z.infer<typeof editInput>['edits'],
    expected: 'oldText' | 'newText', signal: AbortSignal) {
    const results = await batch(path, directory, edits.map(edit => ({ command: 'get', path: edit.target })), signal)
    const resolved = new Set<string>()
    for (const [index, edit] of edits.entries()) {
      const selection = addressed.safeParse(results[index]!.output)
      const run = selection.success && selection.data.results.length === 1 ? selection.data.results[0] : undefined
      if (run?.type !== 'run' || run.text !== edit[expected])
        throw failure('Word text did not match at ' + edit.target + '. Read the exact text run before editing.')
      if (resolved.has(run.path)) throw failure('Multiple edits point to the same Word text run')
      resolved.add(run.path)
    }
  }
  return {
    id, principal, revision: stableDigest([binary, 'word-attachments-v1']), isCurrent, shareReads: true,
    accessResource(_tool, args) {
      const file = attachment(attachmentId.parse(args.attachmentId))
      return JSON.stringify({ attachmentId: file.id, revision: file.sha256 })
    },
    async verifyResource(_tool, key) {
      const expected = proofInput.parse(JSON.parse(key))
      if (attachment(expected.attachmentId).sha256 !== expected.revision) throw failure('Word attachment revision changed')
    },
    tools: [
      {
        name: 'word_read', effect: 'read',
        description: 'Read a sent Word (.docx) attachment. List the body by offset and limit, or inspect a target path and its descendants. For edits read the exact run text and reuse the attachment revision.',
        inputSchema: z.toJSONSchema(readInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = readInput.parse(args)
          if (input.target ? input.offset !== undefined || input.limit !== undefined : input.depth !== undefined)
            throw failure('Use target and depth for a selection, or offset and limit for the body')
          return withDocument(input.attachmentId, ctx.signal, async (path, directory, file) => {
            const identity = { attachmentId: file.id, name: file.name, revision: file.sha256 }
            if (input.target) {
              const value = addressed.parse(await invoke(['get', path, input.target, '--depth',
                String(input.depth ?? 2), '--json'], directory, ctx.signal))
              if (value.results.length !== 1) throw failure('Word selection is not available')
              return { ...identity, selection: summarize(value.results[0]!, 8000, { count: 32 }) }
            }
            const offset = input.offset ?? 0, limit = input.limit ?? 16
            const page = blockPage.parse(await invoke(['view', path, 'text', '--start',
              String(offset + 1), '--end', String(offset + limit), '--json'], directory, ctx.signal))
            const blocks = page.elements.map(element => summarize(element, 500, { count: 1 }))
            return { ...identity, blocks, total: page.totalElements,
              nextOffset: offset + blocks.length < page.totalElements && blocks.length ? offset + blocks.length : null }
          })
        },
      },
      {
        name: 'word_batch_edit', effect: 'write',
        description: 'Replace the exact old text of multiple text runs in a sent Word attachment. Use the revision and paths from word_read. All edits must match. Returns a downloadable edited copy. Use individual runs for text with different formatting.',
        inputSchema: z.toJSONSchema(editInput, { target: 'draft-7', io: 'input' }) as JsonObject,
        async execute(args: JsonObject, ctx: ToolContext) {
          const input = editInput.parse(args)
          if (ctx.taskId !== owner.assignmentId) throw failure('Only the parent task may publish the Word copy')
          if (new Set(input.edits.map(edit => edit.target)).size !== input.edits.length ||
              input.edits.some(edit => edit.oldText === edit.newText))
            throw failure('Each Word edit must change a distinct text run')
          const source = attachment(input.attachmentId)
          if (source.sha256 !== input.revision) throw failure('Word attachment revision changed. Read it again.')
          const preview: WordPreview = {
            key: ctx.operationId, attachmentId: source.id, name: source.name,
            revision: source.sha256, startedAt: Date.now(), phase: 'applying', edits: input.edits
          }
          host.chat.setWordPreview(owner.assignmentId, preview)
          try {
            const { file, output } = await withDocument(input.attachmentId, ctx.signal, async (path, directory, file, original) => {
              if (file.sha256 !== input.revision) throw failure('Word attachment revision changed. Read it again.')
              await verifyRuns(path, directory, input.edits, 'oldText', ctx.signal)
              await batch(path, directory, input.edits.map(edit => ({
                command: 'set', path: edit.target, props: { text: edit.newText },
              })), ctx.signal)
              const output = retainDocumentParts(original, await readFile(path))
              await writeFile(path, output)
              await verifyRuns(path, directory, input.edits, 'newText', ctx.signal)
              return { file, output }
            })
            ctx.signal.throwIfAborted()
            if (attachment(file.id).sha256 !== file.sha256) throw failure('Word attachment revision changed')
            const name = file.name.slice(0, -5).slice(0, 235) + '-edited.docx'
            const delivery = host.chat.deliverDirect(owner.assignmentId, name, output)
            host.chat.setWordPreview(owner.assignmentId, {
              ...preview, phase: 'applied', deliveryId: delivery.url.split('/').at(-1)!
            })
            return { ...delivery, appliedEdits: input.edits.length, sourceRevision: file.sha256 }
          } catch (error) {
            host.chat.setWordPreview(owner.assignmentId, { ...preview, phase: 'failed' })
            throw error
          }
        },
      },
    ],
  }
}
