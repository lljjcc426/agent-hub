import { useUiText } from '../live/interfaceText';
import { agentDisplayName } from '../data/bots';
import { timelineAssistants, timelineCalls } from '../live/projection';
import { useWorkspaceData } from '../live/WorkspaceData';
import { RoppoSelect } from './ui/RoppoPrimitives';
import { snapshotDiffs, useFileIndex } from '../live/workbench';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronRight,
  CircleGauge,
  FileCode2,
  FolderOpen,
  GitCommitHorizontal,
  GitCompareArrows,
  GitFork,
  Globe,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  TerminalSquare,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  CheckpointRecord,
  ContextUsageSnapshot,
  FileDiffSummary,
  WORKSPACE_DIFFS,
  WORKSPACE_FILES,
} from '../data/harness';
import {
  RoppoBrowserView,
  RoppoCheckpointsView,
  RoppoCollabTimelineView,
  RoppoCommitTrailView,
  RoppoContextUsageView,
  RoppoFileDiffView,
  RoppoFileManagerView,
  RoppoTerminalView,
} from './RightWorkbenchTools';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';
import { SidebarToggle } from './SidebarToggle';

export type InspectorTabId =
  | 'home'
  | 'files'
  | 'terminal'
  | 'diff'
  | 'browser'
  | 'checkpoints'
  | 'context'
  | 'commits'
  | 'workflowLibrary'
  | 'workflow'
  | 'branches';

interface RightInspectorProps {
  workflowLibrary: React.ReactNode;
  workflowCanvas: React.ReactNode;
  open: boolean;
  width: number;
  onWidthChange: (w: number) => void;
  onResetWidth: () => void;
  maximized: boolean;
  onToggleMaximize: () => void;
  reserveLeftToggle?: boolean;
  tabs: InspectorTabId[];
  activeTab: InspectorTabId;
  onSelectTab: (tab: InspectorTabId) => void;
  onOpenTab: (tab: InspectorTabId) => void;
  onCloseTab: (tab: InspectorTabId) => void;
  onToggleOpen: () => void;
  usage: ContextUsageSnapshot;
  onCompactContext: () => void;
  checkpoints: CheckpointRecord[];
  onForkFromCheckpoint: (cp: CheckpointRecord) => void;
  onSelectAssistant?: (id: string) => void;
  diffs?: FileDiffSummary[];
  onInsertReference: (text: string) => void;
}

const TAB_META: Record<InspectorTabId, { label: string; Icon: LucideIcon }> = {
  home: { label: '新标签页', Icon: Plus },
  files: { label: '文件管理器', Icon: FolderOpen },
  terminal: { label: '终端', Icon: TerminalSquare },
  diff: { label: '文件改动', Icon: GitCompareArrows },
  browser: { label: '内置浏览器', Icon: Globe },
  checkpoints: { label: '检查点', Icon: GitFork },
  context: { label: '上下文用量', Icon: CircleGauge },
  commits: { label: '提交轨迹', Icon: GitCommitHorizontal },
  branches: { label: '协作时间线', Icon: Workflow },
  workflowLibrary: { label: '工作流列表', Icon: Workflow },
  workflow: { label: '工作流画布', Icon: Workflow },
};

const LAUNCHER_TILES: InspectorTabId[] = [
  'files',
  'terminal',
  'diff',
  'browser',
  'checkpoints',
  'context',
  'commits',
  'workflow',
  'branches',
];

const MIN_WIDTH = 300;
const MAX_WIDTH = 680;

