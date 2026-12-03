import {useEffect, useId, useRef, useState} from 'react'
import {Check, ChevronDown, X} from 'lucide-react'
import type {ChatSessions} from '../../../src/chat.ts'
import type {CurrentContext} from '../context-card.tsx'
import type {Localize} from '../composer-commands.tsx'
import {useSpotlight} from './use-spotlight.ts'
import './context-usage.css'

type Usage = ReturnType<ChatSessions['contextUsage']>
type Team = ReturnType<ChatSessions['teamContext']>
type Reading = Pick<Usage, 'model' | 'inputTokens' | 'cachedInputTokens' | 'capacity' | 'composition'>
type Part = {id: string; label: string; value: number; color: string}
type Actor = {id: string; name: string; role: string}

function AgentPicker({actors, selected, onChange, L}: {actors: Actor[]; selected: Actor; onChange: (id: string) => void; L: Localize}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const listId = useId()
  useEffect(() => {
    if (!open) return
    wrap.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({preventScroll: true})
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrap.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return <div ref={wrap} className="ah-ctx-select-wrap" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button ref={trigger} type="button" className={'ah-ctx-select-trigger' + (open ? ' is-open' : '')}
      aria-label={L('Agent', '智能体') + ' · ' + selected.name} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => setOpen(!open)} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
      }}>
      <span>{selected.name}</span><ChevronDown size={12} className={'ah-ctx-select-chevron' + (open ? ' is-open' : '')}/>
    </button>
    {open && <div id={listId} className="ah-ctx-dropdown" role="listbox" aria-label={L('Agent', '智能体')} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.stopPropagation(); event.preventDefault(); setOpen(false); trigger.current?.focus(); return
      }
      const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]'))
      const index = options.indexOf(document.activeElement as HTMLButtonElement)
      const position = {ArrowDown: (index + 1) % options.length, ArrowUp: (index - 1 + options.length) % options.length, Home: 0, End: options.length - 1}[event.key]
      if (position !== undefined) { event.preventDefault(); options[position]?.focus() }
    }}>
      {actors.map(actor => <button type="button" key={actor.id} role="option" tabIndex={-1} aria-selected={actor.id === selected.id}
        className={'ah-ctx-dropdown-item' + (actor.id === selected.id ? ' is-active' : '')}
        onClick={() => { onChange(actor.id); setOpen(false); trigger.current?.focus() }}>
        <span className="ah-ctx-dropdown-name">{actor.name}</span>{actor.id === selected.id
          ? <Check size={13} className="ah-ctx-dropdown-check"/> : <span className="ah-ctx-dropdown-role">{actor.role}</span>}
      </button>)}
    </div>}
  </div>
}

