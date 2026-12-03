import {
  textPage,
  ToolNotExecutedError,
  ToolOutcomeUnknownError,
  type HarnessTool,
  type Json,
  type JsonObject,
} from '#roppo-harness'
import { z } from 'zod'
import { connectorResourceAccess } from '../connector-resource-access.ts'
import type { RouterRoute } from '../router-scope.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest, UncertainDelivery, type Source } from '../sources.ts'
import { readAction } from './provider-tool.ts'

export const denied = (): never => {
  throw new ToolNotExecutedError('Office connection or resource is unavailable')
}
const ref = z.string().min(1).max(800)
const page = {
  offset: z.number().int().min(0).max(8_000_000).optional(),
  limit: z.number().int().min(1).max(8000).optional(),
}

function anchor(host: Runtime, source: Source, group: string, since: number, id: string) {
  const trigger = host.store.triggers.get(id)
  const fence = host.store.historyFence.current()
  if (
    !trigger ||
    !trigger.human ||
    trigger.source !== source.config.id ||
    trigger.actor.source !== trigger.source ||
    trigger.meta.chat !== group ||
    trigger.meta.chatType === 'p2p' ||
    trigger.meta.chatType === 'single' ||
    trigger.channel?.source !== trigger.source ||
    trigger.channel.address.chat !== group ||
    !source.config.allowedActors.includes(trigger.actor.id) ||
    !source.validThread?.(trigger.channel.thread) ||
    fence.triggers.has(id) ||
    fence.records.get('trigger')?.has(id) ||
    fence.records.get('source-native-proof')?.has(id) ||
    host.store.triggers.disposition(id)?.filtered ||
    host.scopes.triggerRestriction(trigger)
  )
    return
  const native = host.store.get<{ hash: string; at: number }>('source-native-proof', id)
  const at = Date.parse(trigger.at)
  if (
    !native ||
    native.hash !== stableDigest(trigger) ||
    !Number.isFinite(at) ||
    at < since ||
    native.at < since
  )
    return
  if (host.scopes.enabled()) {
    const entry = host.scopes.entry(trigger)
    const route = host.store.get<RouterRoute>('router-route', id)
    if (
      !entry ||
      entry.privateActor ||
      !route ||
      route.entryId !== entry.id ||
      route.tenantId !== entry.tenantId ||
      route.bindingRevision !== entry.revision
    )
      return
    const cutoff = host.store.get<{ historyCutoff?: number }>('source-entry-state', entry.id)?.historyCutoff
    if (cutoff !== undefined && (native.at <= cutoff || at <= cutoff)) return
  }
  return trigger
}

