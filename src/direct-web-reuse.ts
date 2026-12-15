import { isWebReadTool } from './connector-read-grants.ts'
import type { ToolResult } from './chat-permissions.ts'
import type { ModelRequest } from './model.ts'
import { bodyDigest, stableDigest } from './sources.ts'
import { resultWebActivity, webReadCheck } from './web-activity.ts'

type View = 'compact' | 'full' | undefined
type Entry = { text: string; check?: () => Promise<void> }
type Version = { digest?: string; normal?: Entry; compact?: Entry }
type Fetch = () => Promise<{ raw: ToolResult; shown: ToolResult; retain: () => Promise<string> }>

function identity(request: ModelRequest, name: string, args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return
  if (name === 'connector_tool_call') {
    const { requestId, ...input } = args as Record<string, unknown>
    if (
      input.connection !== 'web-search' ||
      typeof input.tool !== 'string' ||
      !isWebReadTool(input.tool) ||
      typeof requestId !== 'string' ||
      !request.isReadOnlyTool?.(name, args)
    )
      return
    // Let the journal handle claimed IDs. Replaying an old operation must
    // neither bypass its fingerprint check nor promote an old receipt to latest.
    if (request.hasDirectConnectorReceipt?.(requestId)) return
    // Only ignore the envelope ID. Nested arguments are opaque.
    return stableDigest([name, input])
  }
  if (name === 'direct_connector_read' || isWebReadTool(name)) return stableDigest([name, args])
}

// A tool call can succeed while one page or one search engine reports a
// failure. Keep genuinely empty searches, but let partial requests retry.
function reusableEvidence(result: ToolResult) {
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
  let data: unknown
  try {
    data = JSON.parse(item.text)
  } catch {
    return
  }
  const complete = (row: unknown): row is Record<string, unknown> =>
    !!row &&
    typeof row === 'object' &&
    !Array.isArray(row) &&
    !('error' in row && row.error != null) &&
    (!('status' in row) || row.status === 'ok')
  if (!complete(data)) return
  const rows = kind === 'read' ? data.pages : data.queries
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some(
      row =>
        !complete(row) || (kind === 'read' ? row.cache === 'stale' || !Array.isArray(row.paragraphs) : typeof row.query !== 'string'),
    )
  )
    return
  const digest = bodyDigest(item.text)
  if (
    kind === 'read' &&
    !('roppoReuse' in data) &&
    rows.some(page => typeof page.snapshot === 'string' && Number.isSafeInteger(page.next_start))
  ) {
    // A passage citation links to a source. It is not a retained result ID.
    return { digest, page: data }
  }
  return { digest }
}

/** One surface belongs to one activation. No cross-agent or cross-turn lookup. */
export class DirectWebReads {
  private readonly versions = new Map<string, Version>()

  constructor(
    private readonly request: ModelRequest,
    private readonly reader: string | undefined,
  ) {}

  invalidate(name: string, args: unknown) {
    const key = identity(this.request, name, args)
    if (key) this.versions.delete(key)
  }

  async run(name: string, args: unknown, view: View, id: string, fetch: Fetch): Promise<ToolResult> {
    const key = identity(this.request, name, args)
    if (!key) return (await fetch()).shown
    const previous = this.versions.get(key)
    const mode = view === 'compact' ? 'compact' : 'normal'
    const hit = view !== 'full' && previous?.[mode]
    if (hit) {
      this.request.signal?.throwIfAborted()
      try {
        await hit.check?.()
        this.request.signal?.throwIfAborted()
        if (this.versions.get(key) === previous)
          return { success: true, contentItems: [{ type: 'inputText', text: hit.text }] }
      } catch {
        // The normal tool path decides whether a changed binding is still usable.
        this.request.signal?.throwIfAborted()
      }
    }

    // Invalidate every old view BEFORE dispatch. A failure or a late completion
    // must never restore it. The slot itself identifies the latest dispatch.
    const next: Version = {}
    this.versions.delete(key)
    if (this.versions.size >= 128) this.versions.delete(this.versions.keys().next().value!)
    this.versions.set(key, next)
    try {
      const { raw, shown, retain } = await fetch()
      if (this.versions.get(key) !== next || !shown.success) return shown
      const evidence = reusableEvidence(raw)
      let text = shown.contentItems[0]?.text
      if (!evidence || !text) return shown
      const { digest, page } = evidence
      if (Buffer.byteLength(text) > 1024) {
        if (!this.reader) return shown
        // Never parse a resource ID from page text. Use only a host-issued receipt.
        let resource: string
        try {
          resource = await retain()
        } catch {
          return shown
        }
        if (this.versions.get(key) !== next) return shown
        text = JSON.stringify({
          status: 'duplicate_evidence',
          tool: name,
          duplicateOfCallId: id,
          resource,
          notice:
            `Same evidence. Use ${this.reader} with resource ${resource} for the original, ` +
            'or webView:"full"' +
            (name === 'connector_tool_call' ? ' and a new requestId' : '') +
            ' for a new read.',
        })
      } else if (page && shown === raw) {
        text = JSON.stringify({
          ...page,
          roppoReuse:
            'Reused inline. For more paragraphs use sources=[snapshot] and start=next_start. The cite links are for attribution.',
        })
      }
      if (previous?.digest === digest) Object.assign(next, previous)
      next.digest = digest
      next[mode] = { text, check: webReadCheck(raw) }
      return shown
    } finally {
      if (!next.digest && this.versions.get(key) === next) this.versions.delete(key)
    }
  }
}
