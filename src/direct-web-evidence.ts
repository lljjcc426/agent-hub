import { namedWebRead, type WebReadTool } from './connector-read-grants.ts'
import type { ProductConnectorReceipt } from './connector-records.ts'
import type { Runtime } from './runtime.ts'
import type { WorkItem } from './work.ts'

type Passage = { snapshot: string; title: string; scope: string; p: number[]; stale?: true }
type Search = { query: string; status: string; unavailable?: string[]; pending?: string[] }
export type WebEvidence = { read?: Passage[]; searched?: Search[] }

const scopes = new Set(['full_text','abstract','metadata','web_page'])
const statuses = new Set(['ok','empty','partial','unavailable'])
const compact = (text: unknown, n: number) => {
  if (typeof text !== 'string') return ''
  const value = text.replace(/\s+/g,' ').trim()
  return value.length > n ? value.slice(0,n).replace(/[\uD800-\uDBFF]$/,'')+'…' : value
}
const engineName = (v:unknown): v is string => typeof v==='string' && /^[a-z0-9_-]{1,30}$/i.test(v)

/** Only after report authorization. Reconstruct a small recent index, never transfer
 * the receipt, tool outputs, permission tokens or a capability to read as its author.
 * Each snapshot denotes historical content. Reopening it uses the recipient's grant.
 */
export function webEvidence(host: Runtime, source: WorkItem, reader: WorkItem,
  allowed: (name: WebReadTool) => boolean): WebEvidence | undefined {
  const grants = new Map<WebReadTool,string>()
  for (const grant of source.connectorReads ?? []) {
    const name = namedWebRead(grant)
    if (name && grant.revision && allowed(name) &&
        reader.connectorReads?.some(r=>namedWebRead(r)===name && r.revision===grant.revision))
      grants.set(name,grant.revision)
  }
  if (!grants.size) return
  const read = new Map<string, Passage>()
  const searched = new Map<string, Search>()
  const latest = new Map<string,string>()
  const statement = host.store.db.prepare(`SELECT body FROM records WHERE kind='tool-receipt'
    AND json_extract(body,'$.connection')='web-search' AND json_extract(body,'$.state')='complete'
    AND json_extract(body,'$.ticketId')=? AND json_extract(body,'$.agentId')=?
    AND json_extract(body,'$.tool')=? ORDER BY rowid DESC LIMIT 8`)
  for (const [tool,revision] of grants) {
    for (const record of statement.iterate(source.ticketId,source.id,tool)) {
      const receipt = JSON.parse(String(record.body)) as ProductConnectorReceipt
      if (receipt.revision !== revision || host.memory.cleanup.blocked('tool-receipt',receipt.id,receipt)) continue
      const result = receipt.result as { isError?:boolean; withheld?:boolean; content?:{type:string;text?:string}[] } | undefined
      const item = result?.content?.[0]
      if (result?.isError || result?.withheld || item?.type!=='text' || typeof item.text!=='string') continue
      let data
      try { data = JSON.parse(item.text) } catch { continue }
      if (data?.error || (data?.status && data.status!=='ok' && data.status!=='partial')) continue
      if (tool==='web_search' && Array.isArray(data?.queries)) {
        for (const q of data.queries.slice(0,16)) {
          const query = compact(q?.query,90)
          if (!query || searched.has(query) || !statuses.has(q.status)) continue
          const unavailable = Array.isArray(q.unavailable_engines) ?
            q.unavailable_engines.filter(engineName).slice(0,4) : []
          const pending = Object.keys(q.issues ?? {}).filter(name=>
            engineName(name) && q.issues[name]?.kind==='pending').slice(0,4)
          searched.set(query,{query,status:q.status,...(unavailable.length && {unavailable}),...(pending.length && {pending})})
          if (searched.size===3) break
        }
        if (searched.size===3) break
      }
      if (tool==='web_read' && Array.isArray(data?.pages)) {
        for (const page of data.pages.slice(0,8)) {
          const id = page?.snapshot
          if (page?.error || typeof id!=='string' || !/^s_[0-9a-f]{32}$/.test(id) ||
              typeof page.url!=='string' || !Array.isArray(page.paragraphs)) continue
          if (latest.has(page.url) && latest.get(page.url)!==id) continue
          latest.set(page.url,id)
          if (!read.has(id) && read.size>=3) continue
          const row: Passage = read.get(id) ?? {snapshot:id,title:compact(page.title,70),
            scope:scopes.has(page.content_scope) ? page.content_scope : 'unknown',p:[],
            ...(page.cache==='stale' && {stale:true})}
          for (const block of page.paragraphs.slice(0,16)) {
            if (row.p.length>=8) break
            if (Number.isSafeInteger(block?.p) && block.p>0 && typeof block.text==='string' &&
                block.text.trim() && !row.p.includes(block.p)) row.p.push(block.p)
          }
          if (row.p.length) read.set(id,row)
        }
      }
    }
  }
  if (!read.size && !searched.size) return
  return {...(read.size && {read:[...read.values()]}),...(searched.size && {searched:[...searched.values()]})}
}
