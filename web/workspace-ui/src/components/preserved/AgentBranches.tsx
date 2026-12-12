import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, ListChecks } from 'lucide-react';
import type { TimelineUsage } from '../../../../../src/usage-contract';
import { BlobMascot } from '../BlobMascot';
import { RoppoTodoList } from '../RoppoTodoList';
import type { RoppoBotState } from '../../engine/roppo-player.js';
import { timelineWindowMs, useTimelineMotion, useTimelineViewport } from './use-timeline-viewport';
import { TimelineTrack } from './timeline-track';
import { leadTimeline, type LeadPeriod } from './lead-timeline';
import { assistantLanes, branchPoints, timelinePeerLinks } from './assistant-lanes';
import { assistantExitMs, useAssistantLanes } from './use-assistant-lanes';
import { PeerHistory, TimelinePeerLinks } from './timeline-peer-links';
import type {
  ContextReading,
  LeadCall,
  StageActivity,
  TimelineAssistant,
} from './timeline-types';
import './agent-branches.css';

const laneHeight = 50;
const leadY = laneHeight / 2;
const laneY = (index: number) => leadY + (index + 1) * laneHeight;
const tones = ['teal', 'purple', 'amber', 'emerald', 'rose'] as const;
const clock = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
const compact = (number: number) =>
  number >= 1_000_000 ? (number / 1_000_000).toFixed(2) + 'M'
  : number >= 1000 ? (number / 1000).toFixed(number >= 100_000 ? 0 : 1) + 'K' : String(number);
const demoRootName = 'Roppo 主控';
const STAGE_TITLES: Record<StageActivity, string> = {
  list: '查看目录',
  search: '搜索项目',
  read: '读取材料',
  edit: '整理改动',
  command: '运行命令',
  connector: '读取连接数据',
};

const DEMO_ASSISTANTS: TimelineAssistant[] = [
  {
    id: 'slack-manager',
    assistantId: 'slack-manager',
    runId: 'run-1',
    parentTaskId: 'run-1',
    delegationDepth: 1,
    title: 'Slack 经理',
    task: '定位 #ai开发小分队 Lương Tú 账号并配置按需 @ 唤醒',
    shortTitle: 'Slack 按需唤醒',
    variant: 'slack-manager',
    state: 'completed',
    collected: true,
    createdAt: 1800,
    startedAt: 2600,
    endedAt: 11800,
    collectedAt: 12600,
    stages: [
      { id: 'sm-1', at: 2600, activity: 'search' },
      { id: 'sm-2', at: 5200, activity: 'read' },
      { id: 'sm-3', at: 8000, activity: 'edit' },
    ],
    peerEvents: [
      {
        id: 'peer-1',
        sequence: 1,
        kind: 'question',
        state: 'entered',
        sourceActivation: 'slack-manager',
        targetActivation: 'harness-audit',
        to: 'harness-audit',
        senderName: 'Slack 经理',
        recipientName: 'Harness 审核',
        sentAt: 6200,
        deliveredAt: 6500,
      },
      {
        id: 'peer-2',
        sequence: 2,
        kind: 'reply',
        state: 'entered',
        sourceActivation: 'harness-audit',
        targetActivation: 'slack-manager',
        to: 'slack-manager',
        senderName: 'Harness 审核',
        recipientName: 'Slack 经理',
        sentAt: 7000,
        deliveredAt: 7300,
      },
    ],
    inputTokens: 28_400,
    cachedInputTokens: 19_600,
    capacity: 200_000,
  },
  {
    id: 'harness-audit',
    assistantId: 'harness-audit',
    runId: 'run-1',
    parentTaskId: 'run-1',
    delegationDepth: 1,
    title: 'Harness 审核',
    task: '排查 WebSocket 重连退避未清零并验证单元测试',
    shortTitle: '重连退避排查',
    variant: 'harness-audit',
    state: 'completed',
    collected: true,
    createdAt: 2100,
    startedAt: 3100,
    endedAt: 14200,
    collectedAt: 14800,
    stages: [
      { id: 'ha-1', at: 3100, activity: 'read' },
      { id: 'ha-2', at: 6800, activity: 'command' },
      { id: 'ha-3', at: 11200, activity: 'edit' },
    ],
    inputTokens: 41_100,
    cachedInputTokens: 27_400,
    capacity: 200_000,
  },
];

