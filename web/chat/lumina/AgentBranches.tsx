import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Check, GitFork, Square } from 'lucide-react'
import type { ChatSessions } from '../../../src/chat.ts'
import type { DirectAssistant } from '../../../src/direct-harness.ts'
import { shortAssistantTitle, type AssistantStage } from '../../../src/assistant-timeline.ts'
import type { Localize } from '../composer-commands.tsx'
import type { CompanionPhase } from '../companion-state.ts'
import { toolLabel } from '../tool-trace.tsx'
import { TodoChecklist } from '../todo-checklist.tsx'
import { RoppoCharacter } from '../roppo-character.tsx'
import { timelineWindowMs, useTimelineMotion, useTimelineViewport } from './use-timeline-viewport.ts'
import { useTimelineReadings } from './use-timeline-readings.ts'
import { TimelineTrack } from './timeline-track.tsx'
import { leadTimeline, type LeadCall, type LeadPeriod } from './lead-timeline.ts'
import { assistantLanes, branchPoints, timelinePeerLinks } from './assistant-lanes.ts'
import { PeerHistory, TimelinePeerLinks } from './timeline-peer-links.tsx'
import './agent-branches.css'

type Timeline = ReturnType<ChatSessions['timelineContext']>
type AgentBranchesProps = {
  assistants: DirectAssistant[]
  target?: { id: string }
  revealMember: (runId: string, id: string) => void
  calls?: readonly LeadCall[]
  start?: number
  end?: number
  running: boolean
  leadRunning: boolean
  loadTeam?: (signal: AbortSignal) => Promise<Timeline>
  teamRevision?: string
  onStop?: (id: string) => Promise<void>
  L: Localize
}

const laneHeight = 50
const leadY = laneHeight / 2
const laneY = (index: number) => leadY + (index + 1) * laneHeight
const tones = ['teal', 'purple', 'amber', 'emerald', 'rose'] as const
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
const compact = (number: number) => number >= 1_000_000 ? (number / 1_000_000).toFixed(2) + 'M'
  : number >= 1000 ? (number / 1000).toFixed(number >= 100_000 ? 0 : 1) + 'K' : String(number)
const stageTitle = (stage: AssistantStage, L: Localize) => 'title' in stage ? stage.title : ({
  list: L('List files', '查看目录'), search: L('Search project', '搜索项目'), read: L('Read material', '读取材料'),
  edit: L('Prepare changes', '整理改动'), command: L('Run command', '运行命令'), connector: L('Read connected data', '读取连接数据'),
})[stage.activity]

function leadToolTitle(call: LeadCall, L: Localize) {
  if (call.trace?.kind === 'command' || call.name === 'workspace_shell') return L('Run command', '运行命令')
  if (call.name === 'apply_artifact' || call.name === 'file_patch') return L('Apply changes', '应用改动')
  return toolLabel({ name: call.name, action: call.action }, L)
}

function leadTitle(period: LeadPeriod, L: Localize) {
  if (period.kind === 'plan') return L('Break down task', '拆解任务')
  if (period.kind === 'summarize') return L('Summarize results', '汇总结果')
  return period.calls.length > 1 ? L('Parallel tool calls', '并行调用工具') : leadToolTitle(period.calls[0], L)
}

function overviewMeta(name: string, start: number, end: number | undefined, L: Localize) {
  if (end === undefined) return name
  const ms = Math.max(0, end - start)
  const duration = ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + L(' s', ' 秒')
  return name + ' · ' + duration
}

function assignmentOverview(task: string, title: string) {
  const text = task.replace(/\s+/gu, ' ').trim()
  if (text === title) return undefined
  const characters = Array.from(text)
  return characters.length <= 180 ? text : characters.slice(0, 179).join('') + '…'
}

