import { z } from 'zod'
import { ToolNotExecutedError, type HarnessTool } from '#roppo-harness'
import { readAction, writeAction } from './provider-tool.ts'
import { gmailAttachments, outlookAttachments } from './mail-attachments.ts'
import type { CommunicationBinding } from './communications-auth.ts'

const id = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_+=/-]+$/)
const count = z.number().int().min(1).max(30).optional()
const cursor = z.string().min(1).max(4096).optional()
const query = z.string().trim().min(1).max(400).optional()
const page = {
  offset: z
    .number()
    .int()
    .min(0)
    .max(8 * 1024 * 1024)
    .optional(),
  length: z.number().int().min(1).max(12000).optional(),
}
const draft = z.strictObject({
  to: z.array(z.email().max(254)).min(1).max(20),
  subject: z
    .string()
    .max(250)
    .regex(/^[^\r\n\0]*$/),
  text: z.string().min(1).max(64000),
})
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
function rows(value: unknown) {
  return Array.isArray(value) ? value.map(obj) : []
}
function fields(value: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.filter((k) => typeof value[k] === 'string').map((k) => [k, str(value[k])]))
}
function textPage(text: string, offset = 0, length = 2400) {
  return {
    text: text.slice(offset, offset + length),
    nextOffset: offset + length < text.length ? offset + length : null,
  }
}
const expectId = (item: Record<string, unknown>, expected: string) => {
  if (item.id !== expected) throw new ToolNotExecutedError('Provider returned a different message')
}
function gmailSummary(item: Record<string, unknown>) {
  const headers = rows(obj(item.payload).headers),
    header = (k: string) => str(headers.find((h) => str(h.name).toLowerCase() === k)?.value)
  return {
    ...fields(item, ['id', 'threadId', 'internalDate', 'snippet']),
    from: header('from'),
    subject: header('subject'),
    date: header('date'),
  }
}
function gmailBody(payload: unknown) {
  const plain: string[] = [],
    html: string[] = [],
    stack = [obj(payload)]
  while (stack.length) {
    const part = stack.pop()!
    if (part.filename) continue
    const type = str(part.mimeType),
      data = obj(part.body).data
    if (typeof data === 'string' && (type === 'text/plain' || type === 'text/html')) {
      const decoded = Buffer.from(data, 'base64url').toString('utf8')
      if (type === 'text/plain') plain.push(decoded)
      else html.push(decoded.replace(/<[^>]{0,3000}>/g, ' '))
    }
    stack.push(...rows(part.parts).reverse())
  }
  return (plain.length ? plain : html).join('\n')
}
function rawDraft(input: z.infer<typeof draft>) {
  const words: string[] = []
  let chunk = ''
  for (const c of input.subject) {
    if (chunk && Buffer.byteLength(chunk + c) > 42) {
      words.push(chunk)
      chunk = ''
    }
    chunk += c
  }
  if (chunk) words.push(chunk)
  const subject = words
    .map((word) => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=')
    .join('\r\n ')
  const text =
    Buffer.from(input.text.replace(/\r\n|\r|\n/g, '\r\n'))
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? ''
  return Buffer.from(
    [
      'To: ' + input.to.join(',\r\n '),
      'Subject: ' + subject,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      text,
    ].join('\r\n'),
  ).toString('base64url')
}
export function gmailTools(api: CommunicationBinding): HarnessTool[] {
  const get = (path: string, params: Record<string, string>, s: AbortSignal) =>
    api.get(path, new URLSearchParams(params), s)
  const tools = [
    ...gmailAttachments(api),
    readAction('labels', 'List Gmail label IDs and names.', z.strictObject({}), async (_, s) => {
      const result = await get('labels', { fields: 'labels(id,name,type)' }, s)
      return { items: rows(result.labels).map((label) => fields(label, ['id', 'name', 'type'])) }
    }),
    readAction(
      'search',
      'Search Gmail with header previews in one metadata batch. Set previews=false for an ID-only page.',
      z.strictObject({ query, label: id.optional(), limit: count, cursor, previews: z.boolean().optional() }),
      async (a, s) => {
        const result = await get(
          'messages',
          {
            maxResults: String(a.limit ?? 10),
            fields: 'nextPageToken,messages(id,threadId)',
            ...(a.query && { q: a.query }),
            ...(a.label && { labelIds: a.label }),
            ...(a.cursor && { pageToken: a.cursor }),
          },
          s,
        )
        const matches = rows(result.messages)
        const items =
          a.previews !== false && matches.length
            ? (
                await api.gmailHeaders(
                  matches.map((m) => str(m.id)),
                  s,
                )
              ).map((m) => (m.unavailable ? { id: str(m.id), unavailable: true } : gmailSummary(m)))
            : matches.map((m) => fields(m, ['id', 'threadId']))
        return { items, cursor: str(result.nextPageToken) || null }
      },
    ),
    readAction(
      'message_get',
      'Read one Gmail message with sender, subject and a bounded text page.',
      z.strictObject({ id, ...page }),
      async (a, s) => {
        const item = await get(
          'messages/' + encodeURIComponent(a.id),
          { format: 'full', fields: 'id,threadId,internalDate,snippet,payload' },
          s,
        )
        expectId(item, a.id)
        return {
          ...gmailSummary(item),
          ...textPage(gmailBody(item.payload) || str(item.snippet), a.offset, a.length),
        }
      },
    ),
    readAction(
      'thread_get',
      'Read a page of messages from a Gmail thread with subjects and previews.',
      z.strictObject({ id, offset: z.number().int().nonnegative().optional(), limit: count }),
      async (a, s) => {
        const result = await get(
          'threads/' + encodeURIComponent(a.id),
          { format: 'metadata', fields: 'id,messages(id,threadId,internalDate,snippet,payload/headers)' },
          s,
        )
        expectId(result, a.id)
        const messages = rows(result.messages),
          start = a.offset ?? 0,
          end = start + (a.limit ?? 10)
        return {
          id: a.id,
          items: messages.slice(start, end).map(gmailSummary),
          nextOffset: end < messages.length ? end : null,
        }
      },
    ),
  ]
  if (api.writeAccess)
    tools.push(
      writeAction(
        'draft_create',
        'Create an unsent Gmail draft for the specified recipients.',
        draft,
        async (a, s) => {
          const result = await api.post('drafts', { message: { raw: rawDraft(a) } }, s)
          if (!str(result.id)) throw Error('Provider did not confirm the draft ID')
          return { draftId: str(result.id) }
        },
      ),
      writeAction(
        'message_send',
        'Send a plain-text Gmail message to the explicitly approved recipients.',
        draft,
        async (a, s) => {
          const result = await api.post('messages/send', { raw: rawDraft(a) }, s)
          if (!str(result.id)) throw Error('Provider did not confirm submission')
          return { messageId: str(result.id), status: 'submitted' }
        },
      ),
      readAction(
        'draft_get',
        'Review a Gmail draft and its message ID before sending.',
        z.strictObject({ draftId: id, ...page }),
        async (a, s) => {
          const d = await get('drafts/' + encodeURIComponent(a.draftId), { format: 'full' }, s)
          expectId(d, a.draftId)
          const message = obj(d.message)
          return {
            draftId: a.draftId,
            messageId: str(message.id),
            ...gmailSummary(message),
            ...textPage(gmailBody(message.payload), a.offset, a.length),
          }
        },
      ),
    )
  return tools
}

function graphCursor(next: unknown, path: string) {
  if (typeof next !== 'string') return null
  const link = new URL(next)
  if (
    link.origin !== 'https://graph.microsoft.com' ||
    decodeURIComponent(link.pathname) !== decodeURIComponent('/v1.0/me' + path)
  )
    throw Error('Unexpected Graph continuation')
  for (const key of ['$skiptoken', '$skip']) {
    const value = link.searchParams.get(key)
    if (value) return key + '=' + value
  }
  throw Error('Unsupported Graph continuation')
}
function graphSummary(item: Record<string, unknown>) {
  return {
    ...fields(item, [
      'id',
      'subject',
      'conversationId',
      'receivedDateTime',
      'webLink',
      'bodyPreview',
      'changeKey',
    ]),
    from: str(obj(obj(item.from).emailAddress).address),
  }
}
const graphSelect = 'id,subject,conversationId,receivedDateTime,webLink,bodyPreview,from,changeKey'
export function outlookTools(api: CommunicationBinding): HarnessTool[] {
  const get = (path: string, params: Record<string, string>, s: AbortSignal) =>
    api.get(path, new URLSearchParams(params), s, {
      Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
    })
  const tools = [
    ...outlookAttachments(api),
    readAction(
      'attachments_list',
      'List attachment IDs, names and sizes for one Outlook message.',
      z.strictObject({ messageId: id, limit: count, cursor }),
      async (a, s) => {
        const path = '/messages/' + encodeURIComponent(a.messageId) + '/attachments'
        const result = await get(
          path,
          {
            $select: 'id,name,size,contentType,isInline',
            $top: String(a.limit ?? 10),
            ...continuation(a.cursor),
          },
          s,
        )
        return {
          items: rows(result.value).map((row) => ({
            ...fields(row, ['id', 'name', 'contentType']),
            size: Number(row.size) || 0,
            isInline: row.isInline === true,
          })),
          cursor: graphCursor(result['@odata.nextLink'], path),
        }
      },
    ),
    readAction(
      'thread_get',
      'Read a page of Outlook messages for one exact conversation ID.',
      z.strictObject({ conversationId: id, limit: count, cursor }),
      async (a, s) => {
        const result = await get(
          '/messages',
          {
            $select: graphSelect,
            $filter: "conversationId eq '" + a.conversationId + "'",
            $top: String(a.limit ?? 10),
            ...continuation(a.cursor),
          },
          s,
        )
        const items = rows(result.value)
        if (items.some((row) => row.conversationId !== a.conversationId))
          throw new ToolNotExecutedError('Outlook returned another conversation')
        return { items: items.map(graphSummary), cursor: graphCursor(result['@odata.nextLink'], '/messages') }
      },
    ),
    readAction(
      'folders',
      'List a page of mail folders in the connected Outlook mailbox.',
      z.strictObject({ limit: count, cursor }),
      async (a, s) => {
        const path = '/mailFolders'
        const result = await get(
          path,
          {
            $select: 'id,displayName,totalItemCount',
            $top: String(a.limit ?? 20),
            ...continuation(a.cursor),
          },
          s,
        )
        return {
          items: rows(result.value).map((row) => fields(row, ['id', 'displayName'])),
          cursor: graphCursor(result['@odata.nextLink'], path),
        }
      },
    ),
    readAction(
      'search',
      'Search Outlook mail or list recent messages, optionally in a single folder. Returns headers and bounded previews.',
      z.strictObject({ query, folder: id.optional(), limit: count, cursor }),
      async (a, s) => {
        const path = a.folder ? '/mailFolders/' + encodeURIComponent(a.folder) + '/messages' : '/messages'
        const result = await get(
          path,
          {
            $select: graphSelect,
            $top: String(a.limit ?? 10),
            ...(a.query && { $search: JSON.stringify(a.query) }),
            ...continuation(a.cursor),
          },
          s,
        )
        return {
          items: rows(result.value).map(graphSummary),
          cursor: graphCursor(result['@odata.nextLink'], path),
        }
      },
    ),
    readAction(
      'message_get',
      'Read an Outlook message and page its text.',
      z.strictObject({ id, ...page }),
      async (a, s) => {
        const result = await get(
          '/messages/' + encodeURIComponent(a.id),
          { $select: graphSelect + ',body,isDraft,toRecipients' },
          s,
        )
        expectId(result, a.id)
        return {
          ...graphSummary(result),
          isDraft: result.isDraft === true,
          to: rows(result.toRecipients).map((x) => str(obj(x.emailAddress).address)),
          ...textPage(str(obj(result.body).content), a.offset, a.length),
        }
      },
    ),
  ]
  if (api.writeAccess)
    tools.push(
      writeAction(
        'draft_create',
        'Create an unsent Outlook draft with a plain text body.',
        draft,
        async (a, s) => {
          const item = await api.post(
            '/messages',
            {
              subject: a.subject,
              body: { contentType: 'Text', content: a.text },
              toRecipients: a.to.map((address) => ({ emailAddress: { address } })),
            },
            s,
          )
          if (!str(item.id) || !str(item.changeKey)) throw Error('Provider did not confirm the draft')
          return { draftId: str(item.id), changeKey: str(item.changeKey) }
        },
      ),
      writeAction(
        'message_send',
        'Submit a plain-text Outlook message for delivery to the explicitly approved recipients.',
        draft,
        async (a, s) => {
          await api.post(
            '/sendMail',
            {
              message: {
                subject: a.subject,
                body: { contentType: 'Text', content: a.text },
                toRecipients: a.to.map((address) => ({ emailAddress: { address } })),
              },
              saveToSentItems: true,
            },
            s,
          )
          return { status: 'accepted_for_delivery' }
        },
      ),
    )
  return tools
}
function continuation(cursor?: string): Record<string, string> {
  if (!cursor) return {}
  const match = /^(\$skip|\$skiptoken)=(.+)$/s.exec(cursor)
  if (!match || (match[1] === '$skip' && !/^\d+$/.test(match[2]!)))
    throw new ToolNotExecutedError('Invalid Outlook cursor')
  return { [match[1]!]: match[2]! }
}