const DEMO_CALLS: LeadCall[] = [
  {
    id: 'call-1',
    runId: 'run-1',
    kind: 'tool',
    name: 'direct_search',
    action: '搜索项目文件',
    trace: { kind: 'search' },
    startedAt: 600,
    endedAt: 1500,
    state: 'completed',
  },
  {
    id: 'call-2',
    runId: 'run-1',
    kind: 'tool',
    name: 'direct_delegate',
    action: '分派子任务',
    startedAt: 1800,
    endedAt: 2100,
    state: 'completed',
  },
  {
    id: 'call-3',
    runId: 'run-1',
    kind: 'tool',
    name: 'direct_delegate',
    action: '分派子任务',
    startedAt: 2100,
    endedAt: 2500,
    state: 'completed',
  },
  {
    id: 'call-4',
    runId: 'run-1',
    kind: 'tool',
    name: 'connector_tool_call',
    action: '调用连接工具',
    trace: { kind: 'read' },
    startedAt: 5200,
    endedAt: 8200,
    state: 'completed',
  },
  {
    id: 'call-5',
    runId: 'run-1',
    kind: 'tool',
    name: 'direct_read',
    action: '读取项目文件',
    trace: { kind: 'read' },
    startedAt: 7600,
    endedAt: 9400,
    state: 'completed',
  },
  {
    id: 'call-6',
    runId: 'run-1',
    kind: 'tool',
    name: 'direct_read',
    action: '读取项目文件',
    trace: { kind: 'read' },
    startedAt: 13000,
    endedAt: 14200,
    state: 'completed',
  },
];

const DEMO_END = 17_600;
const DEMO_LEAD_USAGE: ContextReading = {
  inputTokens: 64_800,
  cachedInputTokens: 44_600,
  capacity: 200_000,
};

function leadToolTitle(call: LeadCall) {
  if (call.trace?.kind === 'command' || call.name === 'workspace_shell') return '运行命令';
  if (call.name === 'apply_artifact' || call.name === 'file_patch') return '应用改动';
  return call.action;
}

function leadTitle(period: LeadPeriod) {
  if (period.kind === 'plan') return '拆解任务';
  if (period.kind === 'summarize') return '汇总结果';
  return period.calls.length > 1 ? '并行调用工具' : leadToolTitle(period.calls[0]);
}

function overviewMeta(name: string, start: number, end: number | undefined) {
  if (end === undefined) return name;
  const ms = Math.max(0, end - start);
  const duration = ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒';
  return name + ' · ' + duration;
}

function assignmentOverview(task: string, title: string) {
  const text = task.replace(/\s+/gu, ' ').trim();
  if (text === title) return undefined;
  const characters = Array.from(text);
  return characters.length <= 180 ? text : characters.slice(0, 179).join('') + '…';
}

function status(assistant: TimelineAssistant): { mascot: RoppoBotState; label: string } {
  switch (assistant.state) {
    case 'starting':
      return { mascot: 'waiting', label: '等待中' };
    case 'running':
      return { mascot: 'working', label: '执行中' };
    case 'completed':
      switch (assistant.stageReview) {
        case 'awaiting-user': return { mascot: 'waiting', label: '等你确认' };
        case 'stopped': return { mascot: 'idle', label: '已按要求停止' };
        case 'pending': return { mascot: 'waiting', label: '待验收' };
        case 'accept': return { mascot: 'finished', label: '已验收' };
        case 'revise': return { mascot: 'waiting', label: '待修订' };
        case 'superseded': return { mascot: 'idle', label: '旧版本' };
        default: return { mascot: 'finished', label: assistant.collected ? '已回传' : '已完成' };
      }
    case 'failed':
      return { mascot: 'failed', label: '失败' };
    case 'cancelled':
      return { mascot: 'idle', label: '已停止' };
    default:
      return { mascot: 'sleeping', label: '已中断' };
  }
}

