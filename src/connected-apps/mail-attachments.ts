import { ToolNotExecutedError } from '#roppo-harness'
import { z } from 'zod'
import type { CommunicationBinding } from './communications-auth.ts'
import { object, readAction, select } from './provider-tool.ts'

const id = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[A-Za-z0-9_+=/-]+$/)
const page = {
  offset: z.number().int().nonnegative().default(0),
  length: z.number().int().min(1).max(12000).default(2400),
}
const refuse = () => new ToolNotExecutedError('Choose a UTF-8 text attachment from this message.')
function text(data: unknown, offset: number, length: number) {
  if (typeof data !== 'string' || !/^[a-zA-Z0-9_+/=-]*$/.test(data)) throw refuse()
  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(data, 'base64url'))
  } catch {
    throw refuse()
  }
  if (/[\u0000-\u0008\u000e-\u001f]/.test(decoded)) throw refuse()
  return {
    text: decoded.slice(offset, offset + length),
    nextOffset: offset + length < decoded.length ? offset + length : null,
  }
}
function mimeParts(payload: unknown) {
  const pending = [object(payload)],
    parts = []
  while (pending.length) {
    const part = pending.pop()!
    if (part.filename) parts.push(part)
    if (Array.isArray(part.parts)) pending.push(...part.parts.map(object).reverse())
  }
  return parts
}
export function gmailAttachments(api: CommunicationBinding) {
  const getParts = async (messageId: string, s: AbortSignal) => {
    const m = await api.get(
      'messages/' + encodeURIComponent(messageId),
      new URLSearchParams({ format: 'full', fields: 'id,payload' }),
      s,
    )
    if (m.id !== messageId) throw new ToolNotExecutedError('Gmail returned another message')
    return mimeParts(m.payload)
  }
  return [
    readAction(
      'attachments_list',
      'List attachment names, MIME types and part IDs for a Gmail message.',
      z.strictObject({ messageId: id, offset: z.number().int().nonnegative().default(0) }),
      async (a, s) => {
        const parts = await getParts(a.messageId, s),
          end = a.offset + 20
        return {
          items: parts
            .slice(a.offset, end)
            .map((p) => ({
              ...select(p, ['filename', 'mimeType', 'partId']),
              bytes: object(p.body).size ?? null,
            })),
          nextOffset: end < parts.length ? end : null,
        }
      },
    ),
    readAction(
      'attachment_text',
      'Read a UTF-8 attachment in pages using its message ID and listed MIME part ID.',
      z.strictObject({
        messageId: id,
        partId: z
          .string()
          .regex(/^\d+(?:\.\d+)*$/)
          .max(120),
        ...page,
      }),
      async (a, s) => {
        const part = (await getParts(a.messageId, s)).find((p) => p.partId === a.partId)
        if (!part) throw refuse()
        const body = object(part.body)
        let data: typeof body.data | undefined = body.data
        if (typeof body.attachmentId === 'string' && body.attachmentId) {
          const r = await api.get(
            'messages/' +
              encodeURIComponent(a.messageId) +
              '/attachments/' +
              encodeURIComponent(body.attachmentId),
            new URLSearchParams(),
            s,
          )
          data = typeof r.data === 'string' ? r.data : undefined
        }
        return { ...select(part, ['filename', 'mimeType']), ...text(data, a.offset, a.length) }
      },
    ),
  ]
}
export function outlookAttachments(api: CommunicationBinding) {
  const path = (messageId: string) => '/messages/' + encodeURIComponent(messageId) + '/attachments'
  return [
    readAction(
      'attachment_text',
      'Read a UTF-8 Outlook file attachment in pages by message ID and attachment ID.',
      z.strictObject({ messageId: id, attachmentId: id, ...page }),
      async (a, s) => {
        const file = await api.get(
          path(a.messageId) + '/' + encodeURIComponent(a.attachmentId),
          new URLSearchParams(),
          s,
        )
        if (file.id !== a.attachmentId || file['@odata.type'] !== '#microsoft.graph.fileAttachment')
          throw refuse()
        return { name: String(file.name ?? ''), ...text(file.contentBytes, a.offset, a.length) }
      },
    ),
  ]
}
