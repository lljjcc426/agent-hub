import type { ToolResult } from './chat-permissions.ts'
import { protocolBytes } from './context-budget.ts'
import { resultWebActivity } from './web-activity.ts'

type Row = Record<string, unknown>
type Kind = 'search' | 'read'
type View = 'compact' | 'full'
const kindByResult = new WeakMap<object, Kind>()
export const webEvidenceKind = (result: object) => kindByResult.get(result)
const row = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const rows = (value: unknown): value is Row[] => Array.isArray(value) && value.every(row)
const maxWebBytes = 12 * 1024
const snippet = (text: string) => {
  const prefix = text.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '')
  return prefix.length < text.length ? prefix + '…' : text
}

// Shorten search snippets only. Preserve query errors, source and citation
// anchors, negative matches and every fetched paragraph verbatim.
function compact(data: Row, kind: Kind): Row | undefined {
  if (kind === 'search' && rows(data.candidates)) {
    const candidates = data.candidates.map(({ engines, ...item }) =>
      typeof item.snippet === 'string' ? { ...item, snippet: snippet(item.snippet) } : item,
    )
    return { ...data, candidates }
  }
  if (kind === 'read' && rows(data.pages)) {
    return { ...data, pages: data.pages.map(({ cache, elapsed_ms, reader, ...page }) => cache === 'stale' ? {...page,cache} : page) }
  }
}

/** Invoked only for an oversized hosted result, after retaining the original.
 * The connector mark is host-owned. A lookalike payload cannot opt itself in. */
export function webPreview(result: ToolResult, budget: number, view?: View) {
  const kind = resultWebActivity(result)?.kind
  const [item] = result.contentItems
  if (
    !kind ||
    !result.success ||
    result.permission ||
    result.contentItems.length !== 1 ||
    item?.type !== 'inputText' ||
    !item.text
  )
    return
  const limit = Math.min(maxWebBytes, budget)
  const fits = protocolBytes(result) <= limit
  if (view === 'full' && !fits) return
  return (resource: string, reader: string) => {
    let shown = result
    if (!fits || view === 'compact') {
      const data = JSON.parse(item.text!) as Row
      if ('roppoOriginal' in data) return
      const fields = compact(data, kind)
      if (!fields) return
      const roppoOriginal = {
        resource,
        reader,
        omitted:
          kind === 'search' ? 'engines and snippet tails beyond 120 UTF-16 units' : 'reader, non-stale cache, elapsed_ms',
      }
      const text = JSON.stringify({ ...fields, roppoOriginal })
      const reduced: ToolResult = { success: true, contentItems: [{ type: 'inputText', text }] }
      if (protocolBytes(reduced) < protocolBytes(result)) shown = reduced
      if (protocolBytes(shown) > limit) return
    }
    // Explicit close reading pins this call. Only web results can be indexed.
    const projection = { ...shown }
    if (view !== 'full') kindByResult.set(projection, kind)
    return projection
  }
}

const indexes = new WeakMap<ToolResult, { callId: string; value: string | null }>()
/** Compact prior evidence only on the model wire. Never infer attribution from
 * an arbitrary tool's JSON. The effect, original message and receipt stay intact. */
export function webIndex(result: ToolResult, kind: Kind, callId: string) {
  const cached = indexes.get(result)
  if (cached?.callId === callId) return cached.value
  const source = result.contentItems[0]?.text
  if (!source || !result.success || result.contentItems.length !== 1) return
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch {
    return
  }
  if (!row(data)) return
  let entries
  if (kind === 'search' && rows(data.candidates)) {
    entries = data.candidates.map(({ snippet, engines, ...entry }) => entry)
  } else if (kind === 'read' && rows(data.pages)) {
    entries = data.pages.map(({ paragraphs, cache, elapsed_ms, reader, ...entry }) => ({
      ...entry,
      ...(cache === 'stale' && {cache}),
      ...(rows(paragraphs)
        ? {
            paragraphs: paragraphs.map(({ text, ...anchor }) => ({
              ...anchor,
              // Never quote a truncated fragment as evidence. Keep complete short
              // passages and the anchors of long ones, including uncited passages.
              ...(typeof text === 'string' && Buffer.byteLength(text) <= 160 ? { text } : { omitted: true }),
            })),
          }
        : { paragraphs }),
    }))
  } else return
  // Carry partial failures and extension fields even when entries are indexed.
  const { pages, candidates, queries, roppoOriginal, ...extra } = data
  const index = JSON.stringify({
    status: 'evidence_index',
    kind,
    entries,
    queries,
    roppoOriginal,
    ...(Object.keys(extra).length ? { metadata: extra } : {}),
    callId,
    notice: 'Shown passages are verbatim. Use backend_recall with callId for omitted evidence or missing context.',
  })
  const value = Buffer.byteLength(index) < Buffer.byteLength(source) ? index : null
  indexes.set(result, { callId, value })
  return value
}
