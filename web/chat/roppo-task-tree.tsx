import { useId, useState, type CSSProperties } from 'react';
import {
  Check,
  Clock3,
  ListTree,
  Loader2,
  Network,
  ShieldAlert,
} from 'lucide-react';
import type { TaskActivity } from '../../src/chat-task-activity.ts';
import { AgentAvatar, teamName } from './agent-avatar.tsx';
import { RoppoCharacter } from './roppo-character.tsx';
import type { CompanionPhase } from './companion-state.ts';

type TreeParticipant = {
  id: string;
  label: string;
  kind: 'router' | 'worker';
  latestMessage?: { text?: string } | null;
};

type BranchState = 'done' | 'running' | 'waiting' | 'idle';

interface WorkerBranchNode {
  id: string;
  label: string;
  color: string;
  state: BranchState;
  subtitle: string;
  tasks: Array<{
    id: string;
    title: string;
    state: BranchState;
    activity?: TaskActivity;
  }>;
}

const BRANCH_PALETTE = ['#007aff', '#10b981', '#d97706', '#6366f1', '#ec4899'];

function mapState(raw?: string, reviewing?: boolean, question?: string): BranchState {
  if (question || raw === 'waiting' || raw === 'needs_input' || raw === 'held' || raw === 'approval') return 'waiting';
  if (reviewing || raw === 'running' || raw === 'in_progress' || raw === 'working') return 'running';
  if (raw === 'completed' || raw === 'done' || raw === 'passed' || raw === 'ended') return 'done';
  return 'idle';
}

function StatusChip({ state, L }: { state: BranchState; L: (en: string, zh: string) => string }) {
  if (state === 'done') {
    return (
      <span className="rt-status-chip" data-state="done">
        <Check size={10} strokeWidth={2.6} aria-hidden="true" />
        <span>{L('Done', '已完成')}</span>
      </span>
    );
  }
  if (state === 'running') {
    return (
      <span className="rt-status-chip" data-state="running">
        <Loader2 size={10} className="spin" aria-hidden="true" />
        <span>{L('Running', '执行中')}</span>
      </span>
    );
  }
  if (state === 'waiting') {
    return (
      <span className="rt-status-chip" data-state="waiting">
        <ShieldAlert size={10} aria-hidden="true" />
        <span>{L('Attention', '待确认')}</span>
      </span>
    );
  }
  return (
    <span className="rt-status-chip" data-state="idle">
      <Clock3 size={10} aria-hidden="true" />
      <span>{L('Standby', '待命')}</span>
    </span>
  );
}

