import { useUiText } from '../live/interfaceText';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarClock,
  FolderOpen,
  GitFork,
  LayoutGrid,
  Pencil,
  Plug,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  UsersRound,
  Trash2,
  X,
} from 'lucide-react';
import type { BotProfile } from '../data/bots';
import { RoppoBotState } from '../engine/roppo-player.js';
import { BlobMascot, RoppoAvatarGroup } from './BlobMascot';
import { RoppoRequestAvatar } from './RoppoRequestAvatar';
import { SidebarToggle } from './SidebarToggle';
import type { ConversationModalTarget, SidebarModalKind } from './WorkspaceModals';
import type { RoppoRoom } from '../live/contracts';
import './conversation-sidebar.css';

interface LeftSidebarProps {
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onToggle: () => void;
  bots: BotProfile[];
  activeBotId: string;
  rooms: RoppoRoom[];
  activeRoomId: string;
  onSelectRoom: (id: string) => void;
  botStates: Record<string, RoppoBotState>;
  requestingConversations: ReadonlySet<string>;
  onSelectBot: (id: string) => void;
  onNewAssistant: () => void;
  onNewGroup?: () => void;
  onRequestRenameConversation: (target: ConversationModalTarget) => void;
  onRequestDeleteConversation: (target: ConversationModalTarget) => void;
  onOpenModal: (modal: SidebarModalKind) => void;
  onOpenSettings: () => void;
  onOpenGallery: () => void;
  userName?: string;
}

