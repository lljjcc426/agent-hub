import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'
import type { CommunicationBinding } from './communications-auth.ts'
import { object, readAction } from './provider-tool.ts'

const conversation = z.enum(['public_channel', 'private_channel', 'im', 'mpim'])
const category = z.enum(['messages', 'files', 'channels', 'users'])
export const slackQuery = z.strictObject({
  query: z.string().trim().min(1).max(500),
  types: z.array(category).min(1).max(4).optional(),
  conversations: z.array(conversation).min(1).max(4).optional(),
  sort: z.enum(['score', 'timestamp']).optional(),
  limit: z.number().int().min(1).max(20).optional(),
})
export type SlackQuery = z.infer<typeof slackQuery>
export type SlackSearchHit = {
  kind: z.infer<typeof category>
  label: string
  text: string
  permalink?: string
}
export type SlackSearchPage = {
  items: SlackSearchHit[]
  cursor: string | null
  pageLimitReached: boolean
  warnings: string[]
}
const bounded = (value: unknown, limit: number) => (typeof value === 'string' ? value.slice(0, limit) : '')
function sourceLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'slack.com' || url.hostname.endsWith('.slack.com'))
    )
      return url.href
  } catch {
    /* Missing or malformed provider link. The hit can still be displayed. */
  }
}
export function slackSearchTool(api: CommunicationBinding, cursor?: string) {
  const allowed =
    api.options.searchAccess === 'private' ? conversation.options : (['public_channel'] as const)
  const kinds = category.options.filter(
    (kind) => (kind !== 'files' || api.options.searchFiles) && (kind !== 'users' || api.options.searchPeople),
  )
  const schema = slackQuery.extend({
    conversations: z.array(z.enum(allowed)).min(1).max(allowed.length).optional(),
    types: z.array(z.enum(kinds)).min(1).max(kinds.length).optional(),
  })
  return readAction(
    'workspace_search',
    'Search Slack across the authorized workspace. In ordinary chat return the supplied live-view URL as a Markdown link. The user sees live matches there; the chat has no search excerpts. Slack operators like in: and before: work.',
    schema,
    async (args, signal): Promise<SlackSearchPage> => {
      const channels = [...new Set(args.conversations ?? allowed)]
      const types = [...new Set(args.types ?? (['messages'] as const))]
      if (!api.options.searchAccess || api.options.searchAccess === 'none')
        throw new ToolNotExecutedError('Reconnect Slack with the selected search permissions')
      const limit = args.limit ?? 8
      const value = await api.searchSlack(
        {
          query: args.query,
          channel_types: channels,
          content_types: types,
          limit,
          sort: args.sort ?? 'score',
          include_context_messages: false,
          include_message_blocks: false,
          ...(cursor && { cursor }),
        },
        signal,
      )
      const found = object(value.results),
        meta = object(value.response_metadata ?? {})
      const items: SlackSearchHit[] = []
      for (const kind of types) {
        const rows = found[kind] ?? []
        if (!Array.isArray(rows)) throw Error('Invalid Slack search collection')
        for (const raw of rows.slice(0, limit - items.length)) {
          const hit = object(raw)
          const labels = {
            files: hit.title,
            channels: hit.name,
            users: hit.full_name ?? hit.user_id,
            messages: hit.channel_name ?? hit.channel_id,
          }
          const descriptions = {
            files: hit.content,
            channels: hit.topic ?? hit.purpose,
            users: hit.title,
            messages: hit.content,
          }
          const label = bounded(labels[kind], 160),
            text = bounded(descriptions[kind], 1200)
          const permalink = sourceLink(hit.permalink)
          items.push({ kind, label, text, ...(permalink && { permalink }) })
        }
      }
      const warnings = Array.isArray(meta.warnings)
        ? meta.warnings.filter((x): x is string => typeof x === 'string' && /^[a-z_]{1,80}$/.test(x))
        : []
      const next = meta.next_cursor
      if (next !== undefined && (typeof next !== 'string' || next.length > 4096))
        throw Error('Invalid Slack continuation')
      return {
        items,
        cursor: next || null,
        pageLimitReached:
          value.page_limit_reached === true ||
          meta.page_limit_reached === true ||
          warnings.includes('search_page_limit_reached'),
        warnings,
      }
    },
  )
}
