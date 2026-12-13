import React, { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowUpRight, X } from 'lucide-react';
import { contextWindowLabel, type ContextUsageSnapshot } from '../../data/harness';
import {
  ROPPO_SPRING_SNAPPY,
  RoppoButton,
  RoppoSegmented,
} from '../ui/RoppoPrimitives';
import { resolveBrandKey, type BrandKey, BrandMark, ConnectionTypeBadge } from './BrandMark';

type ActivityView = 'daily' | 'weekly' | 'cumulative';
type UsagePeriod = '7d' | '30d';
type UsageMetric = 'tokens' | 'calls';

interface UsageDayPoint {
  date: string;
  shortLabel: string;
  known: boolean;
  unsplit: number;
  total: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  calls: number;
}

interface HeatmapCell {
  dateLabel: string;
  missing: boolean;
  monthIndex: number;
  tokens: number;
  level: 0 | 1 | 2 | 3 | 4;
}

interface ModelUsageBreakdown {
  id: string;
  model: string;
  provider: string;
  brand: BrandKey;
  kind?: 'api' | 'cli' | 'subscription';
  total: number;
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

import type { UsageOverview, UsagePurpose } from '../../../../../src/usage-contract';
import type { BackendSettings } from './settings-data';

const purposes: Record<UsagePurpose, string> = {
  direct: '主助理', router: '协调者', worker: '执行助理', subagent: '子助理', verification: '验证',
  replanning: '重新规划', plan_review: '计划审查', memory: '记忆', auxiliary: '辅助任务', watchdog: '后台监测',
};
// The calendar and its legend must use the same ordered intensity scale.
const HEATMAP_FILLS = [
  'var(--usage-empty)', 'var(--usage-low)', 'var(--usage-medium)', 'var(--usage-high)', 'var(--usage-peak)',
] as const;

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatWan(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)} 万`;
  return n.toLocaleString('zh-CN');
}

function totalOfDay(d: UsageDayPoint): number {
  return d.total;
}

interface Props {
  activeBotName: string;
  currentUsage: ContextUsageSnapshot;
  overview: UsageOverview;
  backends: Record<string, BackendSettings>;
  onOpenContextInspector?: () => void;
}
export function UsageSettingsTab({ activeBotName, currentUsage, overview, backends, onOpenContextInspector }: Props) {
  const [activityView, setActivityView] = useState<ActivityView>('daily');
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [hoveredWeekIdx, setHoveredWeekIdx] = useState<number | null>(null);

  const [period, setPeriod] = useState<UsagePeriod>('7d');
  const [metric, setMetric] = useState<UsageMetric>('tokens');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const { heatmap, MONTH_LABELS } = useMemo(() => {
    const peak = Math.max(1, ...overview.activity.map(d => d.tokens ?? 0));
    const heatmap: HeatmapCell[][] = [];
    const names: string[] = [];
    for (const day of overview.activity) {
      const tokens = day.tokens ?? 0;
      const monthIndex = Number(day.date.slice(5, 7)) - 1;
      const month = (monthIndex + 1) + '月';
      if (names.at(-1) !== month) names.push(month);
      if (!heatmap.length || heatmap.at(-1)!.length === 7) heatmap.push([]);
      heatmap.at(-1)!.push({ dateLabel: day.date, monthIndex, tokens, missing: !!day.calls && day.tokens == null,
        level: Math.ceil(4 * tokens / peak) as HeatmapCell['level'] });
    }
    return { heatmap, MONTH_LABELS: names.slice(0,12) };
  }, [overview]);

  const headlineStats = useMemo(() => {
    const flat = heatmap.flat();
    let total = 0;
    let peak = 0;
    let longestStreak = 0;
    let runningStreak = 0;
    for (const c of flat) {
      total += c.tokens;
      if (c.tokens > peak) peak = c.tokens;
      if (c.tokens > 0) {
        runningStreak += 1;
        if (runningStreak > longestStreak) longestStreak = runningStreak;
      } else {
        runningStreak = 0;
      }
    }
    let currentStreak = 0;
    for (let i = flat.length - 1; i >= 0; i--) {
      if (flat[i].tokens > 0) currentStreak += 1;
      else break;
    }
    return {
      total,
      peak,
      longestSessionMin: overview.longestTurnMs == null ? null : Math.ceil(overview.longestTurnMs / 60000),
      currentStreak,
      longestStreak,
    };
  }, [heatmap]);

  const weeklyRollup = useMemo(() => {
    const recent16 = heatmap.slice(-16);
    return recent16.map((col, i) => ({
      idx: i,
      label: col[0].dateLabel,
      range: `${col[0].dateLabel} – ${col.at(-1)!.dateLabel}`,
      tokens: col.reduce((s, c) => s + c.tokens, 0),
    }));
  }, [heatmap]);

  const maxWeeklyTokens = Math.max(
    1,
    ...weeklyRollup.map((w) => w.tokens)
  );

  const cumulativePoints = useMemo(() => {
    let acc = 0;
    return heatmap.map((col, idx) => {
      acc += col.reduce((s, c) => s + c.tokens, 0);
      return { idx, label: col.at(-1)!.dateLabel, cumulative: acc };
    });
  }, [heatmap]);

  const days = useMemo<UsageDayPoint[]>(() => overview.activity.slice(period === '7d' ? -7 : -30).map(day => {
    const sums = (overview.breakdown[day.date] ?? []).reduce((sum, row) => {
      sum.unsplit += row.unsplit;
      sum.inputTokens += row.input;
      sum.outputTokens += row.output;
      sum.cachedTokens += row.cached;
      return sum;
    }, {inputTokens:0, outputTokens:0, cachedTokens:0, unsplit:0});
    return { ...sums, date: day.date, calls: day.calls, total: day.tokens ?? 0, known: day.tokens != null || !day.calls,
      shortLabel: day.date === overview.activity.at(-1)?.date ? '今天' : day.date.slice(5).replace('-', '/') };
  }), [overview, period]);
  const {modelRows, assistantRows} = useMemo(() => {
    const models = new Map<string,ModelUsageBreakdown>();
    const actors = new Map<string,{id:string; name:string; totalTokens:number}>();
    for (const day of days) {
      if (selectedDate && selectedDate !== day.date) continue;
      for (const detail of overview.breakdown[day.date] ?? []) {
        const def = detail.backend ? backends[detail.backend] : undefined;
        const id = JSON.stringify([detail.backend, detail.model]);
        const model = detail.model ?? '未记录模型';
        const provider = def?.label ?? detail.backend ?? '未记录连接';
        const row: ModelUsageBreakdown = models.get(id) ?? {id, model, provider, brand: resolveBrandKey(provider+' '+model),
          kind: !def || def.kind === 'plugin' ? undefined : def.subscription ? 'subscription' : def.kind === 'codex' ? 'cli' : 'api',
          calls:0, total:0, inputTokens:0, cachedTokens:0, outputTokens:0};
        row.calls += detail.calls;
        row.total += detail.total ?? 0;
        row.inputTokens += detail.input;
        row.cachedTokens += detail.cached;
        row.outputTokens += detail.output;
        models.set(id,row);
        const actor = actors.get(detail.purpose) ?? { id:detail.purpose, name:purposes[detail.purpose], totalTokens:0 };
        actor.totalTokens += detail.total ?? 0;
        actors.set(actor.id,actor);
      }
    }
    return {modelRows:[...models.values()].sort((a,b)=>b.total-a.total), assistantRows:[...actors.values()].sort((a,b)=>b.totalTokens-a.totalTokens)};
  }, [overview,days,selectedDate,backends]);
  const maxValue = useMemo(() => {
    const vals = days.map((d) =>
      metric === 'tokens' ? totalOfDay(d) : d.calls
    );
    return Math.max(1, ...vals);
  }, [days, metric]);

  const focusedDay = useMemo(() => {
    const target = hoveredDate ?? selectedDate;
    return target ? days.find((d) => d.date === target) ?? null : null;
  }, [days, hoveredDate, selectedDate]);
  const totalModelTokens = useMemo(
    () =>
      Math.max(
        1,
        modelRows.reduce(
          (acc, m) => acc + m.total,
          0
        )
      ),
    [modelRows]
  );
  const maxAssistantTokens = Math.max(
    1,
    ...assistantRows.map((a) => a.totalTokens)
  );

  const liveInput = currentUsage.inputTokens ?? 0;
  const liveCap = currentUsage.capacity ?? 0;
  const livePct = Math.min(
    100,
    Math.round((liveInput / Math.max(1, liveCap)) * 100)
  );

  // Build SVG path for cumulative view
  const cumMax = Math.max(
    1,
    cumulativePoints[cumulativePoints.length - 1]?.cumulative ?? 1
  );
  const cumSvgLine = cumulativePoints
    .map((pt, i) => {
      const x = (i / Math.max(1, cumulativePoints.length - 1)) * 560;
      const y = 84 - (pt.cumulative / cumMax) * 74;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const cumSvgArea = `${cumSvgLine} L560,88 L0,88 Z`;

  return (
    <div className="settings-usage">
      {/* 1. Five-Metric Overview Strip */}
      <div className="usage-summary">
        {[
          { label: '累计 Token 数', value: formatWan(headlineStats.total) },
          { label: '峰值 Token 数', value: formatWan(headlineStats.peak) },
          {
            label: '最长主会话调用',
            value: headlineStats.longestSessionMin == null ? '—' : headlineStats.longestSessionMin + ' 分钟',
          },
          {
            label: '当前连续天数',
            value: `${headlineStats.currentStreak} 天`,
          },
          {
            label: '最长连续天数',
            value: `${headlineStats.longestStreak} 天`,
          },
        ].map(stat => (
          <div key={stat.label}>
            <div
              style={{
                fontSize: 15.5,
                fontWeight: 650,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '-0.02em',
              }}
            >
              {stat.value}
            </div>
            <div style={{ fontSize: 11, color: 'var(--settings-muted)', marginTop: 4 }}>
              {stat.label}
            </div>
          </div>
        ))}
      </div>

      {/* 2. Token Activity Heatmap Card (每日 / 每周 / 累计) */}
      <div
        style={{
          background: 'var(--settings-paper)',
          border: '1px solid var(--settings-line)',
          borderRadius: 16,
          padding: '14px 16px 13px',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.018)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--settings-ink)' }}>
              Token 活动
            </span>
            {activityView === 'daily' && hoveredCell && (
              <span
                style={{
                  fontSize: 11.2,
                  color: 'var(--settings-ink)',
                  background: 'var(--settings-track)',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {hoveredCell.dateLabel} ·{' '}
                {hoveredCell.missing ? '未上报' : hoveredCell.tokens > 0
                  ? `${formatWan(hoveredCell.tokens)} Tokens`
                  : '无记录'}
              </span>
            )}
            {activityView === 'weekly' && hoveredWeekIdx !== null && (
              <span
                style={{
                  fontSize: 11.2,
                  color: 'var(--settings-ink)',
                  background: 'var(--settings-track)',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {weeklyRollup[hoveredWeekIdx]?.range} ·{' '}
                {formatWan(weeklyRollup[hoveredWeekIdx]?.tokens ?? 0)}
              </span>
            )}
          </div>

          <RoppoSegmented
            id="token-activity-mode"
            value={activityView}
            onChange={(v) => setActivityView(v as ActivityView)}
            items={[
              { value: 'daily', label: '每日' },
              { value: 'weekly', label: '每周' },
              { value: 'cumulative', label: '累计' },
            ]}
          />
        </div>

        {/* Daily 50-week × 7-day Heatmap */}
        {activityView === 'daily' && (
          <div>
            <div
              onMouseLeave={() => setHoveredCell(null)}
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${heatmap.length}, minmax(0, 1fr))`,
                gap: 2.5,
              }}
            >
              {heatmap.map((col, wIdx) => (
                <div
                  key={wIdx}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2.5,
                  }}
                >
                  {col.map((cell, dIdx) => (
                    <span
                      key={dIdx}
                      data-usage-level={cell.level}
                      onMouseEnter={() => setHoveredCell(cell)}
                      title={`${cell.dateLabel} · ${cell.missing ? '未上报' : cell.tokens > 0 ? formatWan(cell.tokens) + ' Tokens' : '无活动'}`}
                      style={{
                        width: '100%',
                        aspectRatio: '1 / 1',
                        borderRadius: 2.5,
                        background: HEATMAP_FILLS[cell.level],
                        display: 'block',
                        transition: 'transform 120ms ease',
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>

            {/* Months + Activity Legend */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: 8,
                gap: 8,
              }}
            >
              <div className="usage-months">
                {MONTH_LABELS.map((m) => (
                  <span key={m}>{m}</span>
                ))}
              </div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  fontSize: 10.5,
                  color: 'var(--settings-muted)',
                  marginLeft: 10,
                  flexShrink: 0,
                }}
              >
                <span>少</span>
                {([0, 1, 2, 3, 4] as const).map((lvl) => (
                  <span
                    key={lvl}
                    data-legend-level={lvl}
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: HEATMAP_FILLS[lvl],
                      display: 'inline-block',
                    }}
                  />
                ))}
                <span>多</span>
              </div>
            </div>
          </div>
        )}

        {/* Weekly Rollup Bars */}
        {activityView === 'weekly' && (
          <div>
            <div
              onMouseLeave={() => setHoveredWeekIdx(null)}
              style={{
                height: 92,
                display: 'grid',
                gridTemplateColumns: `repeat(${weeklyRollup.length}, minmax(0, 1fr))`,
                gap: 6,
                alignItems: 'end',
                borderBottom: '1px solid var(--settings-line)',
                paddingBottom: 6,
              }}
            >
              {weeklyRollup.map((w) => {
                const h = Math.max(
                  6,
                  Math.round((w.tokens / maxWeeklyTokens) * 100)
                );
                const dimmed =
                  hoveredWeekIdx !== null && hoveredWeekIdx !== w.idx;
                return (
                  <div
                    key={w.idx}
                    onMouseEnter={() => setHoveredWeekIdx(w.idx)}
                    style={{
                      height: '100%',
                      display: 'flex',
                      alignItems: 'flex-end',
                      opacity: dimmed ? 0.35 : 1,
                      transition: 'opacity 140ms ease',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        height: `${h}%`,
                        borderRadius: '5px 5px 2px 2px',
                        background:
                          w.idx === weeklyRollup.length - 1
                            ? 'var(--usage-input)'
                            : 'var(--usage-cache)',
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 6,
                fontSize: 10.8,
                color: 'var(--settings-muted)',
              }}
            >
              <span>{weeklyRollup[0]?.label}</span>
              <span>{weeklyRollup[Math.floor(weeklyRollup.length / 2)]?.label}</span>
              <span>本周</span>
            </div>
          </div>
        )}

        {/* Cumulative Trajectory Curve */}
        {activityView === 'cumulative' && (
          <div>
            <svg
              viewBox="0 0 560 92"
              width="100%"
              height={92}
              preserveAspectRatio="none"
              style={{ display: 'block' }}
            >
              <defs>
                <linearGradient id="cumGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--settings-ink)" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="var(--settings-ink)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              <path d={cumSvgArea} fill="url(#cumGrad)" />
              <path
                d={cumSvgLine}
                fill="none"
                stroke="var(--settings-ink)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 4,
                fontSize: 10.8,
                color: 'var(--settings-muted)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>近 365 天</span>
              <span>当前总计 {formatWan(headlineStats.total)} Tokens</span>
            </div>
          </div>
        )}
      </div>

      {/* 3. Live Current Session Context Link Banner */}
      <div className="usage-context">
        <div style={{ minWidth: 0, flex: '1 1 190px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                background: 'var(--settings-ink)',
                display: 'inline-block',
              }}
            />
            <span style={{ fontSize: 12.6, fontWeight: 600, color: 'var(--settings-ink)' }}>
              当前会话上下文 · {activeBotName}
            </span>
            {currentUsage.model && <span className="usage-context-model">{currentUsage.model}</span>}
          </div>
          <div
            style={{
              fontSize: 11.5,
              color: 'var(--settings-muted)',
              marginTop: 2,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {liveCap ? (currentUsage.inputTokens == null ? '窗口上限 '+liveCap.toLocaleString('zh-CN')+' tokens'
              : '窗口占用 '+liveInput.toLocaleString('zh-CN')+' / '+liveCap.toLocaleString('zh-CN')+'（'+livePct+'%）')
              : currentUsage.inputTokens != null ? '已用 '+liveInput.toLocaleString('zh-CN')+' tokens · 窗口上限未知' : '暂无上下文窗口数据'}
            {currentUsage.capacitySource && ' · ' + contextWindowLabel(currentUsage.capacitySource)}
            {currentUsage.cachedInputTokens
              ? ` · 缓存命中 ${formatCompact(currentUsage.cachedInputTokens)}`
              : ''}
          </div>
        </div>

        <RoppoButton
          variant="outline"
          size="sm"
          icon={<ArrowUpRight size={13} />}
          onClick={onOpenContextInspector} disabled={!onOpenContextInspector}
        >
          打开上下文明细
        </RoppoButton>
      </div>

      {/* 4. Interactive Daily Bar Chart (Period + Metric Switcher) */}
      <div
        style={{
          background: 'var(--settings-paper)',
          border: '1px solid var(--settings-line)',
          borderRadius: 16,
          padding: '14px 16px 12px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <RoppoSegmented
              id="usage-period"
              value={period}
              onChange={(v) => {
                setPeriod(v as UsagePeriod);
                setSelectedDate(null);
              }}
              items={[
                { value: '7d', label: '近 7 天' },
                { value: '30d', label: '近 30 天' },
              ]}
            />
            {selectedDate && (
              <motion.button
                type="button"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => setSelectedDate(null)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 26,
                  padding: '0 9px',
                  borderRadius: 999,
                  background: 'var(--settings-ink)',
                  color: 'var(--settings-paper)',
                  fontSize: 11.5,
                  fontWeight: 500,
                }}
              >
                <span>{selectedDate}</span>
                <X size={11.5} />
              </motion.button>
            )}
          </div>

          <RoppoSegmented
            id="usage-metric"
            value={metric}
            onChange={(v) => setMetric(v as UsageMetric)}
            items={[
              { value: 'tokens', label: 'Token' },
              { value: 'calls', label: '调用次数' },
            ]}
          />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 10,
            minHeight: 20,
          }}
        >
          <span style={{ fontSize: 12.2, fontWeight: 600, color: 'var(--settings-muted)' }}>
            {metric === 'tokens' ? '输入 / 输出 / 缓存明细' : '模型调用次数'}
          </span>
          {focusedDay ? (
            <span
              style={{
                fontSize: 11.4,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
                background: 'var(--settings-track)',
                padding: '2px 9px',
                borderRadius: 999,
              }}
            >
              {focusedDay.shortLabel} ·{' '}
              {!focusedDay.known && metric === 'tokens' ? '未上报' : metric === 'tokens'
                ? `${formatCompact(totalOfDay(focusedDay))}（缓存 ${formatCompact(focusedDay.cachedTokens)} / 输出 ${formatCompact(focusedDay.outputTokens)}）`
                : `${focusedDay.calls} 次调用`}
            </span>
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                fontSize: 11,
                color: 'var(--settings-muted)',
              }}
            >
              {metric === 'tokens' ? (
                <>
                  {days.some(day => day.unsplit > 0) && <LegendDot color="var(--usage-unsplit)" label="未拆分" />}
                  <LegendDot color="var(--usage-input)" label="输入" />
                  <LegendDot color="var(--usage-output)" label="输出" />
                  <LegendDot color="var(--usage-cache)" label="缓存命中" />
                </>
              ) : (
                <LegendDot color="var(--usage-input)" label="调用次数" />
              )}
            </div>
          )}
        </div>

        <div
          onMouseLeave={() => setHoveredDate(null)}
          style={{
            height: 110,
            display: 'grid',
            gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
            gap: period === '7d' ? 10 : 3,
            alignItems: 'end',
            paddingTop: 4,
            borderBottom: '1px solid var(--settings-line)',
            paddingBottom: 6,
          }}
        >
          {days.map((d) => {
            const val = metric === 'tokens' ? totalOfDay(d) : d.calls;
            const pct = !val ? 0 : Math.max(4, Math.round((val / maxValue) * 100));
            const isSelected = selectedDate === d.date;
            const isHovered = hoveredDate === d.date;
            const dimmed =
              (hoveredDate !== null && !isHovered) ||
              (hoveredDate === null && selectedDate !== null && !isSelected);


            return (
              <button
                key={d.date}
                type="button"
                onMouseEnter={() => setHoveredDate(d.date)}
                onClick={() =>
                  setSelectedDate((cur) => (cur === d.date ? null : d.date))
                }
                title={`${d.shortLabel} · ${metric === 'tokens' ? !d.known ? '未上报' : formatCompact(val) + ' Tokens' : d.calls + ' 次'}`}
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'center',
                  opacity: dimmed ? 0.35 : 1,
                  transition: 'opacity 140ms ease',
                }}
              >
                <motion.div
                  layout
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{
                    width: period === '7d' ? '62%' : '82%',
                    maxWidth: 34,
                    height: `${pct}%`,
                    borderRadius:
                      period === '7d' ? '7px 7px 3px 3px' : '4px 4px 2px 2px',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: isSelected ? '0 0 0 2px var(--settings-focus)' : undefined,
                  }}
                >
                  {metric === 'tokens' ? (
                    <>
                      {d.unsplit > 0 && <span style={{flexGrow: d.unsplit, background: 'var(--usage-unsplit)'}} />}
                      <span
                        style={{
                          flexGrow: d.cachedTokens,
                          background: 'var(--usage-cache)',
                          display: 'block',
                        }}
                      />
                      <span
                        style={{
                          flexGrow: d.outputTokens,
                          background: 'var(--usage-output)',
                          display: 'block',
                        }}
                      />
                      <span
                        style={{
                          flexGrow: d.inputTokens,
                          background: 'var(--usage-input)',
                          display: 'block',
                        }}
                      />
                    </>
                  ) : (
                    <span
                      style={{
                        flex: 1,
                        background: 'var(--usage-input)',
                        display: 'block',
                      }}
                    />
                  )}
                </motion.div>
              </button>
            );
          })}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 6,
            fontSize: 11,
            color: 'var(--settings-muted)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {period === '7d'
            ? days.map((d) => (
                <span key={d.date} style={{ flex: 1, textAlign: 'center' }}>
                  {d.shortLabel}
                </span>
              ))
            : [0, 7, 14, 21, 29].map((i) => (
                <span key={i}>{days[i]?.shortLabel}</span>
              ))}
        </div>
      </div>

      {/* 5. Model Breakdown */}
      <div>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--settings-muted)',
            marginBottom: 8,
            padding: '0 2px',
          }}
        >
          按模型与连接方式拆解
        </div>
        <div
          style={{
            background: 'var(--settings-paper)',
            border: '1px solid var(--settings-line)',
            borderRadius: 16,
          }}
        >
          {!modelRows.length && <p className="settings-loading">这个时间范围内还没有模型调用</p>}
          {modelRows.map((m, idx) => {
            const total = m.total;
            const share = Math.round((total / totalModelTokens) * 100);
            return (
              <div
                key={m.id}
                style={{
                  padding: '12px 15px',
                  borderTop: idx > 0 ? '1px solid var(--settings-line)' : undefined,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <BrandMark brand={m.brand} size={17} />
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--settings-ink)',
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                          }}
                        >
                          {m.model}
                        </span>
                        {m.kind && <ConnectionTypeBadge kind={m.kind} />}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--settings-muted)',
                          marginTop: 1,
                        }}
                      >
                        {m.provider} · {m.calls} 次调用
                      </div>
                    </div>
                  </div>
                  <div
                    style={{
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--settings-ink)',
                      }}
                    >
                      {formatCompact(total)}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--settings-muted)' }}>
                      输入 {formatCompact(m.inputTokens)} · 缓存{' '}
                      {formatCompact(m.cachedTokens)}
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    height: 5,
                    borderRadius: 999,
                    background: 'var(--settings-track)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${share}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: 'var(--usage-input)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 6. Assistant Breakdown */}
      <div>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--settings-muted)',
            marginBottom: 8,
            padding: '0 2px',
          }}
        >
          按助理角色与任务拆解
        </div>
        <div
          style={{
            background: 'var(--settings-paper)',
            border: '1px solid var(--settings-line)',
            borderRadius: 16,
            padding: '6px 0',
          }}
        >
          {!assistantRows.length && <p className="settings-loading">暂无角色用量</p>}
          {assistantRows.map((a, idx) => {
            const barPct = Math.round(
              (a.totalTokens / maxAssistantTokens) * 100
            );
            return (
              <div
                key={a.id}
                style={{
                  padding: '9px 15px',
                  borderTop: idx > 0 ? '1px solid var(--settings-line)' : undefined,
                  display: 'grid',
                  gridTemplateColumns: '116px 1fr 72px',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span
                  style={{
                    fontSize: 12.6,
                    fontWeight: 550,
                    color: 'var(--settings-ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {a.name}
                </span>
                <div
                  style={{
                    height: 6,
                    borderRadius: 999,
                    background: 'var(--settings-track)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${barPct}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: idx === 0 ? 'var(--usage-input)' : 'var(--usage-cache)',
                    }}
                  />
                </div>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--settings-ink)',
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatCompact(a.totalTokens)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const LegendDot: React.FC<{ color: string; label: string }> = ({
  color,
  label,
}) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
    <span
      style={{
        width: 7,
        height: 7,
        borderRadius: 999,
        background: color,
        display: 'inline-block',
      }}
    />
    {label}
  </span>
);