function status(assistant: DirectAssistant, L: Localize): { phase: CompanionPhase; label: string } {
  if (assistant.state === 'completed') {
    switch (assistant.stageReview) {
      case 'awaiting-user': return { phase: 'waiting', label: L('Awaiting your decision', '等你确认') }
      case 'stopped': return { phase: 'offline', label: L('Stopped by request', '已按要求停止') }
      case 'pending': return { phase: 'waiting', label: L('Awaiting review', '待验收') }
      case 'accept': return { phase: 'completed', label: L('Accepted', '已验收') }
      case 'revise': return { phase: 'waiting', label: L('Revision requested', '待修订') }
      case 'superseded': return { phase: 'offline', label: L('Superseded', '旧版本') }
    }
  }
  switch (assistant.state) {
    case 'starting': return { phase: 'waiting', label: L('Waiting', '等待中') }
    case 'running': return { phase: 'working', label: L('Running', '执行中') }
    case 'completed': return { phase: 'completed', label: assistant.collected ? L('Returned', '已回传') : L('Finished', '已完成') }
    case 'failed': return { phase: 'failed', label: L('Failed', '失败') }
    case 'cancelled': return { phase: 'stopped', label: L('Stopped', '已停止') }
    default: return { phase: 'offline', label: L('Interrupted', '已中断') }
  }
}