export const RightInspector: React.FC<RightInspectorProps> = ({
  workflowLibrary,
  workflowCanvas,
  open,
  width,
  onWidthChange,
  onResetWidth,
  maximized,
  onToggleMaximize,
  reserveLeftToggle,
  tabs,
  activeTab,
  onSelectTab,
  onOpenTab,
  onCloseTab,
  onToggleOpen,
  usage,
  onCompactContext,
  checkpoints,
  onForkFromCheckpoint,
  onSelectAssistant,
  diffs: suppliedDiffs,
  onInsertReference,
}) => {
  const t = useUiText();
  const [launcherQuery, setLauncherQuery] = useState('');
  const live = useWorkspaceData();
  const round = live?.timelineRound;
  const liveAssistants = useMemo(() => timelineAssistants(round?.assistants ?? [], live?.timeline?.windows),
    [round?.assistants, live?.timeline]);
  const liveCalls = useMemo(() => timelineCalls(round?.calls), [round?.calls]);
  const leadWindow = live?.timeline?.windows.find(reading => reading.role === 'direct');
  const diffs = useMemo(() => suppliedDiffs ?? (live ? snapshotDiffs(live.current) : WORKSPACE_DIFFS), [suppliedDiffs, live?.current, !!live]);
  const [initialFile, setInitialFile] = useState<string>();
  const index = useFileIndex(live?.selected, open && activeTab === 'home' && !!launcherQuery.trim());
  const files = live ? index.files : WORKSPACE_FILES;
  const [resizing, setResizing] = useState(false);
  const [handleHover, setHandleHover] = useState(false);
  const dragStartRef = useRef<{ x: number; startW: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);

  const filteredFiles = useMemo(() => {
    const q = launcherQuery.trim().toLowerCase();
    if (!q) return [];
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, launcherQuery]);

  // Reveal the active tab only when it actually changes, not on every render
  useEffect(() => {
    const strip = tabStripRef.current;
    const el = strip?.querySelector<HTMLElement>('[data-active-tab="true"]');
    el?.scrollIntoView({
      inline: 'nearest',
      block: 'nearest',
      behavior: 'smooth',
    });
  }, [activeTab, tabs.length]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized) return;
    e.preventDefault();
    const handle = e.currentTarget;
    dragStartRef.current = { x: e.clientX, startW: width };
    setResizing(true);
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const next = Math.min(
        Math.max(MAX_WIDTH, dragStartRef.current.startW),
        Math.max(
          MIN_WIDTH,
          dragStartRef.current.startW + (dragStartRef.current.x - ev.clientX)
        )
      );
      onWidthChange(next);
    };
    const onEnd = () => {
      dragStartRef.current = null;
      setResizing(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      if (handle.hasPointerCapture(e.pointerId)) {
        handle.releasePointerCapture(e.pointerId);
      }
      dragCleanupRef.current = null;
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
    dragCleanupRef.current = onEnd;
  };

  useEffect(() => {
    if (!open) dragCleanupRef.current?.();
  }, [open]);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
    },
    []
  );

  const isWide = maximized || width >= 500;

  return (
    <>
      <SidebarToggle side="right" open={open} onToggle={onToggleOpen} />
      <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="roppo-right-workbench"
          id="workspace-right-inspector"
          initial={maximized ? { opacity: 0 } : { width: 0, opacity: 0 }}
          animate={
            maximized
              ? { width: '100%', opacity: 1 }
              : { width, opacity: 1 }
          }
          exit={maximized ? { opacity: 0 } : { width: 0, opacity: 0 }}
          transition={
            resizing
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 36, mass: 0.85 }
          }
          style={{
            flex: maximized ? 1 : '0 0 auto',
            minWidth: 0,
            height: '100%',
            background: 'var(--bg-canvas)',
            borderLeft: maximized ? 'none' : '1px solid var(--border-hairline)',
            position: 'relative',
            zIndex: 25,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'visible',
          }}
        >
          {/* Left-Edge Draggable Resize Handle (disabled when maximized) */}
          {!maximized && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整右侧栏宽度"
              title="拖动调整宽度，双击恢复默认"
              onPointerDown={startResize}
              onDoubleClick={onResetWidth}
              onMouseEnter={() => setHandleHover(true)}
              onMouseLeave={() => setHandleHover(false)}
              style={{
                position: 'absolute',
                top: 0,
                left: -4,
                bottom: 0,
                width: 8,
                cursor: 'col-resize',
                zIndex: 50,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <span
                style={{
                  width: resizing || handleHover ? 3 : 0,
                  height: resizing ? '100%' : 40,
                  borderRadius: 999,
                  background: resizing
                    ? 'rgba(24, 24, 27, 0.35)'
                    : 'rgba(24, 24, 27, 0.16)',
                  transition:
                    'width 120ms ease, height 160ms ease, background 120ms ease',
                }}
              />
            </div>
          )}

          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {/* Pure Roppo Pill Multi-Tab Strip (NO 小 Roppo tab here!) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: reserveLeftToggle ? '10px 46px 8px 46px' : '10px 46px 8px 12px',
                gap: 6,
                borderBottom: '1px solid rgba(0, 0, 0, 0.045)',
              }}
            >
              <div
                ref={tabStripRef}
                className="clean-scroll"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  overflowX: 'auto',
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {tabs.map((tabId) => {
                  const meta = TAB_META[tabId];
                  const Icon = meta.Icon;
                  const active = activeTab === tabId;
                  return (
                    <div
                      key={tabId}
                      data-active-tab={active ? 'true' : undefined}
                      onClick={() => onSelectTab(tabId)}
                      style={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4.5,
                        height: 28,
                        padding: tabs.length > 1 ? '0 7px 0 10px' : '0 11px',
                        borderRadius: 999,
                        color: active ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #7A7A84)',
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        flexShrink: 0,
                        cursor: 'pointer',
                      }}
                    >
                      {active && (
                        <motion.span
                          layoutId="roppo-right-active-tab"
                          transition={{
                            type: 'spring',
                            stiffness: 480,
                            damping: 34,
                          }}
                          style={{
                            position: 'absolute',
                            inset: 0,
                            borderRadius: 999,
                            background: 'var(--workspace-control-hover, #EFEFF1)',
                            zIndex: 0,
                          }}
                        />
                      )}
                      <Icon
                        size={12.5}
                        color={active ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #8E8E95)'}
                        style={{ position: 'relative', zIndex: 1 }}
                      />
                      <span style={{ position: 'relative', zIndex: 1 }}>
                        {t(meta.label)}
                      </span>
                      {tabs.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseTab(tabId);
                          }}
                          style={{
                            position: 'relative',
                            zIndex: 1,
                            width: 15,
                            height: 15,
                            borderRadius: 999,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--workspace-subtle, #9A9AA3)',
                          }}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  );
                })}

                <motion.button
                  type="button"
                  whileHover={{ backgroundColor: 'var(--workspace-control-hover, #EFEFF1)', color: 'var(--workspace-control-ink, #18181B)' }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => onOpenTab('home')}
                  title="打开新标签页"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--workspace-subtle, #7A7A84)',
                    flexShrink: 0,
                  }}
                >
                  <Plus size={14} />
                </motion.button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                <motion.button
                  type="button"
                  whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F3F3F5)', color: 'var(--workspace-control-ink, #18181B)' }}
                  whileTap={{ scale: 0.92 }}
                  onClick={onToggleMaximize}
                  title={maximized ? '退出全屏并恢复对话' : '放大占据整个 Chat 页'}
                  style={{
                    width: 27,
                    height: 27,
                    borderRadius: 999,
                    background: maximized ? 'var(--workspace-control-hover, #EFEFF2)' : 'transparent',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: maximized ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #6E6E76)',
                  }}
                >
                  {maximized ? (
                    <Minimize2 size={13.5} />
                  ) : (
                    <Maximize2 size={13.5} />
                  )}
                </motion.button>
              </div>
            </div>

            {/* Active Tab Body */}
            <div
              className="clean-scroll"
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: activeTab === 'workflow' ? 0 : activeTab === 'home' ? '20px 18px 24px' : '14px 16px 24px',
              }}
            >
              {/* Initial Page: Branch Search + 8 Tool Cards + Recent Changes (Pure Roppo Style) */}
              {workflowCanvas && <div hidden={activeTab !== 'workflow'} style={{ height: '100%' }}>
                {workflowCanvas}
              </div>}
              {activeTab === 'workflowLibrary' && <div className="workspace-workflows">
                {workflowLibrary}
              </div>}
              {activeTab === 'home' && (
                <div
                  style={{
                    maxWidth: maximized ? 760 : '100%',
                    margin: maximized ? '28px auto 0' : 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 14px',
                      borderRadius: 999,
                      background: 'var(--workspace-control, #F6F6F8)',
                      border: '1px solid var(--workspace-border, #ECECF0)',
                    }}
                  >
                    <Search size={14} color="var(--workspace-subtle, #8E8E95)" />
                    <input
                      value={launcherQuery}
                      onChange={(e) => setLauncherQuery(e.target.value)}
                      placeholder={t('搜索工作区文件，或点击下方工具卡片打开...')}
                      style={{ flex: 1, fontSize: 12.5, color: 'var(--workspace-control-ink, #18181B)' }}
                    />
                    {launcherQuery && (
                      <button
                        type="button"
                        onClick={() => setLauncherQuery('')}
                        style={{ color: 'var(--workspace-subtle, #8E8E95)', display: 'inline-flex' }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  {launcherQuery.trim() ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {filteredFiles.length > 0 ? (
                        filteredFiles.map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => { setInitialFile(f.path); onOpenTab('files'); }}
                            style={{
                              padding: '9px 12px',
                              borderRadius: 13,
                              background: 'var(--workspace-control, #FFFFFF)',
                              border: '1px solid var(--workspace-border, #EFEFF2)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 12.2,
                              color: 'var(--workspace-control-ink, #18181B)',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                              <FileCode2 size={14} color="var(--workspace-subtle, #52525B)" />
                              {f.path}
                            </span>
                            <ChevronRight size={13} color="var(--workspace-subtle, #A1A1AA)" />
                          </button>
                        ))
                      ) : (
                        <div style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--workspace-subtle, #8E8E95)' }}>
                          {index.problem || '未找到匹配文件'}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: maximized
                            ? 'repeat(4, minmax(0, 1fr))'
                            : 'repeat(3, minmax(0, 1fr))',
                          gap: 10,
                        }}
                      >
                        {LAUNCHER_TILES.map((tileId) => {
                          const { label, Icon } = TAB_META[tileId];
                          return (
                            <motion.button
                              key={tileId}
                              type="button"
                              whileHover={{
                                y: -1.5,
                                borderColor: 'var(--workspace-border-strong, #DCDCE4)',
                                boxShadow: '0 6px 18px rgba(0, 0, 0, 0.045)',
                              }}
                              whileTap={{ scale: 0.965 }}
                              transition={ROPPO_SPRING_SNAPPY}
                              onClick={() => onOpenTab(tileId === 'workflow' ? 'workflowLibrary' : tileId)}
                              style={{
                                padding: '13px 11px 12px',
                                borderRadius: 16,
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #EFEFF2)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'flex-start',
                                gap: 10,
                                textAlign: 'left',
                              }}
                            >
                              <span
                                style={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: 999,
                                  background: 'var(--workspace-control-hover, #F4F4F6)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: 'var(--workspace-control-ink, #18181B)',
                                }}
                              >
                                <Icon size={15} strokeWidth={1.85} />
                              </span>
                              <span style={{ fontSize: 12.2, fontWeight: 550, color: 'var(--workspace-control-ink, #1C1C20)' }}>
                                {t(label)}
                              </span>
                            </motion.button>
                          );
                        })}
                      </div>

                      <div>
                        <div style={{ fontSize: 11.4, color: 'var(--workspace-subtle, #8E8E95)', marginBottom: 8, paddingLeft: 2 }}>
                          {t('最近改动')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {diffs.map((d) => (
                            <motion.button
                              key={d.file}
                              type="button"
                              whileHover={{ y: -0.5, borderColor: 'var(--workspace-border, #E0E0E8)' }}
                              whileTap={{ scale: 0.99 }}
                              onClick={() => onOpenTab('diff')}
                              style={{
                                padding: '9px 11px',
                                borderRadius: 13,
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #EFEFF2)',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                fontSize: 12,
                                color: 'var(--workspace-control-ink, #27272A)',
                              }}
                            >
                              <FileCode2 size={14} color="var(--workspace-subtle, #71717A)" />
                              <span style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {d.file}
                              </span>
                              <span style={{ fontSize: 11, color: 'var(--workspace-success, #059669)' }}>+{d.added}</span>
                              <span style={{ fontSize: 11, color: 'var(--workspace-danger, #DC2626)' }}>-{d.removed}</span>
                              <ChevronRight size={13} color="var(--workspace-subtle, #A1A1AA)" />
                            </motion.button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {activeTab === 'files' && (
                <RoppoFileManagerView
                  key={live?.selected}
                  wide={isWide}
                  initialFile={initialFile}
                  onInsertReference={onInsertReference}
                />
              )}
              {activeTab === 'terminal' && (
                <RoppoTerminalView key={live?.selected} onInsertReference={onInsertReference} />
              )}
              {activeTab === 'diff' && (
                <RoppoFileDiffView
                  diffs={diffs}
                  onInsertReference={onInsertReference}
                />
              )}
              {activeTab === 'browser' && (
                <RoppoBrowserView key={live?.selected} onInsertReference={onInsertReference} />
              )}
              {activeTab === 'checkpoints' && (
                <RoppoCheckpointsView
                  checkpoints={checkpoints}
                  onForkFromCheckpoint={onForkFromCheckpoint}
                  onSelectAssistant={onSelectAssistant}
                />
              )}
              {activeTab === 'context' && (
                <RoppoContextUsageView
                  usage={usage}
                  onCompactContext={onCompactContext}
                />
              )}
              {activeTab === 'commits' && <RoppoCommitTrailView key={live?.selected} />}
              {activeTab === 'branches' && live && round && round.choices.length > 1 && (
                <div className="rp-timeline-picker">
                  <RoppoSelect ariaLabel={t('时间线回合')} value={round.id}
                    onChange={id => live.chooseTimeline(id === round.autoId ? undefined : id)}
                    options={round.choices.map(item => ({
                      value: item.id,
                      label: new Date(item.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hour12:false}) +
                        ' · ' + (item.title || t('协作时间线')),
                      hint: [item.background && t('后台运行中'), item.assistants.length
                        ? item.assistants.length + ' ' + t('位子助理') : t('仅主助理')].filter(Boolean).join(' · '),
                    }))} />
                </div>
              )}
              {activeTab === 'branches' && <RoppoCollabTimelineView
                key={(live?.selected ?? 'demo') + ':' + (round?.id ?? '')}
                {...(live ? {
                  assistants: liveAssistants,
                  rootName: live.current?.conversation.agentName ?? agentDisplayName,
                  calls: liveCalls,
                  start: round?.start ?? 0,
                  end: round?.end,
                  running: round?.running,
                  leadRunning: round?.leadRunning,
                  totals: live.timeline,
                  primaryUsage: {
                    inputTokens: leadWindow?.inputTokens ?? undefined,
                    cachedInputTokens: leadWindow?.cachedInputTokens ?? undefined,
                    capacity: leadWindow?.capacity ?? undefined,
                  },
                } : {})}
              />}
            </div>
          </div>
        </motion.aside>
      )}
      </AnimatePresence>
    </>
  );
};
