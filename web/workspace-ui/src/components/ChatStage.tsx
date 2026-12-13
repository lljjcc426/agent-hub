import { useUiText } from '../live/interfaceText';
import { useInterfacePreferences } from '../live/interfacePreferences';
import React, { useMemo } from 'react';
import { useWorkspaceData } from '../live/WorkspaceData';
import { motion } from 'framer-motion';
import {
  FileCode2,
  FolderOpen,
  TerminalSquare,
} from 'lucide-react';
import { BotProfile, ChatMessageItem, ChoiceOption } from '../data/bots';
import {
  ApprovalMode,
  AttachedFileItem,
  ChatSkillItem,
  ContextUsageSnapshot,
  QuotedMessageRef,
  ReasoningEffort,
  SendShortcutMode,
} from '../data/harness';
import { RoppoBotState } from '../engine/roppo-player.js';
import { BlobMascot, MascotVariant } from './BlobMascot';
import { ConversationStage, messageReference, messageText } from './ConversationStage';
import { CompanionPopover } from './CompanionPopover';
import { HarnessComposer } from './HarnessComposer';
import { InspectorTabId } from './RightInspector';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';
import { RoppoRequestAvatar } from './RoppoRequestAvatar';

interface ChatStageProps {
  bot: BotProfile;
  title: string;
  mascotVariant: MascotVariant;
  botState: RoppoBotState;
  messages: ChatMessageItem[];
  isTyping: boolean;
  requesting: boolean;
  onStopStreaming: () => void;
  onOpenInspectorTab: (tab: InspectorTabId) => void;
  onOpenWorkflow: (id: string) => void;
  companionOpen: boolean;
  onToggleCompanion: () => void;
  onCloseCompanion: () => void;
  onToggleRoutine: (botId: string, routineId: string) => void;
  onChangeVariant: (botId: string, variant: MascotVariant) => void;
  onRequestRenameConversation: () => void;
  onOpenComputer: () => void;
  onOpenPrivateChat?: (roomId: string, trigger: HTMLButtonElement) => void;
  // Composer state & actions
  draft: string;
  onDraftChange: (v: string) => void;
  onComposerListeningChange: (listening: boolean) => void;
  backendId: string;
  modelId: string;
  effort: ReasoningEffort | null;
  onChangeModel: (
    backendId: string,
    modelId: string,
    effort: ReasoningEffort | null
  ) => void;
  approvalMode: ApprovalMode;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
  usage: ContextUsageSnapshot;
  activeSkill: ChatSkillItem | null;
  onChangeSkill: (skill: ChatSkillItem | null) => void;
  planMode: boolean;
  onChangePlanMode: (enabled: boolean) => void;
  onChooseTeamTemplate: () => void;
  quotedMessage: QuotedMessageRef | null;
  onChangeQuotedMessage: (ref: QuotedMessageRef | null) => void;
  attachments: AttachedFileItem[];
  onAddAttachments: (files: AttachedFileItem[]) => void;
  onRemoveAttachment: (id: string) => void;
  sendShortcut: SendShortcutMode;
  autoExpandDiff: boolean;
  onSendMessage: (payload: {
    text: string;
    skill: ChatSkillItem | null;
    planMode: boolean;
    quote: QuotedMessageRef | null;
    attachments: AttachedFileItem[];
  }) => void;
  onSelectChoiceOption: (cardId: string, option: ChoiceOption) => void;
  onResetChoiceOption: (cardId: string) => void;
  onResolveApproval?: (
    approvalId: string,
    decision: 'approved' | 'rejected'
  ) => void | Promise<boolean>;
  onConfirmPlan?: (planId: string) => void;
}

const STARTER_ACTIONS = [
  {
    label: '了解项目结构',
    prompt: '帮我梳理当前工作区的核心目录结构、关键模块职责和入口文件',
    Icon: FolderOpen,
  },
  {
    label: '定位并修复问题',
    prompt: '检查当前工作区，定位一个可复现的问题并给出修复方案。',
    Icon: TerminalSquare,
  },
  {
    label: '审查未提交改动',
    prompt: '审查当前工作区的未提交文件改动，指出潜在边界条件与风险',
    Icon: FileCode2,
  },
];

