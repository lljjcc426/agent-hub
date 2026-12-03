import type { JsonObject, OriginalBodyStore, RunOptions } from '../contracts/index.js'
import { originalPage, resultMetadata } from '../tools/results.js'
import { excerpt } from './registry.js'
import { stableId, type ExecutionLog } from './journal.js'

const chunkSize = 4096
const partKey = (ref: string, index: number) => 'original-part/' + ref + '/' + index

/** The run journal owns authorization metadata even when the host stores the payload elsewhere. */
export class RunOriginals {
  private readonly bodies?: OriginalBodyStore
  constructor(
    private readonly log: ExecutionLog,
    private readonly options: RunOptions,
    private readonly runId: string,
  ) {
    this.bodies = options.resultRetention?.store ?? options.store.originalBodies
  }

  manifest(ref: string) {
    const row = this.log.read('original/' + ref)
    return row && !(typeof row.expiresAt === 'number' && row.expiresAt <= Date.now()) ? row : undefined
  }

  async retain(operationId: string, owner: JsonObject, raw: string, reader: string) {
    const metadata = resultMetadata(raw)
    const ref = stableId('original', operationId, metadata.sha256)
    const { ttlMs, maxBytes } = this.options.resultRetention ?? {}
    const preview = excerpt(raw, 384)
    if (maxBytes !== undefined && metadata.bytes > maxBytes)
      return JSON.stringify({
        retained: false,
        reason: 'original_size_limit',
        maxBytes,
        ...metadata,
        preview,
      })
    const expiresAt = ttlMs === undefined ? undefined : Date.now() + ttlMs
    let characters = 0
    let payload: JsonObject
    if (this.bodies) {
      for (const _ of raw) characters++
      await this.bodies.put(this.options.principal, this.runId, ref, raw, expiresAt)
      payload = { storeId: this.bodies.id }
    } else if (metadata.bytes > 16 * 1024) {
      let parts = 0
      for (const match of raw.matchAll(/[\s\S]{1,4096}/gu)) {
        this.log.commit(partKey(ref, parts++), { text: match[0] })
        characters = (parts - 1) * chunkSize + [...match[0]].length
      }
      payload = { parts }
    } else {
      characters = [...raw].length
      payload = { raw }
    }
    // Both the payload and the authorization manifest must survive for a reference to survive.
    const journal = this.log.durability
    const durability = (['invocation', 'unspecified', 'process', 'durable'] as const).find(
      (lifetime) => lifetime === journal || lifetime === this.bodies?.durability,
    )!
    const receipt = { ...metadata, characters, durability, ...(expiresAt !== undefined && { expiresAt }) }
    this.log.commit('original/' + ref, { ...owner, operationId, ...receipt, ...payload })
    return JSON.stringify({
      retained: true,
      ref,
      ...receipt,
      ...(reader !== 'tool_result' && { reader }),
      preview,
    })
  }

  async page(ref: string, row: JsonObject, args: JsonObject) {
    if (typeof row.raw === 'string') return originalPage(row.raw, args)
    const total = Number(row.characters)
    const offset = Number(args.offset ?? 0)
    if (offset > total) throw new Error('Offset exceeds original length ' + total)
    const end = Math.min(total, offset + Number(args.limit ?? 1024))
    let text: string
    if (row.storeId !== undefined) {
      if (!this.bodies || this.bodies.id !== row.storeId) throw new Error('Original storage unavailable')
      const page = await this.bodies.page(this.options.principal, this.runId, ref, offset, end - offset)
      if (typeof page !== 'string' || [...page].length !== end - offset)
        throw new Error('Original result page is unavailable')
      if (typeof row.expiresAt === 'number' && row.expiresAt <= Date.now()) throw new Error('Original unavailable')
      text = page
    } else {
      // Journals created before body stores were introduced use these same chunk keys.
      let content = ''
      for (let i = Math.floor(offset / chunkSize); i < Math.ceil(end / chunkSize) && offset < end; i++) {
        const value = this.log.read(partKey(ref, i))?.text
        if (typeof value !== 'string') throw new Error('Original result page is unavailable')
        content += value
      }
      text = [...content].slice(offset % chunkSize, (offset % chunkSize) + end - offset).join('')
    }
    return { text, offset, nextOffset: end < total ? end : null }
  }

  async programResult(operationId: string, receipt: string, limit: number) {
    const result = JSON.parse(receipt)
    if (result?.retained !== true || typeof result.ref !== 'string') return result
    const ref = result.ref,
      row = this.manifest(ref)
    // A tool may itself return a handle. Only unwrap a body published by this exact child operation.
    if (!row || (row.operationId ?? ref) !== operationId) return result
    if (Number(row.bytes) > limit) return result
    const page = await this.page(ref, row, { limit: Number(row.characters) })
    return JSON.parse(page.text)
  }
}
