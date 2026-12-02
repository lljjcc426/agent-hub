import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, CornerDownLeft, Ellipsis, Folder, History, Plus, Quote, Search, Square, TerminalSquare, X } from 'lucide-react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import type { Localize } from './composer-commands.tsx'
import '@xterm/xterm/css/xterm.css'
import './workspace-terminal.css'
import { CommandHistory } from './lumina/CommandHistory.tsx'

type Session = { id: string; number: number; label?: string; author: 'user'|'agent'; shell: string; exited: boolean }
type Listing = { enabled: boolean; selectedId?: string; sessions: Session[]; directory?: string }
type Output = { reset: boolean; data: string; cursor: number; cols: number; rows: number; exited: boolean }
class Failure extends Error { constructor(readonly status: number, readonly code: string) { super(code) } }
async function request<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, body === undefined ? { signal } : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  if (!res.ok) throw new Failure(res.status, (await res.json().catch(() => ({}))).code ?? '')
  return res.json()
}
// Keep acknowledged input ordered across tab switches; unmounting only detaches the display.
const inputs = new Map<string, { text: string; errors: Set<() => void> }>()
function queueInput(url: string, text: string, onError: () => void) {
  const pending = inputs.get(url)
  if (pending) { pending.text += text; pending.errors.add(onError); return }
  const batch = { text, errors: new Set([onError]) }
  inputs.set(url, batch)
  queueMicrotask(async () => {
    try {
      while (batch.text) {
        let length = Math.min(32000, batch.text.length)
        if (length < batch.text.length && /[\uD800-\uDBFF]/.test(batch.text[length-1]!)) length--
        const data = batch.text.slice(0,length)
        batch.text = batch.text.slice(length)
        const body = {action:'input', data, requestId:crypto.randomUUID()}
        try { await request(url,body) }
        catch (error) { if(error instanceof Failure) throw error; await request(url,body) }
      }
    } catch { for(const notify of batch.errors) notify() }
    finally { inputs.delete(url) }
  })
}
function terminalTheme(node: HTMLElement): ITheme {
  const css = getComputedStyle(node), value = (key: string) => css.getPropertyValue('--term-' + key).trim()
  return { background: value('bg'), foreground: value('fg'), cursor: value('cursor'), cursorAccent: value('bg'),
    selectionBackground: value('selection'), black: value('black'), red: value('red'), green: value('green'),
    yellow: value('yellow'), blue: value('blue'), magenta: value('magenta'), cyan: value('cyan'),
    brightBlack: value('muted'), white: value('white'), brightWhite: value('white') }
}
function label(s: Session, L: Localize) {
  if (s.label) return 'Agent · ' + s.label
  return (s.author === 'agent' ? L('Agent terminal ', 'Agent 终端 ') : L('Terminal ', '终端 ')) + s.number
}
function Console({ url, session, L, quote, onClose, onRefresh }: {
  url: string; session: Session; L: Localize; quote: (value: string) => void; onClose: () => void; onRefresh: () => void
}) {
  const viewport = useRef<HTMLDivElement>(null), term = useRef<Terminal>(null), search = useRef<SearchAddon>(null)
  const findInput = useRef<HTMLInputElement>(null), menu = useRef<HTMLDetailsElement>(null)
  const [selectedText, setSelection] = useState(''), [foundText,setFoundText] = useState(''), [finding, setFinding] = useState(false), [needle, setNeedle] = useState('')
  const [connection, setConnection] = useState<'live'|'connecting'|'retry'|'ended'|'input-error'>('connecting')
  const [reconnect, setReconnect] = useState(0), [confirmClose, setConfirmClose] = useState(false)
  const [copied, setCopied] = useState(false)
  const refresh = useRef(onRefresh); refresh.current = onRefresh
  const selection=selectedText || (finding ? foundText : '')
  const editable = session.author === 'user'
  useEffect(() => {
    const node = viewport.current!
    const surface = new Terminal({ fontFamily: 'Menlo, Consolas, monospace', fontSize: 13, lineHeight: 1.24,
      cursorBlink: true, cursorStyle: 'bar', scrollback: 600, theme: terminalTheme(node),
      allowProposedApi: false, disableStdin: true, screenReaderMode: true })
    const fit = new FitAddon(), finder = new SearchAddon()
    surface.loadAddon(fit); surface.loadAddon(finder); surface.open(node)
    term.current = surface; search.current = finder; setSelection(''); setConnection('connecting')
    const ctrl = new AbortController(), signal = ctrl.signal
    let ready = false, ended = false, inputFailed = false, lastSize = '', cursor: number | undefined
    let sizeTimer: number | undefined
    const write = (data: string) => new Promise<void>(resolve => surface.write(data, resolve))
    const failedInput = () => {
      if (signal.aborted) return
      inputFailed = true; ready = false; surface.options.disableStdin = true; setConnection('input-error')
    }
    surface.onSelectionChange(() => setSelection(surface.getSelection()))
    surface.onData(data => {
      if (!ready || !editable || ended) return
      queueInput(url,data,failedInput)
    })
    surface.attachCustomKeyEventHandler(event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        if (event.type === 'keydown') { event.preventDefault(); setFinding(true); requestAnimationFrame(() => findInput.current?.focus()) }
        return false
      }
      return true
    })
    const resize = () => {
      if (!node.clientWidth || !node.clientHeight || signal.aborted) return
      fit.fit()
      const { cols, rows } = surface, size = cols + 'x' + rows
      if (!ready || ended || size === lastSize || cols < 2 || rows < 1) return
      lastSize = size
      void request(url, { action: 'resize', cols, rows }, signal).catch(() => { lastSize = '' })
    }
    const observer = new ResizeObserver(() => {
      window.clearTimeout(sizeTimer); sizeTimer = window.setTimeout(resize, 85)
    })
    observer.observe(node)
    const appearance = new MutationObserver(() => { surface.options.theme = terminalTheme(node) })
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme','class','style'] })
    const poll = async () => {
      let delay = 400
      while (!signal.aborted) {
        try {
          const result = await request<Output>(url + '/output' + (cursor === undefined ? '' : '?after=' + cursor), undefined, signal)
          if (signal.aborted) return
          if (result.reset) { ready = false; surface.reset(); surface.resize(result.cols, result.rows); lastSize = '' }
          if (result.data) await write(result.data)
          if (signal.aborted) return
          const first = cursor === undefined
          cursor = result.cursor; ended = result.exited; ready = !ended && !inputFailed
          surface.options.disableStdin = !ready || !editable
          setConnection(ended ? 'ended' : inputFailed ? 'input-error' : 'live')
          if (first || result.reset) resize()
          if (ended) { refresh.current(); return }
          delay = 400
        } catch (err) {
          if (signal.aborted) return
          ready = false; surface.options.disableStdin = true; setConnection('retry')
          if (err instanceof Failure && [401,403,404].includes(err.status)) { refresh.current(); return }
          await new Promise(r => setTimeout(r, delay)); delay = Math.min(3000, delay * 2)
        }
      }
    }
    void poll()
    return () => {
      ctrl.abort(); observer.disconnect(); appearance.disconnect()
      window.clearTimeout(sizeTimer); term.current = null; search.current = null; surface.dispose()
    }
  }, [url, editable, reconnect])
  function find(previous = false, query = needle, incremental = false) {
    if (!query) { term.current?.clearSelection(); setSelection(''); setFoundText(''); return }
    if (previous) search.current?.findPrevious(query)
    else search.current?.findNext(query,{incremental})
    // xterm may update an existing programmatic selection without a selection-change event.
    setFoundText(term.current?.getSelection() ?? '')
  }
  function dismissFind() { setFinding(false); setFoundText(''); search.current?.clearDecorations(); term.current?.focus() }
  const takeQuote = () => { if (selection.trim()) quote(selection); if (menu.current) menu.current.open = false }
  const actionButton = (title: string, icon: React.ReactNode, act: () => void, disabled = false) =>
    <button type="button" className="term-icon" aria-label={title} title={title} onClick={act} disabled={disabled}>{icon}</button>
  return <>
    <div className="term-tools">
      <span className="term-shell">{session.shell}</span>
      {selection && actionButton(L('Quote selection in chat','引用选区到对话'), <Quote size={15}/>, takeQuote)}
      {actionButton(L('Find in terminal','在终端中查找'), <Search size={15}/>, () => { setFinding(true); requestAnimationFrame(() => findInput.current?.focus()) })}
      <details ref={menu} className="term-menu" onToggle={event => { if (!event.currentTarget.open) setConfirmClose(false) }}>
        <summary aria-label={L('Terminal actions','终端操作')} title={L('Terminal actions','终端操作')}><Ellipsis size={17}/></summary>
        <div className="term-menu-content" onKeyDown={event => { if (event.key === 'Escape' && menu.current) menu.current.open = false }}>
          <button type="button" disabled={!selection} onClick={async () => {
            try { await navigator.clipboard.writeText(selection); setCopied(true) } catch { term.current?.focus() }
          }}>{copied ? <Check size={15}/> : <Copy size={15}/>} {L('Copy selection','复制选区')}</button>
          <button type="button" disabled={!selection} onClick={takeQuote}><Quote size={15}/> {L('Quote in chat','引用到对话')}</button>
          <button type="button" disabled={connection !== 'live'} onClick={() => {
            void request(url,{action:'interrupt'}).catch(()=>setConnection('input-error')); if (menu.current) menu.current.open = false
          }}><CornerDownLeft size={15}/> {L('Interrupt command','中断命令')}<kbd>⌃C</kbd></button>
          <button type="button" onClick={() => { if (confirmClose || session.exited) onClose(); else setConfirmClose(true) }}>
            <Square size={14}/> {confirmClose ? L('End this shell now','确认结束此会话') : L('End session','结束会话')}</button>
        </div>
      </details>
    </div>
    {finding && <form className="term-find" onSubmit={event => { event.preventDefault(); find() }}>
      <Search size={14}/><input ref={findInput} aria-label={L('Find text','查找文本')} placeholder={L('Find text','查找文本')} value={needle}
        onChange={event => { setNeedle(event.target.value); find(false,event.target.value,true) }}
        onKeyDown={event => { if(event.key==='Escape') dismissFind(); if(event.shiftKey && event.key==='Enter') {event.preventDefault();find(true)} }}/>
      {actionButton(L('Previous match','上一处'), <ArrowUp size={14}/>, () => find(true))}
      {actionButton(L('Next match','下一处'), <ArrowDown size={14}/>, () => find())}
      {actionButton(L('Close search','关闭查找'), <X size={14}/>, dismissFind)}
    </form>}
    <div className="term-screen" ref={viewport} aria-label={label(session,L)} />
    {connection !== 'live' && connection !== 'connecting' && <div className="term-notice" role="status">
      {connection === 'ended' ? L('Shell exited','Shell 已退出') : connection === 'retry' ? L('Reconnecting…','正在重新连接…') : L('Input delivery interrupted','终端输入连接中断')}
      {connection !== 'ended' && <button onClick={() => setReconnect(r => r + 1)}>{L('Reconnect','重新连接')}</button>}
    </div>}
  </>
}

