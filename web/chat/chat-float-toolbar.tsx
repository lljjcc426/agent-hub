import type { ReactNode, RefObject } from 'react';
import { GitCommitHorizontal, Inbox, PanelLeftOpen, PanelRight, Settings, SlidersHorizontal } from 'lucide-react';
import { ChatMemberPicker } from './studio-navigation.tsx';

type Localize = (en: string, zh: string) => string;
type Agent = { id: string; label: string; kind: 'worker' | 'router' };

export function ChatFloatStartToolbar({
  L,
  display,
  participants,
  selectedId,
  onSelectAgent,
  showRailExpand,
  onExpandRail,
}: {
  L: Localize;
  display: 'group' | 'agents';
  participants: Agent[];
  selectedId: string;
  onSelectAgent: (id: string) => void;
  showRailExpand?: boolean;
  onExpandRail?: () => void;
}) {
  const hasControls = (showRailExpand && !!onExpandRail) || display === 'agents';
  if (!hasControls) return null;
  return (
    <div className="chat-float chat-float-start roppo-ui ah-chat-float">
      {showRailExpand && onExpandRail && (
        <button
          type="button"
          className="icon-button ah-chat-float-btn"
          aria-controls="workspace-rail"
          aria-expanded={false}
          aria-label={L('Open workspace sidebar', '展开工作台边栏')}
          title={L('Open workspace sidebar', '展开工作台边栏')}
          onClick={onExpandRail}
        >
          <PanelLeftOpen size={18} />
        </button>
      )}
      {showRailExpand && (
        <a
          href="/configure#general"
          className="icon-button ah-chat-float-btn"
          aria-label={L('Settings', '设置')}
          title={L('Settings', '设置')}
        >
          <Settings size={19} />
        </a>
      )}
      {display === 'agents' && (
        <ChatMemberPicker L={L} participants={participants} selected={selectedId} select={onSelectAgent} />
      )}
    </div>
  );
}

export function ChatFloatEndToolbar({
  L,
  trayButtonRef,
  commitButtonRef,
  workbenchButtonRef,
  trayVisible,
  commitTrailVisible,
  workbenchOpen,
  pendingCount,
  onToggleTray,
  onToggleCommits,
  onToggleWorkbench,
  inline = false,
  sessionTools,
  children,
}: {
  L: Localize;
  trayButtonRef: RefObject<HTMLButtonElement | null>;
  commitButtonRef: RefObject<HTMLButtonElement | null>;
  workbenchButtonRef: RefObject<HTMLButtonElement | null>;
  trayVisible: boolean;
  commitTrailVisible: boolean;
  workbenchOpen: boolean;
  pendingCount: number;
  onToggleTray: () => void;
  onToggleCommits: () => void;
  onToggleWorkbench: () => void;
  inline?: boolean;
  children?: ReactNode;
  sessionTools?: {open: boolean; toggle: () => void};
}) {
  return (
    <div className={inline ? 'dh-topbar-actions' : 'chat-float chat-float-end ah-chat-float'}>
      {children}
      <button
        ref={trayButtonRef}
        type="button"
        className={'icon-button ah-chat-float-btn pending-trigger' + (trayVisible ? ' selected' : '')}
        aria-label={L('Pending requests', '待处理事项') + (pendingCount ? ' · ' + pendingCount : '')}
        title={L('Pending requests', '待处理事项')}
        aria-expanded={trayVisible}
        aria-controls="pending-tray"
        onClick={onToggleTray}
      >
        <Inbox size={19} />
        {pendingCount > 0 && (
          <span className="pending-badge ah-badge-pulse" aria-hidden="true">
            {pendingCount > 99 ? '99+' : pendingCount}
          </span>
        )}
      </button>
      <button
        ref={commitButtonRef}
        type="button"
        className={'icon-button ah-chat-float-btn' + (commitTrailVisible ? ' selected' : '')}
        aria-label={L('Commit trail', '提交轨迹')}
        title={L('Commit trail', '提交轨迹')}
        aria-expanded={commitTrailVisible}
        aria-controls="activity-tray"
        onClick={onToggleCommits}
      >
        <GitCommitHorizontal size={19} aria-hidden="true" />
      </button>
      <button
        ref={workbenchButtonRef}
        type="button"
        className={'icon-button ah-chat-float-btn' + (workbenchOpen ? ' selected' : '')}
        onClick={onToggleWorkbench}
        aria-label={L('Workspace panel', '工作区面板')}
        title={L('Workspace panel', '工作区面板')}
        aria-expanded={workbenchOpen}
        aria-controls="chat-workbench"
      >
        <PanelRight size={19} />
      </button>
      {sessionTools&&<button type="button" className="icon-button ah-chat-float-btn" onClick={sessionTools.toggle}
        aria-label={L('Session tools','会话工具')} title={L('Session tools','会话工具')}
        aria-expanded={sessionTools.open} aria-controls="session-panel"><SlidersHorizontal size={19}/></button>}
    </div>
  );
}
