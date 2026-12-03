import { GitCommitHorizontal, RotateCcw } from 'lucide-react';
import type { ChatCommit } from '../../../src/chat-commit-trail.ts';
import type { Localize } from '../composer-commands.tsx';

export function AgentCheckpoints({ items, subtitle, L }: { items: ChatCommit[]; subtitle?: string; L: Localize }) {
  return (
    <section className="lg-glass af-card">
      <header className="af-header">
        <div className="af-header-left">
          <GitCommitHorizontal size={14} />
          <strong>{L('Commits', '提交记录')}</strong>
          {subtitle && <span>{subtitle}</span>}
        </div>
        <button type="button" className="lg-pill-btn" disabled>
          <RotateCcw size={12} /> {L('Rewind unavailable', '回溯不可用')}
        </button>
      </header>
      <ol className="ack-list" aria-label={L('Commit history', '提交历史')}>
        {items.map(commit => (
          <li className="ack-row" key={commit.id}>
            <GitCommitHorizontal size={14} />
            <span className="ack-title" title={commit.message}>{commit.message}</span>
            <span className="ack-meta-slot">
              {commit.files !== undefined && <span>{L(`${commit.files} files`, `${commit.files} 个文件`)}</span>}
              <code title={commit.id}>{commit.id.slice(0, 7)}</code>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
