import { useEffect, useMemo, useState } from 'react';
import {
  FileCode2,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  RotateCcw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { Localize } from '../composer-commands.tsx';
import { useSpotlight } from './use-spotlight.ts';

export type CpStatus = 'done' | 'running' | 'failed' | 'stopped';
export type CpToolKind = 'code' | 'term' | 'web' | 'security' | 'git';

export interface CheckpointNode {
  id: string;
  parent?: string;
  title: string;
  tool: CpToolKind;
  status: CpStatus;
  files?: number;
  meta: string;
  branchTag?: string;
}

const ROW_H = 36;

function ToolGlyph({ kind }: { kind: CpToolKind }) {
  switch (kind) {
    case 'term':
      return <Terminal size={12} />;
    case 'web':
      return <Globe size={12} />;
    case 'security':
      return <ShieldCheck size={12} />;
    case 'git':
      return <GitCommitHorizontal size={12} />;
    default:
      return <FileCode2 size={12} />;
  }
}

/**
 * Ported Lumina AgentCheckpoints:
 * Git-like branching SVG Bézier rail + pulsing head node + hover Rewind/Fork interaction.
 */
export function AgentCheckpoints({
  title,
  subtitle,
  items,
  L,
  compact = false,
}: {
  title: string;
  subtitle?: string;
  items: CheckpointNode[];
  L: Localize;
  compact?: boolean;
}) {
  const [checkpoints, setCheckpoints] = useState<CheckpointNode[]>(items);
  const [headId, setHeadId] = useState<string>(() => items.at(-1)?.id ?? '');
  const [attemptNum, setAttemptNum] = useState(2);
  const spotlight = useSpotlight();

  useEffect(() => {
    setCheckpoints(items);
    setHeadId(items.at(-1)?.id ?? '');
    setAttemptNum(2);
  }, [items]);

  const layout = useMemo(() => {
    const byId = new Map(checkpoints.map((c, idx) => [c.id, { cp: c, idx }]));
    const laneOf = new Map<string, number>();
    const childCount = new Map<string, number>();
    let maxLane = 0;

    for (const cp of checkpoints) {
      if (!cp.parent || !laneOf.has(cp.parent)) {
        laneOf.set(cp.id, 0);
      } else {
        const seen = childCount.get(cp.parent) ?? 0;
        childCount.set(cp.parent, seen + 1);
        if (seen === 0) {
          laneOf.set(cp.id, laneOf.get(cp.parent)!);
        } else {
          maxLane += 1;
          laneOf.set(cp.id, Math.min(maxLane, 3));
        }
      }
    }

    const activeIds = new Set<string>();
    let cur: string | undefined = headId;
    while (cur && byId.has(cur)) {
      activeIds.add(cur);
      cur = byId.get(cur)!.cp.parent;
    }

    const laneX = (lane: number) => 16 + lane * 13;
    const rowY = (idx: number) => idx * ROW_H + ROW_H / 2;

    const edges = checkpoints
      .map((cp, idx) => {
        if (!cp.parent || !byId.has(cp.parent)) return null;
        const p = byId.get(cp.parent)!;
        const x1 = laneX(laneOf.get(p.cp.id) ?? 0);
        const y1 = rowY(p.idx);
        const x2 = laneX(laneOf.get(cp.id) ?? 0);
        const y2 = rowY(idx);
        const isActive = activeIds.has(cp.id) && activeIds.has(p.cp.id);
        const d =
          x1 === x2
            ? `M ${x1} ${y1} V ${y2}`
            : `M ${x1} ${y1} C ${x1} ${y1 + 16}, ${x2} ${y1 + 14}, ${x2} ${y1 + 26} V ${y2}`;
        return { id: `${p.cp.id}-${cp.id}`, d, isActive };
      })
      .filter((e): e is NonNullable<typeof e> => !!e);

    return { laneOf, activeIds, laneX, rowY, edges };
  }, [checkpoints, headId]);

  const handleRewind = (target: CheckpointNode) => {
    const nextAttempt = attemptNum + 1;
    const newId = `cp-fork-${Date.now()}`;
    setCheckpoints((prev) => [
      ...prev.map((c) => (c.status === 'running' ? { ...c, status: 'stopped' as const } : c)),
      {
        id: newId,
        parent: target.id,
        title: L(`Forked from "${target.title.slice(0, 22)}…"`, `从「${target.title.slice(0, 18)}…」回溯分支`),
        tool: target.tool,
        status: 'running',
        files: (target.files ?? 1) + 1,
        meta: L('Just now', '刚刚'),
        branchTag: L(`Attempt ${nextAttempt}`, `分支 ${nextAttempt}`),
      },
    ]);
    setAttemptNum(nextAttempt);
    setHeadId(newId);
  };

  const resetDemo = () => {
    setCheckpoints(items);
    setHeadId(items.at(-1)?.id ?? '');
    setAttemptNum(2);
  };

  return (
    <div
      className="lg-glass lg-spotlight af-card"
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <header className="af-header">
        <div className="af-header-left">
          <GitBranch size={14} style={{ color: 'var(--lum-blue)' }} />
          <strong style={{ fontSize: 13 }}>{title}</strong>
          {subtitle && (
            <span style={{ fontSize: 12, color: 'var(--lum-ink-tertiary)' }}>{subtitle}</span>
          )}
        </div>
        <div className="af-header-right">
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--lum-ink-secondary)' }}>
            {L(`${checkpoints.length} checkpoints`, `${checkpoints.length} 个检查点`)}
          </span>
          {checkpoints.length > items.length && (
            <button
              type="button"
              className="lg-pill-btn"
              style={{ padding: '3px 9px', fontSize: 11 }}
              onClick={resetDemo}
            >
              <RotateCcw size={11} />
              <span>{L('Reset branch', '重置分支')}</span>
            </button>
          )}
        </div>
      </header>

      <div className="ack-body" style={compact ? { maxHeight: 360 } : undefined}>
        <svg
          className="ack-rail"
          width={58}
          height={Math.max(ROW_H, checkpoints.length * ROW_H)}
          viewBox={`0 0 58 ${Math.max(ROW_H, checkpoints.length * ROW_H)}`}
          aria-hidden="true"
        >
          {layout.edges
            .filter((e) => !e.isActive)
            .map((e) => (
              <path
                key={e.id}
                d={e.d}
                fill="none"
                stroke="var(--lum-rim-strong)"
                strokeWidth={1.6}
                strokeLinecap="round"
              />
            ))}
          {layout.edges
            .filter((e) => e.isActive)
            .map((e) => (
              <path
                key={e.id}
                d={e.d}
                pathLength={1}
                fill="none"
                stroke="var(--lum-blue)"
                strokeWidth={2}
                strokeLinecap="round"
                className="ack-edge-draw"
              />
            ))}

          {checkpoints.map((cp, idx) => {
            const cx = layout.laneX(layout.laneOf.get(cp.id) ?? 0);
            const cy = layout.rowY(idx);
            const isHead = cp.id === headId;
            const isActive = layout.activeIds.has(cp.id);
            const fill =
              cp.status === 'failed'
                ? 'var(--lum-rose)'
                : isActive
                  ? 'var(--lum-blue)'
                  : 'var(--lum-ink-tertiary)';

            return (
              <g key={cp.id}>
                {isHead && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={5}
                    fill="var(--lum-blue)"
                    className="ack-head-pulse"
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isHead ? 4.5 : 3.4}
                  fill={fill}
                  stroke="var(--lum-surface)"
                  strokeWidth={1.5}
                />
              </g>
            );
          })}
        </svg>

        <ol className="ack-list" aria-label={L('Agent checkpoint timeline', '提交与检查点轨迹')}>
          {checkpoints.map((cp) => {
            const isHead = cp.id === headId;
            const isActive = layout.activeIds.has(cp.id);
            return (
              <li
                key={cp.id}
                tabIndex={0}
                aria-current={isHead ? 'step' : undefined}
                className={`ack-row ${isHead ? 'is-head' : ''} ${!isActive ? 'is-dimmed' : ''} ${
                  cp.id.startsWith('cp-fork-') ? 'is-new-fork' : ''
                }`}
                onClick={() => {
                  if (!isHead) handleRewind(cp);
                }}
                onKeyDown={(e) => {
                  if (!isHead && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    handleRewind(cp);
                  }
                }}
              >
                <span className="ack-icon">
                  <ToolGlyph kind={cp.tool} />
                </span>
                <span className="ack-title" title={cp.title}>
                  {cp.title}
                </span>

                {cp.status === 'failed' && <span className="lum-badge lum-badge--danger">Failed</span>}
                {cp.branchTag && <span className="lum-badge lum-badge--neutral">{cp.branchTag}</span>}
                {isHead && <span className="lum-badge lum-badge--info">Head</span>}

                <div className="ack-meta-slot">
                  <span className="ack-meta-readout tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    {cp.files !== undefined && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Folder size={10} />
                        {cp.files}
                      </span>
                    )}
                    <span style={{ fontFamily: 'var(--lum-font-mono)' }}>{cp.meta}</span>
                  </span>

                  {!isHead && (
                    <button
                      type="button"
                      className="ack-rewind-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRewind(cp);
                      }}
                    >
                      <RotateCcw size={10} />
                      <span>{L('Rewind', '回溯')}</span>
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
