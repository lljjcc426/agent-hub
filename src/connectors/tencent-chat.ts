import { ApiError, QQBot } from '@tencent-connect/qqbot-nodejs'
import { botCredentials, officeUrl, type BotCredentials } from '../office-bot-registration.ts'
import { captureOfficeGroup, officeGroupActivatedAt, type OfficeGroup } from '../office-groups.ts'
import { MessageSource, bodyDigest, UncertainDelivery, type DeliveryBinding, type SourceContext } from '../sources.ts'
import type { OutboundMessage, Trigger } from '../vendor/dsh-core/index.ts'
import { chatBotSettings } from '../connector-config.ts'
import { startWechat } from './wechat.ts'
import { ToolNotExecutedError } from '#roppo-harness'

export type ChatEvent = { id: string; actor: string; chat: string; text: string; contextToken?: string }
export type ChatTarget = Pick<ChatEvent, 'chat' | 'actor' | 'contextToken'> & { id?: string }
export type ChatHandlers = {
  status(value: 'ready' | 'reconnecting' | 'auth_required'): void
  message(event: ChatEvent): void
  cursor?: string
  saveCursor?(cursor: string): void
}

export function chatScope(event: ChatEvent): OfficeGroup {
  const prefix = event.chat.startsWith('group:') ? '群聊' : '私聊'
  return { id: event.chat, actor: event.actor, label: prefix + ' · ' + event.chat.slice(event.chat.indexOf(':') + 1) }
}

export function startChat(kind: 'wechat' | 'qq', credentials: BotCredentials, handlers: ChatHandlers, signal: AbortSignal) {
  if (kind === 'wechat') return startWechat(credentials, handlers, signal)
  const bot = new QQBot({ appId: credentials.id, appSecret: credentials.secret, markdownSupport: false })
  bot.on('connection', state => {
    if (!signal.aborted) handlers.status(state === 'connected' ? 'ready' : 'reconnecting')
  })
  bot.on('message', (_, msg) => {
    if (signal.aborted || msg.author.isBot || !msg.content.trim()) return
    if (msg.rawEventType !== 'C2C_MESSAGE_CREATE' && msg.rawEventType !== 'GROUP_AT_MESSAGE_CREATE') return
    const prefix = msg.kind === 'group' ? 'group:' : 'direct:'
    handlers.message({ id: msg.messageId, actor: msg.author.id, chat: prefix + msg.replyTarget.targetId, text: msg.content.trim() })
  })
  void bot.start(signal).catch(() => { if (!signal.aborted) handlers.status('reconnecting') })
  return async (event: ChatTarget, text: string) => {
    if (event.chat.startsWith('channel:')) {
      await bot.sendChannelMessage(event.actor, text)
      return
    }
    if (event.chat.startsWith('dm:')) {
      await bot.sendDmMessage(event.actor, text)
      return
    }
    const group = event.chat.startsWith('group:')
    await bot.sendText({ scope: group ? 'group' : 'c2c', targetId: group ? event.chat.slice(6) : event.actor,
      ...(event.id && { msgId: event.id }) }, text)
  }
}

export class TencentChatSource extends MessageSource {
  private readonly controller = new AbortController()
  private status: Parameters<ChatHandlers['status']>[0] | 'starting' | 'closed' = 'starting'
  private ctx?: SourceContext
  private send?: ReturnType<typeof startChat>
  private credentialsCurrent?: () => boolean

  diagnosticCredentialsCurrent() { return this.credentialsCurrent?.() ?? true }

  async identity() {
    return { id: String(this.config.options.officeBotPrincipal), type: 'bot',
      verified: this.status === 'ready' && this.diagnosticCredentialsCurrent(), status: this.status }
  }
  validThread(thread: string) { return this.config.listenScopes?.includes(thread) === true }

