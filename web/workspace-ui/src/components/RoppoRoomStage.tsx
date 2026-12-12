import { useMemo, useState } from 'react';
import type { SendShortcut } from '../../../shared/send-shortcut';
import type { BotProfile, ChatMessageItem } from '../data/bots';
import type { RoomPost, RoppoRoom, RoppoRoomView } from '../live/contracts';
import { roppoVariantFor } from '../data/mascot-variant';
import { Reply } from 'lucide-react';
import './roppo-groups.css';
import { RoomComposer, type RoomQuote } from './RoomComposer';
import { RoomQuestion } from './RoomQuestion';
import { ConversationStage } from './ConversationStage';
import { RoppoRoomTitle } from './RoppoRoomTitle';
import { ClosePrivateChat, PrivateChatTime, PrivateChatTitle } from './RoppoPrivateChat';

interface Props {
  summary?: RoppoRoom;
  view?: RoppoRoomView;
  bots: BotProfile[];
  error: string;
  loadingEarlier: boolean;
  privateChat?: { conversationId: string; onClose: () => void };
  sendShortcut: SendShortcut;
  onEarlier: () => Promise<void>;
  onSend: (input: RoomPost) => Promise<void>;
  onRename: (name: string) => Promise<void>;
  onError: (error: unknown) => void;
}

const activeDeliveries = new Set(['pending', 'running', 'background']);

export function RoppoRoomStage({
  summary, view, bots, error, loadingEarlier, sendShortcut, privateChat, onEarlier, onSend, onRename, onError,
}: Props) {
  const room = view?.room ?? summary;
  const title = room?.title ?? 'Roppo 会话';
  const isGroup = room?.kind === 'group';
  const firstMessageAt = view?.messages[0]?.createdAt;
  const [quote, setQuote] = useState<RoomQuote>();
  const byId = useMemo(() => new Map(view?.messages.map(m => [m.id, m])), [view?.messages]);
  const messages = useMemo<ChatMessageItem[]>(() => {
    if (!view) return [];
    const variants = new Map(bots.map(bot => [bot.id, bot.variant]));
    for (const member of view.room.members) {
      if (member.appearance && !variants.has(member.id)) variants.set(member.id, roppoVariantFor(member.appearance));
    }
    const names = new Map(view.room.members.map(member => [member.id, member.name]));
    return view.messages.map(message => {
      const pending = message.deliveries.filter(delivery => activeDeliveries.has(delivery.state)).length;
      const incomplete = message.deliveries.filter(delivery => delivery.state !== 'done' && !activeDeliveries.has(delivery.state))
        .map(delivery => names.get(delivery.recipientId) ?? 'roppo');
      const original = message.replyTo && !message.sender ? byId.get(message.replyTo) : undefined;
      return {
        id: message.id,
        quote: original ? { speaker: original.sender?.name ?? '助理', text: original.text.slice(0, 220) } : undefined,
        attachments: message.attachments?.map(file => ({ ...file, sizeLabel: file.bytes < 1024 ? file.bytes + ' B' : Math.ceil(file.bytes / 1024) + ' KB', isImage: !!file.previewUrl })),
        role: message.sender ? 'bot' : 'user',
        text: message.text,
        senderName: message.sender?.name,
        senderVariant: message.sender ? variants.get(message.sender.id) : undefined,
        mentions: message.mentions.map(id => '@' + (names.get(id) ?? 'roppo')),
        ...(pending > 0 || incomplete.length > 0 ? { deliveryStatus: { pending, incomplete } } : {}),
      };
    });
  }, [view?.messages, view?.room.members, bots, byId]);

  const composer = isGroup && view && <RoomComposer view={view} sendShortcut={sendShortcut} quote={quote}
    clearQuote={() => setQuote(undefined)} onSend={onSend} onError={onError} />;

  return (
    <ConversationStage
      id={room?.id ?? ''}
      title={title}
      compactHeader
      header={privateChat ? <PrivateChatTitle room={room} conversationId={privateChat.conversationId} bots={bots} />
        : <RoppoRoomTitle title={title} onRename={isGroup ? onRename : undefined} />}
      afterMessage={isGroup ? id => {
        const message = byId.get(id);
        if (message?.privateReply && !message.sender) return <div className="room-answered">助理将在各自的私聊中回复</div>;
        if (!message?.sender) return null;
        const member = room.members.find(m => m.id === message.sender?.id);
        if (!member || member.unavailable) return <small>该助理当前不在群内</small>;
        return message.card
          ? <RoomQuestion key={id} id={id} name={message.sender.name} card={message.card} onSend={onSend} onError={onError} />
          : <button type="button" className="room-reply" aria-label={'回复 ' + message.sender.name}
            onClick={() => setQuote(message)}><Reply size={13} />回复</button>;
      } : undefined}
      messages={messages}
      leading={privateChat && firstMessageAt !== undefined ? <PrivateChatTime at={firstMessageAt} /> : undefined}
      empty={<div className="conversation-stage__empty">
        <p className="conversation-stage__notice" role={error ? 'alert' : 'status'}>
          {error || (view ? '暂无消息' : '正在读取会话…')}
        </p>
      </div>}
      error={error}
      history={{ canLoad: !!view?.before, loading: loadingEarlier, load: onEarlier, showButton: true }}
      composer={privateChat ? <ClosePrivateChat onClose={privateChat.onClose} /> : composer}
    />
  );
}
