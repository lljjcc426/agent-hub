import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { ToolNotExecutedError } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'

type SharedWord = {
  path: string
  conversationId: string
  revision?: string
  priorTextRevisions?: string[]
}
const record = 'shared-word-copy'
const queues = new Map<string, Promise<void>>()

export function sharedWordBusy(path: string) { return queues.has(path) }

export function sharedWord(host: Runtime, conversationId: string, path: string) {
  const row = host.store.get<SharedWord>(record, stableDigest(path))
  return row?.conversationId === conversationId && row.path === path ? row : undefined
}

export function recordSharedWordEdit(host: Runtime, row: SharedWord, before: string, revision: string, textOnly: boolean) {
  const prior = row.revision === before ? row.priorTextRevisions ?? [] : []
  host.store.put(record, stableDigest(row.path), {
    ...row, revision, priorTextRevisions: textOnly ? [...prior.slice(-23), before] : [],
  })
}

export async function createSharedWord(host: Runtime, conversationId: string, name: string, bytes: Buffer, check: () => void) {
  const root = join(await realpath(host.config.stateDir), 'shared-word')
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (await realpath(root) !== root) throw new ToolNotExecutedError('The shared Word directory changed')
  const dir = join(root, randomUUID())
  await mkdir(dir, { mode: 0o700 })
  const stem = basename(name).slice(0, -5).replace(/[\x00-\x1f\x7f]/g, '_').slice(0, 64)
  const path = join(dir, stem + '-shared.docx')
  try {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    check()
    host.store.put(record, stableDigest(path), { path, conversationId })
    return path
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

export async function queueSharedWord<T>(path: string, edit: () => Promise<T>, drained: () => void) {
  const next = (queues.get(path) ?? Promise.resolve()).then(edit)
  const tail = next.then(() => {}, () => {})
  queues.set(path, tail)
  try { return await next }
  finally {
    if (queues.get(path) === tail) {
      queues.delete(path)
      drained()
    }
  }
}

export async function saveSharedWord(path: string, bytes: Buffer, check: () => Promise<void>) {
  const dir = dirname(path)
  const temporary = join(dir, randomUUID() + '.tmp')
  if (await realpath(dir) !== dir) throw new ToolNotExecutedError('The shared Word directory changed')
  await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
  try {
    await check()
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
