import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, GitFork, Square } from 'lucide-react'
import type { ChatSessions } from '../../../src/chat.ts'
import type { DirectAssistant } from '../../../src/direct-harness.ts'
import type { Localize } from '../composer-commands.tsx'
import type { CompanionPhase } from '../companion-state.ts'
import { RoppoCharacter } from '../roppo-character.tsx'
import './agent-branches.css'

type Team = ReturnType<ChatSessions['teamContext']>
type ContextReading = Pick<Team[number], 'inputTokens' | 'cachedInputTokens' | 'capacity'>
type AgentBranchesProps = {
  assistants: DirectAssistant[]
  start?: number
  end?: number
  running: boolean
  primaryUsage?: ContextReading
  loadTeam?: (signal: AbortSignal) => Promise<Team>
  teamRevision?: string
  onStop?: (id: string) => Promise<void>
  L: Localize
}

const laneHeight = 50
const leadY = laneHeight / 2
const tones = ['teal', 'purple', 'amber', 'emerald', 'rose'] as const
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
const compact = (number: number) => number >= 1000 ? (number / 1000).toFixed(number >= 100_000 ? 0 : 1) + 'K' : String(number)

function status(assistant: DirectAssistant, L: Localize): { phase: CompanionPhase; label: string } {
  switch (assistant.state) {
    case 'starting': return { phase: 'waiting', label: L('Waiting', '等待中') }
    case 'running': return { phase: 'working', label: L('Running', '执行中') }
    case 'completed': return { phase: 'completed', label: assistant.collected ? L('Returned', '已回传') : L('Finished', '已完成') }
    case 'failed': return { phase: 'failed', label: L('Failed', '失败') }
    case 'cancelled': return { phase: 'stopped', label: L('Stopped', '已停止') }
    default: return { phase: 'offline', label: L('Interrupted', '已中断') }
  }
}

