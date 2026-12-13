import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'framer-motion';
import { ArrowLeftRight } from 'lucide-react';
import type { BotProfile, ChatMessageItem } from '../data/bots';
import type { RoppoRoom } from '../live/contracts';
import { BlobMascot, roppoVariantFor, type MascotVariant } from './BlobMascot';
import './roppo-private-chat.css';

const dayAndTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
const enterEase = [0.22, 1, 0.36, 1] as const;

export function PrivateChatTime({ at }: { at: number }) {
  return <time className="roppo-private-time" dateTime={new Date(at).toISOString()}>{dayAndTime.format(at)}</time>;
}

export function PrivateChatNotice({ notice, variant, onOpen }: {
  notice: NonNullable<ChatMessageItem['privateChat']>;
  variant?: MascotVariant;
  onOpen: (roomId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <div className="roppo-private-notice">
      <PrivateChatTime at={notice.createdAt} />
      <button type="button" className="roppo-private-notice__open"
        onClick={event => onOpen(notice.roomId, event.currentTarget)}>
        <span>{notice.outgoing ? '已发消息给' : '收到'}</span>
        <span className="roppo-private-person">
          <BlobMascot variant={variant ?? 'alex'} size={16} state="idle" animated={false} interactive={false} />
          <span>{notice.peerName}</span>
        </span>
        {!notice.outgoing && <span>的消息</span>}
      </button>
    </div>
  );
}

export function PrivateChatTitle({ room, conversationId, bots }: { room?: RoppoRoom; conversationId: string; bots: BotProfile[] }) {
  const reduced = useReducedMotion();
  const current = room?.members.find(member => member.id === conversationId);
  const peer = room?.members.find(member => member.id !== conversationId);
  const participant = (member: NonNullable<typeof current>) => {
    const bot = bots.find(item => item.id === member.id);
    const name = bot?.displayTitle || member.title || member.name;
    return <span className="roppo-private-person">
      <BlobMascot variant={bot?.variant ?? roppoVariantFor(member.appearance ?? 'classic')} size={24} state="idle" animated={false} interactive={false} />
      <span className="roppo-name" title={name}>{name}</span>
    </span>;
  };
  return (
    <motion.h2 className="roppo-private-title" initial={reduced ? false : { opacity: 0, y: -5, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reduced ? 0 : 0.23, ease: enterEase }}>
      {current && peer ? <>
        {participant(current)}
        <ArrowLeftRight size={14} aria-label="与" />
        {participant(peer)}
      </> : '智能体私信'}
    </motion.h2>
  );
}

export function ClosePrivateChat({ onClose }: { onClose: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => { button.current?.focus({ preventScroll: true }); }, []);
  return (
    <motion.button ref={button} type="button" className="roppo-private-close" onClick={onClose}
      initial={reduced ? false : { opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.18, delay: reduced ? 0 : 0.065, ease: enterEase }}>
      关闭聊天
    </motion.button>
  );
}

function PrivateChatLayer({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const reduced = useReducedMotion();
  const present = useIsPresent();
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (layer.current) layer.current.inert = !present; }, [present]);
  return (
    <motion.div ref={layer} className="roppo-private-pane__detail" aria-hidden={!present || undefined}
      style={{ pointerEvents: present ? undefined : 'none' }}
      initial={reduced ? false : { opacity: 0, y: 12, scale: 0.987 }}
      animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: reduced ? 0 : 0.24, ease: enterEase } }}
      exit={{ opacity: 0, y: reduced ? 0 : 7, scale: reduced ? 1 : 0.993,
        transition: { duration: reduced ? 0 : 0.17, ease: 'easeInOut' } }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      {children}
    </motion.div>
  );
}

export function RoppoPrivateChatPane({ children, detail, onClose, onExitComplete }: {
  children: ReactNode;
  detail?: { id: string; content: ReactNode };
  onClose: () => void;
  onExitComplete: () => void;
}) {
  const reduced = useReducedMotion();
  const original = useRef<HTMLDivElement>(null);
  const open = !!detail;
  useLayoutEffect(() => { if (original.current) original.current.inert = open; }, [open]);
  return (
    <div className="roppo-private-pane">
      <motion.div ref={original} className="roppo-private-pane__original" aria-hidden={open || undefined}
        initial={false} animate={{ opacity: open ? 0 : 1, y: open && !reduced ? -5 : 0 }}
        transition={{ duration: reduced ? 0 : open ? 0.14 : 0.2, ease: enterEase }}>
        {children}
      </motion.div>
      <AnimatePresence initial={false} onExitComplete={onExitComplete}>
        {detail && <PrivateChatLayer key={detail.id} onClose={onClose}>{detail.content}</PrivateChatLayer>}
      </AnimatePresence>
    </div>
  );
}