export default function AgentBranches({ assistants, target, revealMember, calls, start, end, running, leadRunning, loadTeam, teamRevision, onStop, L }: AgentBranchesProps) {
  const [width, setWidth] = useState(0)
  const [overviewAt, setOverviewAt] = useState<number>()
  const overview = overviewAt !== undefined
  const [selectedId, setSelectedId] = useState<string>()
  const [hoveredId, setHoveredId] = useState<string>()
  const [stopping, setStopping] = useState<string>()
  const hasAssistants = assistants.length > 0
  const team = useTimelineReadings(hasAssistants ? loadTeam : undefined, teamRevision)
  const motion = useTimelineMotion()
  const lanes = useMemo(() => assistantLanes(assistants), [assistants])
  const peerLinks = useMemo(() => timelinePeerLinks(lanes), [lanes])
  const leadPeriods = useMemo(() => leadTimeline(assistants, calls ?? [], start, end), [assistants, calls, start, end])
  const earliest = hasAssistants
    ? Math.min(start ?? Infinity, ...assistants.map(row => row.createdAt), ...leadPeriods.map(period => period.start))
    : Date.now()
  const latest = Math.max(earliest, end ?? 0,
    ...assistants.map(row => Math.max(row.collectedAt ?? 0, row.endedAt ?? 0, row.startedAt ?? 0, row.createdAt)),
    ...peerLinks.map(link => Math.max(link.sourceIndex === undefined ? 0 : link.sentAt ?? 0,
      link.targetIndex === undefined ? 0 : link.deliveredAt ?? 0)),
    ...leadPeriods.map(period => period.end ?? period.start))
  const { track, ruler, world, epoch, follow, pause, resume, panBy, reveal } = useTimelineViewport({
    canFollow: running && motion && hasAssistants, overview, running, width, earliest, latest,
  })
  const entries = useRef(new Map<string, boolean>())
  for (const row of assistants) if (!entries.current.has(row.id)) entries.current.set(row.id, running)

  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasAssistants, track])

  const requestedDock = useRef<HTMLButtonElement>(null)
  const revealed = useRef<typeof target>(undefined)
  useLayoutEffect(() => {
    if (!target || target === revealed.current || !width) return
    const row = assistants.find(assistant => assistant.id === target.id)
    if (!row) return
    revealed.current = target
    setSelectedId(row.id)
    setOverviewAt(undefined)
    if (running && !row.endedAt) resume()
    else reveal(row.endedAt ?? row.startedAt ?? row.createdAt)
    requestedDock.current?.focus({preventScroll:true})
    requestedDock.current?.scrollIntoView({block:'nearest'})
  }, [target, width, running, assistants, reveal, resume])

  if (!hasAssistants) return <div className="bench-reader-idle">
    <GitFork size={25} aria-hidden="true" />
    <span>{L('No sub-agents in this conversation yet.', '当前会话还没有子 Agent。')}</span>
  </div>

  const rootName = L('Roppo lead', 'Roppo 主控')
  const rows = lanes.map(assistant => ({
    ...assistant, tone: tones[assistant.ordinal % tones.length]!,
    name: assistant.title || assistant.template || L('Assistant', '助手') + ' ' + (assistant.ordinal + 1),
    shortTitle: assistant.title || shortAssistantTitle(assistant.task) || L('Assistant task', '助手任务'),
    ...status(assistant, L),
  }))
  const selected = rows.find(row => row.id === selectedId)
  const ancestry: string[] = []
  for (let row = selected; row; row = row.parentIndex === undefined || row.parentIndex < 0 ? undefined : rows[row.parentIndex]) {
    ancestry.unshift(row.name)
    if (row.parentIndex === -1) ancestry.unshift(rootName)
    if (row.parentIndex === undefined) ancestry.unshift(L('Parent outside this view', '本轮以外的父任务'))
  }
  const waitingFor = selected?.waitingFor?.map(id => {
    const peer = rows.findLast(row => (row.assistantId ?? row.id) === id)
    return peer?.name || selected.peerEvents?.find(event => event.to === id)?.recipientName || L('Teammate', '同伴')
  })
  const relativeTime = (at: number) => clock(Math.max(0, Math.floor((at - earliest) / 1000)))
  const windowed = !overview
  const viewportEnd = overviewAt ?? latest
  const span = Math.max(1, viewportEnd - earliest)
  const inset = 7
  const origin = windowed ? epoch - timelineWindowMs : earliest
  const horizon = windowed ? epoch + timelineWindowMs * 2 : viewportEnd
  const worldWidth = windowed ? width * 3 : width
  const x = (at: number) => windowed ? (at - origin) * width / timelineWindowMs
    : inset + Math.max(0, width - 2 * inset) * ((at - earliest) / span)
  const visible = (at: number) => at >= origin && at <= horizon
  const tickCount = width >= 440 ? 5 : width >= 230 ? 4 : 3
  const tickStep = Math.max(1, Math.ceil((windowed ? timelineWindowMs : span) / 1000 / tickCount))
  const firstTick = windowed ? Math.max(0, Math.ceil((origin - earliest) / 1000 / tickStep) * tickStep) : 0
  const ticks = Array.from({ length: windowed ? tickCount * 3 + 1 : tickCount }, (_, index) => firstTick + index * tickStep)
    .filter(seconds => windowed ? visible(earliest + seconds * 1000) : seconds * 1000 < span * 0.8)
  const height = (rows.length + 1) * laneHeight
  const readings = new Map(team?.windows?.map(reading => [reading.agentId, reading]))
  const primaryUsage = readings.get(null)
  const contexts = [{ id: 'lead', name: rootName, tone: 'blue', usage: primaryUsage },
    ...rows.map(row => ({ ...row, usage: readings.get(row.id) }))]
  const capacities = new Set(contexts.map(item => item.usage?.capacity))
  const capacity = capacities.size === 1 ? primaryUsage?.capacity : undefined

  const canStop = selected && onStop && (selected.state === 'starting' || selected.state === 'running')

  return <section className="rp-branch" aria-label={L('Agent collaboration timeline', 'Agent 协作时间线')}>
    <div className="rp-branch__body">
      <div className="rp-branch__ruler">
        <span className="rp-branch__ruler-left">{L('Roppo crew', 'Roppo 编队')}</span>
        <div className="rp-branch__ruler-right">
          <div className="rp-branch__ruler-strip" ref={ruler} aria-hidden="true">
            {ticks.map(seconds => <span className="rp-branch__tick" key={seconds} data-start={!windowed&&seconds===0||undefined}
              style={{ left: x(earliest + seconds * 1000) }}>{clock(seconds)}</span>)}
          </div>
          {running && motion ? <button type="button" className="rp-branch__now-badge"
            onClick={follow ? pause : () => { setOverviewAt(undefined); resume() }}
            title={follow ? L('Pause live following','暂停实时跟随') : L('Follow the live timeline','返回实时时间线')}>
            {follow ? L('Live', '实时') : L('Back to live','返回实时')}
          </button>
            : <button type="button" className="rp-branch__now-badge"
              onClick={() => setOverviewAt(overview ? undefined : latest)}>
              {overview ? L('Back to timeline window', '返回窗口') : L('View full timeline', '查看全程')}
            </button>}
        </div>
      </div>
      <div className="rp-branch__stage">
        <div className="rp-branch__dock">
          <div className="rp-branch__dock-item is-lead" data-tone="blue">
            <span className="rp-branch__dock-accent" />
            <span className="rp-branch__dock-sprite"><RoppoCharacter phase={leadRunning ? 'working' : 'idle'} paused={!leadRunning} /></span>
            <span className="rp-branch__dock-meta">
              <span className="rp-branch__dock-name" title={rootName}>{rootName}</span>
              <span className="rp-branch__dock-sub">{running && !leadRunning ? L('Replied', '已回复') : L('Coordination', '调度')}</span>
            </span>
          </div>
          {rows.map(row => <button type="button" key={row.id} data-tone={row.tone} aria-expanded={selectedId === row.id}
            ref={row.id === target?.id ? requestedDock : undefined}
            data-depth={row.depth} style={{'--rpb-depth': Math.min(3, Math.max(0, row.depth - 1))} as CSSProperties}
            data-enter={entries.current.get(row.id) ? '' : undefined}
            className={'rp-branch__dock-item' + (row.state === 'running' ? ' is-busy' : '') + (hoveredId === row.id || selectedId === row.id ? ' is-hot' : '')}
            title={row.task} onMouseEnter={() => setHoveredId(row.id)} onMouseLeave={() => setHoveredId(undefined)}
            onFocus={() => setHoveredId(row.id)} onBlur={() => setHoveredId(undefined)}
            onClick={() => setSelectedId(id => id === row.id ? undefined : row.id)}>
            <span className="rp-branch__dock-accent" aria-hidden="true" />
            <span className="rp-branch__dock-sprite"><RoppoCharacter phase={row.phase} workerId={row.id} paused={row.state !== 'running'} /></span>
            <span className="rp-branch__dock-meta">
              <span className="rp-branch__dock-name" title={row.name}>{row.name}</span>
              <span className="rp-branch__dock-sub">{row.label}</span>
            </span>
          </button>)}
        </div>
        <TimelineTrack track={track} height={height} following={follow} panBy={panBy} pannable={!overview}
          label={L('Timeline lanes. Use left and right arrows to scroll.', '协作泳道，按左右方向键滑动。')}>
          {!!width && <div className="rp-branch__clip" ref={world} style={{width:worldWidth}}>
            <div className="rp-branch__grid" aria-hidden="true">
              {ticks.map(seconds => <i key={seconds} style={{ left: x(earliest + seconds * 1000) }} />)}
            </div>
            <svg className="rp-branch__lines" width={worldWidth} height={height} viewBox={`0 0 ${worldWidth} ${height}`} aria-hidden="true">
              <line className="rp-branch__rail" data-tone="blue" x1={x(Math.max(origin,earliest))} x2={x(running ? horizon : Math.min(horizon, latest))} y1={leadY} y2={leadY} />
              {rows.map(row => {
                const y = laneY(row.index)
                const parentY = row.parentIndex === undefined ? undefined : laneY(row.parentIndex)
                const fork = x(row.createdAt)
                const activeStart = x(row.startedAt ?? row.endedAt ?? horizon)
                const activeEnd = x(row.endedAt ?? horizon)
                const join = row.collectedAt === undefined || !visible(row.collectedAt) ? undefined : x(row.collectedAt)
                return <g className="rp-branch__g" key={row.id} data-tone={row.tone}
                  data-enter={entries.current.get(row.id) ? '' : undefined}
                  data-hot={hoveredId === row.id || selectedId === row.id ? '' : undefined}
                  data-faded={hoveredId && hoveredId !== row.id ? '' : undefined}>
                  {parentY !== undefined && visible(row.createdAt) && <path className="rp-branch__curve" d={`M ${fork} ${parentY} V ${y - 8} Q ${fork} ${y} ${fork + 6} ${y}`} />}
                  {activeStart >= 0 && <line className="rp-branch__rail" data-wait="" x1={Math.max(0,fork + 6)} x2={Math.max(0,fork + 6,activeStart)} y1={y} y2={y} />}
                  {activeEnd > Math.max(0,activeStart) && <line className="rp-branch__rail" x1={Math.max(0,activeStart)} x2={activeEnd} y1={y} y2={y} />}
                  {parentY !== undefined && join !== undefined && <path className="rp-branch__curve rp-branch__return-path"
                    d={`M ${Math.max(0,activeEnd)} ${y} H ${Math.max(0,activeEnd,join - 6)} Q ${join} ${y} ${join} ${y - 8} V ${parentY}`} />}
                  {row.endedAt !== undefined && visible(row.endedAt) && <circle className="rp-branch__end" cx={activeEnd} cy={y} r={3}
                    data-result={row.state} />}
                </g>
              })}
            </svg>
            <div className="rp-branch__markers">
              {branchPoints(lanes,'createdAt').filter(point => visible(point.at)).map(({at,parent}) =>
                <span key={parent + ':' + at} className="rp-branch__fork-node" data-tone={rows[parent]?.tone ?? 'blue'}
                  style={{left:x(at),top:laneY(parent)}} aria-hidden="true" />)}
              {branchPoints(lanes,'collectedAt').filter(point => visible(point.at)).map(({at,parent,count}) => <span key={parent + ':' + at} className="rp-branch__return-dot"
                title={(rows[parent]?.name ?? rootName) + L(' collected', ' 已读取') + ' · ' + count}
                style={{left:x(at),top:laneY(parent)}}>
                <Check size={9} strokeWidth={2.6} aria-hidden="true" />
              </span>)}
            </div>
            <TimelinePeerLinks links={peerLinks} rows={rows} x={x} y={laneY} from={origin} until={horizon} time={relativeTime} L={L} />
            <div className="rp-branch__lane" data-lead="" style={{ top: 0, height: laneHeight }}
              data-faded={hoveredId ? '' : undefined}>
              {leadPeriods.map(period => {
                const stop = period.end ?? (leadRunning ? horizon : latest)
                if (stop < origin || period.start > horizon || stop < period.start) return null
                const left = Math.max(0, x(period.start))
                const right = Math.min(worldWidth, x(stop))
                const title = leadTitle(period, L)
                return <span key={period.id} className="rp-branch__block" tabIndex={0} data-tone="blue"
                  data-overview-title={title} data-overview-meta={overviewMeta(rootName, period.start, period.end ?? (!leadRunning ? latest : undefined), L)}
                  data-overview-detail={period.kind === 'tool' && period.calls.length > 1
                    ? [...new Set(period.calls.map(call => leadToolTitle(call, L)))].join(L(', ', '、')) : undefined}
                  data-live={leadRunning && period.end === undefined ? '' : undefined}
                  data-failed={period.kind === 'tool' && period.calls.every(call => call.state === 'failed') ? '' : undefined}
                  style={{ left, width: Math.max(2, right - left) }}>
                  <span className="rp-branch__block-label">{title}</span>
                </span>
              })}
            </div>
            {rows.map(row => {
              const end = row.endedAt ?? horizon
              if(row.startedAt===undefined)return null
              const start = row.startedAt
              const stages = (row.stages ?? []).filter(stage=>stage.at>=start && stage.at<=end)
              const segments = [{id:'assignment',at:start,title:row.shortTitle},...stages.map(stage=>({...stage,title:stageTitle(stage,L)}))]
              return <div className="rp-branch__lane" key={row.id}
                data-enter={entries.current.get(row.id) ? '' : undefined}
                data-faded={hoveredId && hoveredId !== row.id ? '' : undefined}
                style={{ top: (row.index + 1) * laneHeight, height: laneHeight }}>
                {segments.map((segment,index)=>{
                  const stop=segments[index+1]?.at??end
                  if(stop<origin||segment.at>horizon||stop===segment.at&&index<segments.length-1)return null
                  if(index===0&&segments.length>1&&(stop-segment.at<120||segment.title===segments[1]!.title))return null
                  const left=Math.max(0,x(segment.at))
                  const right=Math.min(worldWidth,x(stop))
                  return <span key={segment.id} className="rp-branch__block" tabIndex={0} data-tone={row.tone}
                    data-overview-title={segment.title}
                    data-overview-meta={overviewMeta(row.name, segment.at, segments[index + 1]?.at ?? row.endedAt, L)}
                    data-overview-detail={index === 0 ? assignmentOverview(row.task, segment.title) : undefined}
                    data-live={row.state==='running' && index===segments.length-1 ? '' : undefined}
                    data-failed={row.state==='failed' && index===segments.length-1 ? '' : undefined}
                    style={{left,width:Math.max(2,right-left)}}>
                    <span className="rp-branch__block-label">{segment.title}</span>
                  </span>
                })}
              </div>
            })}
          </div>}
          {follow && <div className="rp-branch__now-line" aria-hidden="true" />}
        </TimelineTrack>
      </div>
    </div>
    {selected && <div className="rp-branch__details">
      <strong>{selected.task}</strong>
      <p>{ancestry.join(' › ')}</p>
      {selected.dependencies?.length ? <p>{L('Depends on', '前置任务')} {selected.dependencies
        .map(id => rows.find(row => row.id === id)?.name).filter(Boolean).join(L(', ', '、'))}</p> : null}
      <p>{selected.label}{selected.blocked && ' · ' + L('Needs a decision', '需要协调')}</p>
      {!!waitingFor?.length && <p>{L('Waiting for a reply from', '等待回复')} {waitingFor.join(L(', ', '、'))}</p>}
      {selected.todo && <TodoChecklist key={selected.id} plan={selected.todo} assistants={assistants}
        reveal={(_, id) => revealMember(selected.runId, id)} L={L}/>}
      <PeerHistory links={peerLinks} rows={rows} selected={selected.index} time={relativeTime} L={L} />
      {!!selected.stages?.length && <ol>{selected.stages.map(stage=><li key={stage.id}>{stageTitle(stage,L)}</li>)}</ol>}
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
          {capacity != null && <span className="rp-branch__ctx-limit">{compact(capacity)} {L('per agent', '窗口/节点')}</span>}
        </span>
      </div>
      <ul className="rp-branch__ctx-grid">
        {contexts.map(({ id, name, tone, usage }) => {
          const knownCapacity = !!usage?.capacity && usage.capacity > 0
          const fill = usage?.inputTokens == null ? 0 : knownCapacity ? Math.min(1, usage.inputTokens / usage.capacity!) : 1
          return <li key={id} data-tone={tone} data-faded={hoveredId && hoveredId !== id ? '' : undefined}>
            <span className="rp-branch__ctx-swatch" aria-hidden="true" />
            <span className="rp-branch__ctx-name" title={name}>{name}</span>
            <span className="rp-branch__ctx-bar" aria-hidden="true"><i style={{ transform: `scaleX(${fill})` }} /></span>
            <span className="rp-branch__ctx-num" data-full={knownCapacity && fill >= .85 ? '' : undefined}
              title={usage?.inputTokens == null ? L('Usage not reported', '尚未上报用量') : String(usage.inputTokens)}>
              {usage?.inputTokens == null ? '—' : compact(usage.inputTokens)}
            </span>
          </li>
        })}
      </ul>
      {team?.totalTokens != null && <div className="rp-branch__usage">
        <span title={team.totalTokens.toLocaleString()}>
          {team.partial ? L('Reported', '已上报') : L('Run total', '本次累计')} {compact(team.totalTokens)} Token
        </span>
        {team.uncachedInputTokens != null && <span title={team.uncachedInputTokens.toLocaleString()}>
          {L('Uncached input', '未缓存输入')} {compact(team.uncachedInputTokens)}
        </span>}
        {team.cachePercent != null && <span className="rp-branch__cache-pill">
          {L('Cache hit', '缓存命中')} {team.cachePercent.toFixed(2)}%
        </span>}
      </div>}
    </footer>
  </section>
}
