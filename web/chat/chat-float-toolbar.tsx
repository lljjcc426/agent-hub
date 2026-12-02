import type { RefObject } from 'react';
import { GitCommitHorizontal, Inbox, PanelLeftOpen, PanelRight, Settings, UsersRound } from 'lucide-react';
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
  activityButtonRef,
  workbenchButtonRef,
  trayVisible,
  activityTrayVisible,
  workbenchOpen,
  pendingCount,
  onToggleTray,
  onToggleActivity,
  onToggleWorkbench,
  inline = false,
  teamOpen, onToggleTeam,
}: {
  L: Localize;
  trayButtonRef: RefObject<HTMLButtonElement | null>;
  activityButtonRef: RefObject<HTMLButtonElement | null>;
  workbenchButtonRef: RefObject<HTMLButtonElement | null>;
  trayVisible: boolean;
  activityTrayVisible: boolean;
  workbenchOpen: boolean;
  pendingCount: number;
  onToggleTray: () => void;
  onToggleActivity: () => void;
  onToggleWorkbench: () => void;
  inline?: boolean;
  teamOpen?: boolean;
  onToggleTeam?: () => void;
}) {
  return (
    <div className={inline ? 'dh-topbar-actions' : 'chat-float chat-float-end ah-chat-float'}>
      {onToggleTeam && <button type="button" className="icon-button ah-chat-float-btn"
        aria-label={L('Team overview','团队概览')} title={L('Team overview','团队概览')}
        aria-controls="session-panel" aria-expanded={!!teamOpen} onClick={onToggleTeam}>
        <UsersRound size={18} aria-hidden="true"/>
      </button>}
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
        ref={activityButtonRef}
        type="button"
        className={'icon-button ah-chat-float-btn' + (activityTrayVisible ? ' selected' : '')}
        aria-label={L('Work activity', '工作动态')}
        title={L('Work activity', '工作动态')}
        aria-expanded={activityTrayVisible}
        aria-controls="activity-tray"
        onClick={onToggleActivity}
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
    </div>
  );
}
