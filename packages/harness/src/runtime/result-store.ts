import type { JsonObject } from '../contracts/index.js'
import { originalPage, resultMetadata } from '../tools/results.js'
import { excerpt } from './registry.js'
import type { ExecutionLog } from './journal.js'

const chunkSize = 4096
const partKey = (ref: string, index: number) => 'original-part/' + ref + '/' + index
/** Publish the manifest last. A partially stored original never becomes addressable. */
export function retainOriginal(log: ExecutionLog, ref: string, owner: JsonObject, raw: string): string {
  const metadata = resultMetadata(raw)
  let characters = 0,
    parts = 0
  if (metadata.bytes > 16 * 1024) {
    for (const match of raw.matchAll(/[\s\S]{1,4096}/gu)) {
      log.commit(partKey(ref, parts++), { text: match[0] })
      characters = (parts - 1) * chunkSize + [...match[0]].length
    }
  } else characters = [...raw].length
  log.commit('original/' + ref, { ...owner, ...metadata, characters, ...(parts ? { parts } : { raw }) })
  return JSON.stringify({ retained: true, ref, ...metadata, characters, preview: excerpt(raw, 384) })
}
function part(log: ExecutionLog, ref: string, index: number) {
  const value = log.read(partKey(ref, index))?.text
  if (typeof value !== 'string') throw new Error('Original result page is unavailable')
  return value
}
export function retainedPage(log: ExecutionLog, ref: string, row: JsonObject, args: JsonObject) {
  if (typeof row.raw === 'string') return originalPage(row.raw, args)
  const total = Number(row.characters),
    offset = Number(args.offset ?? 0)
  if (offset > total) throw new Error('Offset exceeds original length ' + total)
  const end = Math.min(total, offset + Number(args.limit ?? 1024))
  const startPart = Math.floor(offset / chunkSize)
  let content = ''
  for (let i = startPart; i < Math.ceil(end / chunkSize) && offset < end; i++) content += part(log, ref, i)
  return {
    text: [...content].slice(offset % chunkSize, (offset % chunkSize) + end - offset).join(''),
    offset,
    nextOffset: end < total ? end : null,
  }
}
export function programResult(log: ExecutionLog, ref: string, receipt: string, limit: number) {
  const row = log.read('original/' + ref)
  if (!row || Number(row.bytes ?? Buffer.byteLength(String(row.raw))) > limit) return JSON.parse(receipt)
  if (typeof row.raw === 'string') return JSON.parse(row.raw)
  const chunks = []
  for (let i = 0; i < Number(row.parts); i++) chunks.push(part(log, ref, i))
  return JSON.parse(chunks.join(''))
}
