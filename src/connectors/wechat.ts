import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'
import { botCredentials, officeUrl, type BotCredentials, type Registration } from '../office-bot-registration.ts'
import type { ChatTarget, ChatHandlers } from './tencent-chat.ts'

const origin = 'https://ilinkai.weixin.qq.com'
const headers = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(0x030001) }
const baseInfo = { channel_version: '3.0.1', bot_agent: 'Roppo/0.10.0' }

// iLink returns 64-bit message IDs as JSON numbers.
async function post(path: string, body: object, signal: AbortSignal, credentials?: BotCredentials) {
  const base = credentials?.baseUrl ?? origin
  const res = await fetch(base + '/ilink/bot/' + path, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(path === 'getupdates' ? 40_000 : 15_000)]),
    headers: {
      ...headers, 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token',
      'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
      ...(credentials && { Authorization: 'Bearer ' + credentials.secret }),
    },
    body: JSON.stringify(credentials ? { ...body, base_info: baseInfo } : body),
  })
  if (!res.ok) throw Error('WeChat request failed')
  const json = await res.text()
  return JSON.parse(json, (key, value, context?: { source?: string }) =>
    key === 'message_id' && typeof value === 'number' ? context?.source ?? String(value) : value)
}

export async function wechatRegistration(signal: AbortSignal): Promise<Registration> {
  const data = await post('get_bot_qrcode?bot_type=3', { local_token_list: [] }, signal)
  const qrUrl = officeUrl(data.qrcode_img_content, 'qq.com').href
  const qrcode = z.string().min(1).parse(data.qrcode)
  let host = origin
  return {
    qrUrl, pageUrl: qrUrl, interval: 1500, ttl: 300_000,
    async poll(signal, pin) {
      const query = new URLSearchParams({ qrcode })
      if (pin) query.set('verify_code', pin)
      const res = await fetch(host + '/ilink/bot/get_qrcode_status?' + query, {
        headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
      })
      const result = await res.json()
      if (result.status?.includes('need_verifycode')) return 'pin'
      if (result.status === 'scaned_but_redirect') host = officeUrl('https://' + result.redirect_host, 'weixin.qq.com').origin
      if (result.status === 'expired' || result.status === 'verify_code_blocked') return 'expired'
      if (result.status === 'binded_redirect') return 'denied'
      if (result.status !== 'confirmed') return 'waiting'
      return botCredentials.parse({
        id: result.ilink_bot_id, secret: result.bot_token,
        baseUrl: officeUrl(result.baseurl || host, 'weixin.qq.com').origin,
      })
    },
  }
}

type WechatMessage = {
  message_type: number; message_id: string; from_user_id: string; group_id?: string; context_token?: string
  item_list?: { type: number; text_item?: { text: string } }[]
}

export function startWechat(credentials: BotCredentials, handlers: ChatHandlers, signal: AbortSignal) {
  const poll = async () => {
    let cursor = handlers.cursor ?? ''
    let retry = 1000
    let ready: boolean | undefined
    while (!signal.aborted) {
      try {
        const data = await post('getupdates', { get_updates_buf: cursor }, signal, credentials)
        if (signal.aborted) return
        if (data.ret === -14 || data.errcode === -14) {
          handlers.status('auth_required')
          return
        }
        if (data.ret || data.errcode) throw Error('WeChat poll failed')
        if (!ready) handlers.status('ready')
        ready = true
        for (const msg of (data.msgs ?? []) as WechatMessage[]) {
          if (msg.message_type !== 1 || msg.group_id || !msg.from_user_id || !msg.message_id) continue
          const text = msg.item_list?.filter(item => item.type === 1).map(item => item.text_item?.text).join('\n').trim()
          if (text) handlers.message({ id: msg.message_id, actor: msg.from_user_id, chat: 'direct:' + msg.from_user_id, text, contextToken: msg.context_token })
        }
        if (data.get_updates_buf && data.get_updates_buf !== cursor) {
          handlers.saveCursor?.(data.get_updates_buf)
          cursor = data.get_updates_buf
        }
        retry = 1000
      } catch {
        if (signal.aborted) return
        if (ready !== false) handlers.status('reconnecting')
        ready = false
        await delay(retry, undefined, { signal, ref: false }).catch(() => {})
        retry = Math.min(retry * 2, 30_000)
      }
    }
  }
  void poll()
  return async (event: ChatTarget, text: string) => {
    const result = await post('sendmessage', { msg: {
      from_user_id: '', to_user_id: event.actor, client_id: randomUUID(), message_type: 2, message_state: 2,
      context_token: event.contextToken, item_list: [{ type: 1, text_item: { text } }],
    } }, signal, credentials)
    if (result.ret || result.errcode)
      throw new ToolNotExecutedError(`微信拒绝发送（${result.errcode || result.ret}），请检查目标用户 ID 或在微信中重新发起对话`)
    if (result.ret === undefined && !result.message_id) throw Error('WeChat send unconfirmed')
  }
}