export function messageActions(
  host: Runtime,
  source: Source,
  group: string,
  since: number,
  current: () => boolean,
) {
  const find = (id: string) => anchor(host, source, group, since, id) ?? denied()
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (!current()) denied()
  }
  const searchSchema = z
    .object({
      query: z.string().max(180).optional(),
      before: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    })
    .strict()
  function searchMessages(args: z.output<typeof searchSchema>) {
    if (!connectorResourceAccess(source.config, 'history')) denied()
    const limit = args.limit ?? 10,
      query = args.query ?? ''
    const rows = host.store.db
      .prepare(
        `SELECT rowid AS seq,id,instr(lower(json_extract(body,'$.text')),lower(?)) AS matches FROM records WHERE kind='trigger'
        AND rowid < ? AND json_extract(body,'$.source')=? AND json_extract(body,'$.meta.chat')=?
        ORDER BY rowid DESC LIMIT 100`,
      )
      .all(query, args.before ?? Number.MAX_SAFE_INTEGER, source.config.id, group)
    const items: Json[] = []
    let consumed = 0
    for (const row of rows) {
      consumed++
      if (!row.matches) continue
      const t = anchor(host, source, group, since, String(row.id))
      if (t) items.push({ id: t.id, at: t.at, from: t.actor.id, excerpt: textPage(t.text, 0, 220).text })
      if (items.length === limit) break
    }
    return {
      items,
      next:
        consumed > 0 && (consumed < rows.length || rows.length === 100)
          ? Number(rows[consumed - 1]!.seq)
          : null,
    }
  }
  const search = readAction(
    'messages_search',
    'Search messages already received from admitted members in the selected group. Returns bounded excerpts and message references.',
    searchSchema,
    async (args, signal) => {
      check(signal)
      return searchMessages(args)
    },
  )
  const message = readAction(
    'message_read',
    'Read a page of one received message by the reference returned by messages_search.',
    z.object({ id: ref, ...page }).strict(),
    async (args, signal) => {
      check(signal)
      const t = find(args.id)
      const result = await source.read!({
        resource: 'message',
        trigger: t,
        pageSize: 1,
        signal,
        authorize: () => {
          check(signal)
          find(t.id)
        },
      })
      check(signal)
      find(t.id)
      if (result?.status === 'deleted' || result?.message?.deleted === true) denied()
      const item = result?.message ?? result
      if (typeof item?.text !== 'string') denied()
      return {
        id: t.id,
        at: t.at,
        from: t.actor.id,
        ...textPage(item.text, args.offset ?? 0, args.limit ?? 1500),
        ...(Array.isArray(item.assets) && {
          assets: item.assets.map(
            (a: { kind?: string; name?: string; available?: boolean }, index: number) => ({
              index,
              kind: a.kind ?? 'unknown',
              name: a.name ?? '',
              available: a.available === true,
            }),
          ),
        }),
      }
    },
  )
  const attachment = readAction(
    'attachment_text',
    'Read UTF-8 text from an attachment of a granted message. For WeCom supply its asset index. For Feishu supply the file key in the message.',
    z.object({ id: ref, asset: z.string().max(200), ...page }).strict(),
    async (args, signal) => {
      check(signal)
      const t = find(args.id)
      if (!connectorResourceAccess(source.config, 'files')) denied()
      const part =
        source.config.kind === 'wecom' && /^\d{1,2}$/.test(args.asset)
          ? 'asset/' + args.asset
          : source.config.kind === 'feishu' && /^file_[A-Za-z0-9_-]+$/.test(args.asset)
            ? 'file/' + args.asset
            : denied()
      const read = await source.read!({
        resource: part,
        trigger: t,
        pageSize: 1,
        signal,
        authorize: () => {
          check(signal)
          find(t.id)
        },
      })
      check(signal)
      find(t.id)
      if (
        !connectorResourceAccess(source.config, 'files') ||
        read?.kind !== 'file' ||
        typeof read.data !== 'string'
      )
        denied()
      let contents: string
      try {
        contents = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(read.data, 'base64'))
      } catch {
        throw new ToolNotExecutedError('This attachment is not a UTF-8 text file')
      }
      if (contents.includes('\0')) throw new ToolNotExecutedError('This attachment contains binary data')
      return { id: t.id, ...textPage(contents, args.offset ?? 0, args.limit ?? 1800) }
    },
  )
  const replySchema = z.object({ id: ref, text: z.string().trim().min(1).max(10000) }).strict()
  const reply: HarnessTool = {
    name: 'reply',
    effect: 'write',
    description: 'Send an approved reply to the original message in this group.',
    inputSchema: z.toJSONSchema(replySchema, { target: 'draft-7' }) as JsonObject,
    async execute(args, ctx) {
      const { id, text } = replySchema.parse(args)
      const authorize = () => {
        check(ctx.signal)
        if (!source.config.capabilities.replies) denied()
        find(id)
      }
      authorize()
      const t = find(id)
      try {
        const receipt = await source.deliver(
          { id: ctx.operationId, channel: t.channel!, kind: 'reply', text },
          { trigger: t, authorize, signal: ctx.signal },
        )
        return { status: 'accepted', ...(receipt && { messageId: receipt.remoteMessageId }) }
      } catch (error) {
        if (error instanceof UncertainDelivery) throw new ToolOutcomeUnknownError()
        throw new ToolNotExecutedError('Provider could not submit this reply')
      }
    },
  }
  const tools = [
    ...(connectorResourceAccess(source.config, 'history') ? [search] : []),
    message,
    ...(['feishu', 'wecom'].includes(source.config.kind) && connectorResourceAccess(source.config, 'files')
      ? [attachment]
      : []),
    ...(source.config.capabilities.replies ? [reply] : []),
  ]
  return { tools, find, search: (args: JsonObject) => searchMessages(searchSchema.parse(args)) }
}
