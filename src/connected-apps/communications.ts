import { z } from 'zod'
import { ToolNotExecutedError, type HarnessTool, type Json, type JsonObject } from '#roppo-harness'
import { stableDigest } from '../sources.ts'
import {
  CommunicationAccounts,
  type CommunicationApp,
  type CommunicationBinding,
} from './communications-auth.ts'
import { slackSearchTool } from './slack-search.ts'
import { outlookCalendar } from './outlook-calendar.ts'
import { gmailTools, outlookTools } from './communications-mail.ts'
import { readAction, writeAction, object, select } from './provider-tool.ts'
import type { AppConnection } from './contract.ts'

const channel = z.string().regex(/^[CG][A-Z0-9]{2,30}$/)
const timestamp = z.string().regex(/^\d{1,15}\.\d{1,9}$/)
const page = {
  limit: z.number().int().min(1).max(15).optional(),
  cursor: z.string().min(1).max(2048).optional(),
}
const content = z.string().trim().min(1).max(4000)
function slackTools(api: CommunicationBinding): HarnessTool[] {
  async function read(method: string, query: Record<string, string>, signal: AbortSignal) {
    const result = await api.get(method, new URLSearchParams(query), signal)
    const meta = result.response_metadata ? object(result.response_metadata) : {}
    return { result, cursor: (typeof meta.next_cursor === 'string' && meta.next_cursor) || null }
  }
  function message(raw: unknown) {
    const row = object(raw),
      text = String(row.text ?? '')
    return {
      ...select(row, ['ts', 'thread_ts', 'user', 'reply_count']),
      text: text.slice(0, 1200),
      truncated: text.length > 1200,
    }
  }
  const tools = [
    readAction(
      'channels',
      'List joined public and private Slack channels.',
      z.strictObject(page),
      async (a, s) => {
        const { result, cursor } = await read(
          'users.conversations',
          {
            types: 'public_channel,private_channel',
            exclude_archived: 'true',
            limit: String(a.limit ?? 15),
            ...(a.cursor && { cursor: a.cursor }),
          },
          s,
        )
        if (!Array.isArray(result.channels)) throw Error('Invalid Slack channel list')
        return { items: result.channels.map((c) => select(object(c), ['id', 'name', 'is_private'])), cursor }
      },
    ),
    readAction(
      'channel_history',
      'Read one channel history page. Filter its messages by text or control the time range. Continue with cursor for older matches.',
      z.strictObject({
        channel,
        ...page,
        contains: z.string().trim().min(1).max(240).optional(),
        oldest: timestamp.optional(),
        latest: timestamp.optional(),
      }),
      async (a, s) => {
        const { result, cursor } = await read(
          'conversations.history',
          {
            channel: a.channel,
            limit: String(a.limit ?? 10),
            ...(a.cursor && { cursor: a.cursor }),
            ...(a.oldest && { oldest: a.oldest }),
            ...(a.latest && { latest: a.latest }),
          },
          s,
        )
        if (!Array.isArray(result.messages)) throw Error('Invalid Slack history')
        const term = a.contains?.toLowerCase()
        const rows = term
          ? result.messages.filter((row) =>
              String(object(row).text ?? '')
                .toLowerCase()
                .includes(term),
            )
          : result.messages
        return { items: rows.map(message), cursor }
      },
    ),
    readAction(
      'thread_get',
      'Read a page of replies to a Slack thread by channel and parent timestamp.',
      z.strictObject({ channel, ts: timestamp, ...page }),
      async (a, s) => {
        const { result, cursor } = await read(
          'conversations.replies',
          {
            channel: a.channel,
            ts: a.ts,
            limit: String(a.limit ?? 10),
            ...(a.cursor && { cursor: a.cursor }),
          },
          s,
        )
        if (!Array.isArray(result.messages)) throw Error('Invalid Slack thread')
        return { items: result.messages.map(message), cursor }
      },
    ),
    readAction(
      'message_get',
      'Read a bounded plain-text page of one Slack channel message by timestamp.',
      z.strictObject({
        channel,
        ts: timestamp,
        offset: z.number().int().nonnegative().optional(),
        length: z.number().int().min(1).max(12000).optional(),
      }),
      async (a, s) => {
        const { result } = await read(
          'conversations.history',
          { channel: a.channel, latest: a.ts, inclusive: 'true', limit: '1' },
          s,
        )
        const item = Array.isArray(result.messages) && result.messages.find((m) => object(m).ts === a.ts)
        if (!item) throw new ToolNotExecutedError('Slack message is no longer visible')
        const text = String(object(item).text ?? ''),
          start = a.offset ?? 0,
          end = start + (a.length ?? 2400)
        return {
          ...select(object(item), ['ts', 'thread_ts', 'user']),
          text: text.slice(start, end),
          nextOffset: end < text.length ? end : null,
        }
      },
    ),
  ]
  if (api.options.searchAccess && api.options.searchAccess !== 'none') tools.push(slackSearchTool(api))
  if (api.writeAccess)
    tools.push(
      writeAction(
        'message_post',
        'Post a plain-text message to a fixed Slack channel or reply to the supplied parent timestamp.',
        z.strictObject({ channel, text: content, threadTs: timestamp.optional() }),
        async (a, s) => {
          const result = await api.post(
            'chat.postMessage',
            {
              channel: a.channel,
              text: a.text,
              mrkdwn: false,
              unfurl_links: false,
              unfurl_media: false,
              ...(a.threadTs && { thread_ts: a.threadTs }),
            },
            s,
          )
          if (result.channel !== a.channel || typeof result.ts !== 'string')
            throw Error('Slack did not confirm the posted message')
          return { channel: a.channel, ts: result.ts }
        },
      ),
    )
  return tools
}

