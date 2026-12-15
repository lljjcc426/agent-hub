import { textPage, type ToolContext } from '#roppo-harness'
import { z } from 'zod'
import type { Runtime } from '../runtime.ts'
import type { SourceConfig } from '../config.ts'
import { connectorResourceAccess } from '../connector-resource-access.ts'
import { chatBotSettings, dingtalkBotSettings } from '../connector-config.ts'
import { TencentChatSource } from '../connectors/tencent-chat.ts'
import { officeGroupActivatedAt, pairedOfficeBot } from '../office-groups.ts'
import { stableDigest } from '../sources.ts'
import { DingtalkSource } from '../connectors/dingtalk.ts'
import { WecomSource } from '../connectors/wecom.ts'
import { FeishuSource } from '../../plugins/feishu/feishu.ts'
import { feishuTarget, feishuWorkspaceActions } from './china-feishu.ts'
import { denied, messageActions } from './china-chat.ts'
import type { AppConnection } from './contract.ts'
import { object, readAction, writeAction } from './provider-tool.ts'

type Kind = 'feishu' | 'dingtalk' | 'wecom' | 'wechat' | 'qq'

function groups(source: SourceConfig) {
  const ids =
    source.feishu?.chats ??
    (source.kind === 'wecom' && !pairedOfficeBot(source) ? source.wecom?.chats : source.listenScopes) ??
    []
  return ids.filter((id) => !source.listenScopes || source.listenScopes.includes(id))
}

export function chinaResourceKey(kind: Kind, resource: string): string {
  if (kind !== 'feishu') return resource
  const split = resource.indexOf('/')
  if (split <= 0) return resource
  const value = resource.slice(split + 1),
    doc = feishuTarget(value)
  if (!doc) return resource
  const url = new URL(value)
  url.hash = ''
  url.search = ''
  url.pathname = '/' + doc.kind + '/' + doc.token
  if (doc.kind === 'base') url.searchParams.set('table', doc.table)
  return resource.slice(0, split + 1) + url.href
}

function botAccount(host: Runtime, kind: Kind, config: SourceConfig) {
  const source = host.sources.get(config.id)
  if (
    config.kind !== kind ||
    !config.enabled ||
    !config.capabilities.resources ||
    !!config.feishu?.cli ||
    !source ||
    source.config.kind !== kind ||
    !source.config.enabled
  )
    return
  if (
    (kind === 'feishu' && !(source instanceof FeishuSource)) ||
    (kind === 'dingtalk' && !(source instanceof DingtalkSource)) ||
    (kind === 'wecom' && !(source instanceof WecomSource)) ||
    ((kind === 'qq' || kind === 'wechat') && !(source instanceof TencentChatSource))
  )
    return
  if ((source instanceof DingtalkSource || source instanceof WecomSource) && !source.accountCurrent()) return
  if (source.config !== config && stableDigest(source.config) !== stableDigest(config)) return
  let env: { id: string; secret: string } | undefined
  if (source instanceof TencentChatSource) {
    if (!source.diagnosticCredentialsCurrent() || !config.capabilities.replies) return
    const settings = chatBotSettings.parse(config.options.chatBot)
    env = { id: settings.appIdEnv, secret: settings.appSecretEnv }
  }
  if (kind === 'feishu' && config.feishu?.appIdEnv && config.feishu.appSecretEnv)
    env = { id: config.feishu.appIdEnv, secret: config.feishu.appSecretEnv }
  if (kind === 'dingtalk') {
    const settings = dingtalkBotSettings.safeParse(config.options.dingtalk)
    if (settings.success) env = { id: settings.data.appIdEnv, secret: settings.data.appSecretEnv }
  }
  if (kind === 'wecom' && config.wecom) env = { id: config.wecom.botIdEnv, secret: config.wecom.secretEnv }
  const account = env && process.env[env.id],
    credential = env && process.env[env.secret]
  if (
    !account?.trim() ||
    !credential?.trim() ||
    (config.options.officeBotPrincipal && config.options.officeBotPrincipal !== account)
  )
    return
  return { source, account, credential }
}

function activeGroups(host: Runtime, config: SourceConfig) {
  if (!config.capabilities.events || !config.capabilities.resources) return []
  return groups(config).filter(
    (id) => !pairedOfficeBot(config) || officeGroupActivatedAt(host.store, config.id, id) !== undefined,
  )
}

export function chinaSources(host: Runtime, kind: Kind) {
  return host.config.sources.flatMap((config) => {
    if (!botAccount(host, kind, config)) return []
    const documents = kind === 'feishu' && connectorResourceAccess(config, 'files')
    if (kind !== 'qq' && kind !== 'wechat' && !documents && !activeGroups(host, config).length) return []
    return [{ id: config.id, label: config.label ?? config.id, documents }]
  })
}

export function chinaResources(
  host: Runtime,
  kind: Kind,
  sources = chinaSources(host, kind),
): { value: string; label: string }[] {
  const ready = new Set(sources.map((source) => source.id))
  return host.config.sources
    .filter((config) => ready.has(config.id))
    .flatMap((config) => {
      if (kind === 'wechat' || kind === 'qq') return [{ value: config.id + '/send', label: config.label ?? config.id }]
      const saved = host.store.get<{ scopes?: { id: string; label?: string }[] }>('entry-label', config.id)
      const labels = new Map(
        (Array.isArray(saved?.scopes) ? saved.scopes : []).map((group) => [group.id, group.label]),
      )
      return activeGroups(host, config).map((group) => ({
        value: config.id + '/' + group,
        label: (config.label ?? config.id) + ' · ' + (labels.get(group) || group),
      }))
    })
}

