import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, Dialog, TextField } from '../ui'
import type { AccessOptions } from '../../src/connected-apps/communications-permissions.ts'
import type { SlackSearchPage, SlackSearchHit } from '../../src/connected-apps/slack-search.ts'
import './slack-live-search.css'

type Translate = (en: string, zh: string) => string
type Page = SlackSearchPage & {
  query: string
  localReader: boolean
  readerHits?: number
  answer?: string
  readerUnavailable?: boolean
}
type Args = { query: string; types: SlackSearchHit['kind'][] }
const receiptPattern = /^[a-f0-9]{64}$/
export const liveLink = /^\/chat\?slack-search=([a-f0-9]{64})$/
function SearchView({
  receipt,
  L,
  autoRead = false,
}: {
  receipt?: string
  L: Translate
  autoRead?: boolean
}) {
  const [query, setQuery] = useState(''),
    [type, setType] = useState<Args['types'][number]>('messages')
  const [grant, setGrant] = useState<AccessOptions | null>()
  const [page, setPage] = useState<Page>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const active = useRef<AbortController>(null),
    current = useRef<Args>(null),
    pageCursor = useRef<string>(null)
  function clear() {
    active.current?.abort()
    active.current = null
    setPage(undefined)
    setBusy(false)
    setError('')
  }
  async function load(args: Args | null, cursor?: string, summarize = false) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setPage(undefined)
    setError('')
    current.current = args
    pageCursor.current = cursor ?? null
    try {
      const response = await fetch('/api/connected-apps/slack/search', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(receipt ? { receipt } : { args }), cursor, summarize }),
        signal: controller.signal,
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error ?? L('Slack search failed.', 'Slack 搜索失败。'))
      if (!controller.signal.aborted) setPage(data as Page)
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : L('Search failed.', '搜索失败。'))
    } finally {
      if (active.current === controller) setBusy(false)
    }
  }
  useEffect(() => {
    if (receipt && autoRead) void load(null)
    const hidden = () => {
      if (document.hidden) clear()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', clear)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', clear)
      active.current?.abort()
    }
  }, [receipt, autoRead])
  useEffect(() => {
    if (receipt) return
    const stop = new AbortController()
    fetch('/api/connected-apps', { signal: stop.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error()
        const view: {
          network: boolean
          apps: { kind: string; connection: { options?: AccessOptions }; bindings: { current: boolean }[] }[]
        } = await r.json()
        const app = view.apps.find((a) => a.kind === 'slack' && a.bindings.some((b) => b.current))
        const opts = app?.connection.options
        if (!stop.signal.aborted)
          setGrant(view.network && opts?.searchAccess && opts.searchAccess !== 'none' ? opts : null)
      })
      .catch(() => {
        if (!stop.signal.aborted) setGrant(null)
      })
    return () => stop.abort()
  }, [receipt])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void load(receipt ? null : { query: query.trim(), types: [type] })
  }
  return (
    <div className="slack-live-body">
      <p>
        {L(
          'Results are read from Slack for this view. Closing it clears them.',
          '结果实时从 Slack 读取，关闭视图即清除。',
        )}
      </p>
      <form onSubmit={submit}>
        {!receipt && (
          <>
            <TextField
              label={L('Search Slack', '搜索 Slack')}
              value={query}
              maxLength={500}
              required
              onChange={(e) => setQuery(e.target.value)}
            />
            <label>
              {L('Search in', '查找类型')}{' '}
              <select value={type} onChange={(e) => setType(e.target.value as Args['types'][number])}>
                <option value="messages">{L('Messages', '消息')}</option>
                <option value="channels">{L('Channels', '频道')}</option>
                {grant?.searchFiles && <option value="files">{L('Files', '文件')}</option>}
                {grant?.searchPeople && <option value="users">{L('People', '成员')}</option>}
              </select>
            </label>
          </>
        )}
        <Button type="submit" disabled={busy || (!receipt && (!query.trim() || !grant))}>
          {receipt ? L('Read live results', '读取实时结果') : L('Search', '搜索')}
        </Button>
      </form>
      {!receipt && grant === null && (
        <a href="/configure#connectors/apps">
          {L('Connect Slack workspace search', '连接 Slack 工作区搜索')}
        </a>
      )}
      {busy && <p role="status">{L('Reading…', '正在读取…')}</p>}
      {error && <p role="alert">{error}</p>}
      {page && (
        <>
          <h3>{page.query}</h3>
          {page.answer && (
            <section aria-label={L('Local model answer', '本机模型答复')}>
              <h4>{L('Local model answer', '本机模型答复')}</h4>
              {page.readerHits && page.readerHits < page.items.length && (
                <small>
                  {L(
                    'Based on the first ' + page.readerHits + ' results.',
                    '基于前 ' + page.readerHits + ' 条结果。',
                  )}
                </small>
              )}
              <p>{page.answer}</p>
            </section>
          )}
          {page.readerUnavailable && (
            <p role="status">
              {L(
                'The local reader could not answer. The sources are available below.',
                '本机模型未能生成答复，可阅读下方来源。',
              )}
            </p>
          )}
          {page.items.length ? (
            <ol>
              {page.items.map((hit, i) => (
                <li key={i}>
                  {hit.permalink ? (
                    <a href={hit.permalink} target="_blank" rel="noreferrer">
                      {hit.label || L('Open in Slack', '在 Slack 中打开')}
                    </a>
                  ) : (
                    <strong>{hit.label || L('Slack result', 'Slack 结果')}</strong>
                  )}
                  {hit.text && <p>{hit.text}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p>{L('No matches visible to this account.', '当前账号没有可见的匹配结果。')}</p>
          )}
          {page.pageLimitReached && (
            <p>
              {L(
                'Slack reached its page limit. Narrow the query to see other matches.',
                '已达到 Slack 翻页上限，可缩小搜索范围再查。',
              )}
            </p>
          )}
          {page.warnings
            .filter((x) => x !== 'search_page_limit_reached')
            .map((x) => (
              <p key={x}>
                {L('Slack notice', 'Slack 提示')} · {x}
              </p>
            ))}
          <div className="connector-actions">
            {page.cursor && (
              <Button onClick={() => void load(current.current, page.cursor!)}>
                {L('Next page', '下一页')}
              </Button>
            )}
            {page.localReader && page.items.length > 0 && !page.answer && (
              <Button onClick={() => void load(current.current, pageCursor.current ?? undefined, true)}>
                {L('Answer from this page locally', '用本机模型根据本页回答')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
export function SlackSearchLink({
  href,
  L,
  children,
}: {
  href: string
  L: Translate
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <a
        href={href}
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {children}
      </a>
      {open && (
        <Dialog
          open
          title={L('Search Slack', 'Slack 工作区搜索')}
          closeLabel={L('Close', '关闭')}
          onClose={() => setOpen(false)}
        >
          <SearchView receipt={href.match(liveLink)?.[1]} L={L} autoRead />
        </Dialog>
      )}
    </>
  )
}
export default function SlackSearchPageView({ id }: { id: string }) {
  const L: Translate = (en, zh) =>
    localStorage.getItem('agenthub.configuration.language') === 'en' ? en : zh
  return (
    <main className="roppo-ui slack-search-page">
      <a href="/chat">{L('Back to chat', '返回会话')}</a>
      <h1>{L('Search Slack', 'Slack 工作区搜索')}</h1>
      {id === 'new' || receiptPattern.test(id) ? (
        <SearchView receipt={id === 'new' ? undefined : id} L={L} />
      ) : (
        <p role="alert">{L('Invalid search link.', '搜索链接无效。')}</p>
      )}
    </main>
  )
}