export default function AgentBranches({ assistants, start, end, running, primaryUsage, loadTeam, teamRevision, onStop, L }: AgentBranchesProps) {
  const track = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [selectedId, setSelectedId] = useState<string>()
  const [hoveredId, setHoveredId] = useState<string>()
  const [stopping, setStopping] = useState<string>()
  const [team, setTeam] = useState<Team>([])
  const hasAssistants = assistants.length > 0

  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasAssistants])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  useEffect(() => {
    if (!loadTeam || !hasAssistants) return
    const controller = new AbortController()
    loadTeam(controller.signal).then(rows => {
      if (!controller.signal.aborted) setTeam(rows)
    }, () => {})
    return () => controller.abort()
  }, [loadTeam, teamRevision, hasAssistants])

  if (!hasAssistants) return <div className="bench-reader-idle">
    <GitFork size={25} aria-hidden="true" />
    <span>{L('No sub-agents in this conversation yet.', '当前会话还没有子 Agent。')}</span>
  </div>

  const rootName = L('Roppo lead', 'Roppo 主控')
  const rows = assistants.map((assistant, index) => ({
    ...assistant, index, tone: tones[index % tones.length],
    name: assistant.template || L('Assistant', '助手') + ' ' + (index + 1),
    ...status(assistant, L),
  }))
  const selected = rows.find(row => row.id === selectedId)
  const earliest = Math.min(start ?? Infinity, ...rows.map(row => row.createdAt))
  const latest = Math.max(earliest, end ?? 0, running ? now : 0,
    ...rows.map(row => Math.max(row.collectedAt ?? 0, row.endedAt ?? 0, row.startedAt ?? 0, row.createdAt)))
  const span = Math.max(1, latest - earliest)
  const elapsed = latest - earliest
  const inset = 7
  const x = (at: number) => inset + Math.max(0, width - 2 * inset) * ((at - earliest) / span)
  const tickCount = width >= 440 ? 5 : width >= 230 ? 4 : 3
  const tickStep = Math.max(1, Math.ceil(span / 1000 / tickCount))
  const ticks = Array.from({ length: tickCount }, (_, index) => index * tickStep)
    .filter(seconds => seconds * 1000 < span * 0.8)
  const height = (rows.length + 1) * laneHeight
  const readings = new Map<string, ContextReading>()
  for (const reading of team) {
    if (reading.agentId && !readings.has(reading.agentId)) readings.set(reading.agentId, reading)
  }
  const contexts = [{ id: 'lead', name: rootName, tone: 'blue', usage: primaryUsage },
    ...rows.map(row => ({ ...row, usage: readings.get(row.id) }))]
  const capacities = new Set(contexts.map(item => item.usage?.capacity))
  const capacity = capacities.size === 1 ? primaryUsage?.capacity : undefined
  const measured = contexts.flatMap(item => item.usage ? [item.usage] : [])
  const totalInput = measured.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0)
  const cache = totalInput && measured.length === contexts.length &&
    measured.every(row => row.inputTokens != null && row.cachedInputTokens != null)
    ? Math.round(measured.reduce((sum, row) => sum + row.cachedInputTokens!, 0) / totalInput * 100) : undefined

  const returns: { position: number; count: number }[] = []
  const observedTimes = rows.flatMap(row => row.collectedAt === undefined ? [] : [row.collectedAt]).sort((a,b) => a-b)
  for (const at of observedTimes) {
    const position = Math.max(15, Math.min(width - 17, x(at)))
    const previous = returns.at(-1)
    if (previous && position - previous.position < 30) previous.count++
    else returns.push({ position, count: 1 })
  }
  const forkCount = new Map<number, number>()
  const forkStems = new Map<string, number>()
  for (const row of rows) {
    const fork = x(row.createdAt)
    const slot = Math.round(fork / 8)
    const prior = forkCount.get(slot) ?? 0
    forkCount.set(slot, prior + 1)
    forkStems.set(row.id, Math.min(Math.max(inset, width - 13), fork + Math.min(prior, 5) * (width >= 300 ? 6 : 3)))
  }
  const canStop = selected && onStop && (selected.state === 'starting' || selected.state === 'running')

  return <section className="rp-branch" aria-label={L('Agent collaboration timeline', 'Agent 协作时间线')}>
    <div className="rp-branch__body">
      <div className="rp-branch__ruler" aria-hidden="true">
        <span className="rp-branch__ruler-left">{L('Roppo crew', 'Roppo 编队')}</span>
        <div className="rp-branch__ruler-right">
          {ticks.map(seconds => <span className="rp-branch__tick" key={seconds} style={{ left: x(earliest + seconds * 1000) }}>{clock(seconds)}</span>)}
          {running ? <span className="rp-branch__now-badge">{L('Live', '实时')}</span>
            : <span className="rp-branch__elapsed">{elapsed < 1000 ? elapsed + 'ms' : clock(Math.floor(elapsed / 1000))}</span>}
        </div>
      </div>
      <div className="rp-branch__stage">
        <div className="rp-branch__dock">
          <div className="rp-branch__dock-item is-lead" data-tone="blue">
            <span className="rp-branch__dock-accent" />
            <span className="rp-branch__dock-sprite"><RoppoCharacter phase={running ? 'working' : 'idle'} paused={!running} /></span>
            <span className="rp-branch__dock-meta">
              <span className="rp-branch__dock-name" title={rootName}>{rootName}</span>
              <span className="rp-branch__dock-sub">{L('Coordination', '调度')}</span>
            </span>
          </div>
          {rows.map(row => <button type="button" key={row.id} data-tone={row.tone} aria-expanded={selectedId === row.id}
            className={'rp-branch__dock-item' + (row.state === 'running' ? ' is-busy' : '') + (hoveredId === row.id || selectedId === row.id ? ' is-hot' : '')}
            title={row.task} onMouseEnter={() => setHoveredId(row.id)} onMouseLeave={() => setHoveredId(undefined)}
            onFocus={() => setHoveredId(row.id)} onBlur={() => setHoveredId(undefined)}
            onClick={() => setSelectedId(id => id === row.id ? undefined : row.id)}>
            <span className="rp-branch__dock-accent" aria-hidden="true" />
            <span className="rp-branch__dock-sprite"><RoppoCharacter phase={row.phase} workerId={row.id} paused={row.state !== 'running'} /></span>
            <span className="rp-branch__dock-meta">
              <span className="rp-branch__dock-name">{row.name}</span>
              <span className="rp-branch__dock-sub">{row.label}</span>
            </span>
          </button>)}
        </div>
        <div className="rp-branch__track" ref={track} style={{ height }}>
          <div className="rp-branch__grid" aria-hidden="true">
            {ticks.map(seconds => <i key={seconds} style={{ left: x(earliest + seconds * 1000) }} />)}
          </div>
          {!!width && <div className="rp-branch__clip">
            <svg className="rp-branch__lines" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
              <line className="rp-branch__rail" data-tone="blue" x1={x(earliest)} x2={x(latest)} y1={leadY} y2={leadY} />
              {rows.map(row => {
                const y = leadY + (row.index + 1) * laneHeight
                const fork = forkStems.get(row.id) ?? x(row.createdAt)
                const activeStart = x(row.startedAt ?? row.endedAt ?? latest)
                const activeEnd = x(row.endedAt ?? latest)
                const join = row.collectedAt === undefined ? undefined : x(row.collectedAt)
                return <g className="rp-branch__g" key={row.id} data-tone={row.tone}
                  data-hot={hoveredId === row.id || selectedId === row.id ? '' : undefined}
                  data-faded={hoveredId && hoveredId !== row.id ? '' : undefined}>
                  <path className="rp-branch__curve" pathLength={1} d={`M ${fork} ${leadY} V ${y - 8} Q ${fork} ${y} ${fork + 6} ${y}`} />
                  <line className="rp-branch__rail" data-wait="" x1={fork + 6} x2={Math.max(fork + 6, activeStart)} y1={y} y2={y} />
                  {activeEnd > activeStart && <line className="rp-branch__rail" x1={activeStart} x2={activeEnd} y1={y} y2={y} />}
                  {join !== undefined && <path className="rp-branch__curve" pathLength={1}
                    d={`M ${activeEnd} ${y} H ${Math.max(activeEnd,join - 6)} Q ${join} ${y} ${join} ${y - 8} V ${leadY}`} />}
                </g>
              })}
            </svg>
            <div className="rp-branch__markers">
              {[...new Set(rows.map(row => row.createdAt))].map(at =>
                <span key={at} className="rp-branch__fork-node" data-tone="blue" style={{ left: x(at), top: leadY }} aria-hidden="true" />)}
              {returns.map(({position, count}) => <span key={position} className="rp-branch__join" data-joined=""
                title={L('Returned', '已回传') + ' ' + count} style={{ left: position, top: leadY }}>
                <Check size={9.5} strokeWidth={2.6} aria-hidden="true" />{count}
              </span>)}
            </div>
            {rows.map(row => {
              const left = Math.min(x(row.startedAt ?? row.createdAt), Math.max(0, width - 28))
              const wide = Math.max(28, x(row.endedAt ?? latest) - left)
              return <div className="rp-branch__lane" key={row.id}
                data-faded={hoveredId && hoveredId !== row.id ? '' : undefined}
                style={{ top: (row.index + 1) * laneHeight, height: laneHeight }}>
                <span className="rp-branch__block" data-tone={row.tone} title={row.task}
                  data-live={row.state === 'running' ? '' : undefined}
                  data-failed={row.state === 'failed' ? '' : undefined}
                  style={{ left, width: wide }}>
                  <span className="rp-branch__block-label">{row.task}</span>
                </span>
              </div>
            })}
          </div>}
          {running && <div className="rp-branch__now-line" aria-hidden="true" />}
        </div>
      </div>
    </div>
    {selected && <div className="rp-branch__details">
      <strong>{selected.task}</strong>
      {selected.dependencies?.length ? <p>{L('Depends on', '前置任务')} {selected.dependencies
        .map(id => rows.find(row => row.id === id)?.name).filter(Boolean).join(L(', ', '、'))}</p> : null}
      <p>{selected.label}</p>
      {selected.report && <p>{selected.report}</p>}
      {selected.error && <p>{selected.error}</p>}
      {canStop && <button type="button" disabled={stopping === selected.id} onClick={async () => {
        setStopping(selected.id)
        try { await onStop(selected.id) } finally { setStopping(undefined) }
      }}><Square size={11} aria-hidden="true" />{L('Stop', '停止')}</button>}
    </div>}
    <footer className="rp-branch__ctx">
      <div className="rp-branch__ctx-head">
        <span className="rp-branch__ctx-title">{L('Context isolation', '上下文隔离')}</span>
        <span className="rp-branch__ctx-right">
          {cache !== undefined && <span className="rp-branch__cache-pill">{L('Cache hit', 'Cache 命中')} {cache}%</span>}
          {capacity != null && <span className="rp-branch__ctx-limit">{compact(capacity)} {L('per agent', '窗口/节点')}</span>}
        </span>
      </div>
      <ul className="rp-branch__ctx-grid">
        {contexts.map(({ id, name, tone, usage }) => {
          const fill = usage?.inputTokens != null && usage.capacity ? Math.min(100, usage.inputTokens / usage.capacity * 100) : 0
          return <li key={id} data-tone={tone} data-faded={hoveredId && hoveredId !== id ? '' : undefined}>
            <span className="rp-branch__ctx-swatch" aria-hidden="true" />
            <span className="rp-branch__ctx-name" title={name}>{name}</span>
            <span className="rp-branch__ctx-bar" aria-hidden="true"><i style={{ width: fill + '%' }} /></span>
            <span className="rp-branch__ctx-num" data-full={fill >= 85 ? '' : undefined}
              title={usage?.inputTokens == null ? L('Usage not reported', '尚未上报用量') : String(usage.inputTokens)}>
              {usage?.inputTokens == null ? '—' : compact(usage.inputTokens)}
            </span>
          </li>
        })}
      </ul>
    </footer>
  </section>
}
