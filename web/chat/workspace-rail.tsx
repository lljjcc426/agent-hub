import { useMemo, useState } from 'react';
import {
  ChevronRight,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Plug,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { Brand, IconButton } from '../ui';
import { RoppoCharacter } from './roppo-character.tsx';
import type { CompanionPhase } from './companion-state.ts';
import { useAppearance, useAppearanceMode } from './appearance-store.ts';

export type WorkspaceThreadItem = {
  id: string;
  title: string;
  updatedAt: number;
  archived?: boolean;
  project?: string;
  executionMode?: 'direct' | 'team';
};

type Localize = (en: string, zh: string) => string;

function formatRelativeTime(timestamp: number, L: Localize): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return L('Now', '刚刚');
  if (minutes < 60) return L(`${minutes}m`, `${minutes}分`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return L(`${hours}h`, `${hours}小时`);
  const days = Math.floor(hours / 24);
  if (days === 1) return L('Yesterday', '昨天');
  if (days < 7) return L(`${days}d`, `${days}天`);
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function isToday(timestamp: number): boolean {
  const d = new Date(timestamp);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

export function WorkspaceRail({
  L,
  open,
  mobile,
  onCollapse,
  activeMode,
  activeId,
  threads,
  hubPendingCount,
  hubBusy,
  hubPhase,
  switching,
  user,
  onNewDirectThread,
  onOpenRoppoHub,
  onSelectThread,
}: {
  L: Localize;
  open: boolean;
  mobile: boolean;
  onCollapse: () => void;
  activeMode: 'direct' | 'team';
  activeId: string | null;
  threads: WorkspaceThreadItem[];
  hubPendingCount: number;
  hubBusy: boolean;
  hubPhase: CompanionPhase;
  switching: boolean;
  user: string;
  onNewDirectThread: () => void;
  onOpenRoppoHub: () => void;
  onSelectThread: (id: string) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [, setAppearance] = useAppearance();
  const currentTheme = useAppearanceMode();

  const directThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return threads
      .filter((t) => t.executionMode === 'direct' && !t.archived)
      .filter((t) => !q || (t.title || '').toLowerCase().includes(q));
  }, [threads, query]);

  const todayThreads = directThreads.filter((t) => isToday(t.updatedAt));
  const earlierThreads = directThreads.filter((t) => !isToday(t.updatedAt));

  const toggleTheme = () => {
    setAppearance((previous) => ({ ...previous, mode: currentTheme === 'dark' ? 'light' : 'dark' }));
  };

  const renderThreadRow = (thread: WorkspaceThreadItem) => {
    const selected = activeMode === 'direct' && activeId === thread.id;
    const title = thread.title?.trim() || L('New thread', '新线程');
    return (
      <button
        key={thread.id}
        type="button"
        className="ws-thread-row"
        data-active={selected || undefined}
        aria-current={selected ? 'page' : undefined}
        onClick={() => {
          onSelectThread(thread.id);
          if (mobile) onCollapse();
        }}
      >
        <MessageSquare size={14} className="ws-thread-icon" aria-hidden="true" />
        <span className="ws-thread-title">{title}</span>
        <time className="ws-thread-time" dateTime={new Date(thread.updatedAt).toISOString()}>
          {formatRelativeTime(thread.updatedAt, L)}
        </time>
      </button>
    );
  };

  return (
    <aside
      id="workspace-rail"
      className="ws-rail roppo-ui"
      data-open={open || undefined}
      inert={!open}
      aria-hidden={!open || undefined}
      aria-label={L('Workspace navigation', '工作台导航')}
    >
      <div className="ws-rail-top">
        <a href="/chat" className="ws-rail-brand" aria-label="Roppo">
          <Brand />
        </a>
        <IconButton
          label={mobile ? L('Close sidebar', '关闭边栏') : L('Collapse sidebar', '收起边栏')}
          onClick={onCollapse}
        >
          {mobile ? <X size={17} /> : <PanelLeftClose size={17} />}
        </IconButton>
      </div>

      {/* Primary Action: New Direct Harness Thread */}
      <div className="ws-rail-actions">
        <button
          type="button"
          className="ws-new-thread"
          disabled={switching}
          onClick={() => {
            onNewDirectThread();
            if (mobile) onCollapse();
          }}
        >
          <SquarePen size={15} aria-hidden="true" />
          <span>{L('New thread', '新线程')}</span>
        </button>

        {/* Dedicated Signature Entry: Roppo 24h AI Hub (Dots-inspired Portal) */}
        <button
          type="button"
          className="ws-hub-portal"
          data-active={activeMode === 'team' || undefined}
          data-busy={hubBusy || undefined}
          disabled={switching}
          aria-current={activeMode === 'team' ? 'page' : undefined}
          onClick={() => {
            onOpenRoppoHub();
            if (mobile) onCollapse();
          }}
        >
          <span className="ws-hub-avatar" aria-hidden="true">
            <RoppoCharacter phase={hubPhase} />
            <i className="ws-hub-online-dot" />
          </span>
          <span className="ws-hub-copy">
            <strong>{L('Roppo 24h Hub', 'Roppo 24h 中枢')}</strong>
            <small>
              {hubPendingCount > 0
                ? L(`${hubPendingCount} pending`, `${hubPendingCount} 项待处理`)
                : hubBusy
                  ? L('Team active', '团队协同中')
                  : L('24/7 AI assistant', '全天候多 Agent 中枢')}
            </small>
          </span>
          {hubPendingCount > 0 ? (
            <span className="ws-hub-count" aria-hidden="true">
              {hubPendingCount > 99 ? '99+' : hubPendingCount}
            </span>
          ) : (
            <ChevronRight size={15} className="ws-hub-chevron" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Quick Codex-style Workspace Links */}
      <nav className="ws-quick-nav" aria-label={L('Workspace tools', '工作区快捷入口')}>
        <a href="/configure#automations" className="ws-quick-link">
          <Workflow size={15} aria-hidden="true" />
          <span>{L('Automations', '自动化')}</span>
        </a>
        <a href="/configure#worker-templates" className="ws-quick-link">
          <Sparkles size={15} aria-hidden="true" />
          <span>{L('Templates & skills', '技能与模板')}</span>
        </a>
        <a href="/configure#connectors" className="ws-quick-link">
          <Plug size={15} aria-hidden="true" />
          <span>{L('Connectors', '连接与工具')}</span>
        </a>
      </nav>

      {/* Direct Harness Threads Section */}
      <div className="ws-threads-section">
        <div className="ws-threads-head">
          <span>{L('Threads', '线程')}</span>
          <button
            type="button"
            className="ws-threads-search-btn"
            aria-label={L('Filter threads', '筛选线程')}
            aria-pressed={searching}
            onClick={() => {
              setSearching((v) => !v);
              if (searching) setQuery('');
            }}
          >
            {searching ? <X size={13} /> : <Search size={13} />}
          </button>
        </div>

        {searching && (
          <div className="ws-threads-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="text"
              value={query}
              autoFocus
              placeholder={L('Search threads…', '搜索线程…')}
              aria-label={L('Search threads', '搜索线程')}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}

        <div className="ws-threads-scroll">
          {todayThreads.length > 0 && (
            <div className="ws-threads-group">
              <h4>{L('Today', '今天')}</h4>
              {todayThreads.map(renderThreadRow)}
            </div>
          )}
          {earlierThreads.length > 0 && (
            <div className="ws-threads-group">
              <h4>{L('Earlier', '更早')}</h4>
              {earlierThreads.map(renderThreadRow)}
            </div>
          )}
          {directThreads.length === 0 && (
            <div className="ws-threads-empty">
              {query ? (
                <span>{L('No matching threads', '未找到匹配线程')}</span>
              ) : (
                <button type="button" className="ws-threads-start" disabled={switching} onClick={onNewDirectThread}>
                  {L('Start your first thread', '新建第一个编程线程')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rail Footer */}
      <footer className="ws-rail-footer">
        <a href="/configure#general" className="ws-footer-settings">
          <Settings size={15} aria-hidden="true" />
          <span>{L('Settings', '设置')}</span>
        </a>
        <div className="studio-footer-row">
          <a href="/account" className="account-link" title={L('Account', '账户')}>
            <span className="account-initial">{Array.from(user)[0]?.toUpperCase() || 'R'}</span>
            <span>{user}</span>
          </a>
          <button
            type="button"
            className="studio-theme-toggle"
            onClick={toggleTheme}
            aria-label={
              currentTheme === 'dark' ? L('Switch to light mode', '切换浅色外观') : L('Switch to dark mode', '切换深色外观')
            }
            title={
              currentTheme === 'dark' ? L('Switch to light mode', '切换浅色外观') : L('Switch to dark mode', '切换深色外观')
            }
          >
            {currentTheme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </footer>
    </aside>
  );
}