  start(ctx: SourceContext) {
    if (this.send || this.controller.signal.aborted) return
    const { appIdEnv, appSecretEnv, baseUrl } = chatBotSettings.parse(this.config.options.chatBot)
    const credentials = botCredentials.parse({
      id: process.env[appIdEnv], secret: process.env[appSecretEnv],
      baseUrl: baseUrl && officeUrl(baseUrl, 'weixin.qq.com').origin,
    })
    if (credentials.id !== this.config.options.officeBotPrincipal) throw Error('Chat bot account changed')
    this.credentialsCurrent = () => credentials.id === process.env[appIdEnv] && credentials.secret === process.env[appSecretEnv]
    this.ctx = ctx
    const source = this.config.id
    this.send = startChat(this.config.kind === 'qq' ? 'qq' : 'wechat', credentials, {
      status: status => {
        this.status = status
        ctx.store.put('source-live', source, { source, status, at: Date.now(), authenticated: status === 'ready' })
      },
      cursor: ctx.store.get<{ cursor: string }>('wechat-cursor', source)?.cursor,
      saveCursor: cursor => ctx.store.put('wechat-cursor', source, { cursor }),
      message: event => {
        if (!this.config.enabled || this.controller.signal.aborted) return
        if (captureOfficeGroup(ctx.store, source, chatScope(event), event.text)) return
        if (!this.validThread(event.chat) || !this.config.allowedActors.includes(event.actor)) return
        const id = bodyDigest([event.chat, event.id])
        const key = source + ':' + id
        if (ctx.store.get('tencent-inbox', key)) return
        const trigger = this.trigger({ id: 'message:' + id, thread: event.chat, scope: event.chat, text: event.text, addressed: true }, event.actor)
        trigger.meta = { ...trigger.meta, messageId: event.id, messageKey: key, chat: event.chat }
        trigger.channel!.address = { chat: event.chat, messageKey: key }
        ctx.store.atomic(() => {
          ctx.store.put('tencent-inbox', key, event)
          ctx.receive(trigger)
        })
      },
    }, this.controller.signal)
  }

  async read({ resource, trigger }: { resource: string; trigger?: Trigger }) {
    const event = this.ctx?.store.get<ChatEvent>('tencent-inbox', String(trigger?.meta.messageKey))
    if (resource !== 'message' || !this.config.enabled || trigger?.source !== this.config.id || !event ||
        trigger.channel?.thread !== event.chat || !this.validThread(event.chat)) throw Error('Message unavailable')
    return { id: event.id, from: event.actor, chat: event.chat, text: event.text }
  }

  async sendText(chat: string, text: string, authorize: () => void) {
    const ctx = this.ctx
    if (!ctx || !this.send || this.status !== 'ready')
      throw new ToolNotExecutedError('消息通道尚未就绪，请检查连接器状态')
    await ctx.beforeExternalWrite?.()
    authorize()
    const actor = chat.slice(chat.indexOf(':') + 1)
    const target: ChatTarget = { chat, actor }
    if (this.config.kind === 'wechat' && this.validThread(chat)) {
      const since = officeGroupActivatedAt(ctx.store, this.config.id, chat) ?? 0
      // Only use an inbound context from this activation of the exact private chat.
      const latest = ctx.store.db.prepare(`
        SELECT t.id, json_extract(t.body,'$.meta.messageKey') AS key
        FROM records t JOIN records p ON p.kind='source-native-proof' AND p.id=t.id
        WHERE t.kind='trigger' AND json_extract(t.body,'$.source')=?
          AND json_extract(t.body,'$.meta.chat')=? AND json_extract(p.body,'$.at')>=?
        ORDER BY t.rowid DESC LIMIT 1`).get(this.config.id, chat, since)
      if (latest && !ctx.store.historyFence.current().triggers.has(String(latest.id))) {
        const event = ctx.store.get<ChatEvent>('tencent-inbox', String(latest.key))
        if (event?.chat === chat && event.actor === actor) target.contextToken = event.contextToken
      }
    }
    try {
      await this.send(target, text)
    } catch (error) {
      if (this.config.kind === 'qq' && error instanceof ApiError && error.httpStatus >= 400 && error.httpStatus < 500)
        throw new ToolNotExecutedError(`QQ 拒绝发送（${error.bizCode ?? error.httpStatus}），请检查目标 ID、机器人权限和额度`)
      throw error
    }
  }

  async deliver(message: OutboundMessage, binding?: DeliveryBinding) {
    const { address, thread } = message.channel
    const ctx = this.ctx
    const key = address.messageKey ?? ''
    const event = ctx?.store.get<ChatEvent>('tencent-inbox', key)
    if (!ctx || !this.send || !key.startsWith(this.config.id + ':') || !event || event.chat !== thread ||
        address.chat !== thread || !this.validThread(thread) || !this.config.enabled || !this.config.allowedActors.includes(event.actor))
      throw Error('Chat reply requires the original authorized conversation')
    await ctx.beforeExternalWrite?.()
    binding?.authorize()
    binding?.signal?.throwIfAborted()
    this.controller.signal.throwIfAborted()
    try { await this.send(event, message.text) }
    catch { throw new UncertainDelivery('Chat reply unconfirmed; check the original conversation before retrying') }
  }

  async close() {
    this.controller.abort()
    this.status = 'closed'
    this.ctx = undefined
  }
}
