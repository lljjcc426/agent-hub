import type { RefObject } from 'react';
import { GitCommitHorizontal, Inbox, PanelRight, Settings } from 'lucide-react';
import { ChatMemberPicker } from './studio-navigation.tsx';

type Localize = (en: string, zh: string) => string;
type Agent = { id: string; label: string; kind: 'worker' | 'router' };

export function ChatFloatStartToolbar({
  L,
  display,
  participants,
  selectedId,
  onSelectAgent,
}: {
  L: Localize;
  display: 'group' | 'agents';
  participants: Agent[];
  selectedId: string;
  onSelectAgent: (id: string) => void;
}) {
  return (
    <div className="chat-float chat-float-start roppo-ui ah-chat-float">
      <a
        href="/configure#general"
        className="icon-button ah-chat-float-btn"
        aria-label={L('Settings', '设置')}
        title={L('Settings', '设置')}
      >
        <Settings size={19} />
      </a>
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
}) {
  return (
    <div className="chat-float chat-float-end ah-chat-float">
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
