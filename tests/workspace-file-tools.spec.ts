import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  editCommand,
  editInput,
  fileDigest,
  listInput,
  listPage,
  readInput,
  readPage,
  searchFiles,
  searchInput
} from '../src/direct-files.ts'
import { preparePersonalSetup } from '../src/personal-setup.ts'
import { Runtime } from '../src/runtime.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
function directory() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-file-tools-')))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}

it('finds real globs beyond the workbench index and preserves scoped and legacy substring searches', async () => {
  const root = directory()
  mkdirSync(join(root, 'a'))
  for (let i = 0; i < 5001; i++) writeFileSync(join(root, 'a', String(i)), '')
  mkdirSync(join(root, 'src', 'lib'), { recursive: true })
  writeFileSync(join(root, 'src', 'lib', 'z.ts'), 'tail match')
  writeFileSync(join(root, 'src', 'z.ts'), 'root match')
  writeFileSync(join(root, '.env'), 'secret match')
  symlinkSync(join(root, 'src'), join(root, 'linked'))
  const listing = (args: object) => listPage(root, listInput.parse(args))
  const first = await listing({ glob: 'src/**/?.{ts,js}', limit: 1 })
  expect(first).toEqual({ files: ['src/lib/z.ts'], nextOffset: 1, nextCursor:expect.any(String), truncated: false })
  expect((await listing({ glob: 'src/**/?.{ts,js}', cursor:first.nextCursor })).files).toEqual(['src/z.ts'])
  expect((await listing({ glob: 'src/**/?.{ts,js}', offset: first.nextOffset })).files).toEqual(['src/z.ts'])
  expect((await listing({ directory: 'src', pattern: 'lib/' })).files).toEqual(['src/lib/z.ts'])
  expect((await listing({ glob: 'linked/**' })).files).toEqual([])
  expect((await listing({ glob: '.env' })).files).toEqual([])
  const result = await searchFiles(root, searchInput.parse({ query: 'match', glob: '**/*.ts' }))
  expect(result.matches.map((m) => m.path)).toEqual(['src/lib/z.ts', 'src/z.ts'])
}, 20000)

it('searches a large UTF-8 file across chunk and long-line boundaries, without returning matches from binary files', async () => {
  const root = directory()
  const line = 'a'.repeat(65534) + '汉字' + 'z'.repeat(600000)
  writeFileSync(join(root, 'sample.txt'), line + '\r\n尾行汉字\nlast')
  writeFileSync(join(root, 'binary.txt'), Buffer.concat([Buffer.from(line), Buffer.from([0])]))
  writeFileSync(join(root, 'sensitive'), 'hard-linked bytes')
  linkSync(join(root, 'sensitive'), join(root, 'private-link'))
  writeFileSync(join(root, 'invalid.txt'), Buffer.concat([Buffer.from(line), Buffer.from([255])]))
  const results = await searchFiles(root, searchInput.parse({ query: '汉字', glob: '*.txt' }))
  expect(results.matches.map((m) => [m.path, m.line])).toEqual([
    ['sample.txt', 1],
    ['sample.txt', 2]
  ])
  expect(results.matches.every((m) => m.text.length < 400 && m.text.includes('汉字'))).toBe(true)
  expect(results.unreadable).toBe(2)
  const read = (args: object) => readPage(root, readInput.parse({ path: 'sample.txt', ...args }))
  expect(await read({ startLine: 2, lineCount: 1 })).toMatchObject({ text: '尾行汉字\n', nextLine: 3 })
  const page = await read({ startLine: 2, limit: 4 })
  expect(page).toMatchObject({ text: '尾', truncatedLine: true, nextLine: null })
  expect(await read({ offset: page.nextOffset })).toMatchObject({ text: '行汉字\nlast', nextOffset: null })
  expect(await read({ startLine: 999 })).toMatchObject({ text: '', nextLine: null, nextOffset: null })
  await expect(readPage(root, readInput.parse({ path: 'private-link' }))).rejects.toThrow()
})

it('applies batch replacements against one original atomically, and detects conflicting or stale input before replacing', async () => {
  const root = directory(),
    path = 'file.txt'
  const original = 'alpha\n字符\nfinal\n'
  writeFileSync(join(root, path), original)
  const input = {
    path,
    revision: fileDigest(original),
    edits: [
      { oldText: 'alpha', newText: 'final' },
      { oldText: 'final', newText: 'omega' }
    ]
  }
  const command = await editCommand(root, editInput.parse(input))
  const run = (cmd: string) => execFileSync('/bin/sh', ['-c', cmd], { cwd: root, stdio: 'pipe' })
  for (const oldText of ['not present', 'pha']) {
    await expect(
      editCommand(root, editInput.parse({ ...input, edits: [input.edits[0], { oldText, newText: 'bad' }] }))
    ).rejects.toThrow()
    expect(readFileSync(join(root, path), 'utf8')).toBe(original)
  }
  run(command)
  expect(readFileSync(join(root, path), 'utf8')).toBe('final\n字符\nomega\n')
  expect(() => run(command)).toThrow(/Revision conflict/)
  expect(readFileSync(join(root, path), 'utf8')).toBe('final\n字符\nomega\n')
  const create = await editCommand(
    root,
    editInput.parse({ path: 'new.txt', revision: 'new', oldText: '', newText: 'new content' })
  )
  run(create)
  expect(() => run(create)).toThrow()
  expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('new content')
})