export function AgentBranches({
  assistants = DEMO_ASSISTANTS,
  calls = DEMO_CALLS,
  start = 0,
  end = assistants === DEMO_ASSISTANTS ? DEMO_END : undefined,
  running = false,
  leadRunning = false,
  rootName = demoRootName,
  primaryUsage = DEMO_LEAD_USAGE,
  totals,
}: {
  assistants?: TimelineAssistant[];
  calls?: readonly LeadCall[];
  start?: number;
  end?: number;
  running?: boolean;
  leadRunning?: boolean;
  rootName?: string;
  primaryUsage?: ContextReading;
  totals?: TimelineUsage;
}) {
  const [width, setWidth] = useState(0);
  const [overviewAt, setOverviewAt] = useState<number>();
  const overview = overviewAt !== undefined;
  const [selectedId, setSelectedId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [childrenOpen, setChildrenOpen] = useState(true);
  const childRowsId = useId();
  const hasAssistants = assistants.length > 0;
  const motion = useTimelineMotion();
  const lanes = useMemo(() => assistantLanes(assistants), [assistants]);
  const allPeerLinks = useMemo(() => timelinePeerLinks(lanes), [lanes]);
  const { rows: visibleLanes, total, collapsed, toggle } = useAssistantLanes(lanes, childrenOpen, motion);
  const visibleIds = new Set(visibleLanes.map(row => row.id));
  const peerLinks = timelinePeerLinks(visibleLanes, lanes.filter(row => !visibleIds.has(row.id)));
  const leadPeriods = useMemo(
    () => leadTimeline(assistants, calls, start, end),
    [assistants, calls, start, end]
  );
  const earliest = Math.min(
    start || (hasAssistants ? Infinity : Date.now()),
    ...assistants.map((row) => row.createdAt),
    ...leadPeriods.map((period) => period.start)
  );
  const latest = Math.max(
    earliest,
    end ?? 0,
    ...assistants.map((row) =>
      Math.max(row.collectedAt ?? 0, row.endedAt ?? 0, row.startedAt ?? 0, row.createdAt)
    ),
    ...allPeerLinks.map((link) =>
      Math.max(
        link.sourceIndex === undefined ? 0 : (link.sentAt ?? 0),
        link.targetIndex === undefined ? 0 : (link.deliveredAt ?? 0)
      )
    ),
    ...leadPeriods.map((period) => period.end ?? period.start)
  );
  const { track, ruler, world, epoch, follow, pause, resume, panBy } = useTimelineViewport({
    canFollow: running && motion,
    overview,
    running,
    width,
    earliest,
    latest,
  });
  const entries = useRef(new Map<string, boolean>());
  for (const row of assistants) {
    if (!entries.current.has(row.id)) entries.current.set(row.id, running);
  }

  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasAssistants, track]);

  const rows = visibleLanes.map((assistant) => ({
    ...assistant,
    tone: tones[assistant.ordinal % tones.length]!,
    name: assistant.name || assistant.title || assistant.template || '助手 ' + (assistant.ordinal + 1),
    shortTitle: assistant.shortTitle || assistant.title || '助手任务',
    ...status(assistant),
  }));
  const selected = rows.find((row) => row.id === selectedId && !row.exiting);
  const activeHover = rows.some(row => row.id === hoveredId && !row.exiting) ? hoveredId : undefined;
  const ancestry: string[] = [];
  for (
    let row = selected;
    row;
    row = row.groupParentIndex === undefined || row.groupParentIndex < 0 ? undefined : rows[row.groupParentIndex]
  ) {
    ancestry.unshift(row.name);
    if (row.groupParentIndex === -1) ancestry.unshift(rootName);
    if (row.groupParentIndex === undefined) ancestry.unshift('本轮以外的父任务');
  }
  const waitingFor = selected?.waitingFor?.map((id) => {
    const peer = [...rows].reverse().find((row) => (row.assistantId ?? row.id) === id);
    return (
      peer?.name ||
      selected.peerEvents?.find((event) => event.to === id)?.recipientName ||
      '同伴'
    );
  });
  const relativeTime = (at: number) =>
    clock(Math.max(0, Math.floor((at - earliest) / 1000)));
  const windowed = !overview;
  const viewportEnd = overviewAt ?? latest;
  const span = Math.max(1, viewportEnd - earliest);
  const inset = 7;
  const origin = windowed ? epoch - timelineWindowMs : earliest;
  const horizon = windowed ? epoch + timelineWindowMs * 2 : viewportEnd;
  const worldWidth = windowed ? width * 3 : width;
  const x = (at: number) =>
    windowed
      ? ((at - origin) * width) / timelineWindowMs
      : inset + Math.max(0, width - 2 * inset) * ((at - earliest) / span);
  const visible = (at: number) => at >= origin && at <= horizon;
  const tickCount = width >= 440 ? 5 : width >= 230 ? 4 : 3;
  const tickStep = Math.max(
    1,
    Math.ceil((windowed ? timelineWindowMs : span) / 1000 / tickCount)
  );
  const firstTick = windowed
    ? Math.max(0, Math.ceil((origin - earliest) / 1000 / tickStep) * tickStep)
    : 0;
  const ticks = Array.from(
    { length: windowed ? tickCount * 3 + 1 : tickCount },
    (_, index) => firstTick + index * tickStep
  ).filter((seconds) =>
    windowed ? visible(earliest + seconds * 1000) : seconds * 1000 < span * 0.8
  );
  const height = (rows.length + 1) * laneHeight;
  const contexts = [
    { id: 'lead', name: rootName, tone: 'blue', usage: primaryUsage, exiting: false },
    ...rows.map((row) => ({ ...row, usage: row as ContextReading })),
  ];
  const capacities = new Set(contexts.map((item) => item.usage?.capacity));
  const capacity = capacities.size === 1 ? primaryUsage?.capacity : undefined;

  return (
    <section className="rp-branch" aria-label="Agent 协作时间线"
      style={{ '--rpb-exit-duration': assistantExitMs + 'ms' } as CSSProperties}>
      <div className="rp-branch__body">
        <div className="rp-branch__ruler">
          <span className="rp-branch__ruler-left">Roppo 编队</span>
          <div className="rp-branch__ruler-right">
            <div className="rp-branch__ruler-strip" ref={ruler} aria-hidden="true">
              {ticks.map((seconds) => (
                <span
                  className="rp-branch__tick"
                  key={seconds}
                  data-start={(!windowed && seconds === 0) || undefined}
                  style={{ left: x(earliest + seconds * 1000) }}
                >
                  {clock(seconds)}
                </span>
              ))}
            </div>
            {running && motion ? (
              <button
                type="button"
                className="rp-branch__now-badge"
                onClick={
                  follow
                    ? pause
                    : () => {
                        setOverviewAt(undefined);
                        resume();
                      }
                }
                title={follow ? '暂停实时跟随' : '返回实时时间线'}
              >
                {follow ? '实时' : '返回实时'}
              </button>
            ) : (
              <button
                type="button"
                className="rp-branch__now-badge"
                onClick={() => setOverviewAt(overview ? undefined : latest)}
              >
                {overview ? '返回窗口' : '查看全程'}
              </button>
            )}
          </div>
        </div>
        <div className="rp-branch__stage">
          <div className="rp-branch__dock">
            <div className="rp-branch__dock-item is-lead" data-tone="blue">
              <span className="rp-branch__dock-accent" />
              <span className="rp-branch__dock-sprite">
                <span className="roppo-character">
                  <BlobMascot
                    variant="alex"
                    size={64}
                    state={leadRunning ? 'working' : 'idle'}
                    interactive={false}
                  />
                </span>
              </span>
              <span className="rp-branch__dock-meta">
                <span className="rp-branch__dock-name" title={rootName}>
                  {rootName}
                </span>
                <span className="rp-branch__dock-sub">
                  {running && !leadRunning ? '已回复' : '调度'}
                </span>
              </span>
              {total > 0 && (
                <button
                  type="button"
                  className="rp-branch__child-toggle"
                  aria-controls={childRowsId}
                  aria-expanded={childrenOpen}
                  aria-label={childrenOpen ? '收起子智能体' : '展开子智能体'}
                  title={`${childrenOpen ? '收起' : '展开'} ${total} 个子智能体`}
                  onClick={() => { setHoveredId(undefined); setChildrenOpen(value => !value); }}
                >
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <div id={childRowsId} hidden={!childrenOpen}>
            {rows.map((row) => (
              <div
                key={row.id}
                data-tone={row.tone}
                data-depth={row.depth}
                style={{ '--rpb-depth': Math.min(3, Math.max(0, row.depth - 1)) } as CSSProperties}
                data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                data-exit={row.exiting ? '' : undefined}
                className={
                  'rp-branch__dock-item' +
                  (row.state === 'running' ? ' is-busy' : '') +
                  (activeHover === row.id || selected?.id === row.id ? ' is-hot' : '')
                }
                onMouseEnter={() => setHoveredId(row.id)}
                onMouseLeave={() => setHoveredId(undefined)}
                onFocus={() => setHoveredId(row.id)}
                onBlur={() => setHoveredId(undefined)}
              >
                <button type="button" className="rp-branch__dock-select" title={row.task}
                  disabled={row.exiting} aria-expanded={selected?.id === row.id}
                  onClick={() => setSelectedId((id) => (id === row.id ? undefined : row.id))}>
                <span className="rp-branch__dock-accent" aria-hidden="true" />
                <span className="rp-branch__dock-sprite">
                  <span className="roppo-character">
                    <BlobMascot
                      variant={row.variant}
                      size={64}
                      state={row.mascot}
                      interactive={false}
                    />
                  </span>
                </span>
                <span className="rp-branch__dock-meta">
                  <span className="rp-branch__dock-name" title={row.name}>
                    {row.name}
                  </span>
                  <span className="rp-branch__dock-sub">{row.label}</span>
                  {!!row.todo?.steps.length && (
                    <span className="rp-branch__dock-todos" title="查看子智能体清单">
                      <ListChecks size={11} aria-label="任务清单" />
                      {row.todo.steps.filter(step => step.state === 'completed').length}/{row.todo.steps.length}
                    </span>
                  )}
                </span>
                </button>
                {row.childCount > 0 && !row.exiting && (
                  <button type="button" className="rp-branch__child-toggle" aria-expanded={!collapsed.has(row.id)}
                    aria-label={`${collapsed.has(row.id) ? '展开' : '收起'} ${row.name} 的子智能体`}
                    onClick={() => { setHoveredId(undefined); toggle(row.id); }}>
                    <ChevronDown size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            </div>
          </div>
          <TimelineTrack
            track={track}
            height={height}
            following={follow}
            panBy={panBy}
            pannable={!overview}
            label="协作泳道，按左右方向键滑动。"
          >
            {!!width && (
              <div className="rp-branch__clip" ref={world} style={{ width: worldWidth }}>
                <div className="rp-branch__grid" aria-hidden="true">
                  {ticks.map((seconds) => (
                    <i key={seconds} style={{ left: x(earliest + seconds * 1000) }} />
                  ))}
                </div>
                <svg
                  className="rp-branch__lines"
                  width={worldWidth}
                  height={height}
                  viewBox={`0 0 ${worldWidth} ${height}`}
                  aria-hidden="true"
                >
                  <line
                    className="rp-branch__rail"
                    data-tone="blue"
                    x1={x(Math.max(origin, earliest))}
                    x2={x(running ? horizon : Math.min(horizon, latest))}
                    y1={leadY}
                    y2={leadY}
                  />
                  {rows.map((row) => {
                    const y = laneY(row.index);
                    const parentY = row.parentIndex === undefined ? undefined : laneY(row.parentIndex);
                    const fork = x(row.createdAt);
                    const activeStart = x(row.startedAt ?? row.endedAt ?? horizon);
                    const activeEnd = x(row.endedAt ?? horizon);
                    const join =
                      row.collectedAt === undefined || !visible(row.collectedAt)
                        ? undefined
                        : x(row.collectedAt);
                    return (
                      <g
                        className="rp-branch__g"
                        key={row.id}
                        data-tone={row.tone}
                        data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                        data-exit={row.exiting ? '' : undefined}
                        data-hot={activeHover === row.id || selected?.id === row.id ? '' : undefined}
                        data-faded={activeHover && activeHover !== row.id ? '' : undefined}
                      >
                        {parentY !== undefined && visible(row.createdAt) && (
                          <path
                            className="rp-branch__curve"
                            d={`M ${fork} ${parentY} V ${y - 8} Q ${fork} ${y} ${fork + 6} ${y}`}
                          />
                        )}
                        {activeStart >= 0 && (
                          <line
                            className="rp-branch__rail"
                            data-wait=""
                            x1={Math.max(0, fork + 6)}
                            x2={Math.max(0, fork + 6, activeStart)}
                            y1={y}
                            y2={y}
                          />
                        )}
                        {activeEnd > Math.max(0, activeStart) && (
                          <line
                            className="rp-branch__rail"
                            x1={Math.max(0, activeStart)}
                            x2={activeEnd}
                            y1={y}
                            y2={y}
                          />
                        )}
                        {parentY !== undefined && join !== undefined && (
                          <path
                            className="rp-branch__curve rp-branch__return-path"
                            d={`M ${Math.max(0, activeEnd)} ${y} H ${Math.max(0, activeEnd, join - 6)} Q ${join} ${y} ${join} ${y - 8} V ${parentY}`}
                          />
                        )}
                        {row.endedAt !== undefined && visible(row.endedAt) && (
                          <circle
                            className="rp-branch__end"
                            cx={activeEnd}
                            cy={y}
                            r={3}
                            data-result={row.state}
                          />
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="rp-branch__markers">
                  {branchPoints(rows, 'createdAt')
                    .filter((point) => visible(point.at))
                    .map(({ at, parent }) => (
                      <span
                        key={parent + ':' + at}
                        className="rp-branch__fork-node"
                        data-tone={rows[parent]?.tone ?? 'blue'}
                        style={{ left: x(at), top: laneY(parent) }}
                        aria-hidden="true"
                      />
                    ))}
                  {branchPoints(rows, 'collectedAt')
                    .filter((point) => visible(point.at))
                    .map(({ at, parent, count }) => (
                      <span
                        key={parent + ':' + at}
                        className="rp-branch__return-dot"
                        title={(rows[parent]?.name ?? rootName) + ' 已读取 · ' + count}
                        style={{ left: x(at), top: laneY(parent) }}
                      >
                        <Check size={9} strokeWidth={2.6} aria-hidden="true" />
                      </span>
                    ))}
                </div>
                <TimelinePeerLinks
                  links={peerLinks}
                  rows={rows}
                  x={x}
                  y={laneY}
                  from={origin}
                  until={horizon}
                  time={relativeTime}
                />
                <div
                  className="rp-branch__lane"
                  data-lead=""
                  style={{ top: 0, height: laneHeight }}
                  data-faded={activeHover ? '' : undefined}
                >
                  {leadPeriods.map((period) => {
                    const stop = period.end ?? (leadRunning ? horizon : latest);
                    if (stop < origin || period.start > horizon || stop < period.start) return null;
                    const left = Math.max(0, x(period.start));
                    const right = Math.min(worldWidth, x(stop));
                    const title = leadTitle(period);
                    return (
                      <span
                        key={period.id}
                        className="rp-branch__block"
                        tabIndex={0}
                        data-tone="blue"
                        data-overview-title={title}
                        data-overview-meta={overviewMeta(
                          rootName,
                          period.start,
                          period.end ?? (!leadRunning ? latest : undefined)
                        )}
                        data-overview-detail={
                          period.kind === 'tool' && period.calls.length > 1
                            ? [...new Set(period.calls.map((call) => leadToolTitle(call)))].join('、')
                            : undefined
                        }
                        data-live={leadRunning && period.end === undefined ? '' : undefined}
                        data-failed={
                          period.kind === 'tool' &&
                          period.calls.every((call) => call.state === 'failed')
                            ? ''
                            : undefined
                        }
                        style={{ left, width: Math.max(2, right - left) }}
                      >
                        <span className="rp-branch__block-label">{title}</span>
                      </span>
                    );
                  })}
                </div>
                {rows.map((row) => {
                  const end = row.endedAt ?? horizon;
                  if (row.startedAt === undefined) return null;
                  const start = row.startedAt;
                  const stages = (row.stages ?? []).filter(
                    (stage) => stage.at >= start && stage.at <= end
                  );
                  const segments = [
                    { id: 'assignment', at: start, title: row.shortTitle },
                    ...stages.map((stage) => ({
                      ...stage,
                      title: STAGE_TITLES[stage.activity],
                    })),
                  ];
                  return (
                    <div
                      className="rp-branch__lane"
                      key={row.id}
                      data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                      data-exit={row.exiting ? '' : undefined}
                      data-faded={activeHover && activeHover !== row.id ? '' : undefined}
                      style={{ top: (row.index + 1) * laneHeight, height: laneHeight }}
                    >
                      {segments.map((segment, index) => {
                        const stop = segments[index + 1]?.at ?? end;
                        if (
                          stop < origin ||
                          segment.at > horizon ||
                          (stop === segment.at && index < segments.length - 1)
                        ) {
                          return null;
                        }
                        if (
                          index === 0 &&
                          segments.length > 1 &&
                          (stop - segment.at < 120 || segment.title === segments[1]!.title)
                        ) {
                          return null;
                        }
                        const left = Math.max(0, x(segment.at));
                        const right = Math.min(worldWidth, x(stop));
                        return (
                          <span
                            key={segment.id}
                            className="rp-branch__block"
                            tabIndex={row.exiting ? -1 : 0}
                            data-tone={row.tone}
                            data-overview-title={segment.title}
                            data-overview-meta={overviewMeta(
                              row.name,
                              segment.at,
                              segments[index + 1]?.at ?? row.endedAt
                            )}
                            data-overview-detail={
                              index === 0 ? assignmentOverview(row.task, segment.title) : undefined
                            }
                            data-live={
                              row.state === 'running' && index === segments.length - 1
                                ? ''
                                : undefined
                            }
                            data-failed={
                              row.state === 'failed' && index === segments.length - 1
                                ? ''
                                : undefined
                            }
                            style={{ left, width: Math.max(2, right - left) }}
                          >
                            <span className="rp-branch__block-label">{segment.title}</span>
                          </span>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
            {follow && <div className="rp-branch__now-line" aria-hidden="true" />}
          </TimelineTrack>
        </div>
      </div>
      {selected && (
        <div className="rp-branch__details">
          <strong>{selected.task}</strong>
          <p>{ancestry.join(' › ')}</p>
          {selected.dependencies?.length ? (
            <p>
              前置任务{' '}
              {selected.dependencies
                .map((id) => rows.find((row) => row.id === id)?.name)
                .filter(Boolean)
                .join('、')}
            </p>
          ) : null}
          <p>
            {selected.label}
            {selected.blocked && ' · 需要协调'}
          </p>
          {!!waitingFor?.length && <p>等待回复 {waitingFor.join('、')}</p>}
          <PeerHistory
            links={peerLinks}
            rows={rows}
            selected={selected.index}
            time={relativeTime}
          />
          {!!selected.stages?.length && (
            <ol>
              {selected.stages.map((stage) => (
                <li key={stage.id}>{STAGE_TITLES[stage.activity]}</li>
              ))}
            </ol>
          )}
          {selected.error && <p>{selected.error}</p>}
          {!!selected.todo?.steps.length && (
            <RoppoTodoList key={selected.todo.id} todo={selected.todo} label="子智能体清单" initiallyOpen />
          )}
        </div>
      )}
      <footer className="rp-branch__ctx">
        <div className="rp-branch__ctx-head">
          <span className="rp-branch__ctx-title">上下文隔离</span>
          <span className="rp-branch__ctx-right">
            {capacity != null && (
              <span className="rp-branch__ctx-limit">{compact(capacity)} 窗口/节点</span>
            )}
          </span>
        </div>
        <ul className="rp-branch__ctx-grid">
          {contexts.map(({ id, name, tone, usage, exiting }) => {
            const knownCapacity = !!usage?.capacity && usage.capacity > 0;
            const fill =
              usage?.inputTokens == null
                ? 0
                : knownCapacity
                  ? Math.min(1, usage.inputTokens / usage.capacity!)
                  : 1;
            return (
              <li key={id} data-tone={tone} data-exit={exiting ? '' : undefined}
                data-faded={activeHover && activeHover !== id ? '' : undefined}>
                <span className="rp-branch__ctx-swatch" aria-hidden="true" />
                <span className="rp-branch__ctx-name" title={name}>
                  {name}
                </span>
                <span className="rp-branch__ctx-bar" aria-hidden="true">
                  <i style={{ transform: `scaleX(${fill})` }} />
                </span>
                <span
                  className="rp-branch__ctx-num"
                  data-full={knownCapacity && fill >= 0.85 ? '' : undefined}
                  title={usage?.inputTokens == null ? '尚未上报用量' : String(usage.inputTokens)}
                >
                  {usage?.inputTokens == null ? '—' : compact(usage.inputTokens)}
                </span>
              </li>
            );
          })}
        </ul>
        {totals?.totalTokens != null && <div className="rp-branch__usage">
          <span title={totals.totalTokens.toLocaleString()}>
            {totals.partial ? '已上报' : '本次累计'} {compact(totals.totalTokens)} Token
          </span>
          {totals.uncachedInputTokens != null && <span title={totals.uncachedInputTokens.toLocaleString()}>
            未缓存输入 {compact(totals.uncachedInputTokens)}
          </span>}
          {totals.cachePercent != null && <span className="rp-branch__cache-pill">
            缓存命中 {totals.cachePercent.toFixed(2)}%
          </span>}
        </div>}
      </footer>
    </section>
  );
}