function selection(host: Runtime, kind: Kind, resource: string) {
  const at = resource.indexOf('/')
  if (at <= 0) return
  const id = resource.slice(0, at),
    value = resource.slice(at + 1)
  const config = host.config.sources.find((entry) => entry.id === id)
  const bot = config && botAccount(host, kind, config)
  if (!bot || !config) return
  const { source, account, credential } = bot
  const doc = kind === 'feishu' && feishuTarget(value)
  if (source instanceof TencentChatSource) {
    if (value !== 'send') return
  } else if (doc) {
    if (!connectorResourceAccess(config, 'files')) return
  } else if (!activeGroups(host, config).includes(value)) return
  const activeAt = pairedOfficeBot(config) ? officeGroupActivatedAt(host.store, id, value) : undefined
  const start = Number((config.options.feishuPairing as { startsAt?: number } | undefined)?.startsAt ?? 0)
  const revision = stableDigest([
    kind,
    id,
    resource,
    account,
    credential,
    [...new Set(config.allowedActors)].sort(),
    config.capabilities,
    config.resourceAccess,
    config.options.officeBotPrincipal,
    config.options.officePairing,
    config.options.feishuPairing,
    config.wecom?.wsUrl,
    ...(source instanceof TencentChatSource ? [config.options.chatBot, config.listenScopes] : []),
    config.feishu?.mentionId,
    activeAt,
  ])
  return {
    source,
    config,
    doc: doc || undefined,
    group: value,
    revision,
    since: Math.max(start, activeAt ?? 0),
  }
}

export function chinaBindingId(host: Runtime, kind: Kind, resource: string) {
  return selection(host, kind, resource)?.revision
}

export function chinaConnection(
  host: Runtime,
  kind: Kind,
  principal: string,
  resource: string,
): AppConnection | undefined {
  const selected = selection(host, kind, resource)
  if (!selected) return
  const { source, doc, revision, group, since } = selected
  const isCurrent = () =>
    host.sources.get(source.config.id) === source && chinaBindingId(host, kind, resource) === revision
  if (source instanceof TencentChatSource) {
    const qq = kind === 'qq'
    const platform = qq ? 'QQ' : '微信 WeChat'
    const target = qq
      ? z.string().regex(/^(direct|group|channel|dm):[a-zA-Z0-9_-]+$/)
          .describe('direct:<user OpenID>, group:<group OpenID>, channel:<channel ID> or dm:<DM guild ID>')
      : z.string().regex(/^direct:\S+$/).describe('direct:<iLink to_user_id>')
    return {
      id: kind, principal, revision, isCurrent,
      approvalFacts: () => ({ account: source.config.id }),
      tools: [
        readAction('message_targets', `List known ${platform} chat targets for this bot, not a full address book.`,
          z.object({}).strict(), async () => ({
            targets: activeGroups(host, source.config).filter(id => target.safeParse(id).success),
          })),
        writeAction('message_send', `Send a text message (发送消息) via ${platform} to an explicit target. Use message_targets or a destination provided by the user. Never guess IDs.`,
          z.object({ target, text: z.string().trim().min(1) }).strict(), async (args, signal) => {
            await source.sendText(args.target, args.text, () => {
              signal.throwIfAborted()
              if (!isCurrent()) denied()
            })
            return { status: 'accepted' }
          }),
      ],
    }
  }
  const chat = doc ? undefined : messageActions(host, source, group, since, isCurrent)
  const tools =
    doc && source instanceof FeishuSource ? feishuWorkspaceActions(doc, source.readWorkspace) : chat!.tools
  return {
    id: kind,
    principal,
    revision,
    isCurrent,
    shareReads: true,
    tools,
    accessResource(name, args, result) {
      if (!doc && name === 'messages_search') {
        const rows = result === undefined ? chat!.search(args).items : object(result).items
        return JSON.stringify({
          items: Array.isArray(rows)
            ? rows.map((row) => ({ id: String(object(row).id), digest: stableDigest(row) }))
            : [],
        })
      }
      if (name === 'reply') return JSON.stringify({ ids: [args.id] })
      // Receipt metadata is host-private. The digest detects changed content/field-level visibility.
      return JSON.stringify({ args, ...(result !== undefined && { digest: stableDigest(result) }) })
    },
    async verifyResource(name, key, signal) {
      signal.throwIfAborted()
      if (!isCurrent()) denied()
      const proof = JSON.parse(key)
      if (!doc && name === 'messages_search' && !connectorResourceAccess(source.config, 'history')) denied()
      if (!doc && name === 'messages_search') {
        if (!Array.isArray(proof.items)) denied()
        for (const item of proof.items) {
          const t = chat!.find(item.id)
          if (
            stableDigest({ id: t.id, at: t.at, from: t.actor.id, excerpt: textPage(t.text, 0, 220).text }) !==
            item.digest
          )
            denied()
        }
        return
      }
      if (!doc && Array.isArray(proof.ids)) {
        for (const id of proof.ids) chat!.find(id)
        return
      }
      const tool = tools.find((t) => t.name === name && t.effect === 'read')
      if (!tool || !proof.args) denied()
      const ctx: ToolContext = { principal, runId: 'verify', taskId: 'verify', operationId: 'verify', signal }
      const result = await tool!.execute(proof.args, ctx)
      if (!isCurrent() || (proof.digest && proof.digest !== stableDigest(result))) denied()
    },
  }
}