const MIN_WIDTH = 196;
const MAX_WIDTH = 340;
export const DEFAULT_SIDEBAR_WIDTH = 272;

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  open,
  width,
  onWidthChange,
  onToggle,
  bots,
  activeBotId,
  rooms,
  activeRoomId,
  onSelectRoom,
  botStates,
  requestingConversations,
  onSelectBot,
  onNewAssistant,
  onNewGroup,
  onRequestRenameConversation,
  onRequestDeleteConversation,
  onOpenModal,
  onOpenSettings,
  onOpenGallery,
  userName = '灿宇 周',
}) => {
  const t = useUiText();
  const [alexHovered, setAlexHovered] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [resizing, setResizing] = useState(false);
  const [handleHover, setHandleHover] = useState(false);
  const dragStartRef = useRef<{ x: number; startW: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const coordinator = bots.find(bot => bot.isCoordinator) ?? bots[0];
  const isAlexActive = activeBotId === coordinator.id;
  const query = searchQuery.trim().toLocaleLowerCase();
  const botsById = new Map(bots.map(bot => [bot.id, bot]));
  const conversations = [
    ...bots.filter(bot => !bot.isCoordinator).map(bot => ({
      id: bot.id,
      title: bot.displayTitle || bot.name,
      preview: bot.preview,
      updatedAt: bot.updatedAt ?? 0,
      bot,
    })),
    ...rooms.filter(room => room.kind === 'group').map(room => ({
      id: room.id,
      title: room.title,
      preview: room.preview ?? '',
      updatedAt: room.updatedAt,
      room,
    })),
  ].filter(item => !query || [item.title, item.preview, 'bot' in item ? item.bot.conversationTitle : '']
    .some(value => value?.toLocaleLowerCase().includes(query)))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const searchLabel = t(searchOpen ? '收起搜索' : '搜索助理');
  const closeSearch = () => {
    setSearchQuery('');
    setSearchOpen(false);
    searchToggle.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (open && searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [open, searchOpen]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    dragStartRef.current = { x: e.clientX, startW: width };
    setResizing(true);
    // Pointer capture keeps move/up events flowing when the cursor leaves the
    // window, so a drag can never get stuck in the resizing state
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const next = Math.min(
        MAX_WIDTH,
        Math.max(
          MIN_WIDTH,
          dragStartRef.current.startW + (ev.clientX - dragStartRef.current.x)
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

  return (
    <>
      <SidebarToggle side="left" open={open} onToggle={onToggle} />
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="roppo-left-sidebar"
          id="workspace-left-sidebar"
          className="conversation-sidebar"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width, opacity: 1 }}
          exit={{ width: 0, opacity: 0, pointerEvents: 'none' }}
          transition={
            resizing
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 36, mass: 0.85 }
          }
          style={{
            flexShrink: 0,
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            position: 'relative',
            zIndex: 30,
            userSelect: 'none',
            overflow: 'visible',
          }}
        >
          <div
            style={{
              width,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div className="sidebar-search" data-open={searchOpen}>
              <div className="sidebar-search__field" aria-hidden={!searchOpen}>
                <Search size={13} aria-hidden="true" />
                <input
                  ref={searchInput}
                  id="workspace-assistant-search"
                  type="search"
                  disabled={!searchOpen}
                  aria-label="搜索助理"
                  value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    closeSearch();
                  }}
                  placeholder={t('搜索助理')+'...'}
                />
              </div>
              <button
                ref={searchToggle}
                type="button"
                className="sidebar-search__toggle"
                aria-label={searchLabel}
                title={searchLabel}
                aria-expanded={searchOpen}
                aria-controls="workspace-assistant-search"
                onClick={searchOpen ? closeSearch : () => setSearchOpen(true)}
              >
                {searchOpen ? <X size={14} aria-hidden="true" /> : <Search size={14} aria-hidden="true" />}
              </button>
            </div>

            {/* Hero Chief Coordinator ("Roppo") + 新建助理 Pill */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                padding: '4px 12px 12px',
                gap: 10,
                position: 'relative',
              }}
            >
              <div
                onMouseEnter={() => setAlexHovered(true)}
                onMouseLeave={() => setAlexHovered(false)}
                style={{ position: 'relative', display: 'inline-flex' }}
              >
                <motion.button
                  type="button"
                  onClick={() => onSelectBot(coordinator.id)}
                  aria-current={isAlexActive ? 'page' : undefined}
                  whileTap={{ scale: 0.96 }}
                  transition={{ duration: 0.16 }}
                  style={{
                    width: 86,
                    padding: '10px 8px 8px',
                    borderRadius: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <RoppoRequestAvatar
                    variant={coordinator.variant}
                    size={48}
                    state={alexHovered ? 'curious' : botStates[coordinator.id]}
                    requesting={requestingConversations.has(coordinator.id)}
                  />
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: isAlexActive ? 600 : 500,
                      color: 'var(--text-primary)',
                      lineHeight: 1.2,
                      maxWidth: '100%',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={coordinator.conversationTitle || coordinator.name}
                  >
                    {coordinator.name}
                  </span>
                </motion.button>

                {/* Cross-Pane Floating Popover Bubble */}
                <AnimatePresence>
                  {alexHovered && (
                    <motion.div
                      initial={{ opacity: 0, x: -10, scale: 0.96 }}
                      animate={{ opacity: 1, x: 0, scale: 1 }}
                      exit={{ opacity: 0, x: -6, scale: 0.97 }}
                      transition={{
                        type: 'spring',
                        stiffness: 440,
                        damping: 30,
                        mass: 0.75,
                      }}
                      onClick={() => onSelectBot(coordinator.id)}
                      style={{
                        position: 'fixed',
                        left: width + 10,
                        top: 56,
                        width: 264,
                        background: 'var(--workspace-control, #FFFFFF)',
                        border: '1px solid rgba(0, 0, 0, 0.085)',
                        borderRadius: 16,
                        padding: '11px 14px 12px',
                        boxShadow: 'var(--shadow-popover)',
                        cursor: 'pointer',
                        zIndex: 80,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          marginBottom: 5,
                        }}
                      >
                        <BlobMascot
                          variant={coordinator.variant}
                          size={18}
                          state="happy"
                          interactive={false}
                          glanceDirection="up-right"
                        />
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: 'var(--workspace-control-ink, #141416)',
                          }}
                        >
                          {coordinator.name}
                        </span>
                      </div>
                      <p
                        style={{
                          fontSize: 13,
                          lineHeight: 1.48,
                          color: 'var(--workspace-subtle, #525257)',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {coordinator.statusPopoverText}
                      </p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <div className="room-new-actions">
              <motion.button
                type="button"
                whileHover={{
                  y: -0.5,
                  boxShadow: '0 3px 10px rgba(0,0,0,0.055)',
                }}
                whileTap={{ scale: 0.98 }}
                onClick={onNewAssistant}
                style={{
                  width: '100%',
                  height: 34,
                  borderRadius: 999,
                  background: 'var(--workspace-control, #FFFFFF)',
                  border: '1px solid rgba(0, 0, 0, 0.065)',
                  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.025)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontSize: 12.6,
                  fontWeight: 550,
                  color: 'var(--workspace-control-ink, #18181B)',
                }}
              >
                <SquarePen size={13.5} strokeWidth={1.9} />
                <span>{t('新建助理')}</span>
              </motion.button>
              {onNewGroup && <button type="button" onClick={onNewGroup} title="新建群聊 · Ctrl / ⌘ Shift N">
                <UsersRound size={14} /><span>新建群聊</span>
              </button>}
              </div>
            </div>

            <nav className="conversation-list clean-scroll" aria-label="会话">
              {conversations.map(item => {
                const bot = 'bot' in item ? item.bot : undefined;
                const room = 'room' in item ? item.room : undefined;
                const active = bot ? activeBotId === item.id : activeRoomId === item.id;
                const editableKind = room?.kind === 'group' ? 'group' : bot && !bot.isCoordinator ? 'assistant' : undefined;
                const itemLabel = editableKind === 'group' ? '群聊' : '会话';
                const target: ConversationModalTarget | undefined = editableKind
                  ? { id: item.id, title: item.title, kind: editableKind } : undefined;
                return (
                  <div key={(bot ? 'chat:' : 'room:') + item.id} className="conversation-row" data-active={active}>
                    <button
                      type="button"
                      className="conversation-row__select"
                      aria-current={active ? 'page' : undefined}
                      aria-label={room ? '群聊 ' + item.title : item.title}
                      onClick={() => bot ? onSelectBot(item.id) : onSelectRoom(item.id)}
                    >
                      <span className="conversation-row__avatar" aria-hidden="true">
                        {bot ? (
                          <RoppoRequestAvatar variant={bot.variant} size={42} state={botStates[bot.id]}
                            requesting={requestingConversations.has(bot.id)} />
                        ) : (
                          <RoppoAvatarGroup size={40} members={room?.members.map(member => botsById.get(member.id)?.variant ?? 'alex')} />
                        )}
                      </span>
                      <span className="conversation-row__copy">
                        <span className="conversation-row__title">
                          {bot?.forkedFrom && <GitFork size={11} aria-label="检查点分叉" />}
                          <span title={item.title}>{item.title}</span>
                        </span>
                        <span className="conversation-row__preview" title={item.preview || undefined}>
                          {item.preview || '暂无消息'}
                        </span>
                      </span>
                    </button>
                    {target && (
                      <div className="conversation-row__actions">
                        <button type="button" title={`重命名${itemLabel} ${target.title}`}
                          onClick={() => onRequestRenameConversation(target)}>
                          <Pencil size={12} />
                        </button>
                        <button type="button" title={`删除${itemLabel} ${target.title}`}
                          onClick={() => onRequestDeleteConversation(target)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {conversations.length === 0 && <p className="conversation-list__empty">{t('未找到匹配的会话')}</p>}
            </nav>

            <div className="conversation-sidebar__dock">
              {([
                { id: 'projects', title: '打开已有项目', Icon: FolderOpen },
                { id: 'schedules', title: '定时任务', Icon: CalendarClock },
                { id: 'skills', title: '技能与模板', Icon: Sparkles },
                { id: 'connectors', title: '连接与工具', Icon: Plug },
              ] as const).map(({ id, title, Icon }) => (
                <button key={id} type="button" onClick={() => onOpenModal(id)} title={title}>
                  <Icon size={15} aria-hidden="true" />
                </button>
              ))}
              <button type="button" title={t('通用设置')} aria-label={t('通用设置')} aria-haspopup="dialog" onClick={onOpenSettings}>
                <Settings size={15} aria-hidden="true" />
              </button>
              <button type="button" onClick={onOpenGallery} title="元素总览">
                <LayoutGrid size={15} aria-hidden="true" />
              </button>
            </div>

            {/* Bottom User Profile */}
            <div
              style={{
                padding: '6px 12px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  overflow: 'hidden',
                  background: 'linear-gradient(135deg, #d7cec2 0%, #7d6d5c 100%)',
                  border: '1px solid rgba(0,0,0,0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg viewBox="0 0 36 36" width={26} height={26}>
                  <rect width="36" height="36" fill="#cfc5b9" />
                  <circle cx="11" cy="11" r="9" fill="#b7aa9b" opacity="0.6" />
                  <circle cx="18" cy="14" r="6.2" fill="#3a322c" />
                  <path d="M7 34 C9 23, 27 23, 29 34" fill="#2c2623" />
                </svg>
              </div>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary)' }}>
                {userName}
              </span>
            </div>
          </div>

          {/* Right-Edge Draggable Resize Splitter */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左侧栏宽度"
            title="拖动调整宽度，双击恢复默认"
            onPointerDown={startResize}
            onDoubleClick={() => onWidthChange(DEFAULT_SIDEBAR_WIDTH)}
            onMouseEnter={() => setHandleHover(true)}
            onMouseLeave={() => setHandleHover(false)}
            style={{
              position: 'absolute',
              top: 0,
              right: -4,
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
                background: 'var(--text-primary)',
                opacity: resizing ? 0.35 : 0.16,
                transition: 'width 120ms ease, height 160ms ease, opacity 120ms ease',
              }}
            />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
    </>
  );
};
