import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { BookCheck, CircleAlert, ClipboardList, FileDiff, Quote, X } from 'lucide-react';
import { useUiText } from '../live/interfaceText';
import type { MethodReceipt } from '../live/contracts';
import type { ChatMessageAttachment, ChatMessageItem, ChoiceOption } from '../data/bots';
import type { QuotedMessageRef } from '../data/harness';
import { useWorkspaceFile } from '../live/workbench';
import { RoppoApprovalCard } from './agent/RoppoAgentExecutionUnits';
import { BlobMascot, type MascotVariant } from './BlobMascot';
import { QuestionForm } from './QuestionForm';
import { InlineChoiceCard } from './InlineChoiceCard';
import { ChatMarkdown } from './preserved/ChatMarkdown';
import { CopyButton } from './preserved/CopyButton';
import { FileMark, type WorkspaceReference } from './preserved/InlineLink';
import { MessageAttachments } from './preserved/MessageAttachments';
import { MessageImageViewer } from './preserved/MessageImageViewer';
import { ThinkingActivityCard } from './preserved/ThinkingActivityCard';
import { PrivateChatNotice } from './RoppoPrivateChat';
import type { InspectorTabId } from './RightInspector';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';
import { SystemAccessCard } from './SystemAccessCard';
import './conversation-stage.css';

function MethodSaveStatus({ receipt }: { receipt: MethodReceipt }) {
  const t = useUiText();
  const reduced = useReducedMotion();
  const saved = receipt.status === 'saved';
  const Icon = saved ? BookCheck : CircleAlert;
  const label = saved ? t('本次已保存 {n} 个方法版本').replace('{n}', String(receipt.count))
    : receipt.status === 'withdrawn' ? t('学习设置或来源已变更，本次方法未保存。')
      : t('本次方法未保存，工作经验中没有新增版本。');
  return <motion.div role="status" className="conversation-stage__method" data-saved={saved}
    initial={reduced ? false : { opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }}
    transition={ROPPO_SPRING_SNAPPY}>
    <Icon aria-hidden size={15} /><span>{label}</span>
  </motion.div>;
}

interface ConversationStageProps {
  id: string;
  title: string;
  header: React.ReactNode;
  compactHeader?: boolean;
  overlay?: React.ReactNode;
  messages: ChatMessageItem[];
  leading?: React.ReactNode;
  afterMessage?: (id: string) => React.ReactNode;
  empty: React.ReactNode;
  composer?: React.ReactNode;
  error?: string;
  isTyping?: boolean;
  privateNotices?: {
    open: (roomId: string, trigger: HTMLButtonElement) => void;
    variant: (peerId: string) => MascotVariant | undefined;
  };
  history?: {
    canLoad: boolean;
    loading: boolean;
    load: () => Promise<void>;
    showButton?: boolean;
  };
  actions?: {
    live: boolean;
    fileConversationId?: string;
    autoExpandDiff: boolean;
    onQuote: (ref: QuotedMessageRef) => void;
    onOpenInspectorTab: (tab: InspectorTabId) => void;
    onSelectChoiceOption: (cardId: string, option: ChoiceOption) => void;
    onResetChoiceOption: (cardId: string) => void;
    onResolveApproval?: (id: string, decision: 'approved' | 'rejected') => void | Promise<boolean>;
    onConfirmPlan?: (id: string) => void;
    onCancelPlan?: (planId: string) => void;
  };
}

