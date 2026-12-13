import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { roppoVariantFor, type MascotVariant } from './components/BlobMascot';
import { ChatStage } from './components/ChatStage';
import type { WorkflowCanvasFrame } from '../../chat/workflows/canvas-frame';
import { ComputerPreviewModal } from './components/ComputerPreviewModal';
import { DEFAULT_SIDEBAR_WIDTH, LeftSidebar } from './components/LeftSidebar';
import { RoppoRoomStage } from './components/RoppoRoomStage';
import { RoppoPrivateChatPane } from './components/RoppoPrivateChat';
import { NewAssistantModal } from './components/NewAssistantModal';
import { InspectorTabId, RightInspector } from './components/RightInspector';
import { WorkspaceModals, type ConversationModalTarget, type SidebarModalKind } from './components/WorkspaceModals';
import { agentDisplayName, type BotProfile, type ChoiceOption } from './data/bots';
import type { AttachedFileItem, ChatSkillItem, CheckpointRecord, DirectProject, QuotedMessageRef } from './data/harness';
import { clearChatDrafts, read, workerDiffStorageKey, write } from '../../shared/chat-preference-storage';
import { parseSendShortcut, sendModifier, sendShortcutStorageKey, type SendShortcut } from '../../shared/send-shortcut';
import type { RoppoBotState } from './engine/roppo-player.js';
import { useMascotState } from './live/mascot-state';
import { preferences } from './live/api';
import { useAppearance } from '../../shared/appearance-store';
import { useWorkspaceReminders } from './live/interfacePreferences';
import { useWorkspace } from './live/useWorkspace';
import { useRoppoRooms } from './live/useRoppoRooms';
import { withPrivateChatNotices } from './live/private-chat';
import { WorkspaceData } from './live/WorkspaceData';

const SettingsDialog = lazy(async () => ({
  default: (await import('./components/settings/SettingsDialog')).SettingsDialog,
}));
const WorkflowSettings = lazy(async () => ({
  default: (await import('./components/settings/WorkflowSettings')).WorkflowSettings,
}));

const CHAT_MIN_WIDTH = 460;
const LEFT_SIDEBAR_MIN_WIDTH = 196;
const RIGHT_PANEL_MIN_WIDTH = 300;
const draftBot: BotProfile = {
  id: 'new', name: agentDisplayName, variant: 'alex', isCoordinator: true, preview: '',
  computerStatus: 'sleeping', computerTask: '空闲', routines: [], knowledge: [], messages: [], quickPrompts: [],
};