export default function WorkspaceTerminal({ conversation, L, quote }: { conversation: string; L: Localize; quote: (value: string) => void }) {
  const base = '/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/terminals'
  const [list, setList] = useState<Listing>(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [history,setHistory] = useState(false)
  const initial = useRef(crypto.randomUUID()), version = useRef(0), alive = useRef(true)
  async function refresh() {
    const n = ++version.current
    try {
      const value = await request<Listing>(base)
      if (alive.current && n === version.current) { setList(value); setError('') }
      return value
    } catch (err) {
      if (alive.current && n === version.current) setError(err instanceof Failure ? err.code : 'connection')
    }
  }
  useEffect(() => {
    alive.current = true
    let cancelled = false
    void (async () => {
      const value = await refresh()
      if (!cancelled && value?.enabled && !value.sessions.length) {
        try { await request(base, { requestId: initial.current, ifEmpty: true }); if (!cancelled) await refresh() }
        catch { if (!cancelled) setError('open') }
      }
    })()
    const timer = setInterval(() => { if (!document.hidden) void refresh() }, 3000)
    return () => { cancelled = true; alive.current = false; clearInterval(timer) }
  }, [base])
  async function act(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await action(); await refresh() }
    catch (err) { if (alive.current) setError(err instanceof Failure ? err.code : 'connection') }
    finally { if (alive.current) setBusy(false) }
  }
  const current = list?.sessions.find(s => s.id === list.selectedId)
  const historyTitle=history?L('Return to live terminal','返回实时终端'):L('Command history','命令历史')
  return <section className="work-terminal" aria-label={L('Workspace terminal','工作区终端')}>
    <header className="term-bar">
      {list?.directory && <span className="term-folder"><Folder size={15}/><span>{list.directory}</span></span>}
      {!history && current && <label className="term-select"><select value={current.id} disabled={busy} aria-label={L('Terminal session','终端会话')}
        onChange={e => { const id=e.target.value; void act(() => request(base+'/'+id,{action:'select'})) }}>
        {list?.sessions.map(s => <option key={s.id} value={s.id}>{label(s,L)}</option>)}</select><ChevronDown size={12}/></label>}
      <button type="button" className="term-icon" aria-label={historyTitle} title={historyTitle} onClick={()=>setHistory(value=>!value)}>
        {history?<TerminalSquare size={15}/>:<History size={15}/>}
      </button>
      {!history && <button type="button" className="term-icon" disabled={!list?.enabled || busy} title={L('New terminal','新建终端')} aria-label={L('New terminal','新建终端')}
        onClick={() => void act(() => request(base,{requestId:crypto.randomUUID()}))}><Plus size={16}/></button>}
    </header>
    {error && <div className="term-notice" role="status">{error==='terminal_limit'?L('Close a session to open another.','请先结束一个会话，再新建终端。'):L('The terminal could not connect.','终端连接失败。')}
      <button onClick={()=>void refresh()}>{L('Retry','重试')}</button></div>}
    {history ? <CommandHistory conversation={conversation} L={L}/> : list && !list.enabled
      ? <div className="bench-reader-idle"><TerminalSquare size={24}/><span>{L('Interactive terminals are unavailable on this host.','当前实例未启用交互终端。')}</span></div>
      : current ? <Console key={current.id} session={current} url={base+'/'+current.id} L={L} quote={quote}
      onRefresh={()=>void refresh()} onClose={()=>void act(()=>request(base+'/'+current.id,{action:'close'}))}/>
      : <div className="bench-reader-idle"><TerminalSquare size={24}/><span>{L('Open a terminal in this workspace','在此工作区打开终端')}</span></div>}
  </section>
}