const FILE_PREVIEW_SNIPPETS: Record<string, string[]> = {
  'src/listeners/slackSocket.ts': [
    '44 | // Press-on-demand mention filter for #ai开发小分队',
    '45 | export function onChannelEvent(evt: SlackEvent) {',
    '46 |   const isLuongTu = evt.user === "U_LUONGTUEB85";',
    '47 |   const mentionedMe = evt.text.includes("@manager");',
    '48 |   if (isLuongTu && mentionedMe) {',
    '49 |     return runAgentTurn(evt, {',
    '50 |       replyInThread: evt.thread_ts ?? evt.ts,',
    '51 |     });',
    '52 |   }',
    '53 |   return null; // idle: zero background token burn',
    '54 | }',
  ],
  'web/chat/SocketDispatcher.tsx': [
    '18 | export function useSocketMentionWake(channelId: string) {',
    '19 |   return useEventCallback((payload) => {',
    '20 |     if (!payload.mentionsSelf) return;',
    '21 |     wakeWorkerSession(channelId, payload.threadTs);',
    '22 |   });',
    '23 | }',
  ],
  'docs/slack-listen-policy.md': [
    '# #ai开发小分队 按需监听规范',
    '',
    '- 触发对象：Lương Tú (@luongtueb85 / muelsyse)',
    '- 唤醒条件：仅显式包含 @manager 时唤醒单轮上下文',
    '- 回复规范：统一复用原消息 thread_ts，避免污染主频道',
    '- 成本控制：旧全量自动轮询保持已暂停，空闲期 0 Token 消耗',
  ],
  'src/transport/reconnect.ts': [
    '84 | socket.on("pong", () => {',
    '85 |   this.lastPong = Date.now();',
    '86 |   this.backoffAttempt = 0;',
    '87 |   this.emit("healthy");',
    '88 | });',
  ],
};

export function messageText(message: ChatMessageItem) {
  return message.text ?? message.paragraphs?.join('\n\n') ?? '';
}

export function messageReference(message: ChatMessageItem, title: string): QuotedMessageRef {
  return {
    messageId: message.id,
    role: message.role,
    speaker: message.role === 'user' ? '你' : message.senderName || title,
    text: messageText(message).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim(),
  };
}

