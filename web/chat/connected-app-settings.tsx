import { useEffect, useRef, useState } from 'react'
import { Button, Dialog, TextField } from '../ui'
import { Mail } from 'lucide-react'
import { CommunicationAccessFields } from './communication-access-fields.tsx'
import { AppBrand } from './app-brand.tsx'
import type { AccessOptions } from '../../src/connected-apps/communications-permissions.ts'
import type { AppKind } from '../../src/connected-apps/contract.ts'

type Translate = (en: string, zh: string) => string
type Binding = { id: string; resource: string; current: boolean }
type Item = {
  kind: AppKind
  connection: { status: string; account?: string; requiredEnv?: string[]; writeAccess?: boolean; options?:AccessOptions }
  resources: { value: string; label: string }[]
  sources: { id: string; label: string }[]
  bindings: Binding[]
}
type View = { version: number; network: boolean; settingsRevision: number; apps: Item[] }
const names: Record<AppKind, string> = {
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
  gmail: 'Gmail',
  outlook: 'Outlook',
  notion: 'Notion',
  feishu: 'Feishu',
  dingtalk: 'DingTalk',
  wecom: 'WeCom',
}
const communication = (k: AppKind) => k === 'slack' || k === 'gmail' || k === 'outlook'
async function load<T>(suffix = '', body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/connected-apps' + suffix, {
    signal,
    ...(body && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error ?? data.code ?? 'Connection request failed')
  return data
}
export function ConnectedAppSettings({
  L,
  query,
  login,
  revision,
  oauthError,
}: {
  L: Translate
  query: string
  login: (kind: AppKind) => void
  revision: number
  oauthError: boolean
}) {
  const [view, setView] = useState<View>(),
    [selected, select] = useState<AppKind>(),
    [resource, setResource] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [extra, setExtra] = useState<Item['resources']>([])
  const [clientId, setClientId] = useState(''),
    [secret, setSecret] = useState(''),
    [redirect, setRedirect] = useState('')
  const [options,setOptions] = useState<AccessOptions>({})
  const [write, setWrite] = useState(false),
    [configuring, configure] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    const stop = new AbortController()
    load<View>('', undefined, stop.signal)
      .then(setView)
      .catch((e) => {
        if (!stop.signal.aborted) setError(e.message)
      })
    return () => stop.abort()
  }, [revision])
  const app = view?.apps.find((x) => x.kind === selected)
  const label = (kind: AppKind) =>
    kind === 'feishu'
      ? L('Feishu', '飞书')
      : kind === 'wecom'
        ? L('WeCom', '企业微信')
        : kind === 'dingtalk'
          ? L('DingTalk', '钉钉')
          : names[kind]
  const opened = (item: Item) => {
    if (item.kind === 'github') { login('github'); return }
    select(item.kind)
    setSourceId(item.sources?.[0]?.id ?? '')
    setResource('')
    setError('')
    setExtra([])
    setClientId('')
    setSecret('')
    setRedirect('')
    configure(false)
    setWrite(item.connection.writeAccess === true)
    setOptions(item.connection.options ?? {})
  }
  useEffect(() => {
    setExtra([])
    if (selected !== 'linear' || app?.connection.status !== 'connected' || !view?.network) return
    const stop = new AbortController()
    const choices = load<{id:string; name:string; key?:string}[]>('/linear/teams', undefined, stop.signal)
      .then(rows => rows.map(team => ({value: team.id, label: team.key ? team.name + ' (' + team.key + ')' : team.name})))
    choices.then(rows => {
      if (!stop.signal.aborted) setExtra(rows)
    }).catch(() => {}) // Manual entry remains available if the provider cannot list choices.
    return () => stop.abort()
  }, [selected, app?.connection.status, view?.network, view?.version, revision])
  async function act(suffix: string, body: object, oauth = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (oauth) {
        const { url } = await load<{ url: string }>(suffix, body)
        window.location.assign(url)
      } else {
        const next = await load<View>(suffix, body)
        if (alive.current) {
          setView(next)
          setSecret('')
          configure(false)
        }
      }
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : String(e))
        await load<View>()
          .then((next) => {
            if (alive.current) setView(next)
          })
          .catch(() => {})
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const alert = error && (
    <p role="alert" className="connector-pairing-error">
      {error}
    </p>
  )
  if (!view) return <p role="status">{error || L('Loading apps…', '正在读取应用…')}</p>
  const matches = view.apps.filter((item) =>
    (label(item.kind) + ' ' + item.kind).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const chat = selected === 'feishu' || selected === 'wecom' || selected === 'dingtalk'
  const target =
    selected === 'feishu' && resource.trim().startsWith('https://') && sourceId
      ? sourceId + '/' + resource.trim()
      : resource.trim()
  const callback = new URL('/api/connected-apps/' + selected + '/callback', location.origin)
  if (
    selected === 'slack' &&
    callback.protocol === 'http:' &&
    ['127.0.0.1', '[::1]'].includes(callback.hostname)
  )
    callback.hostname = 'localhost'
  return (
    <>
      {oauthError && (
        <p role="alert">
          {L(
            'Sign-in did not complete. Reopen the app to reconnect.',
            '授权未完成，请打开对应应用重新连接。',
          )}
        </p>
      )}
      {!view.network && (
        <div className="connector-actions">
          <span>
            {L(
              'Task networking is off. Enabling it applies to this host.',
              '此宿主已关闭任务联网。启用后对整个宿主生效。',
            )}
          </span>
          <Button disabled={busy} onClick={() => void act('/network', { revision: view.settingsRevision })}>
            {L('Enable task networking', '启用任务联网')}
          </Button>
        </div>
      )}
      {!app && alert}
      <ul className="connector-list">
        {matches.map((item) => (
          <li key={item.kind} className="connector-row">
            <span className="connector-mark">
              {item.kind === 'gmail' || item.kind === 'outlook' ? (
                <Mail size={23} />
              ) : (
                <AppBrand kind={item.kind} category="source" size={23} />
              )}
            </span>
            <span className="connector-identity">
              <strong>{label(item.kind)}</strong>
              <span>
                {item.kind === 'github' && item.connection.status === 'auth_required'
                  ? L('Reauthorize on GitHub', '需在 GitHub 重新授权')
                  : item.bindings.some((b) => b.current)
                  ? view.network ? L('Available in normal chat', '普通会话可用') : L('Authorized · task networking off', '已授权 · 任务联网已关闭')
                  : item.connection.status === 'connected'
                    ? L('Choose chat access', '待选择会话范围')
                    : L('Connection required', '待连接')}
              </span>
            </span>
            <Button onClick={() => opened(item)}>
              {item.kind === 'github' && !item.bindings.some(b=>b.current) ? L('Authorize on GitHub', '前往 GitHub 授权') : item.bindings.length ? L('Manage', '管理') : L('Set up', '接入')}
            </Button>
          </li>
        ))}
      </ul>
      {!matches.length && <p>{L('No matching apps', '没有匹配的应用')}</p>}
      {app && selected && (
        <Dialog
          open
          closeLabel={L('Close', '关闭')}
          title={label(selected)}
          onClose={() => {
            select(undefined)
            setSecret('')
          }}
        >
          <div className="connector-github-fields">
            {alert}
            {app.connection.account && <p>{app.connection.account}</p>}
            {app.bindings.map((b) => (
              <div className="connector-actions" key={b.id}>
                <span>
                  {(selected === 'linear' && b.current && view.network && extra.find(choice => choice.value === b.resource)?.label)
                    || b.resource || L('Connected account', '已授权账号')} ·{' '}
                  {b.current ? L('Enabled', '已启用') : L('Reconnect', '需重新授权')}
                </span>
                <Button
                  disabled={busy}
                  onClick={() => void act('/' + selected + '/remove', { id: b.id, version: view.version })}
                >
                  {L('Remove chat access', '移除会话权限')}
                </Button>
              </div>
            ))}
            {communication(selected) && (
              <>
                <CommunicationAccessFields
                  kind={selected}
                  options={options}
                  setOptions={setOptions}
                  write={write}
                  setWrite={setWrite}
                  L={L}
                />
                {selected === 'slack' && view.network && app.bindings.some((b) => b.current) &&
                  app.connection.options?.searchAccess && app.connection.options.searchAccess !== 'none' && (
                    <a href="/chat?slack-search=new" target="_blank" rel="noreferrer">
                      {L('Open workspace search', '打开工作区搜索')}
                    </a>
                  )}
                {app.connection.status !== 'unconfigured' && (
                  <div className="connector-actions">
                    <Button
                      disabled={busy || (selected === 'outlook' && options.outlookMail === false && (!options.calendarAccess || options.calendarAccess === 'none'))}
                      onClick={() => void act('/' + selected + '/start', { allowWrite: write, ...options }, true)}
                    >
                      {L('Connect my chats to ', '为普通会话连接 ') + label(selected)}
                    </Button>
                    {app.connection.status === 'connected' && (
                      <Button disabled={busy} onClick={() => void act('/' + selected + '/disconnect', {})}>
                        {L('Disconnect account', '断开账号')}
                      </Button>
                    )}
                  </div>
                )}
                <Button tone="quiet" onClick={() => configure(!configuring)}>
                  {L('OAuth application settings', '配置 OAuth 应用')}
                </Button>
                {(configuring || app.connection.status === 'unconfigured') && (
                  <>
                    <p>
                      {selected === 'slack'
                        ? L(
                            'Enable PKCE in Slack and register this callback URL.',
                            '在 Slack 应用中启用 PKCE，并登记此回调地址。',
                          )
                        : L(
                            'Register this callback URL in the provider console.',
                            '在平台控制台登记此回调地址。',
                          )}
                    </p>
                    <code>{callback.href}</code>
                    <TextField
                      label="Client ID"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                    />
                    {selected !== 'slack' && (
                      <TextField
                        label="Client secret"
                        type="password"
                        autoComplete="new-password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                      />
                    )}
                    <TextField
                      label={L('Custom callback URL (optional)', '自定义回调地址（可选）')}
                      value={redirect}
                      onChange={(e) => setRedirect(e.target.value)}
                    />
                    <Button
                      disabled={busy || !clientId.trim()}
                      onClick={() =>
                        void act('/' + selected + '/client', {
                          clientId: clientId.trim(),
                          clientSecret: secret || undefined,
                          redirectUri: redirect.trim() || undefined,
                        })
                      }
                    >
                      {L('Save application', '保存应用配置')}
                    </Button>
                  </>
                )}
              </>
            )}
            {!communication(selected) && (app.connection.status !== 'connected' || chat) && (
              <Button
                onClick={() => {
                  select(undefined)
                  login(selected)
                }}
              >
                {chat ? L('Connect a bot by QR', '扫码连接机器人') : L('Connect account', '连接账号')}
              </Button>
            )}
            {app.connection.status === 'connected' && (
              <>
                {!communication(selected) && (
                  <div className="connector-github-field">
                    <TextField
                      list="rop-app-resource"
                      label={
                        chat
                            ? L(
                                'Choose group or enter an authorized source/resource',
                                '选择群，或输入已授权的来源/资源',
                              )
                            : selected === 'notion'
                              ? L(
                                  'Page URL or ID (blank for workspace)',
                                  '页面链接或 ID（留空表示授权工作区）',
                                )
                              : L('Choose a team or enter its UUID (blank for workspace)', '选择团队或输入 UUID（留空表示授权工作区）')
                      }
                      value={resource}
                      onChange={(e) => setResource(e.target.value)}
                    />
                    <datalist id="rop-app-resource">
                      {[...app.resources, ...extra].map((r) => (
                        <option key={r.value} value={r.value} label={r.label}>
                          {r.label}
                        </option>
                      ))}
                    </datalist>
                    {selected === 'feishu' && app.sources?.length > 0 && (
                      <>
                        <label>
                          {L('Bot for document links', '文档链接使用的机器人')}{' '}
                          <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                            {app.sources.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <small>
                          {L(
                            'Share the document with the bot, then paste the document, wiki or Base table URL above.',
                            '将文档分享给机器人后，可在上方粘贴云文档、知识库文档或多维表格数据表链接。',
                          )}
                        </small>
                      </>
                    )}
                  </div>
                )}
                {!view.network && (
                  <p>
                    {L(
                      'Enable task networking on the apps page to use this connection in chat.',
                      '请先在应用页启用任务联网，以便在普通会话中使用此连接。',
                    )}
                  </p>
                )}
                <Button
                  tone="primary"
                  disabled={
                    busy ||
                    !view.network ||
                    (chat && !resource.trim()) ||
                    app.bindings.some((b) => b.current && b.resource === target)
                  }
                  onClick={() =>
                    void act('/' + selected + '/bind', { resource: target, version: view.version })
                  }
                >
                  {L('Enable for my normal chats', '为我的普通会话启用')}
                </Button>
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
