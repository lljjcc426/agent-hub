import { randomUUID } from 'node:crypto'
import { ToolNotExecutedError } from '#roppo-harness'

/** Gmail's batch endpoint accepts nested requests. Generate only read-only requests for the bound mailbox. */
export function gmailHeaderBatch(ids: string[]) {
  if (!ids.length || ids.length > 30 || ids.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id)))
    throw new ToolNotExecutedError('Invalid Gmail message id list')
  const boundary = 'roppo-' + randomUUID()
  const params = new URLSearchParams({
    format: 'metadata',
    fields: 'id,threadId,internalDate,snippet,payload/headers',
  })
  for (const h of ['From', 'Subject', 'Date']) params.append('metadataHeaders', h)
  const requests = ids
    .map((id, i) =>
      [
        '--' + boundary,
        'Content-Type: application/http',
        'Content-ID: <item-' + i + '>',
        '',
        'GET /gmail/v1/users/me/messages/' + id + '?' + params + ' HTTP/1.1',
        '',
        '',
        '',
      ].join('\r\n'),
    )
    .join('')
  return { type: 'multipart/mixed; boundary=' + boundary, body: requests + '--' + boundary + '--\r\n' }
}
export function parseGmailHeaderBatch(type: string, raw: string, ids: string[]) {
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type)
  const boundary = match?.[1] ?? match?.[2]
  if (!boundary || boundary.length > 128 || /[\r\n]/.test(boundary))
    throw Error('Invalid Gmail batch boundary')
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const parts: string[] = []
  let current: string[] | undefined
  for (const line of lines) {
    if (line === '--' + boundary || line === '--' + boundary + '--') {
      if (current) parts.push(current.join('\n'))
      if (line.endsWith('--')) break
      current = []
    } else current?.push(line)
  }
  if (parts.length !== ids.length) throw Error('Incomplete Gmail batch response')
  const results = new Map<number, Record<string, unknown>>()
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf('\n\n'),
      head = part.slice(0, separator)
    const contentId = /^Content-ID:\s*<response-item-(\d+)>\s*$/im.exec(head)
    const key = contentId ? Number(contentId[1]) : index
    if (results.has(key) || !ids[key]) throw Error('Unexpected Gmail batch correlation')
    const http = part.slice(separator + 2),
      status = /^HTTP\/1\.\d (\d{3})\b/.exec(http)?.[1]
    if (status === '403' || status === '404') {
      results.set(key, { id: ids[key], unavailable: true })
      continue
    }
    if (status === '429') throw new ToolNotExecutedError('Gmail rate limited the metadata batch')
    if (status !== '200') throw Error('Gmail metadata batch failed')
    const body = JSON.parse(http.slice(http.indexOf('\n\n') + 2))
    if (body?.id !== ids[key]) throw Error('Gmail batch returned another resource')
    results.set(key, body)
  }
  return ids.map((_, i) => results.get(i)!)
}