export function communicationConnection(
  accounts: CommunicationAccounts,
  kind: CommunicationApp,
  principal: string,
): AppConnection | undefined {
  const api = accounts.bind(kind, principal)
  if (!api) return
  const tools =
    kind === 'gmail'
      ? gmailTools(api)
      : kind === 'slack'
        ? slackTools(api)
        : [...(api.options.outlookMail === false ? [] : outlookTools(api)), ...outlookCalendar(api)]
  const actions = new Map(tools.map((t) => [t.name, t]))
  return {
    id: kind,
    principal,
    revision: api.revision,
    tools,
    ...(kind === 'slack' &&
      actions.has('workspace_search') && { liveViews: { workspace_search: 'slack-search' as const } }),
    shareReads: true,
    isCurrent: api.isCurrent,
    accessResource(tool, args, result) {
      if (tool === 'workspace_search') return undefined
      if (actions.get(tool)?.effect === 'write') return 'receipt'
      // Replaying a compact search page must still prove every visible row is current.
      // The selector is host-only and never contains authorization headers.
      if (result === undefined) return undefined
      return JSON.stringify({ args, hash: stableDigest(evidence(result)) })
    },
    async verifyResource(tool, key, signal) {
      const action = actions.get(tool)
      if (!action || !api.isCurrent()) throw new ToolNotExecutedError('Connected account changed')
      if (tool === 'workspace_search') {
        if (key !== 'live-view') throw new ToolNotExecutedError('Unknown live search reference')
        return
      }
      if (action.effect === 'write') {
        if (key !== 'receipt') throw new ToolNotExecutedError('Unknown communication receipt')
        return
      }
      const proof = z
        .strictObject({ args: z.record(z.string(), z.json()), hash: z.string().length(64) })
        .parse(JSON.parse(key))
      const current = await action.execute(proof.args as JsonObject, {
        principal,
        runId: 'access',
        taskId: 'access',
        operationId: 'verify',
        signal,
      })
      if (stableDigest(evidence(current)) !== proof.hash)
        throw new ToolNotExecutedError('Provider page changed. Read the resource again.')
    },
  }
}
function evidence(result: Json) {
  if (result && typeof result === 'object' && !Array.isArray(result) && Array.isArray(result.items))
    return result.items
  return result
}