export function ConversationStage({
  id, title, header, compactHeader, overlay, messages, leading, afterMessage, empty, composer, error, isTyping = false, privateNotices, history, actions,
}: ConversationStageProps) {
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyAnchor = useRef<{ conversation: string; height: number; top: number }>();
  const following = useRef(true);
  const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);
  const [previewRef, setPreviewRef] = useState<WorkspaceReference | null>(null);
  const [imagePreview, setImagePreview] = useState<ChatMessageAttachment>();
  const livePreview = useWorkspaceFile(actions?.fileConversationId, previewRef?.path);
  const isEmpty = messages.length === 0 && !isTyping && !history?.canLoad;
  const loadEarlier = () => {
    const element = scrollRef.current;
    if (!history?.canLoad || history.loading || !element || historyAnchor.current) return;
    historyAnchor.current = { conversation: id, height: element.scrollHeight, top: element.scrollTop };
    void history.load();
  };
  const hasRunningProcess = useMemo(() => messages.some(message => message.processActivity?.running), [messages]);

  useLayoutEffect(() => {
    following.current = true;
    historyAnchor.current = undefined;
    setPreviewRef(null);
    setImagePreview(undefined);
  }, [id]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || isEmpty) return;
    const anchor = historyAnchor.current;
    if (anchor?.conversation === id) {
      if (!history?.loading) {
        historyAnchor.current = undefined;
        element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
      }
    } else if (following.current) element.scrollTop = element.scrollHeight;
  }, [id, messages, isTyping, isEmpty, history?.loading]);

  // Keep the latest controls in view on resize, without moving someone reading history.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || isEmpty) return;
    // Browser scroll anchoring can otherwise look like a user scroll during reflow.
    element.style.overflowAnchor = following.current ? 'none' : '';
    const observer = new ResizeObserver(() => {
      if (following.current && !historyAnchor.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, isEmpty]);

  // Only the newest choice card can claim the A / B / C shortcuts.
  const latestUnansweredChoiceId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const card = messages[i].choiceCard;
      if (card) return card.selectedKey === null ? card.id : null;
    }
    return null;
  }, [messages]);

  return (
    <main className="conversation-stage" data-compact-header={compactHeader} aria-label={title}>
      <header className="conversation-stage__header">{header}</header>
      {overlay}
      <div className="conversation-stage__body">
        {isEmpty ? empty : (
          <div
            ref={scrollRef}
            data-chat-scroll="true"
            onScroll={event => {
              const node = event.currentTarget;
              following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
              node.style.overflowAnchor = following.current ? 'none' : '';
              if (!following.current && node.scrollTop <= 45) loadEarlier();
            }}
            className="conversation-stage__scroll clean-scroll"
          >
            <motion.div className="conversation-stage__messages"
              initial={leading && !reducedMotion ? { opacity: 0, y: 6 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.2, delay: reducedMotion ? 0 : 0.035, ease: 'easeOut' }}>
              {error && <div className="conversation-stage__notice" role="alert">{error}</div>}
              {history?.canLoad && history.showButton && (
                <button type="button" className="conversation-stage__earlier" disabled={history.loading}
                  onClick={loadEarlier}>{history.loading ? '正在读取…' : '更早消息'}</button>
              )}
              {leading}
              {messages.map((msg) => {
                if (msg.privateChat && privateNotices) return <PrivateChatNotice key={msg.id}
                  notice={msg.privateChat} variant={privateNotices.variant(msg.privateChat.peerId)} onOpen={privateNotices.open} />;
                const isUser = msg.role === 'user';
                const isHovered = hoveredMsgId === msg.id;
                const imageOnly = msg.imageShares?.[0]?.id === msg.id;
                const text = imageOnly ? '' : messageText(msg);

                return (
                  <motion.div
                    key={msg.renderKey ?? msg.id}
                    initial={leading ? false : { opacity: 0, y: 10, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={ROPPO_SPRING_SNAPPY}
                    onMouseEnter={() => setHoveredMsgId(msg.id)}
                    onMouseLeave={() => setHoveredMsgId(null)}
                    style={{
                      marginBottom: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: isUser ? 'flex-end' : 'flex-start',
                      position: 'relative',
                    }}
                  >
                    {!isUser && msg.senderName && (
                      <div
                        style={{
                          display: 'inline-flex',
                          maxWidth: '100%',
                          alignItems: 'center',
                          gap: 6,
                          marginBottom: 4,
                          paddingLeft: 2,
                        }}
                      >
                        {msg.senderVariant && (
                          <BlobMascot
                            variant={msg.senderVariant}
                            size={18}
                            state="idle"
                            animated={false}
                            interactive={false}
                          />
                        )}
                        <span
                          className="roppo-name"
                          title={msg.senderName}
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: 'var(--workspace-subtle, #6E6E77)',
                          }}
                        >
                          {msg.senderName}
                        </span>
                      </div>
                    )}

                    {!!msg.mentions?.length && (
                      <div className="conversation-stage__mentions">{msg.mentions.join(' ')}</div>
                    )}

                    {/* 1. PRESERVED ORIGINAL Thinking + Tool Execution + Web Search */}
                    {msg.processActivity && (
                      <div
                        style={{ width: '100%' }}
                      >
                        <ThinkingActivityCard
                          entries={msg.processActivity.entries}
                          running={msg.processActivity.running}
                          elapsedSeconds={msg.processActivity.elapsedSeconds}
                          openReference={actions ? setPreviewRef : undefined}
                          openImage={setImagePreview}
                        />
                      </div>
                    )}

                    {/* 2. Agent reply on the canvas */}
                    {!isUser && (!!text || !!msg.attachments?.length || !!msg.imageShares?.length) && (
                      <div className="message assistant-message">
                        <div className="assistant-body">
                          <div className="message-line">
                            <div className="message-stack">
                              {msg.quote && (
                                <blockquote
                                  style={{
                                    fontSize: 13,
                                    lineHeight: 1.5,
                                    maxWidth: 340,
                                  }}
                                >
                                  <div style={{ fontWeight: 600 }}>
                                    引用 · {msg.quote.speaker}
                                  </div>
                                  <div
                                    style={{
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {msg.quote.text}
                                  </div>
                                </blockquote>
                              )}

                              {!imageOnly && <MessageAttachments files={msg.attachments} openImage={setImagePreview} />}
                              {msg.imageShares?.map(share => (
                                <MessageAttachments key={share.id} files={share.files} openImage={setImagePreview} />
                              ))}
                              {msg.methodReceipt && msg.methodReceipt.status !== 'saved' && <MethodSaveStatus receipt={msg.methodReceipt} />}
                              {text && <ChatMarkdown text={text} files={msg.attachments} openReference={actions ? setPreviewRef : undefined} />}
                              {msg.methodReceipt?.status === 'saved' && <MethodSaveStatus receipt={msg.methodReceipt} />}
                            </div>
                          </div>

                          <div className="message-actions">
                            {text && <CopyButton className="icon-button copy-button" value={text} label="复制内容" />}
                            {actions && (
                            <button
                              type="button"
                              className="icon-button"
                              title="引用此消息到输入框"
                              onClick={() => actions?.onQuote(messageReference(msg, title))}
                            >
                              <Quote size={13} />
                            </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {isUser && !!msg.attachments?.length && (
                      <div className="user-message-attachments">
                        <MessageAttachments files={msg.attachments} openImage={setImagePreview} />
                      </div>
                    )}

                    {/* 2b. User reply keeps its bubble */}
                    {isUser && !!text && (
                      <div
                        className="user-bubble"
                        style={{
                          position: 'relative',
                          minWidth: 0,
                          maxWidth: '76%',
                          marginBottom: 12,
                          padding: '9px 15px',
                          borderRadius: '19px 19px 6px 19px',
                          background: 'var(--bg-user-bubble)',
                          color: '#FFFFFF',
                          fontSize: 13.6,
                          lineHeight: 1.62,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 7,
                        }}
                      >
                        {msg.quote && (
                          <div
                            style={{
                              padding: '5px 9px',
                              borderRadius: 9,
                              background: 'rgba(255,255,255,0.12)',
                              borderLeft: '2px solid rgba(255,255,255,0.55)',
                              fontSize: 11.5,
                              opacity: 0.92,
                            }}
                          >
                            <div style={{ fontWeight: 600 }}>
                              引用 · {msg.quote.speaker}
                            </div>
                            <div
                              style={{
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                maxWidth: 340,
                              }}
                            >
                              {msg.quote.text}
                            </div>
                          </div>
                        )}

                        <ChatMarkdown text={text} files={msg.attachments} openReference={actions ? setPreviewRef : undefined} />

                        {/* Hover Micro-Toolbar: Copy + Quote */}
                        <AnimatePresence>
                          {isHovered && (
                            <motion.div
                              initial={{ opacity: 0, y: 3, scale: 0.95 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              exit={{ opacity: 0, y: 2, scale: 0.95 }}
                              transition={{ duration: 0.12 }}
                              style={{
                                position: 'absolute',
                                top: -12,
                                left: 8,
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #E5E5EB)',
                                borderRadius: 999,
                                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                                padding: '2px 4px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                zIndex: 10,
                              }}
                            >
                              <CopyButton value={text} label="复制内容" />
                              {actions && (
                              <button
                                type="button"
                                title="引用此消息到输入框"
                                onClick={() => actions?.onQuote(messageReference(msg, title))}
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 999,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: 'var(--workspace-subtle, #52525B)',
                                }}
                              >
                                <Quote size={12} />
                              </button>
                              )}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    )}

                    {afterMessage?.(msg.id)}
                    {msg.deliveryStatus && (
                      <div className="conversation-stage__delivery">
                        {msg.deliveryStatus.pending > 0 && <span>{msg.deliveryStatus.pending} 位成员待回复</span>}
                        {msg.deliveryStatus.incomplete.length > 0 && <span>{msg.deliveryStatus.incomplete.join('、')} 未完成</span>}
                      </div>
                    )}

                    {/* 3. Roppo Inline Choice Card */}
                    {actions?.live && msg.questionCard && <QuestionForm card={msg.questionCard} />}
                    {actions && msg.choiceCard && (
                      <div style={{ width: '100%', maxWidth: 520, marginBottom: 12 }}>
                        <InlineChoiceCard
                          card={msg.choiceCard}
                          onSelectOption={actions.onSelectChoiceOption}
                          onResetOption={actions.onResetChoiceOption}
                          isLatestUnanswered={
                            msg.choiceCard.id === latestUnansweredChoiceId
                          }
                        />
                      </div>
                    )}

                    {/* 4. Interactive Approval Gate Card */}
                    {actions?.live && msg.systemPermission && <SystemAccessCard card={msg.systemPermission} />}
                    {msg.approvalCard && (
                      <div style={{ width: '100%', maxWidth: 540, marginBottom: 12 }}>
                        <RoppoApprovalCard
                          onceOnly={actions?.live}
                          blocked={msg.approvalCard.blocked}
                          title={msg.approvalCard.title}
                          command={msg.approvalCard.command}
                          scope={msg.approvalCard.scope}
                          onDecision={(decision) =>
                            actions?.onResolveApproval?.(
                              msg.approvalCard!.id,
                              decision === 'deny' ? 'rejected' : 'approved'
                            )
                          }
                        />
                      </div>
                    )}

                    {/* 5. Pure Roppo Monochrome /plan Card */}
                    {msg.planCard && (
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 540,
                          marginBottom: 12,
                          padding: '13px 15px',
                          borderRadius: 16,
                          background: 'var(--workspace-control, #FFFFFF)',
                          border: '1px solid var(--workspace-border, #EAEAEF)',
                          boxShadow: '0 4px 16px rgba(0,0,0,0.04)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 9,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 13,
                              fontWeight: 600,
                              color: 'var(--workspace-control-ink, #18181B)',
                            }}
                          >
                            <ClipboardList size={14} color="var(--workspace-subtle, #52525B)" />
                            {msg.planCard.title}
                          </span>
                          {msg.planCard.confirmed && (
                            <span
                              style={{
                                fontSize: 11,
                                color: 'var(--workspace-control-ink, #3F3F46)',
                                background: 'var(--workspace-control-hover, #F3F3F6)',
                                padding: '2px 8px',
                                borderRadius: 999,
                                fontWeight: 500,
                              }}
                            >
                              已确认执行
                            </span>
                          )}
                        </div>
                        <ol
                          style={{
                            margin: 0,
                            paddingLeft: 18,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            fontSize: 12.75,
                            color: 'var(--workspace-control-ink, #3F3F46)',
                            lineHeight: 1.55,
                          }}
                        >
                          {msg.planCard.steps.map((s, sIdx) => (
                            <li key={sIdx}>{s}</li>
                          ))}
                        </ol>
                        {!msg.planCard.confirmed && (
                          <div style={{ display: 'flex', gap: 12, marginTop: 2, flexWrap: 'wrap', fontSize: 12 }}>
                            {msg.planCard.planId && (
                              <>
                                <button type="button" onClick={() => actions?.onCancelPlan?.(msg.planCard!.planId!)}>
                                  取消规划
                                </button>
                                <button type="button" onClick={event => event.currentTarget.closest('.conversation-stage')
                                  ?.querySelector<HTMLTextAreaElement>('.chat-composer-input')?.focus()}>
                                  输入修改意见
                                </button>
                              </>
                            )}
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.96 }}
                              onClick={() => actions?.onConfirmPlan?.(msg.planCard!.id)}
                              style={{
                                height: 30,
                                padding: '0 14px',
                                borderRadius: 999,
                                background: 'var(--roppo-active, #18181B)',
                                color: 'var(--roppo-on-active, #FFFFFF)',
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              确认并按计划执行
                            </motion.button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 6. Monochrome Inline File Diff Card */}
                    {actions && msg.diffCard && (
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 620,
                          marginBottom: 12,
                          borderRadius: 14,
                          border: '1px solid var(--workspace-border, #EAEAEF)',
                          background: 'var(--workspace-control, #FFFFFF)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            padding: '8px 12px',
                            background: 'var(--workspace-control-hover, #F7F7F9)',
                            borderBottom: '1px solid var(--workspace-border, #ECECF1)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 12,
                              fontWeight: 600,
                              color: 'var(--workspace-control-ink, #18181B)',
                              fontFamily:
                                'ui-monospace, SFMono-Regular, Menlo, monospace',
                            }}
                          >
                            <FileDiff size={13.5} color="var(--workspace-subtle, #52525B)" />
                            {msg.diffCard.file}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11.5, color: 'var(--workspace-success, #059669)' }}>
                              +{msg.diffCard.added}
                            </span>
                            <span style={{ fontSize: 11.5, color: 'var(--workspace-danger, #DC2626)' }}>
                              -{msg.diffCard.removed}
                            </span>
                            <button
                              type="button"
                              onClick={() => actions.onOpenInspectorTab('diff')}
                              style={{
                                fontSize: 11,
                                color: 'var(--workspace-control-ink, #18181B)',
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #E4E4EA)',
                                padding: '1.5px 8px',
                                borderRadius: 999,
                                fontWeight: 500,
                              }}
                            >
                              查看明细
                            </button>
                          </div>
                        </div>

                        {actions.autoExpandDiff && (
                          <div
                            style={{
                              fontFamily:
                                'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontSize: 11.5,
                              lineHeight: 1.6,
                              padding: '6px 0',
                              overflowX: 'auto',
                            }}
                          >
                            {msg.diffCard.lines.map((ln) => (
                              <div
                                key={`${msg.id}-${ln.num}-${ln.kind}`}
                                style={{
                                  padding: '0 12px',
                                  background:
                                    ln.kind === 'add'
                                      ? 'rgba(16,185,129,0.1)'
                                      : ln.kind === 'del'
                                        ? 'rgba(239,68,68,0.09)'
                                        : 'transparent',
                                  color:
                                    ln.kind === 'add'
                                      ? 'var(--workspace-success, #065F46)'
                                      : ln.kind === 'del'
                                        ? 'var(--workspace-danger, #991B1B)'
                                        : 'var(--workspace-control-ink, #3F3F46)',
                                  whiteSpace: 'pre',
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-block',
                                    width: 24,
                                    color: 'var(--workspace-subtle, #A1A1AA)',
                                    userSelect: 'none',
                                  }}
                                >
                                  {ln.num}
                                </span>
                                <span style={{ marginRight: 6 }}>
                                  {ln.kind === 'add'
                                    ? '+'
                                    : ln.kind === 'del'
                                      ? '-'
                                      : ' '}
                                </span>
                                {ln.code}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                );
              })}

              {isTyping && !hasRunningProcess && (
                <div className="turn-process" style={{ maxWidth: 648 }}>
                  <span className="process-sheen">正在思考</span>
                </div>
              )}
            </motion.div>
          </div>
        )}
        {composer && <div className="conversation-stage__composer" data-empty={isEmpty}>
          <div>{composer}</div>
        </div>}
      </div>
      {/* Clickable Preserved File Reference Preview Modal */}
      <AnimatePresence>
        {previewRef && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewRef(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 15, 18, 0.25)',
              backdropFilter: 'blur(4px)',
              zIndex: 120,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={ROPPO_SPRING_SNAPPY}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 580,
                background: 'var(--workspace-control, #FFFFFF)',
                borderRadius: 18,
                border: '1px solid var(--workspace-border, #E4E4EA)',
                boxShadow: '0 22px 52px rgba(0,0,0,0.14)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--workspace-control-hover, #F0F0F4)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <FileMark path={previewRef.path} />
                  <strong
                    style={{
                      fontSize: 13,
                      color: 'var(--workspace-control-ink, #18181B)',
                      fontFamily:
                        'ui-monospace, SFMono-Regular, Menlo, monospace',
                    }}
                  >
                    {previewRef.path}
                  </strong>
                  {previewRef.line && (
                    <span style={{ fontSize: 11.5, color: 'var(--workspace-subtle, #71717A)' }}>
                      第 {previewRef.line}
                      {previewRef.endLine ? `–${previewRef.endLine}` : ''} 行
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewRef(null)}
                  style={{ color: 'var(--workspace-subtle, #71717A)' }}
                >
                  <X size={15} />
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '14px 16px',
                  fontSize: 12,
                  lineHeight: 1.65,
                  color: 'var(--workspace-control-ink, #27272A)',
                  background: 'var(--workspace-control-hover, #FAFAFC)',
                  overflowX: 'auto',
                  fontFamily:
                    'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {(
                  actions?.live ? livePreview?.lines.slice(Math.max(0, (previewRef.line ?? 1) - 4),
                    Math.min((previewRef.endLine ?? previewRef.line ?? 120) + 3, (previewRef.line ?? 1) + 199)) ?? ['正在读取…']
                    : FILE_PREVIEW_SNIPPETS[previewRef.path] ?? [
                    `// ${previewRef.path}`,
                    'export const workspaceRef = "verified";',
                  ]
                ).join('\n')}
              </pre>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {imagePreview && <MessageImageViewer file={imagePreview} onClose={() => setImagePreview(undefined)} />}
    </main>
  );
}
