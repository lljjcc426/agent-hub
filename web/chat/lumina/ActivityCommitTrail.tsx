import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, GitBranch, Inbox, RefreshCw } from 'lucide-react';
import type { ChatCommitHistory } from '../../../src/chat-commit-trail.ts';
import type { ChatSessions } from '../../../src/chat.ts';
import type { GetCommitHistory } from '../commit-trail-panel.tsx';
import type { Localize } from '../composer-commands.tsx';
import { AgentCheckpoints, type CheckpointNode } from './AgentCheckpoints.tsx';
import { useSpotlight } from './use-spotlight.ts';

type PendingCard = ReturnType<ChatSessions['view']>['pendingCards'][number];

function commitsToCheckpoints(data: ChatCommitHistory): CheckpointNode[] {
  const list = data.commits ?? [];
  const chronological = [...list].reverse();
  return chronological.map((c, idx) => ({
    id: c.id || `c-${idx}`,
    parent: idx > 0 ? chronological[idx - 1]!.id || `c-${idx - 1}` : undefined,
    title: c.message || c.id,
    tool: 'git' as const,
    status: idx === chronological.length - 1 ? ('running' as const) : ('done' as const),
    files: c.files,
    meta: (c.id || '').slice(0, 7) || 'HEAD',
  }));
}

/**
 * Ported Lumina ActivityCommitTrail drawer panel:
 * Uses AgentCheckpoints for the commit trail view + live Pending items switcher.
 */
export function ActivityCommitTrail({
  load,
  active,
  pendingCards = [],
  onOpenPending,
  L,
}: {
  conversationId?: string;
  load: GetCommitHistory;
  active: boolean;
  pendingCards?: PendingCard[];
  onOpenPending?: () => void;
  L: Localize;
}) {
  const [drawer, setDrawer] = useState<'commits' | 'pending'>('commits');
  const [targetBranch, setTargetBranch] = useState<string | undefined>();
  const [data, setData] = useState<ChatCommitHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const spotlight = useSpotlight();

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    load(targetBranch ? { repository: data?.repository, branch: targetBranch } : {}, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      });
    return () => controller.abort();
  }, [active, load, targetBranch, attempt]);

  const checkpoints = useMemo(() => (data?.commits?.length ? commitsToCheckpoints(data) : []), [data]);
  const branches = data?.branches ?? [];
  const branchLabel = data?.branch || targetBranch;
  const repoLabel = data?.repositories?.find((r) => r.id === data.repository)?.label ?? data?.repositories?.[0]?.label;

  const cycleBranch = () => {
    if (branches.length < 2) return;
    const idx = branches.indexOf(branchLabel ?? '');
    setTargetBranch(branches[(idx + 1) % branches.length]);
  };

  const triggerRefresh = () => {
    setRefreshing(true);
    setAttempt((n) => n + 1);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div className="ah-segmented" role="tablist" aria-label={L('Activity views', '工作动态视图')}>
          <button
            type="button"
            role="tab"
            aria-selected={drawer === 'commits'}
            className={`ah-seg-btn ${drawer === 'commits' ? 'is-active' : ''}`}
            onClick={() => setDrawer('commits')}
          >
            {L('Commit trail', '提交轨迹')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawer === 'pending'}
            className={`ah-seg-btn ${drawer === 'pending' ? 'is-active' : ''}`}
            onClick={() => setDrawer('pending')}
          >
            {L(`Pending (${pendingCards.length})`, `待处理 (${pendingCards.length})`)}
          </button>
        </div>

        {drawer === 'commits' && data?.repository && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {branchLabel && (
              <button
                type="button"
                className="lg-pill-btn"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                disabled={branches.length < 2}
                onClick={cycleBranch}
              >
                <GitBranch size={11} />
                <span>{branchLabel}</span>
              </button>
            )}
            <button
              type="button"
              className="lg-pill-btn"
              style={{ padding: '5px 7px' }}
              aria-label={L('Refresh commits', '刷新提交记录')}
              onClick={triggerRefresh}
            >
              <RefreshCw size={12} className={refreshing || loading ? 'spin-icon' : ''} />
            </button>
          </div>
        )}
      </div>

      {drawer === 'commits' ? (
        loading && !data ? (
          <p className="pending-empty" role="status">
            {L('Loading commits…', '正在读取提交记录…')}
          </p>
        ) : failed ? (
          <div className="pending-empty" role="status">
            <p>{L('Could not read the commit history.', '暂时无法读取提交记录。')}</p>
            <button type="button" className="lg-pill-btn" onClick={triggerRefresh}>
              {L('Retry', '重试')}
            </button>
          </div>
        ) : checkpoints.length > 0 ? (
          <AgentCheckpoints
            title={L('Checkpoints', '检查点轨迹')}
            subtitle={repoLabel}
            items={checkpoints}
            L={L}
            compact
          />
        ) : (
          <p className="pending-empty" role="status">
            {L(
              'Open a Git project conversation or connect your GitHub account.',
              '打开关联 Git 项目的会话，或连接 GitHub 账号。',
            )}{' '}
            <a href="/configure#connectors">{L('Connectors', '连接器')}</a>
          </p>
        )
      ) : (
        <div
          className="lg-glass lg-spotlight af-card"
          onPointerMove={spotlight.onPointerMove}
          onPointerLeave={spotlight.onPointerLeave}
        >
          <header className="af-header">
            <div className="af-header-left">
              <Inbox size={14} style={{ color: 'var(--lum-amber)' }} />
              <strong style={{ fontSize: 13 }}>{L('Pending requests', '待处理事项')}</strong>
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--lum-ink-tertiary)' }}>
              {L(`${pendingCards.length} active`, `${pendingCards.length} 项待办`)}
            </span>
          </header>
          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {pendingCards.length > 0 ? (
              pendingCards.map((card) => {
                const kindLabel =
                  card.kind === 'approval'
                    ? L('Operation approval', '操作审批')
                    : card.kind === 'file'
                      ? L('File approval', '文件审批')
                      : L('Decision', '请求确认');
                const title =
                  card.kind === 'file'
                    ? card.name
                    : card.kind === 'choice'
                      ? card.decision.question
                      : card.kind === 'approval'
                        ? card.request.notice || card.request.facts.command || card.request.method
                        : card.question.question;
                return (
                  <div
                    key={card.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '9px 11px',
                      borderRadius: 12,
                      background: 'var(--lum-surface-inset)',
                      border: '1px solid var(--lum-rim)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 11, color: 'var(--lum-amber)', fontWeight: 600 }}>{kindLabel}</div>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 560,
                          color: 'var(--lum-ink)',
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {title}
                      </div>
                    </div>
                    {onOpenPending && (
                      <button
                        type="button"
                        className="lg-pill-btn"
                        style={{ padding: '4px 10px', fontSize: 11.5, flexShrink: 0 }}
                        onClick={onOpenPending}
                      >
                        <span>{L('Review', '处理')}</span>
                        <ChevronRight size={12} />
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div style={{ padding: '18px 0', textAlign: 'center', fontSize: 12.5, color: 'var(--lum-ink-secondary)' }}>
                {L('You’re all caught up.', '暂无待处理事项 · 全部已处理。')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
