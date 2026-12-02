import { useState } from 'react';
import { ChevronRight, Inbox } from 'lucide-react';
import { editApprovalTitle } from '../approval-card.tsx';
import type { ChatSessions } from '../../../src/chat.ts';
import CommitTrailPanel, { type GetCommitHistory } from '../commit-trail-panel.tsx';
import type { Localize } from '../composer-commands.tsx';

type PendingCard = ReturnType<ChatSessions['view']>['pendingCards'][number];

export function ActivityCommitTrail({
  load,
  active,
  locale,
  pendingCards = [],
  onOpenPending,
  L,
}: {
  load: GetCommitHistory;
  active: boolean;
  locale: string;
  pendingCards?: PendingCard[];
  onOpenPending?: () => void;
  L: Localize;
}) {
  const [drawer, setDrawer] = useState<'commits' | 'pending'>('commits');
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
      </div>

      <div hidden={drawer !== 'commits'}>
        <CommitTrailPanel load={load} active={active && drawer === 'commits'} L={L} locale={locale} />
      </div>
      {drawer === 'pending' && (
        <div className="lg-glass af-card">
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
                        ? editApprovalTitle(card.request.facts, L) || card.request.notice || card.request.facts.command || card.request.method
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