export const App: React.FC = () => {
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [rightWidth, setRightWidth] = useState<number>();
  const [rightMaximized, setRightMaximized] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const [inspectorTabs, setInspectorTabs] = useState<InspectorTabId[]>(['home']);
  const [inspectorActiveTab, setInspectorActiveTab] = useState<InspectorTabId>('home');
  const [companionOpen, setCompanionOpen] = useState(false);
  const [settingsState, setSettingsState] = useState<'idle' | 'open' | 'closed'>('idle');
  const [settingsTab, setSettingsTab] = useState<'general' | 'models' | 'connectors'>('general');
  const openSettings = (tab: typeof settingsTab) => {
    setSettingsTab(tab);
    setSettingsState('open');
  };
  const [updatedProfileName, setUpdatedProfileName] = useState<string>();
  useEffect(() => {
    const toggleSettings = (event: KeyboardEvent) => {
      if (event.key !== ',' || !event[sendModifier.eventKey] || event.altKey || event.shiftKey || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      setSettingsTab('general');
      setSettingsState(state => state === 'open' ? 'closed' : 'open');
    };
    window.addEventListener('keydown', toggleSettings);
    return () => window.removeEventListener('keydown', toggleSettings);
  }, []);
  const [sendShortcut, setSendShortcut] = useState(() =>
    parseSendShortcut(read(sendShortcutStorageKey, preferences.read('send-shortcut', 'enter'))));
  const [autoExpandDiff, setAutoExpandDiff] = useState(() =>
    read(workerDiffStorageKey, preferences.read('auto-expand-diff', true) ? 'on' : 'off') !== 'off');
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === sendShortcutStorageKey || event.key === null) setSendShortcut(parseSendShortcut(event.newValue));
      if (event.key === workerDiffStorageKey || event.key === null) setAutoExpandDiff(event.newValue !== 'off');
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);
  const changeSendShortcut = (value: SendShortcut) => {
    write(sendShortcutStorageKey, value);
    setSendShortcut(value);
  };
  const changeAutoExpandDiff = (enabled: boolean) => {
    write(workerDiffStorageKey, enabled ? 'on' : 'off');
    setAutoExpandDiff(enabled);
  };
  const [draft, setDraft] = useState('');
  const [activeSkill, setActiveSkill] = useState<ChatSkillItem | null>(null);
  const [planMode, setPlanMode] = useState(false);
  const [quotedMessage, setQuotedMessage] = useState<QuotedMessageRef | null>(null);
  const [openModal, setOpenModal] = useState<SidebarModalKind>(null);
  const [renameTarget, setRenameTarget] = useState<ConversationModalTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ConversationModalTarget | null>(null);
  const [computerModalBotId, setComputerModalBotId] = useState<string | null>(null);
  const [composerListening, setComposerListening] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [newAssistantDraft, setNewAssistantDraft] = useState<{ project: DirectProject | null } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => { setToast(null); toastTimerRef.current = null; }, 2400);
  }, []);
  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);
  const report = useCallback((error: unknown) => showToast(error instanceof Error ? error.message : String(error)), [showToast]);
  const teamView = inspectorOpen && (inspectorActiveTab === 'context' || inspectorActiveTab === 'branches')
    ? inspectorActiveTab : undefined;
  const workspace = useWorkspace(showToast, teamView);
  const [canvas, setCanvas] = useState<{ id: string; fresh: boolean; conversation?: string | null; openKey?: string }>();
  const currentCanvas = canvas?.conversation === workspace.selected ? canvas : undefined;
  const [appearance] = useAppearance();
  useWorkspaceReminders(workspace.current);
  const clearWorkspaceDraft = () => {
    clearChatDrafts();
    setDraft('');
    setQuotedMessage(null);
    setActiveSkill(null);
    setPlanMode(false);
  };
  const defaultVariant = roppoVariantFor(workspace.personalization?.preferences?.appearance ?? 'classic');
  const rooms = useRoppoRooms(workspace.roppoRoomsEnabled, workspace.beginDirectorySync, report);
  const teamInput = useRef<HTMLInputElement>(null);
  const openTeamPicker = () => {
    if (planMode) { showToast('关闭先规划再执行后，可加载团队模板。'); return; }
    if (!workspace.canLoadTeam) { showToast('请在新普通会话的第一条消息前加载团队模板。'); return; }
    if (!workspace.readingTeam) teamInput.current?.click();
  };
  const bots = workspace.bots.length ? workspace.bots : [draftBot];
  const activeBot = bots.find(bot => bot.id === workspace.selected) ?? bots[0];
  const activeRoom = rooms.rooms.find(room => room.id === rooms.roomId) ?? rooms.current?.room;
  const privateRoom = activeRoom?.kind === 'private' ? activeRoom : undefined;
  const separateRoom = !!rooms.roomId && !privateRoom;
  const privateOrigin = useRef<{ trigger: HTMLButtonElement; scroll: HTMLElement | null; top: number }>();
  const chatReady = workspace.current?.conversation.id === activeBot.id;
  const chatMessages = useMemo(() => chatReady ? withPrivateChatNotices(activeBot.messages, rooms.rooms, activeBot.id, bots)
    : activeBot.messages, [chatReady, activeBot.messages, rooms.rooms, activeBot.id, bots]);
  const selectConversation = workspace.select;
  useEffect(() => {
    if (!privateRoom || privateRoom.members.some(member => member.id === activeBot.id)) return;
    const member = privateRoom.members.find(item => bots.some(bot => bot.id === item.id));
    if (member) selectConversation(member.id, false);
  }, [privateRoom, activeBot.id, bots, selectConversation]);
  const computerModalBot = bots.find(bot => bot.id === computerModalBotId) ?? null;
  const backendId = workspace.selectedRow?.backend ?? workspace.modelCatalog[0]?.id ?? '';
  const modelId = workspace.selectedRow?.model ?? workspace.modelCatalog[0]?.defaultModel ?? '';
  const effort = workspace.selectedRow?.effort ?? null;
  const { approvalMode, attachments, checkpoints: currentCheckpoints, usage: currentUsage, schedules, connectors } = workspace;
  const isStreaming = workspace.isRunning;
  const requesting = workspace.requestingConversations.has(activeBot.id);
  const currentMascotState = useMascotState(chatReady ? workspace.current : undefined, isStreaming, composerListening, requesting);
  const botStates = useMemo(() => Object.fromEntries(bots.map(bot => [bot.id,
    bot.id === activeBot.id ? currentMascotState : bot.computerStatus === 'running' ? 'working' : 'idle',
  ])) as Record<string, RoppoBotState>, [bots, activeBot.id, currentMascotState]);
  const selectBot = (id: string) => {
    privateOrigin.current = undefined;
    rooms.close(id === draftBot.id ? undefined : id);
    if (id !== draftBot.id) workspace.select(id);
    setRightMaximized(false);
    setCompanionOpen(false);
    setQuotedMessage(null);
    setDraft('');
  };
  const selectRoom = (id: string) => {
    privateOrigin.current = undefined;
    rooms.open(id);
    setRightMaximized(false);
    setCompanionOpen(false);
  };
  const openPrivateChat = (id: string, trigger: HTMLButtonElement) => {
    const scroll = trigger.closest<HTMLElement>('[data-chat-scroll]');
    privateOrigin.current = { trigger, scroll, top: scroll?.scrollTop ?? 0 };
    rooms.open(id, true);
    setCompanionOpen(false);
  };
  const closePrivateChat = () => rooms.close(activeBot.id === draftBot.id ? undefined : activeBot.id);
  const restorePrivateOrigin = () => {
    if (privateRoom) return;
    const origin = privateOrigin.current;
    privateOrigin.current = undefined;
    if (!origin?.trigger.isConnected) return;
    if (origin.scroll) origin.scroll.scrollTop = origin.top;
    origin.trigger.focus({ preventScroll: true });
  };
  const roomStage = rooms.roomId && <RoppoRoomStage key={rooms.roomId} summary={activeRoom}
    view={rooms.current} bots={bots} error={rooms.error} loadingEarlier={rooms.loadingEarlier}
    privateChat={privateRoom && { conversationId: activeBot.id, onClose: closePrivateChat }}
    sendShortcut={sendShortcut} onEarlier={rooms.loadEarlier} onSend={rooms.send}
    onRename={name => rooms.rename(rooms.roomId, name)} onError={report} />;

  const openInspectorTab = useCallback((tab: InspectorTabId) => {
    setInspectorOpen(true);
    setInspectorTabs(prev => prev.includes(tab) ? prev : [...prev, tab]);
    setInspectorActiveTab(tab);
  }, []);
  const closeInspectorTab = useCallback((tab: InspectorTabId) => {
    if (tab === 'workflow') setCanvas(undefined);
    const remaining = inspectorTabs.filter(item => item !== tab);
    const next = remaining.length ? remaining : ['home'] as InspectorTabId[];
    setInspectorTabs(next);
    setInspectorActiveTab(value => value === tab ? next[next.length - 1] : value);
  }, [inspectorTabs]);
  const loadInspector = workspace.loadInspector;
  const selected = workspace.selected;
  const openWorkflow = (id?: string) => {
    setCanvas({ id: id ?? 'workflow-' + crypto.randomUUID(), fresh: !id, conversation: selected, openKey: crypto.randomUUID() });
    openInspectorTab('workflow');
  };
  const runId = workspace.current?.run?.id;
  const assistantIds = useMemo(() => (workspace.current?.assistants ?? []).filter(item => item.state !== 'failed')
    .map(item => item.id), [workspace.current?.assistants]);
  const lastAssistant = useRef<{ conversation: string; run?: string; ids: Set<string> }>();
  useEffect(() => {
    if (inspectorOpen && inspectorActiveTab === 'checkpoints') {
      void loadInspector('checkpoints').catch(report);
    }
  }, [inspectorActiveTab, inspectorOpen, loadInspector, report, selected, runId]);
  const snapshotReady = !!workspace.current;
  useEffect(() => {
    if (!snapshotReady) return;
    const previous = lastAssistant.current;
    if (assistantIds.length && (workspace.isRunning || previous?.conversation === selected) &&
        (previous?.conversation !== selected || previous.run !== runId || assistantIds.some(id => !previous.ids.has(id)))) {
      openInspectorTab('branches');
    }
    lastAssistant.current = { conversation: selected, run: runId, ids: new Set(assistantIds) };
  }, [runId, assistantIds, snapshotReady, selected, workspace.isRunning, openInspectorTab]);

  const handleSendMessage = (payload: {
    text: string;
    skill: ChatSkillItem | null;
    planMode: boolean;
    quote: QuotedMessageRef | null;
    attachments: AttachedFileItem[];
  }) => {
    void workspace.send(payload).then(current => {
      if (!current) return;
      setActiveSkill(null);
      setQuotedMessage(null);
      setPlanMode(false);
    }).catch(error => {
      setDraft(value => value || payload.text);
      report(error);
    });
  };
  const handleNewAssistant = (options: { project?: DirectProject; name?: string; variant?: MascotVariant }) => {
    return workspace.create(options).then(row => {
      rooms.close(row.id);
      setNewAssistantDraft(null);
      setRightMaximized(false);
      setCompanionOpen(false);
      setDraft('');
      setQuotedMessage(null);
      return row;
    });
  };
  const buildWorkflow = async (request: string) => {
    const row = await handleNewAssistant({});
    const text = '帮我构建并保存一个工作流。' + request;
    try {
      await workspace.send({ text, skill: null, planMode: false, quote: null, attachments: [] }, row.id);
      setActiveSkill(null);
      setPlanMode(false);
    } catch (error) {
      setDraft(text);
      report(error);
    }
  };
  const handleForkFromCheckpoint = (point: CheckpointRecord) => {
    void workspace.fork(point.id).then(() => { setRightMaximized(false); setQuotedMessage(null); }).catch(report);
  };
  const handleCompactContext = () => {
    void workspace.loadInspector('context').then(() => showToast('已刷新上下文用量。')).catch(report);
  };
  const handleResolveApproval = async (id: string, decision: 'approved' | 'rejected') => {
    try { await workspace.answerApproval(id, decision === 'approved'); return true; }
    catch (error) { report(error); return false; }
  };
  const handleConfirmPlan = (id: string) => void workspace.confirmPlan(id).catch(report);
  const handleSelectChoiceOption = (id: string, option: ChoiceOption) =>
    void workspace.answerChoice(id, option).catch(report);
  const handleResetChoiceOption = () => showToast('已提交的回复可在当前会话继续补充。');

  const chatHidden = inspectorOpen && rightMaximized;
  const leftWidthLimit = Math.max(
    LEFT_SIDEBAR_MIN_WIDTH,
    viewportWidth - CHAT_MIN_WIDTH - (inspectorOpen && !chatHidden && !separateRoom ? RIGHT_PANEL_MIN_WIDTH : 0)
  );
  const effectiveLeftWidth = Math.min(leftWidth, leftWidthLimit);
  const chatAreaWidth = Math.max(0, viewportWidth - (leftSidebarOpen ? effectiveLeftWidth : 0));
  const rightWidthLimit = Math.max(Math.min(RIGHT_PANEL_MIN_WIDTH, chatAreaWidth / 2), chatAreaWidth - CHAT_MIN_WIDTH);
  const effectiveRightWidth = rightWidth === undefined ? Math.round(chatAreaWidth / 2) : Math.min(rightWidth, rightWidthLimit);

  return (
    <WorkspaceData.Provider value={{ ...workspace, openSettings }}>
    <MotionConfig reducedMotion={appearance.motion === 'on' ? 'always' : 'user'}>
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          overflow: 'hidden',
          background: 'var(--bg-canvas)',
          position: 'relative',
        }}
      >
        <input
          ref={teamInput}
          type="file"
          hidden
          accept=".yaml,.yml,.json"
          aria-label="选择团队模板"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            void workspace.loadTeamFile(file).then(() => {
              setOpenModal(value => value === 'skills' ? null : value);
            }).catch(report);
          }}
        />
        {/* Left Sidebar: Pure Roppo Resizable & Collapsible Rail */}
        <LeftSidebar
          open={leftSidebarOpen}
          width={effectiveLeftWidth}
          onWidthChange={setLeftWidth}
          onToggle={() => setLeftSidebarOpen(value => !value)}
          bots={bots}
          userName={updatedProfileName ?? workspace.user ?? 'Roppo'}
          activeBotId={separateRoom ? '' : activeBot.id}
          rooms={rooms.rooms}
          activeRoomId={privateRoom ? '' : rooms.roomId}
          onSelectRoom={selectRoom}
          botStates={botStates}
          requestingConversations={workspace.requestingConversations}
          onSelectBot={selectBot}
          onNewAssistant={() => setNewAssistantDraft({ project: null })}
          onRequestRenameConversation={setRenameTarget}
          onRequestDeleteConversation={setDeleteTarget}
          onOpenModal={(m) => setOpenModal(m)}
          onOpenSettings={() => openSettings('general')}
        />

        {/* Center Chat Stage (Hidden when Right Panel is maximized to take over Chat!) */}
        {separateRoom ? roomStage :
        !(inspectorOpen && rightMaximized) && (
          <RoppoPrivateChatPane detail={privateRoom && { id: privateRoom.id, content: roomStage }}
            onClose={closePrivateChat} onExitComplete={restorePrivateOrigin}>
          <ChatStage
            bot={activeBot}
            title={activeBot.name}
            mascotVariant={activeBot.variant}
            botState={currentMascotState}
            messages={chatMessages}
            isTyping={isStreaming}
            requesting={requesting}
            onStopStreaming={() => void workspace.stop().catch(report)}
            onOpenInspectorTab={openInspectorTab}
            onOpenWorkflow={openWorkflow}
            companionOpen={companionOpen}
            onToggleCompanion={() => setCompanionOpen((v) => !v)}
            onCloseCompanion={() => setCompanionOpen(false)}
            onToggleRoutine={(_botId, routineId) => void workspace.changeSchedule(routineId, 'toggle').catch(report)}
            onChangeVariant={workspace.applyVariant}
            onRequestRenameConversation={() => {
              setCompanionOpen(false);
              setRenameTarget({ id: activeBot.id, title: activeBot.displayTitle || activeBot.name, kind: 'assistant' });
            }}
            onOpenComputer={() => setComputerModalBotId(activeBot.id)}
            onOpenPrivateChat={openPrivateChat}
            draft={draft}
            onDraftChange={value => { workspace.discardRetry(); setDraft(value); }}
            onComposerListeningChange={setComposerListening}
            backendId={backendId}
            modelId={modelId}
            effort={effort}
            onChangeModel={(backend, model, effort) => void workspace.chooseModel(backend, model, effort).catch(report)}
          approvalMode={approvalMode}
            onChangeApprovalMode={mode => void workspace.changeApproval(mode).catch(report)}
          usage={currentUsage}
            activeSkill={activeSkill}
            onChangeSkill={(sk) => {
              setActiveSkill(sk);
              if (sk) showToast(`已挂载技能 /${sk.name}`);
            }}
            planMode={planMode}
            onChangePlanMode={(val) => {
              if (val && workspace.teamDraft) {
                showToast('移除待发送的团队模板后，可开启先规划再执行。');
                return;
              }
              setPlanMode(val);
              showToast(val ? '已开启先规划再执行' : '已关闭规划模式');
            }}
            onChooseTeamTemplate={openTeamPicker}
            quotedMessage={quotedMessage}
            onChangeQuotedMessage={setQuotedMessage}
            attachments={attachments}
            onAddAttachments={files => void workspace.upload(files).catch(report)}
            onRemoveAttachment={id => void workspace.removeAttachment(id).catch(report)}
            sendShortcut={sendShortcut}
            autoExpandDiff={autoExpandDiff}
            onSendMessage={handleSendMessage}
            onSelectChoiceOption={handleSelectChoiceOption}
            onResetChoiceOption={handleResetChoiceOption}
            onResolveApproval={handleResolveApproval}
            onConfirmPlan={handleConfirmPlan}
          />
          </RoppoPrivateChatPane>
        )}

        {/* Right Workbench Panel (Resizable, Maximizable to Full Chat Area, NO 小 Roppo tab!) */}
        {!separateRoom && <RightInspector
          open={inspectorOpen}
          width={effectiveRightWidth}
          onWidthChange={setRightWidth}
          onResetWidth={() => setRightWidth(undefined)}
          maximized={rightMaximized}
          onToggleMaximize={() => setRightMaximized((v) => !v)}
          reserveLeftToggle={!leftSidebarOpen && rightMaximized}
          tabs={currentCanvas ? inspectorTabs : inspectorTabs.filter(tab => tab !== 'workflow')}
          activeTab={inspectorActiveTab === 'workflow' && !currentCanvas ? 'home' : inspectorActiveTab}
          onSelectTab={setInspectorActiveTab}
          onOpenTab={openInspectorTab}
          workflowLibrary={
            <Suspense fallback={null}>
              <WorkflowSettings key={selected} onOpen={openWorkflow} onBuild={buildWorkflow} />
            </Suspense>
          }
          workflowCanvas={currentCanvas && <iframe
            key={currentCanvas.openKey ?? currentCanvas.id}
            title="工作流画布"
            style={{width:'100%',height:'100%',border:0,display:'block'}}
            src={'/chat?view=workflow-canvas&workflow=' + encodeURIComponent(currentCanvas.id) + (currentCanvas.fresh ? '&new=1' : '')}
            ref={element => {
              if (!element) return;
              const frame = element as WorkflowCanvasFrame;
              frame.workflowSaved = id => setCanvas(previous => previous?.id === currentCanvas.id ? {...previous, id, fresh:false} : previous);
              frame.proposeChange = async (text,file) => {
                if (file) await workspace.upload([{id:crypto.randomUUID(),name:file.name,sizeBytes:file.size,file}]);
                if (!frame.isConnected) return;
                workspace.discardRetry();
                setDraft(previous => previous.trim() ? previous + '\n' + text : text);
                setRightMaximized(false);
              };
            }}
          />}
          onCloseTab={closeInspectorTab}
          onToggleOpen={() => {
            setRightMaximized(false);
            if (inspectorOpen) setRightWidth(undefined);
            setInspectorOpen(!inspectorOpen);
          }}
          usage={currentUsage}
          onCompactContext={handleCompactContext}
          checkpoints={currentCheckpoints}
          onForkFromCheckpoint={handleForkFromCheckpoint}
          onSelectAssistant={selectBot}
          onInsertReference={(text) => {
            setDraft((prev) => (prev ? `${prev} ${text}` : text));
            setRightMaximized(false);
            showToast('已插入引用到输入框');
          }}
        />}

        {settingsState !== 'idle' && (
          <Suspense fallback={null}>
            <SettingsDialog initialTab={settingsTab} onOpenWorkflow={openWorkflow} onBuildWorkflow={buildWorkflow} onOpenContext={workspace.selected && !separateRoom ? () => {
              setSettingsState('closed');
              openInspectorTab('context');
            } : undefined} open={settingsState === 'open'} onClose={() => setSettingsState('closed')}
              sendShortcut={sendShortcut} onChangeSendShortcut={changeSendShortcut}
              autoExpandDiff={autoExpandDiff} onChangeAutoExpandDiff={changeAutoExpandDiff}
              onProfileChange={setUpdatedProfileName} onClearDrafts={clearWorkspaceDraft} />
          </Suspense>
        )}

        {/* Workspace Feature Modals */}
        <WorkspaceModals
          openModal={openModal}
          onClose={() => setOpenModal(null)}
          onSelectProject={(project) => setNewAssistantDraft({ project })}
          schedules={schedules}
          onToggleSchedule={id => void workspace.changeSchedule(id, 'toggle').catch(report)}
          onRunScheduleNow={id => void workspace.changeSchedule(id, 'run').catch(report)}
          onAddSchedule={(title, timing) => handleSendMessage({ text: '请创建定时任务「' + title + '」，时间为' + timing + '。', attachments: [], skill: null, planMode: false, quote: null })}
          onChooseTeamTemplate={openTeamPicker}
          activeSkill={activeSkill}
          onActivateSkill={(skill) => {
            setActiveSkill(skill);
            showToast(`已挂载技能 /${skill.name}`);
          }}
          connectors={connectors}
          onManageConnector={() => { setOpenModal(null); openSettings('connectors'); }}
          renameTarget={renameTarget}
          onCloseRename={target => setRenameTarget(current => current === target ? null : current)}
          onConfirmRename={({ id, kind }, name) => kind === 'group' ? rooms.rename(id, name) : workspace.rename(id, name)}
          deleteTarget={deleteTarget}
          onCloseDelete={() => setDeleteTarget(null)}
          onConfirmDelete={({ id, kind }) => void (kind === 'group' ? rooms.remove(id) : workspace.remove(id)).catch(report)}
        />

        {/* New Assistant — name + skin */}
        <NewAssistantModal
          open={newAssistantDraft !== null}
          project={newAssistantDraft?.project ?? null}
          defaultVariant={defaultVariant}
          onClose={() => setNewAssistantDraft(null)}
          onCreate={({ name, variant }) =>
            handleNewAssistant({
              project: newAssistantDraft?.project ?? undefined,
              name,
              variant,
            }).catch(report)
          }
        />

        {/* Bot Computer Preview Modal */}
        <ComputerPreviewModal
          bot={computerModalBot}
          onClose={() => setComputerModalBotId(null)}
          onTogglePower={botId => {
            const target = bots.find(bot => bot.id === botId);
            if (target?.computerStatus === 'running') void workspace.stop(botId).catch(report);
            else {
              selectBot(botId);
              openInspectorTab('terminal');
            }
            setComputerModalBotId(null);
          }}
        />

        {/* Floating Roppo Monochrome Toast */}
        <AnimatePresence>
          {toast && (
            <motion.div
              key="global-toast"
              initial={{ opacity: 0, y: 14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              style={{
                position: 'fixed',
                bottom: 24,
                left: '50%',
                transform: 'translateX(-50%)',
                padding: '8px 16px',
                borderRadius: 999,
                background: 'rgba(24, 24, 27, 0.92)',
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 500,
                boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
                zIndex: 160,
                pointerEvents: 'none',
              }}
            >
              {toast}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
    </WorkspaceData.Provider>
  );
};