it.each([
  { restricted: '', managed: false },
  { restricted: '', managed: true },
  { restricted: 'worker', managed: false },
  { restricted: 'backend', managed: false }
])(
  'exposes working workspace tools only inside the authorized personal Worker ($restricted, $managed)',
  async ({ restricted, managed }) => {
    const root = directory(),
      config = preparePersonalSetup(root).config
    config.execution.workers = [
      { id: 'builder', backend: 'codex', ...(restricted === 'worker' ? { tools: ['resource_read'] } : {}) }
    ]
    if (restricted === 'backend') config.backends.codex!.defaults = { tools: ['resource_read'] }
    if (managed) config.sources[0]!.workspace = { mode: 'directory' }
    let observed = false,
      error: unknown
    const h = new Runtime(config, {
      model: {
        async run(request) {
          const threadId = request.threadId ?? randomUUID(),
            turnId = randomUUID()
          request.onThread?.(threadId)
          if (request.role !== 'worker') return { threadId, turnId, text: '{"reply":""}' }
          try {
            writeFileSync(join(request.cwd, 'notes.txt'), 'one\ntwo\nthree')
            const call = (name: string, args: object) => request.onTool!(name, args, randomUUID())
            if (restricted) {
              expect(request.tools?.some((t) => t.name === 'direct_read')).toBe(false)
              const denied = await call('direct_read', { path: 'notes.txt' })
              expect(denied.success).toBe(false)
              expect(denied.contentItems[0]?.text).toMatch(/disabled|unavailable|not enabled/)
            } else {
              expect(request.tools?.map((t) => t.name)).toEqual(
                expect.arrayContaining([
                  'resource_read',
                  'direct_read',
                  'direct_list',
                  'direct_search',
                  'direct_edit'
                ])
              )
              const read = await call('direct_read', { path: 'notes.txt', startLine: 2, lineCount: 1 })
              expect(JSON.parse(read.contentItems[0]!.text!)).toMatchObject({
                text: 'two\n',
                revision: fileDigest('one\ntwo\nthree')
              })
              const edit = await call('direct_edit', {
                path: 'notes.txt',
                revision: fileDigest('one\ntwo\nthree'),
                edits: [
                  { oldText: 'one', newText: 'first' },
                  { oldText: 'three', newText: 'last' }
                ]
              })
              expect(edit.success, edit.contentItems[0]?.text).toBe(true)
              expect(readFileSync(join(request.cwd, 'notes.txt'), 'utf8')).toBe('first\ntwo\nlast')
              const other = directory(),
                original = request.cwd + '.original'
              writeFileSync(join(other, 'notes.txt'), 'different workspace')
              renameSync(request.cwd, original)
              try {
                symlinkSync(other, request.cwd, 'dir')
                const swapped = await call('direct_read', { path: 'notes.txt' })
                expect(swapped.success).toBe(false)
                expect(swapped.contentItems[0]?.text).not.toContain('different workspace')
              } finally {
                rmSync(request.cwd)
                renameSync(original, request.cwd)
              }
            }
          } catch (e) {
            error = e
          } finally {
            observed = true
          }
          return {
            threadId,
            turnId,
            text: JSON.stringify({
              state: 'waiting',
              summary: 'Read file',
              reply: '',
              question: null,
              handbacks: [],
              appliedChatInputs: []
            })
          }
        }
      }
    })
    cleanups.push(() => h.close())
    const owner = 'owner',
      chat = h.chat.create(owner),
      discussion = 'local:chat:' + chat.id
    h.chat.setApprovalMode(owner, 'full')
    const { runId } = h.chat.send(chat.id, owner, {
      text: 'Use the builder to edit the project notes.',
      clientMessageId: randomUUID()
    })
    const trigger = h.store.triggers.get(runId)!,
      scoped = h.scopes.context(trigger, discussion)
    await h.manager.call(
      { action: 'assign', id: 'builder', text: 'Inspect project notes.', requestId: 'task', revision: 0 },
      { trigger, discussion, scoped }
    )
    await expect
      .poll(
        async () => {
          await h.tick()
          return observed
        },
        { timeout: 12000, interval: 15 }
      )
      .toBe(true)
    if (error) throw error
    expect(h.availableWorkerSpecs().some((t) => t.name === 'direct_read')).toBe(false)
  },
  18000
)