export function RoppoTaskTreePanel({
  routerLabel,
  participants,
  activities,
  L,
  onSelectAgent,
  onOpenTask,
  compact = false,
}: {
  routerLabel: string;
  participants: TreeParticipant[];
  activities: TaskActivity[];
  L: (en: string, zh: string) => string;
  onSelectAgent?: (id: string) => void;
  onOpenTask?: (activity: TaskActivity, source: HTMLButtonElement) => void;
  compact?: boolean;
}) {
  const [viewMode, setViewMode] = useState<'tree' | 'outline'>('tree');
  const uid = useId().replace(/:/g, '');

  const workers = participants.filter((p) => p.kind === 'worker');
  if (!workers.length) return null;

  const branches: WorkerBranchNode[] = workers.map((worker, index) => {
    const matchedTasks: WorkerBranchNode['tasks'] = [];
    for (const act of activities) {
      for (const ticket of act.tickets) {
        if (ticket.workerId === worker.id) {
          matchedTasks.push({
            id: ticket.id,
            title: ticket.title || act.title,
            state: mapState(ticket.state, ticket.reviewing, ticket.question),
            activity: act,
          });
        }
      }
    }
    const derivedState: BranchState = matchedTasks.some((t) => t.state === 'waiting')
      ? 'waiting'
      : matchedTasks.some((t) => t.state === 'running')
        ? 'running'
        : matchedTasks.length > 0 && matchedTasks.every((t) => t.state === 'done')
          ? 'done'
          : 'idle';

    return {
      id: worker.id,
      label: worker.label,
      color: BRANCH_PALETTE[index % BRANCH_PALETTE.length]!,
      state: derivedState,
      subtitle:
        matchedTasks.length > 0
          ? L(`${matchedTasks.length} ticket(s)`, `${matchedTasks.length} 项派发任务`)
          : worker.latestMessage?.text || L('Ready for dispatch', '就绪，等待 Router 派发'),
      tasks: matchedTasks.slice(0, 3),
    };
  });

  const anyRunning = branches.some((b) => b.state === 'running');
  const anyWaiting = branches.some((b) => b.state === 'waiting');
  const allDone = branches.length > 0 && branches.every((b) => b.state === 'done');

  const routerPhase: CompanionPhase = anyWaiting
    ? 'waiting'
    : anyRunning
      ? 'reviewing'
      : allDone
        ? 'completed'
        : 'idle';

  const count = Math.max(1, branches.length);
  const svgWidth = 600;
  const svgHeight = 52;
  const routerX = svgWidth / 2;

  return (
    <section
      className="rt-shell"
      data-compact={compact ? 'true' : undefined}
      aria-label={L('Router and Worker task tree', 'Router 与 Worker 协作任务树')}
    >
      <header className="rt-head">
        <div className="rt-head-title">
          <strong>{L('Collaboration Tree', '多 Agent 协作树')}</strong>
          <span className="rt-live-badge">
            <span className="rt-live-dot" aria-hidden="true" />
            <span>
              {anyWaiting
                ? L('Needs reply', '待确认')
                : anyRunning
                  ? L('Orchestrating', '协同派发中')
                  : L(`${branches.length} Workers`, `${branches.length} 个 Worker`)}
            </span>
          </span>
        </div>
        <div className="rt-controls">
          <button
            type="button"
            className="rt-pill-btn"
            aria-pressed={viewMode === 'tree'}
            onClick={() => setViewMode('tree')}
            title={L('Tree view', '树状拓扑视图')}
          >
            <Network size={12} aria-hidden="true" />
            <span>{L('Tree', '拓扑')}</span>
          </button>
          <button
            type="button"
            className="rt-pill-btn"
            aria-pressed={viewMode === 'outline'}
            onClick={() => setViewMode('outline')}
            title={L('Outline view', '列表大纲视图')}
          >
            <ListTree size={12} aria-hidden="true" />
            <span>{L('List', '列表')}</span>
          </button>
        </div>
      </header>

      {viewMode === 'tree' ? (
        <div className="rt-stage">
          <div className="rt-router-wrap">
            {anyRunning && (
              <>
                <span className="rt-radar-ring" aria-hidden="true" />
                <span className="rt-radar-ring is-second" aria-hidden="true" />
              </>
            )}
            <div className={'rt-router-card' + (anyRunning ? ' is-active' : '')}>
              <div className="rt-router-avatar">
                <RoppoCharacter phase={routerPhase} />
              </div>
              <div className="rt-router-meta">
                <strong>{teamName(routerLabel)}</strong>
                <small>
                  {anyWaiting
                    ? L('Waiting on user decision', '等待你的确认后继续推进')
                    : anyRunning
                      ? L('Dispatching & synthesizing subtasks', '正在统筹子任务并汇总上下文')
                      : L('Router orchestrator · Ready', '主控 Router · 随时分派任务')}
                </small>
              </div>
              <StatusChip state={anyWaiting ? 'waiting' : anyRunning ? 'running' : allDone ? 'done' : 'idle'} L={L} />
            </div>
          </div>

          <svg
            className="rt-svg-links"
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {branches.map((branch, idx) => {
              const targetX = count === 1 ? routerX : ((idx + 0.5) / count) * svgWidth;
              const d = `M ${routerX} 2 C ${routerX} ${svgHeight * 0.52}, ${targetX} ${svgHeight * 0.44}, ${targetX} ${svgHeight - 2}`;
              const pathId = `${uid}-edge-${idx}`;
              const isFlowing = branch.state === 'running' || branch.state === 'waiting';
              const strokeColor =
                branch.state === 'done'
                  ? 'var(--lg-emerald)'
                  : branch.state === 'waiting'
                    ? 'var(--lg-amber)'
                    : branch.state === 'running'
                      ? branch.color
                      : 'var(--lg-rim-strong)';
              return (
                <g key={branch.id}>
                  <path
                    id={pathId}
                    d={d}
                    pathLength={1}
                    className="rt-edge-path"
                    stroke={strokeColor}
                    strokeOpacity={isFlowing ? 0.85 : branch.state === 'done' ? 0.65 : 0.42}
                    strokeDasharray={branch.state === 'idle' ? '4 5' : undefined}
                  />
                  {isFlowing && (
                    <circle r="3.4" fill={strokeColor}>
                      <animateMotion dur="1.55s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1">
                        <mpath href={`#${pathId}`} />
                      </animateMotion>
                    </circle>
                  )}
                </g>
              );
            })}
          </svg>

          <div className="rt-workers-grid">
            {branches.map((branch) => {
              const interactive = !!onSelectAgent;
              return (
                <div
                  key={branch.id}
                  className="rt-worker-node"
                  data-state={branch.state}
                  style={{ '--node-color': branch.color } as CSSProperties}
                >
                  {interactive ? (
                    <button
                      type="button"
                      className="rt-worker-top"
                      onClick={() => onSelectAgent!(branch.id)}
                      style={{ padding: 0, width: '100%', textAlign: 'left' }}
                    >
                      <AgentAvatar id={branch.id} kind="worker" size={26} />
                      <div className="rt-worker-title">
                        <strong>{branch.label}</strong>
                        <small>{branch.subtitle}</small>
                      </div>
                    </button>
                  ) : (
                    <div className="rt-worker-top">
                      <AgentAvatar id={branch.id} kind="worker" size={26} />
                      <div className="rt-worker-title">
                        <strong>{branch.label}</strong>
                        <small>{branch.subtitle}</small>
                      </div>
                    </div>
                  )}
                  <StatusChip state={branch.state} L={L} />
                  {branch.tasks.length > 0 && (
                    <div className="rt-subtasks">
                      {branch.tasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          className="rt-subtask-item"
                          onClick={(event) => {
                            if (task.activity && onOpenTask) onOpenTask(task.activity, event.currentTarget);
                          }}
                        >
                          <span>{task.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rt-outline-list">
          {branches.map((branch) => {
            const interactive = !!onSelectAgent;
            return interactive ? (
              <button
                key={branch.id}
                type="button"
                className="rt-outline-row"
                onClick={() => onSelectAgent!(branch.id)}
              >
                <AgentAvatar id={branch.id} kind="worker" size={28} />
                <div>
                  <strong>{branch.label}</strong>
                  <small>{branch.subtitle}</small>
                </div>
                <StatusChip state={branch.state} L={L} />
              </button>
            ) : (
              <div key={branch.id} className="rt-outline-row">
                <AgentAvatar id={branch.id} kind="worker" size={28} />
                <div>
                  <strong>{branch.label}</strong>
                  <small>{branch.subtitle}</small>
                </div>
                <StatusChip state={branch.state} L={L} />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