function reducedMotion() {
  return document.documentElement.dataset.appearanceMotion === 'on' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Animate the difference between two published readings. The first reading is shown immediately.
function UsageNumber({value, locale}: {value: number; locale: string}) {
  const [shown, setShown] = useState(value)
  const last = useRef(value)
  useEffect(() => {
    const start = last.current
    if (value === start || reducedMotion()) { last.current = value; setShown(value); return }
    const at = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const t = Math.min(1,(now-at)/520)
      last.current = Math.round(value + (start-value) * (1-t) ** 3)
      setShown(last.current)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <>{shown.toLocaleString(locale)}</>
}

function GrowthSweep({value}: {value: number}) {
  const layer = useRef<HTMLSpanElement>(null)
  const previous = useRef(value)
  useEffect(() => {
    const grew = value > previous.current
    previous.current = value
    if (!grew || reducedMotion()) return
    const animation = layer.current?.animate([
      {transform:'translateX(-110%)',opacity:0.8}, {transform:'translateX(110%)',opacity:0},
    ], {duration:720,easing:'ease-out'})
    return () => animation?.cancel()
  }, [value])
  return <span className="ah-ctx-growth" ref={layer} aria-hidden="true"/>
}

function Segments({parts, total, label, value, unit, L}: {parts: Part[]; total: number; label: string; value?: number; unit: string; L: Localize}) {
  const [hovered, setHovered] = useState<string>()
  const [focused, setFocused] = useState<string>()
  const active = hovered ?? focused
  const locale = L('en','zh-CN')
  const format = (amount: number) => amount.toLocaleString(locale) + ' ' + unit
  return <>
    {total > 0 && <div className="ah-ctx-bar-wrap">
      <div className="ah-ctx-bar-track" role={value == null ? 'img' : 'meter'} aria-label={label}
        aria-valuemin={value == null ? undefined : 0} aria-valuemax={value == null ? undefined : total}
        aria-valuenow={value == null ? undefined : Math.min(value, total)}
        aria-valuetext={value == null ? undefined : (value * 100 / total).toLocaleString(L('en', 'zh-CN'), {maximumFractionDigits: 1}) + '%'}>
        {parts.map(part => <span key={part.id} data-part={part.id}
          className={'ah-ctx-bar-seg' + (active ? (active === part.id ? ' is-highlighted' : ' is-dimmed') : '')}
          style={{flexGrow:part.value}} title={part.label + ' · ' + format(part.value)}><span className="ah-ctx-segment-fill" style={{background:part.color}}><GrowthSweep value={part.value}/></span></span>)}
      </div>
      <div className="ah-ctx-bar-ticks" aria-hidden="true">{[0,25,50,75,100].map(n => <span key={n}>{n}%</span>)}</div>
    </div>}
    <div className="ah-ctx-rows">{parts.map(part => <button key={part.id} type="button"
      aria-label={L('Highlight ', '高亮') + part.label} aria-description={format(part.value)}
      className={'ah-ctx-row-card' + (part.id === 'free' ? ' is-free' : '') + (active === part.id ? ' is-hovered' : '')}
      onMouseEnter={() => setHovered(part.id)} onMouseLeave={() => setHovered(undefined)}
      onFocus={() => { setHovered(undefined); setFocused(part.id) }} onBlur={() => setFocused(undefined)} onClick={event => event.currentTarget.focus()}>
      <GrowthSweep value={part.value}/>
      <span className="ah-ctx-row-left"><span className="ah-ctx-swatch" style={{background: part.color}}/><span className="ah-ctx-row-label">{part.label}</span></span>
      <span className="ah-ctx-tok"><UsageNumber value={part.value} locale={locale}/> {unit}</span>
    </button>)}</div>
  </>
}

function UsageReading({row, title, L}: {row: Reading; title: string; L: Localize}) {
  const {inputTokens: used, cachedInputTokens: cached, capacity, composition} = row
  const number = (n: number | null) => n == null ? '—' : n.toLocaleString(L('en', 'zh-CN'))
  const bytes = L('bytes','字节')
  const breakdown = L('Chat input composition', '对话输入构成')
  const cachedKnown = cached != null && used != null && cached <= used
  const windowParts: Part[] = []
  if (used != null) {
    if (cachedKnown) windowParts.push({id:'cached',label:L('Cached input','缓存输入'),value:cached,color:'#3ea87b'})
    windowParts.push({id:'input',label:cachedKnown ? L('Uncached input','未缓存输入') : L('Reported model input','模型上报的输入'),value:used - (cachedKnown ? cached : 0),color:'#4f83d1'})
    if (capacity != null) windowParts.push({id:'free',label:L('Remaining window','剩余窗口'),value:Math.max(0,capacity-used),color:'var(--lum-rim-strong)'})
  }
  const parts: Part[] = composition ? [
    {id:'system',label:L('System instructions','系统提示'),value:composition.system,color:'#4f83d1'},
    {id:'tools',label:L('Tool definitions','工具定义'),value:composition.tools,color:'#7e6bd6'},
    {id:'memory',label:L('Memory','记忆'),value:composition.memory,color:'#3aa7b0'},
    {id:'conversation',label:L('Conversation & task data','对话与任务信息'),value:composition.conversation,color:'#3ea87b'},
    {id:'attachments',label:L('Attachment references','附件引用'),value:composition.attachments,color:'#db943b'},
  ] : []
  return <>
    <section className="ah-ctx-section" aria-label={title}>
      <div className="ah-ctx-summary">
        {cachedKnown && used > 0 && <span className="ah-ctx-cache-pill" title={number(cached) + ' / ' + number(used)}>
          {L('Cache hit ', 'Cache 命中 ')}{(cached * 100 / used).toLocaleString(L('en','zh-CN'), {maximumFractionDigits: 1})}%</span>}
        {(used != null || capacity != null) && <span className="ah-ctx-cap">{used == null ? '—' : <UsageNumber value={used} locale={L('en','zh-CN')}/>} / {number(capacity)} tokens</span>}
      </div>
      {used != null && <Segments parts={windowParts} total={capacity ?? 0} value={used} label={title} unit="tokens" L={L}/>}
      {used == null && <p className="usage-note">{L('Model token count not reported yet','模型尚未上报 token 数')}</p>}
      {used != null && capacity == null && <p className="usage-note">{L('Window capacity not reported','模型未提供窗口容量')}</p>}
      {row.model && <dl className="ah-ctx-model"><dt>{L('Model','模型')}</dt><dd>{row.model}</dd></dl>}
    </section>
    {composition && <section className="ah-ctx-section" aria-label={breakdown}>
      <h4>{breakdown} · {bytes}</h4>
      <Segments parts={parts} total={parts.reduce((n,part) => n + part.value, 0)} label={breakdown} unit={bytes} L={L}/>
      {!!composition.files.length && <ul className="ah-ctx-files">{composition.files.map(file => <li key={file.id}>{file.name} · {number(file.bytes)} {bytes}</li>)}</ul>}
    </section>}
    {used != null && !composition && <p className="usage-note">{L('This turn has no recorded input breakdown.', '这轮未记录分类明细。')}</p>}
  </>
}

export function ContextUsageInspector({current, L, direct, focusOnReveal, onClose, loadTeam, teamRevision, workerLabel, taskLabel}: {
  current: CurrentContext; L: Localize; direct?: boolean; focusOnReveal: boolean; onClose?: () => void
  loadTeam?: (signal: AbortSignal) => Promise<Team>; teamRevision?: string
  workerLabel?: (id: string) => string | undefined; taskLabel?: (id: string) => string | undefined
}) {
  const [team, setTeam] = useState<Team>([])
  const [teamFailed, setTeamFailed] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const close = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const heading = useId()
  const spotlight = useSpotlight()
  useEffect(() => {
    if (focusOnReveal) (close.current ?? title.current)?.focus({preventScroll: true})
  }, [focusOnReveal])
  useEffect(() => {
    if (!loadTeam) return
    const controller = new AbortController()
    loadTeam(controller.signal).then(rows => {
      if (!controller.signal.aborted) { setTeam(rows); setTeamFailed(false) }
    }, () => { if (!controller.signal.aborted) setTeamFailed(true) })
    return () => controller.abort()
  }, [loadTeam,teamRevision])
  const primary: Actor = {id:'', name:direct ? 'Roppo' : 'Router',role:L('Primary','主智能体')}
  const actors: Actor[] = [primary]
  const rowsByActor = new Map<string, Team>()
  for (const row of team) {
    const isChild = row.role === 'subagent'
    const id = isChild ? row.agentId : row.workerId
    if (!id) continue
    const key = row.role + '/' + id
    if (!rowsByActor.has(key)) {
      const role = isChild ? L('Assistant','子助手') : 'Worker'
      actors.push({id:key,name:workerLabel?.(id) || (isChild ? role + ' · ' + id.slice(-8) : id),role})
      rowsByActor.set(key, [])
    }
    rowsByActor.get(key)!.push(row)
  }
  const selected = actors.find(actor => actor.id === selectedId) ?? primary
  const usage = current.data
  const budget = usage?.budget
  const windowLabel = L('Model window','模型窗口')
  const budgetLabel = L('Host context budget','宿主上下文预算')
  const reported = !!usage && (usage.inputTokens != null || usage.capacity != null || !!usage.composition)
  return <section className="lg-glass lg-spotlight ah-ctx-card" aria-labelledby={heading} {...spotlight}>
    <header className="ah-ctx-head"><h3 id={heading} ref={title} tabIndex={onClose ? undefined : -1} className="ah-ctx-title">{L('Context usage','上下文用量')}</h3>
      <AgentPicker actors={actors} selected={selected} onChange={setSelectedId} L={L}/>
      {onClose&&<button type="button" className="rp-icon-button" ref={close} onClick={onClose} aria-label={L('Close context usage','关闭上下文用量')}><X size={14}/></button>}
    </header>
    <div className="ah-ctx-body">
      {teamFailed && <p role="status" className="usage-note">{L('Could not refresh agent usage.', '暂时无法刷新智能体用量。')}</p>}
      {selected.id ? rowsByActor.get(selected.id)?.map(row => <div className="ah-ctx-section" key={row.activity}>
        {row.ticketId && taskLabel?.(row.ticketId) && <h4>{taskLabel(row.ticketId)}</h4>}
        <UsageReading row={row} title={windowLabel} L={L}/>
      </div>) : <>
        {usage?.previous && !direct && <p className="usage-note">{L('Showing the last recorded usage','显示上次用量记录')}</p>}
        {current.failed && <p className="usage-note" role="status">{usage ? L('Couldn’t refresh usage','暂时无法刷新用量') : L('Usage unavailable','暂时无法读取用量')}</p>}
        {!current.failed && !reported && !budget && <p className="usage-note" role="status">{current.empty || usage
          ? L('No usage reported yet','暂无用量记录') : L('Loading…','读取中…')}</p>}
        {reported && <UsageReading row={usage} title={windowLabel} L={L}/>}
        {budget && <section className="ah-ctx-section" aria-label={budgetLabel}><h4>{budgetLabel}</h4>
          <span className="ah-ctx-cap">{(budget.bytes + budget.reservedBytes).toLocaleString(L('en','zh-CN'))} / {budget.maxBytes.toLocaleString(L('en','zh-CN'))} {L('bytes','字节')}</span>
          <Segments label={budgetLabel} total={budget.maxBytes} value={budget.bytes + budget.reservedBytes} unit={L('bytes','字节')} L={L}
            parts={[{id:'request',label:L('Request','请求'),value:budget.bytes,color:'#4f83d1'}, {id:'reserved',label:L('Reserved','预留'),value:budget.reservedBytes,color:'#7e6bd6'},
              {id:'free',label:L('Available','可用'),value:Math.max(0,budget.maxBytes-budget.bytes-budget.reservedBytes),color:'var(--lum-rim-strong)'}]}/>
        </section>}
      </>}
    </div>
  </section>
}