export const ChatStage: React.FC<ChatStageProps> = ({
  bot,
  title,
  mascotVariant,
  botState,
  messages,
  isTyping,
  requesting,
  onStopStreaming,
  onOpenInspectorTab,
  onOpenWorkflow,
  companionOpen,
  onToggleCompanion,
  onCloseCompanion,
  onToggleRoutine,
  onChangeVariant,
  onRequestRenameConversation,
  onOpenComputer,
  onOpenPrivateChat,
  draft,
  onDraftChange,
  onComposerListeningChange,
  backendId,
  modelId,
  effort,
  onChangeModel,
  approvalMode,
  onChangeApprovalMode,
  usage,
  activeSkill,
  onChangeSkill,
  planMode,
  onChangePlanMode,
  onChooseTeamTemplate,
  quotedMessage,
  onChangeQuotedMessage,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  sendShortcut,
  autoExpandDiff,
  onSendMessage,
  onSelectChoiceOption,
  onResetChoiceOption,
  onResolveApproval,
  onConfirmPlan,
}) => {
  const live = useWorkspaceData();

  const t = useUiText();
  const {language} = useInterfacePreferences();
  const isEmpty = messages.length === 0 && !isTyping;
  const isGroupChat = mascotVariant === 'grassroots-team';
  const referenceCandidates = useMemo<QuotedMessageRef[]>(() => {
    return messages
      .filter((message) => Boolean(messageText(message)))
      .map((message) => messageReference(message, title))
      .reverse();
  }, [messages, title]);

  const composerElement = (
    <HarnessComposer
      placeholder={
        language === 'en' ? (isEmpty ? 'Message… (type / for commands and skills)' : 'Message ' + title + '…') :
        isEmpty
          ? '输入消息...（敲 / 呼出命令与技能菜单）'
          : `给 ${title} 发消息（敲 / 唤起命令与技能）`
      }
      draft={draft}
      onDraftChange={onDraftChange}
      isStreaming={isTyping}
      onStopStreaming={onStopStreaming}
      onListeningChange={onComposerListeningChange}
      backendId={backendId}
      modelId={modelId}
      effort={effort}
      onChangeModel={onChangeModel}
      approvalMode={approvalMode}
      onChangeApprovalMode={onChangeApprovalMode}
      usage={usage}
      onOpenContextDetails={() => onOpenInspectorTab('context')}
      onOpenCommits={() => onOpenInspectorTab('commits')}
      onOpenCheckpoints={() => onOpenInspectorTab('checkpoints')}
      onOpenDiff={() => onOpenInspectorTab('diff')}
      activeSkill={activeSkill}
      onChangeSkill={onChangeSkill}
      planMode={planMode}
      onChangePlanMode={onChangePlanMode}
      onChooseTeamTemplate={onChooseTeamTemplate}
      quotedMessage={quotedMessage}
      onChangeQuotedMessage={onChangeQuotedMessage}
      attachments={attachments}
      onAddAttachments={onAddAttachments}
      onRemoveAttachment={onRemoveAttachment}
      referenceCandidates={referenceCandidates}
      sendShortcut={sendShortcut}
      onSend={onSendMessage}
    />
  );

  const header = isGroupChat ? (
    <div
      style={{
        pointerEvents: 'auto',
        maxWidth: 260,
        padding: '6px 16px',
        borderRadius: 12,
        background: 'var(--workspace-control, rgba(245, 245, 247, 0.9))',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        border: '1px solid rgba(0, 0, 0, 0.05)',
        boxShadow: '0 2px 10px rgba(0, 0, 0, 0.03)',
        fontSize: 15,
        fontWeight: 600,
        color: 'var(--workspace-control-ink, #161618)',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      {title}
    </div>
  ) : (
    <motion.button
      type="button"
      data-top-roppo-trigger="true"
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.96 }}
      onClick={onToggleCompanion}
      title={`查看 ${bot.name} 详情${requesting ? ' · 正在请求' : ''}`}
      style={{
        pointerEvents: 'auto',
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        maxWidth: 'min(100%, 260px)',
      }}
    >
      <span
        style={{
          width: 64,
          height: 64,
          borderRadius: 999,
          background: companionOpen ? 'var(--workspace-control-hover, #ECECEE)' : 'var(--workspace-control-hover, #F5F5F7)',
          border: '1px solid rgba(0, 0, 0, 0.05)',
          boxShadow: '0 2px 10px rgba(0, 0, 0, 0.03)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <RoppoRequestAvatar key={bot.id} variant={mascotVariant} state={botState} size={44} requesting={requesting} />
      </span>
      <span
        className="roppo-name"
        style={{
          marginTop: -9,
          maxWidth: '100%',
          padding: '5px 15px',
          borderRadius: 12,
          background: companionOpen ? 'var(--workspace-control-hover, #ECECEE)' : 'var(--workspace-control-hover, #F5F5F7)',
          border: '1px solid rgba(0, 0, 0, 0.05)',
          boxShadow: '0 4px 14px rgba(0, 0, 0, 0.06)',
          fontSize: 15,
          fontWeight: 600,
          color: 'var(--workspace-control-ink, #161618)',
          position: 'relative',
          zIndex: 1,
        }}
      >
        {title}
      </span>
    </motion.button>
  );

  const empty = (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '120px 28px 0',
        gap: 20,
      }}
    >
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={ROPPO_SPRING_SNAPPY}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <BlobMascot
          variant={mascotVariant}
          size={66}
          state={botState}
          enableClickPoke
        />
        <h1
          style={{
            fontSize: 28,
            fontWeight: 600,
            letterSpacing: '-0.03em',
            color: 'var(--workspace-control-ink, #18181B)',
            textAlign: 'center',
          }}
        >
          {t('今天想构建什么？')}
        </h1>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: 8,
            marginTop: 2,
          }}
        >
          {STARTER_ACTIONS.map(({ label, prompt, Icon }) => (
            <motion.button
              key={label}
              type="button"
              whileHover={{
                y: -1,
                backgroundColor: 'var(--workspace-control-hover, #F4F4F6)',
              }}
              whileTap={{ scale: 0.97 }}
              onClick={() =>
                onSendMessage({
                  text: prompt,
                  skill: activeSkill,
                  planMode,
                  quote: quotedMessage,
                  attachments,
                })
              }
              style={{
                height: 33,
                padding: '0 14px',
                borderRadius: 999,
                background: 'var(--workspace-control, #FFFFFF)',
                border: '1px solid var(--workspace-border, #EAEAEF)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                fontWeight: 500,
                color: 'var(--workspace-control-ink, #27272A)',
              }}
            >
              <Icon size={13.5} color="var(--workspace-subtle, #71717A)" />
              <span>{t(label)}</span>
            </motion.button>
          ))}
        </div>
      </motion.div>
    </div>
  );
  return (
    <ConversationStage
      id={bot.id}
      title={title}
      header={header}
      overlay={(
        <CompanionPopover
          open={companionOpen}
          onClose={onCloseCompanion}
          bot={bot}
          botState={botState}
          onToggleRoutine={onToggleRoutine}
          onChangeVariant={onChangeVariant}
          onRequestRenameConversation={onRequestRenameConversation}
          onOpenComputer={onOpenComputer}
        />
      )}
      empty={empty}
      composer={composerElement}
      messages={messages}
      isTyping={isTyping}
      privateNotices={onOpenPrivateChat && {
        open: onOpenPrivateChat,
        variant: peerId => live?.bots.find(item => item.id === peerId)?.variant,
      }}
      history={live ? {
        canLoad: live.canLoadOlder,
        loading: live.loadingEarlier,
        load: () => live.loadOlder().catch(error => live.report(error.message)),
      } : undefined}
      actions={{
        live: !!live,
        fileConversationId: live?.selected,
        onOpenInspectorTab,
        onOpenWorkflow,
        onSelectChoiceOption,
        onResetChoiceOption,
        onResolveApproval,
        onConfirmPlan,
        onCancelPlan: live ? planId => void live.cancelPlan(planId).catch(error => live.report(error.message)) : undefined,
        onQuote: onChangeQuotedMessage,
        autoExpandDiff,
      }}
    />
  );
};
