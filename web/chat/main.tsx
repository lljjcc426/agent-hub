import {chatUploadLimits} from '../../src/execution-limits.ts'
import {teamName} from './agent-avatar.tsx';
import {useConversationState,useConversationRef,useConversationSetting} from './use-conversation-state.ts';
import {chatLocation} from './pending-links.ts';
import '../../src/ui/tab-motion.js';
import '../../src/ui/tab-motion.css';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  ThreadPrimitive,
  MessagePrimitive,
  ComposerPrimitive,
  useAuiState,
  useMessagePartText,
  type ThreadMessageLike,
} from "@assistant-ui/react";

import {
  ArrowDown,
  Box,
  FolderCode,
  ListChecks,
  UsersRound,
  FileText,
  PanelLeftOpen,
  PanelRight,
  Inbox,
  GitCommitHorizontal,
  Menu,
  Settings,
  Terminal,
  X,
  ChevronRight,
  LoaderCircle,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import type { ChatSessions } from "../../src/chat.ts";
import {DeliveryFileViewer,type DeliveryFile} from "../ui/delivery-files.tsx";
import {useWorkerDiffPreference} from './worker-diff-preference.ts';
import {reportsForTranscript,type DiffTarget,type WorkerReports} from './worker-report-groups.ts';
import {Dialog,Disclosure} from '../ui/overlays.tsx';
import {deliveryFile} from "./delivery-links.ts";
import {TeamOverview,SessionSchedules} from './team-view.tsx';

import {BrowserPanel,type BrowserOpenRequest} from './browser.tsx';
import {initialTeamPanel,type TeamTab} from './chat-panel-state.ts';
import {HeartbeatCard} from './heartbeat-card.tsx';
import type {ScheduleEdit} from '../../src/chat-schedules.ts';
import type {HeartbeatChange,HeartbeatStatus} from '../../src/heartbeat.ts';
import type {TaskExecutionDetail} from '../../src/chat-task-detail.ts';
import type {AcceptanceRetryResult} from '../../src/goal-acceptance.ts';
import type {ChatDelivery} from '../../src/chat-deliveries.ts';
import type {OpenWorkspaceReference} from './inline-link.tsx';
import type {WorkspaceReference} from './workspace-reference.ts';
import {mergeTodoHistory} from './todo-model.ts';
import {WorkflowProvider,WorkflowCards,FileReviewCard,PlanReviewCard,RouterDecision,PendingTray,groupWorkflow,type ThinkingItem} from './workflow-cards.tsx';
import {useAppearanceMode} from './appearance-store.ts';
import './appearance-theme.css';
import {ComposerControls} from './composer-actions.tsx';
import type { ComposerMenuAction } from '../ui/chat-composer.tsx';
import {ChatTray} from '../ui/pending-requests.tsx';
import CommitTrailPanel, {type GetCommitHistory} from './commit-trail-panel.tsx';
import './run-components.css';
import {useCurrentContext} from './context-card.tsx';
import {ContextUsageInspector} from './lumina/ContextUsageInspector.tsx';
import '../ui/theme.css';
import '../ui/components.css';
import '../ui/agent-components.css';
import '../ui/transitions.css';
import './workflow.css';
import { StudioRail, General } from "./studio-navigation.tsx";
import { ChatFloatEndToolbar, ChatFloatStartToolbar } from "./chat-float-toolbar.tsx";
import { WorkspaceRail, type DirectProject, type WorkspaceThreadItem } from "./workspace-rail.tsx";
import { DirectModelPicker } from "./direct-model.tsx";
import "./lumina/lumina-kit.css";
import { ThinkingActivityCard } from "./lumina/ThinkingActivityCard.tsx";
import { WorkerFileDiffCard } from "./lumina/WorkerFileDiffCard.tsx";
import { DeliveryFileCardItem } from "./lumina/DeliveryFileCardItem.tsx";
import { CheckpointOrigin } from "./lumina/AgentCheckpoints.tsx";
import { StarterActionsBar } from "./lumina/StarterActionsBar.tsx";
import { WorkspaceWorkbenchCard, type BenchRequest } from "./lumina/WorkspaceWorkbenchCard.tsx";
import { SwitchView, switchView } from "../ui";
import { SidebarSeparator } from "./sidebar-separator.tsx";
import { usePanelPresence } from './panel-presence.ts';
import {lazy,Suspense} from "react";
const PluginMarketplace=lazy(()=>import("./plugin-marketplace.tsx").then(m=>({default:m.PluginMarketplace})));
const ConnectorsWorkspace=lazy(()=>import("./connectors.tsx").then(m=>({default:m.ConnectorsWorkspace})));
const DeviceSettings=lazy(()=>import("./device-settings.tsx").then(m=>({default:m.DeviceSettings})));
const AutomationWorkspace=lazy(()=>import("./automations.tsx").then(m=>({default:m.AutomationWorkspace})));
const WorkInbox=lazy(()=>import('./work-inbox.tsx').then(m=>({default:m.WorkInbox})));
const TaskProgress=lazy(()=>import('./task-progress.tsx').then(m=>({default:m.TaskProgress})));
const MethodLibrary=lazy(()=>import('./method-library.tsx').then(m=>({default:m.MethodLibrary})));
const WorkerTemplates=lazy(()=>import('./worker-templates.tsx').then(m=>({default:m.WorkerTemplates})));
import {WorkspaceTransportOwner} from './workspace-context.tsx';
const UsageStatisticsPage = lazy(() => import("./usage-statistics.tsx").then(module => ({default: module.UsageStatisticsPage})));
const TaskDetail=lazy(()=>import("./task-detail.tsx").then(m=>({default:m.TaskDetail})));
const AgentBranches=lazy(()=>import("./lumina/AgentBranches.tsx"));
const FirstChatWelcome=lazy(()=>import("./chat-personalization.tsx").then(m=>({default:m.FirstChatWelcome})));
const ChatPersonalizationDialog=lazy(()=>import("./chat-personalization.tsx").then(m=>({default:m.ChatPersonalizationDialog})));
import {spaceRequest,clearChatDrafts,type ChatSpace} from './chat-settings.tsx';
import {parseSendShortcut,sendShortcutStorageKey,type SendShortcut} from './send-shortcut.ts';
import { Configuration } from "./configuration.tsx";
import {WorkspaceView,useWorkspaceViews} from './workspace-view.tsx';
import { AgentAvatar, RoppoAppearanceContext } from "./agent-avatar.tsx";
import type {ChatPersonalization,ChatPreferences} from '../../src/chat-personalization.ts';
import type {ChatArrival} from './chat-arrival.ts';
import {chatPersonalizationCopy} from './personalization-copy.ts';

import {useHandoffPlayer,type HandoffCursor} from './use-handoff.ts';
import {ChatCompanion} from "./companion.tsx";
import {companionOffer, companionStatus} from "./companion-state.ts";
import {InteractionProvider,MessageActions,MessageTimestamp,Reactions,QuotePreview,QuotedMessage,type DraftQuote} from './message-interactions.tsx';
import {useChatMotion} from './chat-motion.ts';
import type {ChatQuote,ChatQuoteView} from '../../src/chat-interactions.ts';
import {attachmentError,attachmentParts,createAttachmentAdapter,DraftAttachment,MessageAttachments,OutgoingAttachments,useFilePaste} from './attachments.tsx';
import type {ChatAttachment} from '../../src/chat-attachments.ts';
import type {ChatSkillCatalog,ChatSkillRef} from '../../src/chat-skills.ts';
import {readTeamFile,teamDraftError,type TeamDraft} from './team-template-draft.ts';
import {carryInitialDraft,teamDraftKey,savedDraftTeam,draftKey,forgetPending,planBindingKey,planDraftKey,read,savedDraftSkill,savedPending,skillDraftKey,useMessageSend,write,type OutgoingMessage} from './message-send.ts';
const AppearanceSettings = lazy(() => import('./appearance-settings.tsx').then(module => ({default: module.AppearanceSettings})));
const RichMarkdown=lazy(()=>import("./markdown.tsx"));
import "../../src/ui/theme.css";
import "../../src/ui/typography.css";
import "./style.css";
import "./rich-content.css";
import "./navigation.css";
import "./chat-layout.css";
import "./team-view.css";
import "./task-detail.css";
import "./sidebar-resize.css";
import "./studio.css";
import "./settings-design.css";
import "./floating-chat.css";
import "./transcript-cards.css";
import "./liquid-glass-theme.css";
import { WorkspaceSettings, workspaceGroups } from "./workspace-settings.tsx";

type Snapshot = ReturnType<ChatSessions["view"]>;
function mergeCalls(older:Snapshot['calls'], current:Snapshot['calls']) {
  return [...new Map([...older,...current].map(call=>[call.id,call])).values()];
}
type Conversation = Snapshot["conversation"];
type Ready = Snapshot["readiness"] & { user?: { displayName: string } };
type Worker = Snapshot["workers"][number];
type Language = "en" | "zh-CN";
type Arrivals = {conversationId:string;since:number;seen:Set<string>};
const quoteKey=(id:string|null)=>"roppo.chat.draft.quote."+(id??"new");
function savedQuote(id:string|null):DraftQuote|null {
  try{return JSON.parse(read(quoteKey(id),'null'))}catch{return null}
}
const quoteReference=(quote:DraftQuote|null):ChatQuote|undefined=>quote?{messageId:quote.messageId,...(quote.excerpt?{excerpt:quote.excerpt}:{})}:undefined;
class ApiError extends Error {
  constructor(readonly code: string, readonly status?:number) {
    super(code);
  }
}
async function api<T>(
  path: string,
  body?: unknown,
  method = "POST",
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/chat" + path, {
    credentials: "same-origin",
    ...(body !== undefined
      ? {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 401) {
    location.assign("/chat" + location.search);
    throw new ApiError("login_required");
  }
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.code ?? "request_failed",response.status);
  return result;
}
const loadContext=(id:string,signal:AbortSignal)=>api<ReturnType<ChatSessions["contextUsage"]>>("/conversations/"+id+"/context",undefined,"GET",signal);
const readHeartbeat=(signal:AbortSignal)=>api<HeartbeatStatus>('/heartbeat',undefined,'GET',signal);
const changeHeartbeat=(change:HeartbeatChange)=>api<HeartbeatStatus>('/heartbeat',change,'PATCH',AbortSignal.timeout(8_000));
const Context = createContext({
  lang: "en" as Language,
  L: (en: string, zh: string) => en,
  workers: [] as Worker[],
  openFile: (_file:ChatDelivery)=>{},
  openWorkspaceReference: (()=>{}) as OpenWorkspaceReference,
  previewFile: (_file:DeliveryFile)=>{},
  openAgent: (_id:string)=>{},
  inspectDiff: (_target:DiffTarget)=>{},
  arrivals: {since: Infinity, seen: new Set<string>()},
});
const useUI = () => useContext(Context);
function simpleChatMessage(message: Snapshot["messages"][number]) {
  if (message.handoff === "assignment") return false;
  return !message.recipient || message.handoff === "result" || !!message.deliveries?.length ||
    !!message.decision || !!message.fileReview;
}
function IconButton({
  label,
  children,
  ...props
}: {
  label: string;
  children: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label}
      {...props}
    >
      {children}
    </button>
  );
}
function ErrorNotice({ code, clear }: { code: string; clear: () => void }) {
  const { L } = useUI();
  const message = teamDraftError(code,L) ?? (
    code==='skill_unavailable'?L('This skill is unavailable. Select a skill again or remove it from the draft.','这个技能已不可用。请重新选择，或从草稿中移除。'):
    code==='message_missing'?L('The original message is no longer available.','原消息已不可用。'):
    code==='artifact_unavailable'||code==='delivery_missing'?L('This file is no longer available here.','此文件在当前聊天中已不可用。'):
    code==='file_reveal_failed'?L('Finder could not show the file. You can download it from the file card.','Finder 未能定位文件，可以使用文件卡的下载按钮。'):
    code==='quote_changed'?L('The selected text changed. Please quote it again.','选中的内容已变化，请重新引用。'):
    code==='plan_closed'?L('This planning session has closed. Review the latest proposal.','该规划已结束，请查看最新方案。'):
    code==='plan_busy'?L('Roppo is preparing the next planning step. Your draft is saved.','Roppo 正在规划下一步，草稿已保留。'):
    code==='reaction_failed'?L('Reaction wasn’t saved. Try again.','表情未保存，请重试。'):
    code.startsWith("attachment_")?attachmentError(code,L):
    code === "work_already_started" ? L("The task has advanced. Check its current progress.","任务状态已更新，请查看当前进度。") :
    code === "permission_changed" ? L("Task permissions changed. Send a fresh request to continue.","任务权限已变更，请重新发送请求。") :
    code === "conversation_busy"
      ? L("This conversation is still running.", "当前会话仍在运行。")
      : code === "conversation_missing"
        ? L("This conversation is unavailable.", "此会话暂不可用。")
        : code === "chat_entry_unavailable"
          ? L("This Chat entry is unavailable. Check its entry settings.", "当前 Chat 入口不可用，请检查会话入口设置。")
        : code === "request_not_admitted"
          ? L("The current entry rules did not accept this message.", "消息未被当前入口规则接收，请检查会话入口设置。")
          : code === "message_conflict"
            ? L(
                "This message changed. Please send it again.",
                "消息内容已改变，请重新发送。",
              )
            : code === "merge_in_progress"
              ? L(
                  "A merge is in progress. Check it in Tasks before stopping.",
                  "合并正在进行，请先在任务页核对结果。",
                )
              : L(
                  "Couldn’t complete this action. Your draft is saved.",
                  "操作未完成，草稿已保留。",
                ));
  return (
    <div className="notice error" role="alert">
      <AlertCircle size={17} />
      <span>{message}</span>
      <IconButton label={L("Dismiss", "关闭")} onClick={clear}>
        <X size={16} />
      </IconButton>
    </div>
  );
}
function useArrival(id: string, createdAt: number) {
  const { arrivals } = useUI();
  const [fresh] = useState(() => createdAt >= arrivals.since && !arrivals.seen.has(id));
  useEffect(() => { arrivals.seen.add(id); }, [arrivals, id]);
  return fresh || undefined;
}
function Timestamp({ at, receipt }: { at: Date | number; receipt?: 'sending' | 'read' }) {
  const { lang,L } = useUI();
  const status=receipt==='sending'?L('Sending','发送中'):receipt==='read'?L('Read','已读'):undefined;
  return <MessageTimestamp at={at} lang={lang} L={L} status={status}/>;
}
function MessageFooter({id,at,receipt}:{id:string;at:Date;receipt?:'sending'|'read'}){
  return <div className="message-footer">
    <MessageActions id={id}/>
    <Timestamp at={at} receipt={receipt}/>
  </div>
}
function MessageSkill({skill}:{skill?:ChatSkillRef}){
  return skill?<span className="message-skill"><Box size={13}/><span>/{skill.name}</span></span>:null;
}
function UserMessage() {
  const { L, previewFile } = useUI(),
    id = useAuiState((s) => s.message.id),
    attachments = useAuiState((s) => s.message.metadata.custom?.attachments) as ChatAttachment[]|undefined,
    skill = useAuiState((s) => s.message.metadata.custom?.skill) as ChatSkillRef|undefined,
    hasText = useAuiState((s) => s.message.content.some(c=>c.type==='text'&&!!c.text)),
    createdAt = useAuiState((s) => s.message.createdAt),
    arrival = useArrival(id, createdAt.getTime());
  const inline=useAuiState(s=>s.message.metadata.custom?.inlineAnswer===true);
  const readReceipt=useAuiState(s=>s.message.metadata.custom?.readReceipt===true);
  const submission=useAuiState(s=>{
    const pending=s.message.submission;
    if(pending)return pending.id===s.thread.composer.submission?.id?'preparing':'dispatched';
  });
  // Roppo's outbox renders the message after the composer hands it off.
  if(submission==='dispatched')return null;
  if(inline)return <WorkflowCards anchor={id}/>;
  return (
    <>
      <MessagePrimitive.Root className="message user-message" data-arrival={arrival}>
        <UserQuote/>
        <div className="message-line" tabIndex={-1}>
          <div className="message-stack">
            <MessageAttachments files={attachments??[]} L={L} onPreview={previewFile}/>
            {(hasText||skill)&&<div className="message-surface user-bubble">
              <MessageSkill skill={skill}/>
              {hasText && <div data-message-body><MessagePrimitive.Parts components={{Text:Markdown}}/></div>}
            </div>}
          </div>
          <MessageFooter id={id} at={createdAt} receipt={submission==='preparing'?'sending':readReceipt?'read':undefined}/>
        </div>
        <Reactions id={id}/>
      </MessagePrimitive.Root>
      <WorkflowCards anchor={id}/>
    </>
  );
}
function OutgoingBubble({message,retry,edit,draftHasContext}:{message:OutgoingMessage;retry:()=>void;edit:()=>void;draftHasContext:boolean}){
  const {L,previewFile}=useUI();
  const canEdit=useAuiState(s=>!s.composer.text.trim()&&!s.composer.attachments.length);
  const {stage,input,files,quote,createdAt,skill}=message;
  const waiting=stage==='slow'||stage==='unconfirmed';
  const status=stage==='unconfirmed'?L('Delivery not confirmed yet.','还未确认送达。'):
    stage==='rejected'?teamDraftError(message.error,L)??(message.error==='plan_closed'?L('This plan has closed. Your draft was kept.','此规划已结束，草稿已保留。')
      :message.error==='plan_backend_unavailable'?L('Choose an API or Codex connection to plan first.','先规划需要 API 或 Codex 连接。')
        :L('Message not sent. Your draft is saved.','发送失败，草稿已保留。')):undefined;
  const receipt=status?undefined:stage==='accepted'?'read':'sending';
  return <div className="message user-message" data-outgoing={stage}>
    <QuotedMessage quote={quote??undefined}/>
    <div className="message-line"><div className="message-stack">
      <OutgoingAttachments files={files} L={L} onPreview={previewFile}/>
      {(input.text||skill)&&<div className="message-surface user-bubble">
        <MessageSkill skill={skill}/>
        {input.text&&<div>{input.text}</div>}
      </div>}
    </div></div>
    {(status||waiting)&&<div className="chat-send-status">{status&&<span role="status">{status}</span>}
      {waiting&&<button type="button" className="text-button" onClick={retry}>{L('Retry send','重试')}</button>}
      {stage==='rejected'&&<button type="button" className="text-button" disabled={!canEdit||draftHasContext} onClick={edit}>{L('Edit message','编辑消息')}</button>}
    </div>}
    <Timestamp at={createdAt} receipt={receipt}/>
  </div>;
}
function UserQuote(){const quote=useAuiState(s=>s.message.metadata.custom?.quote) as ChatQuoteView|undefined;return <QuotedMessage quote={quote}/>}
function ComposerAttachment(){const {L}=useUI();return <DraftAttachment L={L}/>}
function PlainText(){const {text}=useMessagePartText();return <span>{text}</span>}
function Markdown(){
  const { L, openWorkspaceReference } = useUI();
  const files = useAuiState(s => s.message.metadata.custom?.linkFiles) as ChatDelivery[] | undefined;
  return <Suspense fallback={<PlainText/>}><RichMarkdown L={L} files={files} openReference={openWorkspaceReference}/></Suspense>
}
function AssistantMessage() {
  const { L, openFile,previewFile,openAgent,inspectDiff } = useUI(),
    deliveries=useAuiState(s=>s.message.metadata.custom?.deliveries) as ChatDelivery[]|undefined,
    workerReports=useAuiState(s=>s.message.metadata.custom?.workerReports) as WorkerReports|undefined,
    assignment=useAuiState(s=>s.message.metadata.custom?.assignment===true),
    decision=useAuiState(s=>s.message.metadata.custom?.decision) as Snapshot["messages"][number]["decision"],
    fileReview=useAuiState(s=>s.message.metadata.custom?.fileReview) as (NonNullable<Snapshot["messages"][number]["fileReview"]> & {name:string})|undefined,
    id = useAuiState((s) => s.message.id),
    attachments = useAuiState((s) => s.message.metadata.custom?.attachments) as ChatAttachment[]|undefined,
    createdAt = useAuiState((s) => s.message.createdAt),
    arrival = useArrival(id, createdAt.getTime()),
    recipient = useAuiState((s) => s.message.metadata.custom?.recipient) as Snapshot["participants"][number]|undefined,
    status = useAuiState((s) => s.message.status),
    commentary = useAuiState((s) => !!s.message.metadata.custom?.commentary),
    sharedImages = useAuiState((s) => !!s.message.metadata.custom?.sharedImages),
    hasText = useAuiState((s) =>
      s.message.content.some((c) => c.type === "text" && !!c.text),
    ),
    streaming = status?.type === "running";
  const proposal=useAuiState(s=>s.message.metadata.custom?.planProposal);
  const hasCard=!!(deliveries?.length||fileReview||decision||proposal);
  const patchReceipt=useAuiState(s=>s.message.metadata.custom?.workerPatchReceipt===true);
  if(patchReceipt && workerReports?.length)return <><div className="workflow-block worker-diff-standalone" data-message-id={id}>
    <WorkerFileDiffCard reports={workerReports} inspect={inspectDiff} openAgent={openAgent} L={L}/><Timestamp at={createdAt}/></div><WorkflowCards anchor={id}/></>;
  if ((streaming || commentary) && !hasText) return <WorkflowCards anchor={id}/>;
  let body: ReactNode;
  if (sharedImages) {
    body = hasText ? <div data-message-body><MessagePrimitive.Parts components={{ Text: Markdown }}/></div> : null;
  } else if (deliveries?.length) {
    body = <>{fileReview && <FileReviewCard id={id} name={fileReview.name} review={fileReview}/>} <DeliveryFileCardItem L={L} files={deliveries} onOpen={openFile}/></>;
  } else if (fileReview) {
    body = <FileReviewCard id={id} name={fileReview.name} review={fileReview}/>;
  } else if (decision) {
    body = <RouterDecision id={id} decision={decision}/>;
  } else if (proposal) {
    body = <PlanReviewCard id={id} confirmed={proposal==='confirmed'}><MessagePrimitive.Parts components={{ Text: Markdown }}/></PlanReviewCard>;
  } else if (assignment) {
    body = <Disclosure title={L('Task instructions','分工详情')}><div data-message-body><MessagePrimitive.Parts components={{ Text: Markdown }}/></div></Disclosure>;
  } else {
    body = <div data-message-body><MessagePrimitive.Parts components={{ Text: Markdown }}/></div>;
  }
  return (
    <><WorkflowCards anchor={'before:'+id}/><MessagePrimitive.Root
      className="message assistant-message"
      aria-label={L("Assistant reply", "助手回复")}
      data-commentary={commentary ? "true" : undefined}
      data-shared-images={sharedImages ? "true" : undefined}
      data-arrival={arrival}
      data-streaming={streaming ? "true" : undefined}
    >
      <div className="assistant-body">
        <div className={hasCard?"message-line message-card-line":"message-line"} tabIndex={-1}>
          <div className="message-stack">
            <MessageAttachments files={attachments??[]} L={L} onPreview={previewFile}/>
            {(hasText||hasCard||assignment||recipient?.kind==='worker'||!attachments?.length)&&
              <div className="message-surface">
                {recipient?.kind==='worker' ? <div className="addressed-message">
                  <button type="button" className="chat-mention" onClick={()=>openAgent(recipient.id)}>@{recipient.label}</button>{' '}{body}
                </div> : body}
              </div>}
          </div>
        </div>
        {!!workerReports?.length && <WorkerFileDiffCard reports={workerReports} inspect={inspectDiff} openAgent={openAgent} L={L}/>}
        <Reactions id={id}/>
        <MessageFooter id={id} at={createdAt}/>
      </div>
    </MessagePrimitive.Root><WorkflowCards anchor={id}/></>
  );
}
function ThinkingCalls({item}:{item:ThinkingItem}){
  const {L,workers,arrivals}=useUI();
  return <ThinkingActivityCard entries={item.entries} L={L} animateSince={arrivals.since}
    conversation={item.conversation} runId={item.runId} running={item.running} startedAt={item.startedAt} endedAt={item.endedAt}
    actor={id=>workers.find(worker=>worker.id===id)?.label??id}/>;
}
function Readiness({ ready }: { ready: Ready | null }) {
  const { L } = useUI();
  if (!ready || ready.ready) return null;
  const messages: Record<string, string> = {
    host_router_required: L(
      "Enable the workspace assistant to start chatting.",
      "启用工作区助手后即可对话。",
    ),
    host_paused: L("The host is paused.", "运行已暂停。"),
    local_source_required: L(
      "Add a local conversation entry.",
      "请添加本地会话入口。",
    ),
    model_credentials_missing: L(
      "Connect a model to start chatting.",
      "请连接对话模型。",
    ),
    model_unavailable: L(
      "Your chat model is unavailable.",
      "对话模型暂不可用。",
    ),
    preview_restricted: L(
      "This preview cannot run tasks.",
      "此预览不执行任务。",
    ),
  };
  return (
    <div className="notice readiness">
      <AlertCircle size={18} />
      <span>
        {messages[ready.code] ??
          L("Set up your assistant to begin.", "请先配置助手。")}
      </span>
      <a
        href={
          ready.code === "host_paused"
            ? "/configure#advanced/host"
            : ready.configurationUrl
        }
      >
        {L("Configure assistant", "配置助手")}
        <ChevronRight size={15} />
      </a>
    </div>
  );
}
function App() {
  const handoffCursor=useRef<HandoffCursor["current"]>(null);
  const chatArrivals = useRef<Arrivals>({conversationId:'',since:Infinity,seen:new Set()});

  const [route, setRoute] = useState(
    location.pathname + location.search + location.hash,
  );
  const [id, setId] = useState<string | null>(null),
    [threads, setThreads] = useState<WorkspaceThreadItem[]>([]),
    [surface, setSurfaceState] = useState<'direct' | 'team'>(() => read('roppo.chat.surface') === 'team' ? 'team' : 'direct'),
    [spaceLoaded,setSpaceLoaded] = useState(false),
    [display, setDisplay] = useState<ChatSpace["display"]>("group"),
    [detailMode, setDetailMode] = useState<ChatSpace["detailMode"]>("detailed"),
    [progressMode, setProgressMode] = useState<ChatSpace["progressMode"]>("completion"),
    [approvalMode,setApprovalMode] = useState<ChatSpace["approvalMode"]>(),
    [readiness, setReadiness] = useState<{surface: typeof surface; value: Ready}>();
  const ready = readiness?.surface === surface ? readiness.value : null;
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const setSurface = useCallback((next: 'direct' | 'team') => {
    if (next !== surfaceRef.current) setReadiness(undefined);
    surfaceRef.current = next;
    setSurfaceState(next);
    write('roppo.chat.surface', next);
  }, []);
  const [personalization,setPersonalization] = useState<ChatPersonalization>();
  const receivePersonalization=useCallback((next:ChatPersonalization)=>{
    setPersonalization(current=>!current||next.revision>=current.revision?next:current);
  },[]);
  const [setupDismissed,setSetupDismissed] = useState(false);
  const [editor,setEditor] = useState<{mode:'first'|'edit';open:boolean}>();
  const focusAfterSetup=useRef(false);
  const spaceVersion=useRef(0);
  const currentId=useRef(id);currentId.current=id;
  const threadList=useRef(threads);threadList.current=threads;
  const sendTransport=useMemo<Parameters<typeof useMessageSend>[0]>(()=>({
    open:async signal=>{
      const mode = surfaceRef.current;
      const {conversation}=await api<ChatSpace>('/space?mode='+mode,{},'POST',signal);
      if(!conversation)throw new ApiError('conversation_missing');
      if(!signal.aborted)handoffCursor.current={id:conversation.id,sequence:conversation.sequence};
      return conversation.id;
    },
    post:(target,input,signal)=>api('/conversations/'+target+'/messages',input,'POST',signal),
    stop:(target,clientMessageId)=>api('/conversations/'+target+'/cancel',{clientMessageId}),
    rejection:error=>error instanceof ApiError&&error.status&&error.status>=400&&error.status<500&&![408,429].includes(error.status)?error.code:undefined,
  }),[]);
  const adoptConversation=useCallback((target:string)=>{
    if(currentId.current)return;
    carryInitialDraft(target);
    spaceVersion.current++;
    setId(current=>current??target);
  },[]);
  const sends=useMessageSend(sendTransport,adoptConversation);
  const {recoverInitial,reset:resetSends}=sends;
  const lastReset=useRef(read('roppo.chat.reset'));
  const [navExpanded, setNavExpanded] = useState(read("roppo.navigation.expanded") !== "false");
  useEffect(() => write("roppo.navigation.expanded", String(navExpanded)), [navExpanded]);
  const [lang, setLang] = useState<Language>(
      read("roppo.configuration.language") === "en" ? "en" : "zh-CN",
    );
  const [sendShortcut, setSendShortcut] = useState(() => parseSendShortcut(read(sendShortcutStorageKey)));
  const saveSendShortcut = (value: SendShortcut) => {
    write(sendShortcutStorageKey, value);
    setSendShortcut(value);
  };
  const dark = useAppearanceMode() === "dark";
  const L = useCallback(
    (en: string, zh: string) => (lang === "zh-CN" ? zh : en),
    [lang],
  );
  const saveApprovalMode = async (mode: ChatSpace["approvalMode"]) => {
    const saved = await spaceRequest({approvalMode: mode}, "PATCH");
    spaceVersion.current++;
    setApprovalMode(saved.approvalMode);
  };
  const saveDetailMode = async (mode: ChatSpace["detailMode"]) => {
    const saved = await spaceRequest({detailMode: mode}, "PATCH");
    spaceVersion.current++;
    setDetailMode(saved.detailMode);
  };
  const saveProgressMode = async (mode: ChatSpace["progressMode"]) => {
    const saved = await spaceRequest({progressMode: mode}, "PATCH");
    spaceVersion.current++;
    setProgressMode(saved.progressMode);
  };
  const refreshList = useCallback(async () => {
    const version=++spaceVersion.current;
    const [space, listRes] = await Promise.all([
      spaceRequest(),
      api<{ conversations: WorkspaceThreadItem[] }>('/conversations').catch(() => ({ conversations: [] as WorkspaceThreadItem[] })),
    ]);
    if(version!==spaceVersion.current)return;
    const allThreads = listRes.conversations ?? [];
    setThreads(allThreads);
    if(space.cleanup && lastReset.current!==space.cleanup.id){
      lastReset.current=space.cleanup.id;resetSends();
      if(read('roppo.chat.reset')!==space.cleanup.id){clearChatDrafts();write('roppo.chat.reset',space.cleanup.id)}
    }
    const linked=location.pathname==="/chat" ? chatLocation(location.hash) : undefined;
    const scheduleThread = location.pathname === '/chat' && location.hash === '#schedules'
      ? allThreads.find(t => t.id === currentId.current)
      : undefined;
    if (linked?.conversation) {
      const matched = allThreads.find(t => t.id === linked.conversation);
      if (matched?.executionMode) setSurface(matched.executionMode);
      setId(linked.conversation);
    } else if (scheduleThread) {
      setId(scheduleThread.id);
    } else if (surfaceRef.current === 'direct') {
      const latestDirect = allThreads.find(t => t.executionMode === 'direct' && !t.archived);
      const targetId = latestDirect?.id ?? null;
      if (targetId) {
        recoverInitial(targetId);
        if (!currentId.current) carryInitialDraft(targetId);
      }
      setId(targetId);
    } else {
      const teamThread = allThreads.find(t => t.executionMode !== 'direct' && !t.forkedFrom && !t.archived);
      const spaceTeamId = space.conversation?.executionMode !== 'direct' && !space.conversation?.forkedFrom ? space.conversation?.id : undefined;
      const targetId = spaceTeamId ?? teamThread?.id ?? null;
      if (targetId) {
        recoverInitial(targetId);
        if (!currentId.current) carryInitialDraft(targetId);
      }
      setId(targetId);
    }
    setDisplay(space.display);setApprovalMode(space.approvalMode);
    setSpaceLoaded(true);
    setDetailMode(space.detailMode);
    setProgressMode(space.progressMode);
    receivePersonalization(space.personalization);
  }, [recoverInitial,resetSends,receivePersonalization,setSurface]);
  function focusComposer() {
    if(location.pathname==='/chat')document.querySelector<HTMLTextAreaElement>('.composer-input')?.focus({preventScroll:true});
  }
  function openPersonalization(mode:'first'|'edit') {
    if(personalization)setEditor({mode,open:true});
  }
  function closePersonalization() {
    setEditor(current=>current?{...current,open:false}:undefined);
  }
  async function savePersonalization(preferences:ChatPreferences,arrival?:ChatArrival) {
    if(!personalization)return;
    let next:ChatPersonalization;
    try{
      next=await api<ChatPersonalization>('/personalization',{action:'save',revision:personalization.revision,preferences},
        'POST',AbortSignal.timeout(12000));
    }catch(error){
      if(error instanceof ApiError&&error.code==='personalization_conflict')await refreshList().catch(()=>{});
      throw error;
    }
    focusAfterSetup.current=editor?.mode==='first';
    if(arrival&&location.pathname==='/chat'){
      await arrival(
        ()=>flushSync(()=>receivePersonalization(next)),
        dialog=>{
          if(!dialog?.open){closePersonalization();return}
          // The trace already owns the exit. Close the native layer without running a second one.
          flushSync(closePersonalization);
          dialog.close();
        },
      );
    }else{
      receivePersonalization(next);
      closePersonalization();
    }
  }
  function skipPersonalization() {
    setSetupDismissed(true);
    if(editor?.open){focusAfterSetup.current=true;closePersonalization()}
    else requestAnimationFrame(focusComposer);
    void api<ChatPersonalization>('/personalization',{action:'skip'},'POST',AbortSignal.timeout(6000))
      .then(receivePersonalization).catch(()=>{});
  }
  useEffect(()=>{const change=()=>void refreshList();window.addEventListener('roppo:chat-space',change);return()=>window.removeEventListener('roppo:chat-space',change)},[refreshList]);
  const lastRoute = useRef({pathname:location.pathname, hash:location.hash});
  const navigate = useCallback((next: string | null, replace = false) => {
    setId(next);
    const url = new URL("/chat", location.origin);
    if (next) url.hash = 'conversation/' + next;
    const fromChat = location.pathname === '/chat';
    if (location.href !== url.href) history[replace ? 'replaceState' : 'pushState'](null, "", url);
    lastRoute.current = {pathname:url.pathname, hash:url.hash};
    if (fromChat) setRoute(url.pathname + url.hash);
    else switchView("page", () => setRoute(url.pathname + url.hash));
  }, []);
  async function renameThread(target: string, title: string) {
    const renamed = await api<Conversation>('/conversations/' + target, {title}, 'PATCH');
    spaceVersion.current++;
    const updated = threadList.current.map(thread => thread.id === target ? renamed : thread)
      .sort((a,b) => b.updatedAt - a.updatedAt);
    threadList.current = updated;
    setThreads(updated);
    return renamed;
  }
  async function deleteThread(target: string) {
    await api('/conversations/' + target, {}, 'DELETE');
    spaceVersion.current++;
    const remaining = threadList.current.filter(thread => thread.id !== target);
    threadList.current = remaining;
    setThreads(remaining);
    sends.confirm(target, new Set(sends.messages.filter(message => message.conversationId === target).map(message => message.id)));
    const pending = savedPending(target);
    if (pending) forgetPending(target,pending.id);
    write(teamDraftKey(target),'null');
    if (currentId.current === target && location.pathname === '/chat') {
      const next = remaining.find(thread => !thread.archived && (thread.executionMode ?? 'team') === surfaceRef.current);
      navigate(next?.id ?? null, true);
    }
  }
  useEffect(() => {
    const isLibrary = (hash: string) => hash === '#integrations' || /^#integrations\/library(?:\/|$)/.test(hash);
    const sync = () => {
      const {pathname:previousPath, hash:previousHash} = lastRoute.current;
      if (location.hash === "#prompts/memory") history.replaceState(null, "", location.pathname + location.search + "#advanced/memory");
      if (location.pathname === "/configure" && location.hash === "#integrations/library/app") history.replaceState(null, "", "/configure#connectors");
      if (location.pathname === "/chat" && location.search && new URLSearchParams(location.search).get('browser') !== 'open')
        history.replaceState(null, "", "/chat" + location.hash);
      if (location.pathname === '/chat' && (previousHash !== location.hash || previousPath !== '/chat')) {
        const target = chatLocation(location.hash)?.conversation;
        const known = target && threadList.current.find(thread => thread.id === target);
        if (known) {
          setSurface(known.executionMode ?? 'team');
          setId(known.id);
        } else if (location.hash !== '#schedules') {
          void refreshList();
        }
      }
      const next = location.pathname + location.search + location.hash;
      // Filtering and opening library items update the same page, including its live search input.
      if ((previousPath === "/chat" && location.pathname === "/chat") || (isLibrary(previousHash) && isLibrary(location.hash))) setRoute(next);
      else switchView("page", () => setRoute(next));
      lastRoute.current = {pathname:location.pathname, hash:location.hash};
    };
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const anchor = (event.target as Element).closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (
        !anchor ||
        anchor.target ||
        anchor.hasAttribute("download") ||
        anchor.getAttribute("href")?.startsWith("#")
      )
        return;
      const url = new URL(anchor.href);
      if (
        url.origin !== location.origin ||
        !["/configure", "/configure/", "/chat"].includes(url.pathname)
      )
        return;
      event.preventDefault();
      if (url.pathname === "/chat" && url.searchParams.get('browser') !== 'open') url.search = "";
      history.pushState(null, "", url);
      sync();
    };
    sync();
    document.addEventListener("click", click);
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    window.addEventListener("roppo:navigation", sync);
    return () => {
      document.removeEventListener("click", click);
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("roppo:navigation", sync);
    };
  }, [refreshList,setSurface]);
  const readinessVersion = useRef(0);
  const refreshReady = useCallback(async () => {
    const version = ++readinessVersion.current;
    const mode = surfaceRef.current;
    const next = await api<Ready>("/readiness?mode=" + mode);
    if (version === readinessVersion.current) setReadiness({surface: mode, value: next});
  }, []);
  useEffect(() => {
    refreshReady().catch(() => {});
  }, [surface, refreshReady]);
  useEffect(() => {
    refreshList().catch(() => {});
    const timer = setInterval(() => {
      refreshReady().catch(() => {});
      refreshList().catch(() => {});
    }, 10000);
    return () => {
      readinessVersion.current++;
      clearInterval(timer);
    };
  }, [refreshList, refreshReady]);
  useEffect(() => {
    document.documentElement.lang = lang;
    write("roppo.configuration.language", lang);
  }, [lang, L]);
  useEffect(() => {
    const storage = (e: StorageEvent) => {
      if (e.key === "roppo.configuration.language")
        setLang(e.newValue === "zh-CN" ? "zh-CN" : "en");
      if (e.key === sendShortcutStorageKey || e.key === null)
        setSendShortcut(parseSendShortcut(e.newValue));
    };
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, []);
  return (
    <RoppoAppearanceContext value={threads.find(thread=>thread.id===id)?.agentAppearance??personalization?.preferences?.appearance??'classic'}>
      <div
        id="announcer"
        className="sr-only"
        role="status"
        aria-live="polite"
      />
      <Chat
        handoffCursor={handoffCursor}
        arrivals={chatArrivals}
        sends={sends}
        {...{
          id,
          threads,
          surface,
          setSurface,
          spaceLoaded,
          display,
          setDisplay,
          detailMode,
          saveDetailMode,
          progressMode,
          saveProgressMode,
          approvalMode,
          saveApprovalMode,
          ready,
          refreshReady,
          lang,
          L,
          dark,
          navigate,
          renameThread,
          deleteThread,
          refreshList,
          setLang,
          sendShortcut,
          saveSendShortcut,
          route,
          navExpanded,
          setNavExpanded,
          preferences:personalization?.preferences,
          offerPersonalization:!!(personalization?.offer&&ready?.user&&!setupDismissed),
          openPersonalization:personalization?openPersonalization:undefined,
          skipPersonalization,
        }}
      />
      {editor&&personalization&&<Suspense fallback={null}>
        <ChatPersonalizationDialog open={editor.open} mode={editor.mode} state={personalization} L={L}
          onSave={savePersonalization} onSkip={skipPersonalization} onClose={closePersonalization}
          onAfterClose={()=>{
            setEditor(current=>current?.open?current:undefined);
            if(focusAfterSetup.current){focusAfterSetup.current=false;focusComposer()}
          }}/>
      </Suspense>}
    </RoppoAppearanceContext>
  );
}
type ChatProps = {
  handoffCursor:HandoffCursor;
  arrivals: React.RefObject<Arrivals>;
  sends: ReturnType<typeof useMessageSend>;
  navExpanded: boolean;
  setNavExpanded: (value: boolean) => void;
  display: ChatSpace["display"];
  detailMode: ChatSpace["detailMode"];
  saveDetailMode: (mode: ChatSpace["detailMode"]) => Promise<void>;
  progressMode: ChatSpace["progressMode"];
  saveProgressMode: (mode: ChatSpace["progressMode"]) => Promise<void>;
  approvalMode?: ChatSpace["approvalMode"];
  saveApprovalMode: (mode: ChatSpace["approvalMode"]) => Promise<void>;
  setDisplay: (value:ChatSpace["display"])=>void;
  preferences?: ChatPreferences;
  offerPersonalization: boolean;
  openPersonalization?: (mode:'first'|'edit')=>void;
  skipPersonalization: ()=>void;
  route: string;
  id: string | null;
  threads: WorkspaceThreadItem[];
  surface: 'direct' | 'team';
  setSurface: (next: 'direct' | 'team') => void;
  spaceLoaded: boolean;
  ready: Ready | null;
  lang: Language;
  L: (en: string, zh: string) => string;
  dark: boolean;
  navigate: (id: string | null) => void;
  renameThread: (id: string, title: string) => Promise<Conversation>;
  deleteThread: (id: string) => Promise<void>;
  refreshList: () => Promise<void>;
  refreshReady: () => Promise<void>;
  setLang: (v: Language) => void;
  sendShortcut: SendShortcut;
  saveSendShortcut: (value: SendShortcut) => void;
};

function Chat(p: ChatProps) {
  const {
    id,
    threads,
    surface,
    setSurface,
    display,
    ready: boot,
    lang,
    L,
    dark,
    navigate,
    refreshList,
    setLang,
    route,
    navExpanded,
    setNavExpanded,
  } = p;
  const [switchingMode, setSwitchingMode] = useState(false);
  const loadDirectModels = useCallback(
    (signal?: AbortSignal) => api<ReturnType<ChatSessions['directModels']>>(id ? '/conversations/' + id + '/model' : '/direct-models', undefined, 'GET', signal),
    [id],
  );
  const openConversation = useCallback(async (target: string, mode: 'direct' | 'team') => {
    setSurface(mode);
    navigate(target);
    if (!threads.some(thread => thread.id === target)) await refreshList();
  }, [navigate, refreshList, setSurface, threads]);
  const showTranscriptDetails = p.detailMode !== "simple";
  const configuring = !route.startsWith("/chat");
  const [trayOpen,setTrayOpen]=useConversationSetting(id,'pending-tray',()=>read('roppo.chat.pendingTray')==='open');
  const trayButton=useRef<HTMLButtonElement>(null);
  const [commitTrailOpen,setCommitTrailOpen]=useConversationSetting(id,'commit-tray',()=>false);
  const commitButton=useRef<HTMLButtonElement>(null);
  const commitOpener=useRef<HTMLElement|null>(null);
  const loadCommitHistory=useCallback<GetCommitHistory>((target,signal)=>{
    const query=new URLSearchParams();
    if(id)query.set('conversation',id);
    if(target.repository)query.set('repository',target.repository);
    if(target.branch)query.set('branch',target.branch);
    return api('/commit-trail?'+query,undefined,'GET',signal);
  },[id]);
  const loadCheckpoints=useCallback((before?:string,signal?:AbortSignal)=>{
    if(!id)return Promise.resolve({records:[],branches:[],before:undefined})
    return api<ReturnType<ChatSessions['checkpoints']>>('/conversations/'+id+'/checkpoints'+(before?'?'+new URLSearchParams({before}):''),undefined,'GET',signal)
  },[id]);
  const loadOrigin=useCallback((signal:AbortSignal)=>api<ReturnType<ChatSessions['checkpointOrigin']>>(
    '/conversations/'+id+'/checkpoint-origin',undefined,'GET',signal),[id]);
  const requestedItem=chatLocation(route.slice(route.indexOf('#')));
  const linkedItem=requestedItem?.conversation===id ? requestedItem?.item : undefined;
  const linkOrigin=useRef<HTMLAnchorElement|null>(null);
  const [linkVisit,setLinkVisit]=useState(0);
  const previousLinkedItem=useRef<string | undefined>(undefined);
  const readHistory=useCallback(<T,>(query:URLSearchParams,signal:AbortSignal)=>api<T>('/conversations/'+id+'/approval-history?'+query,undefined,'GET',signal),[id]);
  const clearSelection=()=>{
    if(chatLocation(location.hash)?.item){
      previousLinkedItem.current=undefined;
      history.replaceState(null,'','#conversation/'+id);
      window.dispatchEvent(new Event('hashchange'));
    }
  };
  const changeTray=(open:boolean)=>{
    if(!open)clearSelection();
    setTrayOpen(open);
  };
  const closeTray=()=>{
    changeTray(false);
    const origin=linkOrigin.current;
    const target=origin?.isConnected?origin:trayButton.current;
    target?.focus({preventScroll:true});
    if(target && document.activeElement!==target)requestAnimationFrame(()=>target.focus({preventScroll:true}));
    linkOrigin.current=null;
  };
  function closeCommitTrail(restoreFocus=true){
    setCommitTrailOpen(false);
    const origin=commitOpener.current;
    commitOpener.current=null;
    if(restoreFocus)(origin?.isConnected?origin:commitButton.current)?.focus({preventScroll:true});
  }
  const panelKey = 'roppo.chat.team-panel.' + (id ?? 'new');
  const initialPanel = () => initialTeamPanel(read(panelKey),
    read('roppo.resources.' + (id ?? 'new')), read('roppo.chat.panel.' + (id ?? 'new')));
  const [panel,setTeamPanelOpen]=useConversationSetting(id,'session-panel',() => false);
  const [contextCard,setContextCard]=useConversationSetting<'hidden'|'shown'|'revealed'>(id,'context-card',() => 'hidden');
  const contextRevealed=contextCard==='revealed';
  const [bench,setBench]=useConversationSetting(id,'workbench-open',() => !!id && sessionStorage.getItem('roppo.terminal-view.'+id)==='1');
  const [benchExpanded,setBenchExpanded]=useConversationSetting(id,'workbench-expanded',() => false);
  const [benchRequest,setBenchRequest]=useConversationState<BenchRequest|null>(id,() => null);
  const [branchTarget,setBranchTarget]=useConversationState<{runId:string;id:string}|undefined>(id,()=>undefined);
  const [revealedAssistantRun,setRevealedAssistantRun]=useConversationSetting<string|null>(id,'workbench-assistant-run',()=>null);
  const assistantReveal=useConversationRef(id,()=>({initialized:false,run:revealedAssistantRun}));
  const submittedRun=useConversationRef<string|null>(id,()=>null);
  const benchSerial=useRef(0),benchOrigin=useConversationRef<HTMLElement|null>(id,() => null);
  const [teamTab,setTeamTab]=useConversationSetting<TeamTab>(id,'team-tab', () => initialPanel().tab),[file,setFile]=useConversationState<DeliveryFile|null>(id, () => null);
  function openBench(kind:BenchRequest['kind']='resume',target?:DiffTarget,browser?:BrowserOpenRequest,opener?:HTMLElement|null,source?:WorkspaceReference){
    if(opener||!bench)benchOrigin.current=opener??(document.activeElement instanceof HTMLElement?document.activeElement:null);
    setBranchTarget(undefined);
    setTeamPanelOpen(false);setContextCard('hidden');setBench(true);
    setBenchRequest(kind==='resume' ? null : {serial:++benchSerial.current,kind,target,browser,source});
    if(trayOpen)changeTray(false);if(commitTrailOpen)closeCommitTrail(false);
  }
  function closeBench(){
    if (chatLocation(location.hash)?.checkpoints && id) {
      history.replaceState(null,'','/chat#conversation/'+id);
      window.dispatchEvent(new Event('roppo:navigation'));
    }
    setBench(false);setBenchRequest(null);setBenchExpanded(false);
    restorePanelFocus(()=>benchOrigin.current?.isConnected?benchOrigin.current:teamButton.current);
  }
  const [selectedTask,setSelectedTask]=useConversationSetting<string|null>(id,'selected-task',() => null);
  const taskOpener=useRef<HTMLButtonElement>(null);
  const loadTask=useCallback((task:string,signal:AbortSignal) =>
    api<TaskExecutionDetail>('/conversations/'+id+'/task-detail?'+new URLSearchParams({task}),undefined,'GET',signal),[id]);
  const closeExpiredReview=useCallback((ticketId:string,reviewId:string)=>
    api('/conversations/'+id+'/close-expired-review',{ticketId,reviewId}),[id]);
  const retryAcceptance=useCallback((task:string,revision:number) =>
    api<AcceptanceRetryResult>('/conversations/'+id+'/task-acceptance',{task,revision}),[id]);
  useEffect(()=>{
    if(id&&(new URL(route,location.origin).searchParams.get('terminal')==='open'||sessionStorage.getItem('roppo.open-terminal')===id)){
      sessionStorage.removeItem('roppo.open-terminal');
      openBench('terminal');
    } else if(new URL(route,location.origin).searchParams.get('browser')==='open'||(id&&sessionStorage.getItem('roppo.open-browser')===id)){
      sessionStorage.removeItem('roppo.open-browser');
      openBench('browser');
    }
  },[route,id]);
  const sessionView = useMemo(() => panel && !configuring ? {tab:teamTab,task:selectedTask,contextCard} : null,
    [panel,configuring,teamTab,selectedTask,contextCard]);
  const sessionPresence = usePanelPresence(sessionView);
  const displayedSession = sessionPresence.view;
  const shownTask = displayedSession?.task ?? null;
  const taskPresence = usePanelPresence(shownTask);
  const [pickerRequest,setPickerRequest]=useState(0);
  const creating = useRef(false);
  const openFirstBrowser = async (tool: 'browser'|'terminal' = 'browser') => {
    if (creating.current) return;
    creating.current = true;
    try {
      const conversation = (await api<ChatSpace>("/space?mode=" + surface, {}, "POST")).conversation!;
      if (!alive.current || location.pathname !== "/chat") return;
      sessionStorage.setItem('roppo.open-'+tool,conversation.id);
      carryInitialDraft(conversation.id);
      await refreshList();
      if (alive.current && location.pathname === "/chat") navigate(conversation.id);
    } catch (error) {
      fail(error);
    } finally {
      creating.current = false;
    }
  };
  const showPanel = (open: boolean) => {
    if(open&&panelOverlay&&trayOpen)changeTray(false);
    if(open&&panelOverlay&&commitTrailOpen)closeCommitTrail(false);
    setSelectedTask(null);
    if(open&&!panel)panelOpener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    if(open){setBench(false);setBenchRequest(null);setBenchExpanded(false)}
    setContextCard(current=>!open?'hidden':current==='revealed'?'shown':current);
    setTeamPanelOpen(open);
  };
  const hash = route.split("#")[1] || "general";
  const general = configuring && hash === "general";
  const appearance = configuring && hash === "appearance";
  const workView = configuring && (hash === 'attention' || hash === 'worker-templates' || hash === 'methods' || hash === 'execution-trace' || hash.startsWith('execution-trace/'));
  const workspaceIndex = configuring && hash === "workspace";
  const devicesRoute = configuring && hash === "devices";
  const workspacePage = workspaceGroups(L).flatMap(group => group.items).find(item => hash === item.hash);
  const automationRoute=configuring&&hash==='automations';
  const marketRoute=configuring&&(hash==='integrations'||hash.startsWith('integrations/'));
  const connectorsRoute=configuring&&(hash==='connectors'||hash==='connectors/access'||hash==='connectors/apps'||hash==='connectors/apps/auth-error');
  const usageStatisticsRoute = configuring && hash === 'tasks/statistics';
  const marketTools=hash==='integrations/tools';
  const views=useWorkspaceViews();
  const pluginId=configuring&&hash.startsWith('plugin/')?hash.slice(7):null;
  const currentView=views.find(view=>view.id===pluginId);
  const pageNames: Record<string, string> = {
    general: L("General", "通用"),
    attention: L("Needs my attention","待我处理"),
    methods: L("Reminders & methods","提醒与方法"),
    "worker-templates": L("Worker templates","Worker 模板"),
    "execution-trace": L("Task progress","任务进度"),
    appearance: L("Appearance", "外观"),
    team: L("Agent team","Agent 团队"),
    tasks: L("Activity log", "运行记录"),
    "tasks/active": L("Activity log", "运行记录"),
    "tasks/history": L("Activity log", "运行记录"),
    "tasks/statistics": L("Usage statistics", "使用统计"),
    "advanced/memory": L("Memory & prefs","记忆与偏好"),
    "advanced/chat": L("Conversations and context", "对话与上下文"),
    "advanced/configuration": L("Run & routing config","运行与决策配置"),
    workspace: L("Workspace & system","工作区与环境"),
    "models/new": L("New model connection", "新建模型连接"),
    "connections/new": L("New entry", "新建接入"),
    automations: L("Automations", "自动化"),
    execution: L("Activity log", "运行记录"),
    "execution/configuration": L("Agent team", "Agent 团队"),
    deployments: L("Deployments", "部署"),
    models: L("Model connections", "模型连接"),
    connections: L("Conversation entries", "会话入口"),
    integrations: L("Tools & MCP", "工具与 MCP"),
    connectors: L("Connectors", "连接器"),
    devices: L("Devices", "设备连接"),
    prompts: L("Behavior rules", "行为规则"),
    advanced: L("Workspace & system", "工作区与环境"),
    usage: L("User guide", "使用指引"),
  };
  const pageGroup =
    ["general", "appearance", "advanced/memory", "advanced/chat"].includes(hash)
      ? L("Experience & Preferences", "外观与体验")
      : hash === "team" || hash.startsWith("team/") || hash.startsWith("execution/configuration") || ["worker-templates", "models", "models/new", "prompts", "advanced/configuration"].includes(hash)
        ? L("Agents & Models", "智能体与模型")
        : hash === "attention" || hash === "methods" || hash === "automations" || hash === "execution-trace" || hash.startsWith("execution-trace/")
          ? L("Work & Automation", "工作与自动化")
          : devicesRoute || connectorsRoute || marketRoute || hash === "connections" || hash === "connections/new" || !!pluginId
            ? L("Integrations", "连接与扩展")
            : L("Observability & System", "观测与系统");
  const pageTitle =
    currentView?.label[lang] ?? workspacePage?.name ??
    (hash.startsWith("execution/configuration/") ? pageNames["execution/configuration"] : undefined) ??
    pageNames[hash] ??
    pageNames[hash.split("/")[0]!] ??
    L("Workspace", "工作区");
  useEffect(() => {
    document.title =
      (configuring ? pageTitle : L("Conversations", "对话")) + " · Roppo";
    setMenu(false);
  }, [route, lang, pageTitle]);
  const [snapshot, setSnapshot] = useConversationState<Snapshot | null>(id, () => null),
    [loading, setLoading] = useConversationState(id, () => !!id),
    [error, setError] = useConversationState(id, () => ""),
    [changingRun, setChangingRun] = useConversationState(id, () => false),
    [connected, setConnected] = useConversationState(id, () => true),
    [menu, setMenu] = useState(false),
    [selectedAgent, setSelectedAgent] = useConversationSetting(id,'selected-agent',() => "router"),
    [panelOverlay, setPanelOverlay] = useState(false),
    [narrow, setNarrow] = useState(
      () => matchMedia("(max-width:800px)").matches,
    );
  const openedWordOperations = useConversationRef(id, () => ({ initialized: false, seen: new Set<string>() }));
  useEffect(() => {
    if (!id || configuring || snapshot?.conversation.id !== id) return;
    const current = openedWordOperations.current;
    const operations = (preview: NonNullable<typeof snapshot.wordPreviews>[number]) => preview.collaborators?.map(member=>member.key)??[preview.key];
    const pending = (snapshot.wordPreviews ?? []).filter(preview =>
      operations(preview).some(key=>!current.seen.has(key)) && (current.initialized || preview.phase === 'applying'));
    current.initialized = true;
    for (const preview of snapshot.wordPreviews ?? []) for (const key of operations(preview)) current.seen.add(key);
    if (pending.length) {
      openBench('word');
      setBenchRequest({ serial: ++benchSerial.current, kind:'word', word:[...new Set(pending.map(item=>item.attachmentId))] });
    }
  }, [id, configuring, snapshot?.wordPreviews]);
  const [desktopRailOpen, setDesktopRailOpen] = useState(() => read('roppo.workspace.railOpen') !== 'false');
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const railOpen = narrow ? mobileRailOpen : desktopRailOpen;
  const setRailOpen = useCallback((next: boolean) => {
    if (narrow) setMobileRailOpen(next);
    else {
      setDesktopRailOpen(next);
      write('roppo.workspace.railOpen', String(next));
    }
  }, [narrow]);
  const alive = useConversationRef(id, () => true),
    fetchVersion = useConversationRef(id, () => 0),
    messagesRef = useConversationRef<Snapshot["messages"]>(id, () => []),
    restoredPending = useConversationRef<ReturnType<typeof savedPending>>(id, () => null),
    bodyRef = useRef<HTMLDivElement>(null),
    threadRef = useRef<HTMLDivElement>(null),
    panelOpener = useRef<HTMLElement|null>(null),
    teamButton = useRef<HTMLButtonElement>(null),
    menuButton = useRef<HTMLButtonElement>(null);
  const [quote,setQuote]=useConversationState<DraftQuote|null>(id, ()=>{
    const saved=savedPending(id),draft=read(draftKey(id));
    return savedQuote(id)??(saved&&!p.sends.has(saved.id)&&(!draft||draft.trim()===saved.text)?saved.draftQuote??null:null);
  }),[around,setAround]=useConversationState<string|undefined>(id, () => undefined);
  const [skill,setSkill]=useConversationState<ChatSkillRef|null>(id, ()=>{
    const saved=savedPending(id),draft=read(draftKey(id));
    return savedDraftSkill(id)??(saved&&!p.sends.has(saved.id)&&(!draft||draft.trim()===saved.text)?saved.skill??null:null);
  });
  const teamInput=useRef<HTMLInputElement>(null);
  const [readingTeam,setReadingTeam]=useConversationState(id,()=>false);
  const [teamDraft,setTeamDraft]=useConversationState<TeamDraft|null>(id,()=>{
    const saved=savedPending(id),draft=read(draftKey(id));
    return savedDraftTeam(id)??(saved&&!p.sends.has(saved.id)&&(!draft||draft.trim()===saved.text)?saved.team??null:null);
  });
  const [planDraft,setPlanDraft]=useConversationState(id, ()=>{
    const saved=savedPending(id);
    return read(planDraftKey(id))==='true'||!!(saved?.startPlan&&!p.sends.has(saved.id));
  });
  const planDraftCurrent=useConversationRef(id, ()=>planDraft);
  const planningDraftId=useConversationRef(id, ()=>read(planBindingKey(id))||savedPending(id)?.planningId||'');
  const clearDraftBinding=useCallback(()=>{
    planningDraftId.current='';write(planBindingKey(id),'');
  },[id]);
  const savePlanDraft=useCallback((value:boolean)=>{
    if(value)clearDraftBinding();
    planDraftCurrent.current=value;setPlanDraft(value);write(planDraftKey(id),value?'true':'');
  },[id,clearDraftBinding]);
  const skillCurrent=useConversationRef(id, ()=>skill);
  const locateAfterLoad=useConversationRef<string|null>(id, ()=>null),locateRequest=useConversationRef(id, ()=>0),quoteCurrent=useConversationRef(id, ()=>quote);quoteCurrent.current=quote;
  const queuedEnter=useConversationRef<string|null>(id, ()=>null);
  const reactionWrites=useConversationRef(id, ()=>new Map<string,{reactions:string[];promise:Promise<string[]>}>());
  const saveQuote=useCallback((value:DraftQuote|null)=>{quoteCurrent.current=value;setQuote(value);write(quoteKey(id),JSON.stringify(value))},[id]);
  useEffect(() => {
    const thread=threadRef.current, transcript=thread?.querySelector<HTMLElement>('.transcript');
    if(!thread||!transcript)return;
    const measure=()=>{
      if(!thread.clientWidth)return;
      thread.style.setProperty('--chat-scrollbar-gutter',(transcript.offsetWidth-transcript.clientWidth)/2+'px');
      const {paddingTop,paddingBottom}=getComputedStyle(transcript);
      const contentHeight=transcript.clientHeight-parseFloat(paddingTop)-parseFloat(paddingBottom);
      thread.style.setProperty('--chat-transcript-content-height',Math.max(0,contentHeight)+'px');
    };
    const observer=new ResizeObserver(measure);observer.observe(thread);observer.observe(transcript);measure();
    return ()=>observer.disconnect();
  }, []);
  const closeNavigation = useCallback(() => {
    setMenu(false);
    // The main region must leave inert before its menu button can receive focus.
    requestAnimationFrame(() => menuButton.current?.focus());
  }, []);
  useEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        setPanelOverlay(innerWidth <= 900 || entry.contentRect.width < 920);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const participants = (snapshot?.participants ?? [{id:"router",label:boot?.routerLabel??"Router",kind:"router" as const,latestMessage:null},...(boot?.workers??[]).map(w=>({id:w.id,label:w.label,kind:"worker" as const,latestMessage:null}))]).map(p=>p.kind==="router"?{...p,label:teamName(p.label)}:p);
  const uploadConversation=useConversationRef<Promise<string>|null>(id, ()=>null),uploadConversationId=useConversationRef(id, ()=>id);
  const [loadingAttachments,setLoadingAttachments]=useConversationState(id, ()=>!!id),[attachmentBlocked,setAttachmentBlocked]=useConversationState(id, ()=>false);
  const saveSkill=useCallback((selected:ChatSkillRef|null)=>{
    skillCurrent.current=selected;
    setSkill(selected);
    write(skillDraftKey(id),JSON.stringify(selected));
    if(uploadConversationId.current&&uploadConversationId.current!==id)
      write(skillDraftKey(uploadConversationId.current),JSON.stringify(selected));
  },[id]);
  const saveTeamDraft=useCallback((team:TeamDraft|null)=>{
    setTeamDraft(team);
    write(teamDraftKey(id),JSON.stringify(team));
    if(uploadConversationId.current&&uploadConversationId.current!==id)
      write(teamDraftKey(uploadConversationId.current),JSON.stringify(team));
  },[id]);
  async function chooseTeam(file:File) {
    setReadingTeam(true);
    try {
      const next=await readTeamFile(file);
      if(!alive.current)return;
      saveTeamDraft(next);
      setError('');
      threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus();
    } catch (e) {
      queuedEnter.current=null;
      setError(e instanceof Error&&e.message.startsWith('team_template_')?e.message:'team_template_unreadable');
    } finally { setReadingTeam(false); }
  }
  const loadSkills=useCallback((signal:AbortSignal)=>api<ChatSkillCatalog>(
    '/skills'+(id?'?'+new URLSearchParams({conversation:id}):''),undefined,'GET',signal,
  ),[id]);
  const ensureConversation=useCallback(()=>{
    if(id)return Promise.resolve(id);
    if(!uploadConversation.current)uploadConversation.current=api<ChatSpace>('/space?mode='+surface,{},'POST').then(space=>{const target=space.conversation!.id;uploadConversationId.current=target;p.handoffCursor.current={id:target,sequence:space.conversation!.sequence};write(draftKey(target),read(draftKey(null)));write(skillDraftKey(target),read(skillDraftKey(null),'null'));write(teamDraftKey(target),read(teamDraftKey(null),'null'));return target}).catch(error=>{uploadConversation.current=null;throw error});
    return uploadConversation.current;
  },[id,surface]);
  const shellRef=useRef<HTMLDivElement>(null);
  const attachmentLanguage=useRef(L);attachmentLanguage.current=L;
  const attachmentAdapter=useMemo(()=>createAttachmentAdapter(ensureConversation,boot?.uploads.maxBytes??chatUploadLimits.maxBytes,(en,zh)=>attachmentLanguage.current(en,zh)),[ensureConversation,boot?.uploads.maxBytes]);
  const currentRouter = participants.find(a=>a.id===(snapshot?.routerId??"router"))!;
  const historicalWorker=snapshot?.tasks.find(t=>t.workerId===selectedAgent);
  const selected=participants.find(a=>a.id===selectedAgent)??(historicalWorker?{id:selectedAgent,label:selectedAgent,kind:'worker' as const,latestMessage:null}:currentRouter);
  const readonly = selected.kind === "worker";
  const [seenBrowsers,setSeenBrowsers]=useConversationSetting<string[]>(id,'seen-agent-browsers',() => []);
  useEffect(() => {
    if (!id || snapshot?.conversation.id !== id || configuring || readonly || snapshot.conversation.archived) return;
    const fresh = (snapshot.browsers ?? []).filter(session => session.provider === 'roppo' && !session.personal &&
      (!session.ended || session.runId === snapshot.run?.id) && !seenBrowsers.includes(session.id));
    const latest = fresh.at(-1);
    if (!latest) return;
    setSeenBrowsers([...seenBrowsers, ...fresh.map(session => session.id)].slice(-50));
    openBench('browser',undefined,{id:latest.id});
  }, [id, snapshot?.browsers, snapshot?.run?.id, configuring, readonly, seenBrowsers]);
  const showWorkerDiff=useWorkerDiffPreference();
  const participantFilter = readonly ? selected.id : undefined;
  const candidates = (snapshot?.messages ?? []).filter(message => {
    if (message.commentary && snapshot?.conversation.executionMode==='direct' && !readonly) return false;
    if (message.workerPatchReceipt) return !readonly || message.speaker?.id===selected.id;
    if (!showTranscriptDetails && !simpleChatMessage(message)) return false;
    if (readonly) return message.speaker?.id === selected.id || message.recipient?.id === selected.id;
    if (display === "group" || message.deliveries?.length) return true;
    return !message.recipient && (
      message.role === "user" || !message.speaker || message.speaker.id === selected.id || !!message.deliveries?.length || !!message.imageShare
    );
  });
  const {byMessage:workerReports,groups:workbenchReports}=reportsForTranscript(snapshot?.messages??[],candidates);
  const visibleMessages=candidates.filter(m=>!m.workerPatchReceipt||(showWorkerDiff&&workerReports.has(m.id)));
  const latestMessage = showTranscriptDetails ? snapshot?.messages.at(-1) : visibleMessages.at(-1);
  const motion=useChatMotion(threadRef,(id??'new')+':'+selectedAgent+':'+(around??'latest'),!!around,latestMessage?.id);
  useEffect(()=>{const target=locateAfterLoad.current;if(!target||loading)return;const frame=requestAnimationFrame(()=>{if(motion.locate(target))locateAfterLoad.current=null});return()=>cancelAnimationFrame(frame)},[snapshot,loading,motion.locate]);
  const {confirm,has,hasAttachment,reset:resetSends}=p.sends;
  const outgoing=p.sends.messages.filter(m=>(m.conversationId===id||(!m.conversationId&&!requestedItem?.conversation))&&
    !snapshot?.messages.some(message=>message.clientMessageId===m.id));
  const localMessages=readonly||around?[]:outgoing;
  const outstanding=outgoing.find(m=>m.stage!=='accepted');
  const sending=!!outstanding;
  const accepted=outgoing.findLast(m=>m.stage==='accepted')?.id;
  // Model readiness can arrive while /space is still resolving the target conversation.
  const companionReady=p.spaceLoaded&&(!requestedItem?.conversation||requestedItem.conversation===id)&&
    connected&&!loading&&!sending&&!readonly&&!around&&!configuring;
  const offer=companionReady&&snapshot&&snapshot.conversation.id===id
    ?companionOffer(snapshot):undefined;
  const handoff=useHandoffPlayer(p.handoffCursor,id,snapshot,!configuring&&!around&&!offer,participantFilter);
  const companionActor = handoff.event?.to ?? handoff.holder ?? selected;
  const viewKey=JSON.stringify([id,participantFilter,around]),viewRef=useRef(viewKey);viewRef.current=viewKey;
  const ready = snapshot?.readiness ?? boot,
    run = snapshot?.run,
    reply = snapshot?.reply,
    workers = snapshot?.workers ?? boot?.workers ?? [],
    running =
      !!run && ["queued", "running", "cancel_requested"].includes(run.state),
    disabled =
      readonly || !ready?.ready ||
      !!snapshot?.conversation.archived ||
      loading ||
      loadingAttachments ||
      attachmentBlocked || readingTeam ||
      sending;
  const hasCurrentAssistants=!!snapshot?.assistants.length;
  const backgroundTeam=snapshot?.backgroundRuns.findLast(task=>task.assistants?.length);
  const assistantRunId=running&&hasCurrentAssistants ? run?.id : backgroundTeam?.id ?? (hasCurrentAssistants ? run?.id : undefined);
  // The latest message may be queued behind the request that's actually executing.
  const stoppableRun=snapshot?.conversation.id===id && !snapshot?.conversation.archived
    ? reply?.runId ?? (run && (running || run.waitingOnTask) ? run.id : undefined) : undefined;
  const stoppableMessage=outgoing.find(message=>message.stage!=='rejected');
  useEffect(()=>{
    if(!id||snapshot?.conversation.id!==id||snapshot.conversation.executionMode!=='direct'||
      snapshot.conversation.archived||configuring||readonly||around)return;
    const current=assistantReveal.current;
    const hadSnapshot=current.initialized;
    current.initialized=true;
    if(!assistantRunId||current.run===assistantRunId)return;
    current.run=assistantRunId;
    setRevealedAssistantRun(assistantRunId);
    // The initial read may include history or a newly submitted run that already finished.
    if(hadSnapshot||running||backgroundTeam?.id===assistantRunId||submittedRun.current===assistantRunId)openBench('branches');
  },[id,snapshot?.conversation.id,snapshot?.conversation.executionMode,snapshot?.conversation.archived,
    configuring,readonly,around,assistantRunId,running,backgroundTeam?.id]);
  const welcome=!snapshot?.conversation.forkedFrom&&!readonly&&!loading&&!snapshot?.messages.length&&!localMessages.length&&!running;
  const planning=snapshot?.conversation.id===id?snapshot?.planning??null:null;
  const livePlan=planning&&planning.state!=='approved'&&planning.state!=='cancelled'?planning:null;
  const isDirect = snapshot?.conversation.executionMode
    ? snapshot.conversation.executionMode === 'direct'
    : surface === 'direct';
  const activeTeam=snapshot?.conversation.team;
  const canLoadTeam=isDirect&&welcome&&!activeTeam&&!livePlan&&!planDraft&&!snapshot?.conversation.sequence&&
    (id?snapshot?.conversation.id===id:p.spaceLoaded);
  // Another tab may have used the first message while a template was selected.
  // Don't silently submit a plain request or replace the active team's definition.
  const pendingTeam=isDirect?teamDraft:null;
  const staleTeam=!!pendingTeam&&!canLoadTeam&&!loading&&!sending;
  const unansweredFailure = !readonly && !around && run?.state==='failed' && !snapshot?.messages.some(message =>
    message.runId===run.id && message.role==='assistant' && message.speaker?.kind!=='worker' &&
    !message.opening && !message.commentary && !message.recipient && !message.workerPatchReceipt &&
    (!message.status || message.status==='complete') && !!message.text.trim()
  );
  const activePlanId=useRef(livePlan?.id);activePlanId.current=livePlan?.id;
  const loadReferences=useCallback((query:string,signal:AbortSignal)=>
    api<ChatQuoteView[]>('/conversations/'+id+'/references?'+new URLSearchParams({q:query}),undefined,'GET',signal),[id]);
  const loadTeamContext=useCallback((signal:AbortSignal)=>
    api<ReturnType<ChatSessions['teamContext']>>('/conversations/'+id+'/team-context',undefined,'GET',signal),[id]);
  const firstChat=welcome&&p.offerPersonalization&&route==='/chat';
  const preferenceStarter=welcome&&p.preferences?.purpose&&p.preferences.purpose!=='general'
    ?chatPersonalizationCopy(L).purposes[p.preferences.purpose]:undefined;
  const rootCall = surface === 'direct'
    ? snapshot?.contextActivity ?? snapshot?.calls.findLast(call => call.kind === 'direct')
    : snapshot?.calls.findLast(call => call.runId === run?.id && call.kind === 'router');
  const teamUsageRevision=snapshot?.calls.filter(call=>call.kind==='worker'||call.kind==='subagent').map(call=>[call.id,call.usageRevision,call.state].join(':')).join('|');
  const [usageRefresh, setUsageRefresh] = useState(0);
  const usage = useCurrentContext(configuring || readonly ? null : id, surface === 'direct' ? rootCall?.runId : run?.id, ready?.model, ready?.backend,
    rootCall?.id, rootCall?.usageRevision, surface !== 'direct' && (running || (panel && contextCard!=='hidden')), loadContext, usageRefresh, surface === 'direct');
  const selectedAssistants = branchTarget && (snapshot?.backgroundRuns.find(task => task.id===branchTarget.runId)?.assistants
    ?? snapshot?.messages.find(message => message.runId===branchTarget.runId && message.assistants?.length)?.assistants);
  const activeAssistants = assistantRunId && (assistantRunId===backgroundTeam?.id ? backgroundTeam.assistants : snapshot?.assistants);
  const branchAssistants = selectedAssistants || activeAssistants ||
    snapshot?.messages.findLast(message => message.role === 'user' && message.assistants?.length)?.assistants || [];
  const branchRunId = branchAssistants[0]?.runId;
  const loadTimelineContext = useMemo(() => {
    if (!id || !branchRunId) return;
    const path = '/conversations/'+id+'/team-context?'+new URLSearchParams({run:branchRunId,timeline:'1'});
    return (signal:AbortSignal) => api<ReturnType<ChatSessions['timelineContext']>>(path,undefined,'GET',signal);
  }, [id,branchRunId]);
  const branchStart = snapshot?.calls.find(call => call.kind === 'direct' && call.runId === branchRunId)?.startedAt;
  const branchCall = snapshot?.calls.findLast(call => call.kind === 'direct' && call.runId === branchRunId);
  const branchUsage = rootCall?.runId === branchRunId ? rootCall : branchCall;
  const branchLeadRunning = !!branchRunId && (run?.id===branchRunId && running ||
    reply?.runId===branchRunId && reply.state==='running' || branchCall?.state==='running');
  const branchBackgroundRunning = !!snapshot?.backgroundRuns.some(task => task.id===branchRunId && task.jobs>0);
  const branchRunning = branchLeadRunning || branchBackgroundRunning;
  const arrivals = p.arrivals;
  if (snapshot && arrivals.current.conversationId !== snapshot.conversation.id) arrivals.current = {
    conversationId:snapshot.conversation.id, since:Date.now(), seen:new Set(snapshot.messages.map(m=>m.id)),
  };
  const fail = (e: unknown) => {
    if (alive.current)
      setError(e instanceof ApiError ? e.code : "network_error");
  };
  const stopAssistant=async (runId:string,jobId:string)=>{
    if (!id || snapshot?.conversation.id!==id) return;
    try { await api('/conversations/'+id+'/assistants',{runId,jobId}); await refresh(); }
    catch (e) { fail(e); }
  };
  const revealFile=(file:DeliveryFile)=>{
    if(file.revealHref)void api(file.revealHref.slice('/api/chat'.length),{}).catch(fail);
  };
  const openFile=(item:ChatDelivery)=>{
    const link=deliveryFile(item);
    if(link.revealHref&&link.preview!=='image')revealFile(link);
    else setFile(link);
  };
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!id || !alive.current) return;
    const version = ++fetchVersion.current;
    const query=new URLSearchParams({withPending:'1'});if(participantFilter)query.set('participant',participantFilter);if(around)query.set('around',around);
    const oldest = messagesRef.current[0]?.sequence;
    if (oldest) query.set("decisionsFrom", String(oldest));
    const data = await api<Snapshot>("/conversations/" + id + "?"+query,undefined,"GET",signal);
    if (signal?.aborted || !alive.current || version !== fetchVersion.current) return;
    const older = messagesRef.current.filter(
      (m) => m.sequence < (data.messages[0]?.sequence ?? Infinity),
    );
    const updates=new Map((data.earlierCards??[]).map(card=>[card.id,card]));
    const messages = [...older.map(m=>updates.has(m.id)?{...m,...updates.get(m.id)}:m), ...data.messages].map(m=>reactionWrites.current.has(m.id)?{...m,reactions:reactionWrites.current.get(m.id)!.reactions}:m);
    messagesRef.current = messages;
    // A history page can arrive while this refresh is in flight.
    const newlyLoadedRuns = new Set(older.filter(m => oldest == null || m.sequence < oldest).map(m => m.runId));
    setSnapshot(previous => {
      const decisions = new Map(data.decisions.map(q => [q.id, q]));
      if (previous?.conversation.id === id && newlyLoadedRuns.size) {
        for (const q of previous.decisions) {
          if (newlyLoadedRuns.has(q.runId) && !decisions.has(q.id)) decisions.set(q.id,q);
        }
      }
      const olderRuns=new Set(older.map(m=>m.runId));
      const cached=previous?.conversation.id===id?previous.approvals.filter(a=>olderRuns.has(a.runId) && a.state!=='pending'):[];
      const approvals=[...new Map([...cached,...data.approvals].map(a=>[a.id,a])).values()];
      const refreshedRuns=new Set(data.messages.map(m=>m.runId));
      if(data.run)refreshedRuns.add(data.run.id);
      const calls=previous?.conversation.id===id && data.conversation.executionMode==='direct'
        ? mergeCalls(previous.calls.filter(call=>olderRuns.has(call.runId) && !refreshedRuns.has(call.runId)),data.calls) : data.calls;
      const publicPlans=previous?.conversation.id===id && data.conversation.executionMode==='direct'
        ? mergeTodoHistory(previous.publicPlans,data.publicPlans,olderRuns,refreshedRuns) : data.publicPlans;
      return {...data, messages, calls, publicPlans, approvals, decisions:[...decisions.values()], hasMore:messages[0]?.sequence === 1 ? false : data.hasMore};
    });
    setLoading(false);
    const received=new Set(messages.flatMap(m=>m.clientMessageId?[m.clientMessageId]:[]));
    const saved = savedPending(id);
    const currentMessage = messages.findLast(m=>m.role==='user'&&m.runId===data.run?.id);
    if (currentMessage?.clientMessageId && (has(currentMessage.clientMessageId) || saved?.id===currentMessage.clientMessageId))
      submittedRun.current=currentMessage.runId;
    confirm(id,received);
    if (saved && received.has(saved.id)) {
      forgetPending(id,saved.id);
      if (read(draftKey(id)) === saved.text) write(draftKey(id), "");
    }
  }, [id, participantFilter, around, confirm, has, submittedRun]);
  async function controlRun(runId:string,action:'pause'|'resume'|'cancel'){
    setChangingRun(true)
    try{
      await api('/conversations/'+id+'/'+action,{runId})
      await refresh()
    }catch(error){
      setError(error instanceof ApiError?error.code:'run_control_failed')
      await refresh().catch(()=>setConnected(false))
    }finally{setChangingRun(false)}
  }
  async function stopRequest(){
    queuedEnter.current=null;
    if(stoppableRun){await controlRun(stoppableRun,'cancel');return}
    if(!stoppableMessage)return;
    setChangingRun(true);
    try{
      await p.sends.stopMessage(stoppableMessage.id,stoppableMessage.conversationId);
      if(id)await refresh();
    }catch(error){setError(error instanceof ApiError?error.code:'run_control_failed')}
    finally{setChangingRun(false)}
  }
  const refreshCurrent=useRef(refresh);refreshCurrent.current=refresh;
  useEffect(()=>{
    if(!id||!accepted||readonly||around)return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]);
    // The message is already accepted. The conversation stream and poll retry this read.
    void refreshCurrent.current(signal).catch(()=>{});
    return ()=>controller.abort();
  },[id,accepted,readonly,around]);
  useEffect(() => {
    alive.current = true;
    messagesRef.current=[];setLoading(!!id);setSnapshot(s=>s?{...s,messages:[]}:s);
    if (!id) {
      setConnected(true);
      return () => {
        alive.current = false;
      };
    }
    const lifetime = new AbortController();
    let source: EventSource | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1000, reads = 0;
    let failingSince: number | undefined;
    const stop = () => {
      lifetime.abort();
      clearTimeout(poll);
      clearTimeout(retry);
      source?.close();
    };
    const reset = () => {
      stop();
      clearChatDrafts();
      resetSends();
      restoredPending.current = null;
      window.dispatchEvent(new Event("roppo:chat-space"));
    };
    const load = async () => {
      if (lifetime.signal.aborted) return;
      clearTimeout(poll);
      const read = ++reads;
      const current = () => !lifetime.signal.aborted && read === reads;
      try {
        await refresh(AbortSignal.any([lifetime.signal,AbortSignal.timeout(5000)]));
        if (current()) {
          failingSince = undefined;
          setConnected(true);
        }
      } catch (e) {
        if (!current()) return;
        if (e instanceof ApiError && e.code === "conversation_reset") {
          reset();
        } else if (e instanceof ApiError && e.code === "conversation_missing") {
          stop();
          setLoading(false);
          setConnected(true);
          fail(e);
        } else {
          const now = performance.now();
          failingSince ??= now;
          if (now - failingSince >= 1500) {
            setConnected(false);
            setLoading(false);
          }
        }
      } finally {
        if (current()) poll = setTimeout(load, failingSince === undefined ? 8000 : 2000);
      }
    };
    const connect = () => {
      if (lifetime.signal.aborted) return;
      clearTimeout(retry);
      source?.close();
      const connection = new EventSource(
        "/api/chat/conversations/" + id + "/events",
      );
      source = connection;
      const active = () => !lifetime.signal.aborted && source === connection;
      const lost = () => {
        if (!active()) return;
        connection.close();
        source = undefined;
        retry = setTimeout(connect, retryDelay);
        retryDelay = Math.min(8000, retryDelay * 2);
        void load();
      };
      connection.onopen = () => {
        if (active()) {
          retryDelay = 1000;
          void load();
        }
      };
      connection.addEventListener("change", () => {
        if (active()) void load();
      });
      connection.addEventListener("reset", () => { if (active()) reset(); });
      connection.addEventListener("reconnect", lost);
      connection.onerror = lost;
    };
    const resume = () => {
      if (!source || source.readyState === EventSource.CLOSED) connect();
      void load();
    };
    const visible = () => { if (document.visibilityState === "visible") resume(); };
    resume();
    window.addEventListener("offline", load);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      fetchVersion.current++;
      stop();
      window.removeEventListener("offline", load);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, refresh, resetSends]);
  const blocks=groupWorkflow(snapshot,visibleMessages,display,participantFilter,showTranscriptDetails);

  const inlineAnswers = new Set<string>();
  for (const block of blocks.values()) {
    for (const item of block) {
      if (item.kind === 'question' && item.question.answerMessageId) inlineAnswers.add(item.question.answerMessageId);
    }
  }
  for (const message of visibleMessages) {
    if (message.decision?.answer && message.decision.replyRunId && !message.decision.closed)
      inlineAnswers.add('user:'+message.decision.replyRunId);
  }

  const awaitingReply = new Set(snapshot?.replyRunIds);
  if (run?.state==='queued'||run?.state==='running') awaitingReply.add(run.id);
  for (const message of snapshot?.messages ?? []) {
    if (message.role==='assistant' && !message.recipient && !message.commentary && !message.imageShare && message.opening!=='received') awaitingReply.delete(message.runId);
  }

  const runtime = useExternalStoreRuntime({
    isRunning: !readonly && !!reply,
    isLoading: loading,
    isSendDisabled: disabled||staleTeam,
    adapters:{attachments:attachmentAdapter,threadList:{threadId:id??'new'}},
    activeRunId: reply?.runId,
    messages: visibleMessages,
    convertMessage: (m): ThreadMessageLike => ({
      id: m.id,
      role: m.role,
      createdAt: new Date(m.createdAt),
      metadata: { custom: {
        workerPatchReceipt:m.workerPatchReceipt,workerReports:workerReports.get(m.id),
        readReceipt: m.role==='user' && !readonly && !around && awaitingReply.has(m.runId),
        commentary: m.commentary,assignment:m.handoff==='assignment',
        sharedImages: !!m.imageShare,
        linkFiles: m.role === 'assistant' ? snapshot?.deliveries.filter(file =>
          file.createdAt <= m.createdAt && (m.ticketId ? file.ticketId === m.ticketId : file.runId === m.runId)
        ) : undefined,
        recipient: showTranscriptDetails ? m.recipient : undefined, attachments: m.attachments, deliveries: m.deliveries,
        inlineAnswer:inlineAnswers.has(m.id) && around!==m.id && !m.attachments?.length && !m.skill, ticketId: m.ticketId, decision:m.decision, planProposal:m.planProposal, fileReview:m.fileReview && {...m.fileReview,name:m.text}, quote: m.quote, skill:m.skill, reactions: m.reactions, agentReactions: m.agentReactions,
      } },
      content: [{ type: "text", text: m.text }],
      ...(m.role === "assistant"
        ? {
            status:
              m.status === "streaming"
                ? { type: "running" }
                : m.status === "interrupted" || m.status === "failed"
                  ? {
                      type: "incomplete",
                      reason:
                        m.status === "interrupted" ? "cancelled" : "error",
                    }
                  : { type: "complete", reason: "stop" },
          }
        : {}),
    }),
    onNew: async (message) => {
      const text = message.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n")
        .trim();
      const files=message.attachments??[],attachments=files.map(a=>a.id),sentQuote=quoteCurrent.current;
      const sentSkill=skillCurrent.current??undefined;
      const planningId=planningDraftId.current||livePlan?.id;
      const startPlan=planDraftCurrent.current&&!planningId?true:undefined;
      if ((!text&&!attachments.length) || sending || readonly || readingTeam || staleTeam) return;
      if(!p.sends.begin({
        conversationId:id??uploadConversationId.current,files,quote:sentQuote,skill:sentSkill,teamName:pendingTeam?.name,
        input:{text,attachments,quote:quoteReference(sentQuote),skillId:sentSkill?.id,teamTemplate:pendingTeam?.source,startPlan,planningId,locale:navigator.language||lang,
          timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,openingLocale:lang},
      }))return;
      setError("");
      if(sentQuote)saveQuote(null);
      if(sentSkill)saveSkill(null);
      if(pendingTeam)saveTeamDraft(null);
      if(planDraftCurrent.current)savePlanDraft(false);
      clearDraftBinding();
      if(around)setAround(undefined);
      motion.latest();
    },
    hasEarlier: snapshot?.hasMore ?? false,
    onLoadEarlier: async () => {
      if (!id || !snapshot?.messages.length) return;
      const version=viewRef.current;
      const data = await api<Snapshot>(
        "/conversations/" +
          id +
          "/messages?before=" +
          snapshot.messages[0]!.sequence + (participantFilter ? "&participant="+encodeURIComponent(participantFilter) : ""),
      );
      if (!alive.current||version!==viewRef.current) return;
      const ids = new Set(messagesRef.current.map((m) => m.id));
      const messages = [
        ...data.messages.filter((m) => !ids.has(m.id)),
        ...messagesRef.current,
      ];
      messagesRef.current = messages;
      setSnapshot(s => {
        if (!s) return s;
        const direct=s.conversation.executionMode==='direct';
        const currentRuns=new Set(s.messages.map(message=>message.runId));
        if (s.run) currentRuns.add(s.run.id);
        const publicPlans=direct ? mergeTodoHistory(data.publicPlans,s.publicPlans,new Set(data.messages.map(message=>message.runId)),currentRuns) : s.publicPlans;
        return { ...s, messages, publicPlans, calls:direct?mergeCalls(data.calls,s.calls):s.calls,
          approvals:[...new Map([...data.approvals,...s.approvals].map(a=>[a.id,a])).values()],
          decisions:[...new Map([...data.decisions,...s.decisions].map(q=>[q.id,q])).values()], hasMore: data.hasMore };
      });
    },
  });
  const uploadsDisabled = configuring || readonly || !ready?.ready || !!snapshot?.conversation.archived ||
    loading || loadingAttachments || sending;
  const addAttachment=useCallback((file:File)=>runtime.thread.composer.addAttachment(file),[runtime]);
  useFilePaste(shellRef,!uploadsDisabled,addAttachment);
  const editOutgoing=async(messageId:string)=>{
    const composer=runtime.thread.composer;
    if(composer.getState().text.trim()||composer.getState().attachments.length||quoteCurrent.current||skillCurrent.current)return;
    const message=p.sends.edit(messageId);
    if(!message)return;
    composer.setText(message.input.text);
    saveQuote(message.quote);
    saveSkill(message.skill??null);
    if(message.input.teamTemplate&&message.teamName){
      saveTeamDraft({source:message.input.teamTemplate,name:message.teamName});
      // Editing a rejected request transfers ownership back to the composer.
      // Otherwise removing the file and refreshing would restore the old template.
      forgetPending(message.conversationId,message.id);
    }
    savePlanDraft(message.input.startPlan===true);
    planningDraftId.current=message.input.planningId??'';write(planBindingKey(id),planningDraftId.current);
    for(const file of message.files)await composer.addAttachment(file);
    if(message.error)setError(message.error);
    threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus();
  };
  useEffect(()=>{
    if(disabled||queuedEnter.current===null)return;
    const requested=queuedEnter.current;queuedEnter.current=null;
    if(runtime.thread.composer.getState().text===requested)runtime.thread.composer.send();
  },[disabled,runtime]);
  useEffect(()=>{
    if(!id)return;
    let active=true;
    api<{attachments:ChatAttachment[]}>("/conversations/"+id+"/attachments").then(async result=>{
      for(const file of result.attachments)if(active&&!hasAttachment(file.id)&&!runtime.thread.composer.getState().attachments.some(a=>a.id===file.id))await runtime.thread.composer.addAttachment(attachmentParts(file));
    }).catch(fail).finally(()=>{if(active)setLoadingAttachments(false)});
    return()=>{active=false};
  },[runtime,id,hasAttachment]);
  useEffect(() => {
    const saved=savedPending(id);
    restoredPending.current=saved&&!has(saved.id)?saved:null;
    runtime.thread.composer.setText(read(draftKey(id))||restoredPending.current?.text||'');
    return runtime.thread.composer.subscribe(() => {
      const composer=runtime.thread.composer.getState(),text=composer.text;write(draftKey(id),text);
      // The assistant runtime may clear the textarea before calling onNew.
      // Keep a planning draft bound until submission or an explicit clear in the editor.
      if((text.trim()||composer.attachments.length)&&activePlanId.current&&!planningDraftId.current){
        planningDraftId.current=activePlanId.current;write(planBindingKey(id),activePlanId.current);
      }
      setAttachmentBlocked(composer.attachments.some(a=>a.status.type==='running'||a.status.type==='incomplete'));
      if(uploadConversationId.current&&uploadConversationId.current!==id)write(draftKey(uploadConversationId.current),text);
    });
  }, [runtime, id, has]);
  useEffect(() => {
    const media = matchMedia("(max-width:800px)");
    const change = () => {
      setNarrow(media.matches);
      if (!media.matches) setMobileRailOpen(false);
      if (!media.matches) setMenu(false);
    };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    const saved = restoredPending.current;
    if (
      saved &&
      snapshot?.messages.some((m) => m.clientMessageId === saved.id)
    ) {
      restoredPending.current = null;
      if(JSON.stringify(quoteReference(quote)??null)===JSON.stringify(saved.quote??null))saveQuote(null);
      const restoredText=runtime.thread.composer.getState().text===saved.text;
      if(restoredText&&saved.skill&&skillCurrent.current?.id===saved.skill.id)saveSkill(null);
      if(restoredText&&saved.startPlan)savePlanDraft(false);
      if(saved.team&&teamDraft?.source===saved.team.source)saveTeamDraft(null);
      if(restoredText&&saved.planningId)clearDraftBinding();
      for(const [index,file] of [...runtime.thread.composer.getState().attachments.entries()].reverse())
        if(saved.attachments?.includes(file.id))void runtime.thread.composer.getAttachmentByIndex(index).remove();
      if (restoredText)
        runtime.thread.composer.setText("");
    }
  }, [snapshot, runtime]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
        if (narrow && !configuring && railOpen) {
          setRailOpen(false);
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-controls="workspace-rail"]')?.focus());
        } else if (menu) {
          closeNavigation();
        } else if (commitTrailOpen && !configuring && !(panel && panelOverlay)) {
          closeCommitTrail();
        } else if (panel && selectedTask && !configuring) {
          backToTasks();
        } else if (trayOpen && !configuring && !(panel && panelOverlay)) {
          closeTray();
        } else if (bench && !configuring) {
          closeBench();
        } else if (contextRevealed) {
          dismissContext();
        } else if (panel) {
          closePanel();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, railOpen, setRailOpen, menu, panel, bench, panelOverlay, closeNavigation, trayOpen, commitTrailOpen, configuring, selectedTask, contextRevealed]);
  useEffect(() => {
    if (narrow && !configuring && railOpen)
      document.querySelector<HTMLButtonElement>('#workspace-rail .ws-rail-top button')?.focus({preventScroll:true});
    if (narrow && menu)
      document
        .querySelector<HTMLElement>('#function-navigation button, #function-navigation a')
        ?.focus();
  }, [narrow, menu, configuring, railOpen]);
  const current = snapshot?.conversation;
  const pendingCards=snapshot?.conversation.id===id?(snapshot?.pendingCards??[]):[];
  const trayVisible=trayOpen&&!configuring&&!(panelOverlay&&panel);
  const trayView = useMemo(() => trayVisible ? { linkedItem, linkVisit } : null, [trayVisible, linkedItem, linkVisit]);
  const trayPresence = usePanelPresence<NonNullable<typeof trayView>, HTMLDivElement>(trayView, '#pending-tray');
  const displayedTray = trayPresence.view;
  const displayedPendingItem = displayedTray?.linkedItem;
  const commitTrailVisible=!!commitTrailOpen&&!configuring&&!(panelOverlay&&panel);
  const commitPresence=usePanelPresence<string,HTMLDivElement>(commitTrailVisible ? id??'new' : null,'#activity-tray');
  useEffect(()=>{
    if(commitTrailVisible)document.getElementById('activity-tray')?.focus({preventScroll:true});
  },[commitTrailVisible]);
  const hasTray=!!displayedTray || commitPresence.view!==null;
  useLayoutEffect(() => {
    const body=bodyRef.current, thread=threadRef.current;
    const readingAxis=thread?.querySelector('.transcript-inner');
    if (!hasTray || !body || !thread || !readingAxis) return;
    function measure() {
      if (!body || !readingAxis) return;
      const width=body.getBoundingClientRect().right-readingAxis.getBoundingClientRect().right;
      body.style.setProperty('--chat-tray-gutter',Math.max(0,width)+'px');
    }
    const observer=new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(thread);
    observer.observe(readingAxis);
    measure();
    return () => {observer.disconnect(); body.style.removeProperty('--chat-tray-gutter')};
  }, [hasTray]);
  const openCommitTrail=(origin:HTMLElement|null)=>{
    if(trayOpen)changeTray(false);
    if(panelOverlay&&panel)showPanel(false);
    commitOpener.current=origin;
    setCommitTrailOpen(true);
  };
  useEffect(()=>{
    if(linkedItem){
      closeCommitTrail(false);
      changeTray(true);
      if(panelOverlay&&panel)showPanel(false);
    }else if(previousLinkedItem.current){
      setTrayOpen(false);
      write('roppo.chat.pendingTray','closed');
    }
    previousLinkedItem.current=linkedItem;
  },[linkedItem]);
  const linkedCheckpoints=requestedItem?.conversation===id && requestedItem.checkpoints;
  useEffect(()=>{
    if (linkedCheckpoints) openBench('checkpoints');
  },[id,linkedCheckpoints]);
  async function forkCheckpoint(point:string,operationId:string) {
    const branch=await api<Snapshot['conversation']>('/conversations/'+id+'/checkpoints',{point,operationId});
    if (!alive.current) return;
    await openConversation(branch.id,branch.executionMode);
    requestAnimationFrame(()=>threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus({preventScroll:true}));
  }
  const toggleTray=()=>{
    linkOrigin.current=null;
    if(!trayVisible)closeCommitTrail(false);
    if(!trayVisible&&panelOverlay&&panel)showPanel(false);
    changeTray(!trayVisible);
    if(!trayVisible)requestAnimationFrame(()=>document.getElementById('pending-tray')?.focus({preventScroll:true}));
  };
  const selectAgent=(agentId:string)=>{locateRequest.current++;locateAfterLoad.current=null;setAround(undefined);setSelectedAgent(agentId);setContextCard('hidden')};
  function revealContext(opener?:HTMLElement|null) {
    if(surface==='direct'){
      openBench('context',undefined,undefined,opener);
      return;
    }
    if(panelOverlay&&trayOpen)changeTray(false);
    if(panelOverlay&&commitTrailOpen)closeCommitTrail(false);
    setSelectedTask(null);
    setBench(false);
    setBenchRequest(null);
    setBenchExpanded(false);
    if(!panel){
      panelOpener.current=threadRef.current?.querySelector<HTMLElement>('.composer-input')??null;
      setTeamTab('activity');
      setTeamPanelOpen(true);
    }
    setContextCard('revealed');
    requestAnimationFrame(()=>bodyRef.current?.querySelector('.team-tab-content')?.scrollTo({top:0,behavior:'instant'}));
  }
  function dismissContext() {
    setContextCard('hidden');
    restorePanelFocus(()=>panelOverlay
      ? bodyRef.current?.querySelector<HTMLElement>('#session-panel [role=tab][aria-selected=true]')
      : threadRef.current?.querySelector<HTMLElement>('.composer-input'));
  }
  function restorePanelFocus(target: () => HTMLElement | null | undefined) {
    const previous = document.activeElement;
    requestAnimationFrame(() => {
      if (document.activeElement === previous || document.activeElement === document.body)
        target()?.focus({preventScroll: true});
    });
  }
  function closePanel() {
    showPanel(false);
    restorePanelFocus(() => panelOpener.current?.isConnected ? panelOpener.current : teamButton.current);
  }
  function backToTasks() {
    setSelectedTask(null);
    restorePanelFocus(() => taskOpener.current?.isConnected ? taskOpener.current : document.getElementById('team-tab-activity'));
  }
  const readAgent=(agentId:string)=>{selectAgent(agentId);showPanel(false);requestAnimationFrame(()=>threadRef.current?.querySelector<HTMLElement>('.worker-readonly button,.composer-input')?.focus({preventScroll:true}))};
  const quoteMessage=(value:DraftQuote)=>{
    saveQuote(value);selectAgent(currentRouter.id);
    requestAnimationFrame(()=>threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus({preventScroll:true}));
  };
  const locateMessage=async(messageId:string)=>{
    const version=++locateRequest.current;
    locateAfterLoad.current=null;
    if(motion.locate(messageId))return;
    try{
      const data=await api<Snapshot>('/conversations/'+id+'?around='+encodeURIComponent(messageId));
      if(!alive.current||version!==locateRequest.current)return;
      const message=data.messages.find(m=>m.id===messageId);
      if(!message)throw new ApiError("message_missing");
      const participant=message.speaker?.kind==='worker'?message.speaker.id:message.recipient?.kind==='worker'?message.recipient.id:currentRouter.id;
      locateAfterLoad.current=messageId;
      if(display==='agents'||readonly)setSelectedAgent(participant);
      setAround(messageId);
    }catch(e){if(version===locateRequest.current)fail(e)}
  };
  const reactMessage=(messageId:string,emoji:string)=>{
    const previous=reactionWrites.current.get(messageId),message=messagesRef.current.find(m=>m.id===messageId);if(!message||!id)return;
    const reactions=new Set(previous?.reactions??message.reactions??[]),active=!reactions.has(emoji);
    if(active)reactions.add(emoji);else reactions.delete(emoji);
    const update={reactions:[...reactions],promise:Promise.resolve(message.reactions??[])};
    reactionWrites.current.set(messageId,update);
    messagesRef.current=messagesRef.current.map(m=>m.id===messageId?{...m,reactions:update.reactions}:m);
    setSnapshot(s=>s?{...s,messages:messagesRef.current}:s);
    update.promise=(previous?.promise??Promise.resolve(message.reactions??[])).then(async confirmed=>{
      try{confirmed=(await api<{reactions:string[]}>('/conversations/'+id+'/reactions',{messageId,emoji,active,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone})).reactions}catch{if(alive.current)setError('reaction_failed')}
      if(reactionWrites.current.get(messageId)===update){
        reactionWrites.current.delete(messageId);
        messagesRef.current=messagesRef.current.map(m=>m.id===messageId?{...m,reactions:confirmed}:m);
        if(alive.current){setSnapshot(s=>s?{...s,messages:messagesRef.current}:s);await refreshCurrent.current().catch(fail)}
      }
      return confirmed;
    });
  };
  const closeSchedules=()=>{
    history.replaceState(null,'',id?'/chat#conversation/'+id:'/chat');
    window.dispatchEvent(new Event('roppo:navigation'));
  };
  const changeSchedule=async(planId:string,expectedRevision:number,patch:ScheduleEdit)=>{
    try{await api('/conversations/'+id+'/schedules',{id:planId,expectedRevision,operationId:crypto.randomUUID(),...patch},'PATCH')}finally{await refresh()}
  };
  const latestMessages=()=>{locateRequest.current++;locateAfterLoad.current=null;if(around)setAround(undefined);motion.latest()};
  const startNewDirectThread = async (project?:string) => {
    if (switchingMode || sending) return;
    setSwitchingMode(true);
    setError('');
    try {
      const next = project
        ? await api<Snapshot['conversation']>('/projects', {sourceId:project}, 'POST')
        : await api<Snapshot['conversation']>('/conversations?mode=direct', {}, 'POST');
      if (next?.id) {
        await openConversation(next.id, 'direct');
        requestAnimationFrame(() => threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus());
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.code : 'conversation_missing');
    } finally {
      setSwitchingMode(false);
    }
  };
  const openRoppoHub = async () => {
    if (switchingMode || sending) return;
    setSwitchingMode(true);
    setError('');
    try {
      const existingTeam = threads.find((t) => t.executionMode !== 'direct' && !t.forkedFrom && !t.archived);
      if (existingTeam) {
        await openConversation(existingTeam.id, 'team');
      } else {
        setSurface('team');
        try {
          const nextSpace = await api<ChatSpace>('/space?mode=team', {}, 'POST');
          if (nextSpace.conversation?.id) {
            await openConversation(nextSpace.conversation.id, 'team');
            return;
          }
        } catch {
          // Host Router may not be started yet; still transition into the Roppo 24h Hub surface cleanly.
        }
        setSnapshot(null);
        messagesRef.current = [];
        navigate(null);
        history.replaceState(null, '', '/chat');
        await refreshList().catch(() => {});
      }
    } finally {
      setSwitchingMode(false);
    }
  };
  const taskMenuActions: ComposerMenuAction[] = [];
  if (!readonly && !snapshot?.conversation.archived) {
    if (canLoadTeam) taskMenuActions.push({
      id:'team-template', label:pendingTeam?L('Replace team template','更换团队模板'):L('Load team template','加载团队模板'),
      disabled:readingTeam||loadingAttachments, onChoose:()=>teamInput.current?.click(),
    });
    if (livePlan) {
      taskMenuActions.push({
        id:'cancel-plan', label:L('Cancel plan','取消规划'),
        onChoose:async () => {
          try {
            await api('/conversations/'+id+'/planning',{action:'cancel',planId:livePlan.id});
            savePlanDraft(false);
          } catch (error) {
            setError(error instanceof ApiError ? error.code : 'plan_closed');
          } finally {
            await refresh();
          }
        },
      });
    } else {
      if (run && (running || run.state==='paused' || run.waitingOnTask)) {
        const action = run.state==='paused' ? 'resume' : run.beforeWork ? 'pause' : 'cancel';
        const label = action==='resume' ? L('Resume task','继续任务') : action==='pause' ? L('Pause task','暂停任务') : L('Stop task','停止任务');
        taskMenuActions.push({id:'control-run', label, disabled:changingRun||run.state==='cancel_requested'||!connected, onChoose:()=>void controlRun(run.id,action)});
      }
      for (const task of snapshot?.pausedTasks ?? []) {
        if (task.id !== run?.id) {
          taskMenuActions.push({id:'resume-'+task.id, label:L('Resume '+task.title,'继续 '+task.title), disabled:changingRun||!connected, onChoose:()=>void controlRun(task.id,'resume')});
        }
      }
    }
  }
  const selectThread = (targetId: string) => {
    const thread=threads.find(t=>t.id===targetId);
    if (thread && targetId!==id) void openConversation(targetId,thread.executionMode??'team');
  };
  return (
    <Context.Provider
      value={{
        lang,
        L,
        workers,
        openFile,openWorkspaceReference:(source,opener)=>openBench('file',undefined,undefined,opener,source),
        previewFile:setFile,openAgent:readAgent,inspectDiff:target=>openBench('diff',target),
        arrivals:arrivals.current,
      }}
    >
      <WorkflowProvider value={{L,blocks,readonly:readonly||!!snapshot?.conversation.archived,conversation:id??'',pendingIds:new Set(pendingCards.map(c=>c.id)),actor:id=>participants.find(p=>p.id===id)?.label??id,thinking:item=><ThinkingCalls item={item}/>,
        planning,changingRun,stopBackground:runId=>controlRun(runId,'cancel'),
        revealAssistant:(runId,id,opener)=>{
          openBench('branches',undefined,undefined,opener);
          setBranchTarget({runId,id});
        },
        confirmPlan:async messageId=>{try{await api('/conversations/'+id+'/planning',{action:'confirm',messageId});motion.latest()}finally{await refresh()}},
        revisePlan:()=>threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus(),
        decide:async(messageId,answer)=>{try{await api('/conversations/'+id+'/decisions',{messageId,answer,locale:navigator.language||lang,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone});if(trayVisible&&matchMedia('(max-width:600px)').matches)closeTray()}finally{await refresh()}},
        answerWorker:body=>api('/conversations/'+id+'/decisions',body),refresh,
        answerHarnessCard:body=>api('/conversations/'+id+'/harness-cards',body),
        readDraft:(messageId)=>api('/conversations/'+id+'/file-reviews?message='+encodeURIComponent(messageId)),
        reviewFile:async(messageId,state)=>{try{await api('/conversations/'+id+'/file-reviews',{messageId,state});closeTray()}finally{await refresh()}},
        authorize:async(request,value)=>{try{await api('/conversations/'+id+'/approvals',{id:request,value});if(typeof value==='string'||matchMedia('(max-width:600px)').matches)closeTray()}finally{await refresh()}}
      }}><AssistantRuntimeProvider runtime={runtime}>
        <InteractionProvider L={L} messages={snapshot?.messages??[]} reply={quoteMessage} react={reactMessage} locate={messageId=>void locateMessage(messageId)}>
        <ComposerPrimitive.AttachmentDropzone asChild disabled={uploadsDisabled}>
        <div ref={shellRef}
          className={
            "chat-shell studio-shell" +
            (menu ? " menu-open" : "") +
            (displayedSession ? " team-open" : "") +
            (configuring && navExpanded ? " functions-expanded" : "") +
            (configuring ? " management-mode" : " floating-chat") +
            (!configuring && railOpen ? " workspace-rail-open" : "") +
            (!configuring && isDirect ? " direct-harness-mode" : "") +
            (display === "group" ? " conversation-list-hidden" : "")
          }
        >
          <a className="skip-link" href="#conversation">
            {configuring
              ? L("Skip to content", "跳转到内容")
              : L("Skip to conversation", "跳转到对话")}
          </a>
          {!configuring && (
            <WorkspaceRail
              L={L}
              open={railOpen}
              mobile={narrow}
              onCollapse={() => setRailOpen(false)}
              activeMode={isDirect ? 'direct' : 'team'}
              activeId={id}
              threads={threads}
              switching={switchingMode}
              user={boot?.user?.displayName || L('Local account', '本地账户')}
              onNewDirectThread={project => void startNewDirectThread(project)}
              onListProjects={() => api<DirectProject[]>('/projects')}
              onOpenRoppoHub={() => void openRoppoHub()}
              onSelectThread={selectThread}
              onRenameThread={async (target, title) => {
                const conversation = await p.renameThread(target, title);
                setSnapshot(current => current?.conversation.id === target ? {...current, conversation} : current);
              }}
              onDeleteThread={p.deleteThread}
            />
          )}
          {!configuring && narrow && railOpen ? (
            <button
              className="nav-scrim"
              aria-label={L("Close sidebar", "关闭边栏")}
              onClick={() => setRailOpen(false)}
            />
          ) : null}
          {configuring && <StudioRail L={L} hash={hash} expanded={navExpanded} expand={setNavExpanded}
            mobile={narrow} open={menu} close={closeNavigation}
            views={views.map(v=>({id:v.id,label:v.label[lang]}))}
            user={boot?.user?.displayName || L("Local account","本地账户")}/>}
          {configuring && menu ? (
            <button
              className="nav-scrim"
              aria-label={L("Close navigation", "关闭导航")}
              onClick={closeNavigation}
            />
          ) : null}
          <main
            className="chat-main"
            data-settings-view={configuring ? hash : undefined}
            id="conversation"
            tabIndex={-1}
            inert={narrow && (configuring ? menu : railOpen)}
          >
            {configuring ? <header className="chat-header">
              <button
                className="icon-button mobile-menu"
                ref={menuButton}
                onClick={() => setMenu(true)}
                aria-label={L("Open navigation", "打开导航")}
                aria-expanded={menu}
                aria-controls="function-navigation"
              >
                <Menu size={20} />
              </button>
              <nav className="studio-breadcrumb" aria-label={L("Breadcrumb", "面包屑导航")}>
                <a href="/configure#general">{L("Settings","设置")}</a><ChevronRight size={14} aria-hidden="true"/>
                <span>{pageGroup}</span><ChevronRight size={14} aria-hidden="true"/>
                {workspacePage && <><a href="/configure#workspace">{L("Workspace & system","工作区与环境")}</a><ChevronRight size={14} aria-hidden="true"/></>}
                {hash === "advanced/chat" && <><a href="/configure#general">{L("General", "通用")}</a><ChevronRight size={14} aria-hidden="true"/></>}
                <strong>{pageTitle}</strong>
              </nav>
            </header> : null}
            <SwitchView scope="page"><div className="workspace-page-stage" data-route={route}>
            {workspaceIndex && <WorkspaceSettings L={L}/>}
            {devicesRoute && <Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading devices…","正在读取设备…")}</div>}><DeviceSettings L={L}/></Suspense>}
            {general?<General onDisplayChange={p.setDisplay} openWorkspaces={()=>{history.pushState(null,"","/configure#advanced/host");window.dispatchEvent(new Event("roppo:navigation"));setPickerRequest(v=>v+1)}} lang={lang} setLang={setLang} display={display} L={L}
              detailMode={p.detailMode} onDetailModeChange={p.saveDetailMode}
              progressMode={p.progressMode} onProgressModeChange={p.saveProgressMode}
              sendShortcut={p.sendShortcut} onSendShortcutChange={p.saveSendShortcut}
              onPersonalize={p.openPersonalization?()=>p.openPersonalization?.('edit'):undefined}/>:null}
            {workView && <div className="general-scroll roppo-ui"><Suspense fallback={<p role="status">{L('Loading…','正在读取…')}</p>}><WorkspaceTransportOwner language={lang}>
              {hash==='attention'?<WorkInbox language={lang} L={L}/>:hash==='methods'?<MethodLibrary language={lang} L={L}/>:hash==='worker-templates'?<WorkerTemplates language={lang}/>:<TaskProgress key={hash} language={lang} L={L} requested={hash.split('/')[1]??''}/>}
            </WorkspaceTransportOwner></Suspense></div>}
            {appearance && <Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading appearance…", "正在读取外观设置…")}</div>}><AppearanceSettings L={L}/></Suspense>}
            {marketRoute?<Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading plugins…","正在加载插件…")}</div>}><PluginMarketplace route={hash} language={lang}/></Suspense>:null}
            {connectorsRoute?<Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading connectors…","正在读取连接器…")}</div>}><ConnectorsWorkspace key={hash} language={lang} initialTab={hash.startsWith('connectors/apps')?'apps':hash==='connectors/access'?'connected':'available'}/></Suspense>:null}
            {automationRoute?<Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading automations…","正在加载自动化…")}</div>}><AutomationWorkspace language={lang}/></Suspense>:null}
            {usageStatisticsRoute && <Suspense fallback={<div className="workspace-view-placeholder" role="status">{L("Loading usage statistics…", "正在读取使用统计…")}</div>}>
              <UsageStatisticsPage language={lang}/>
            </Suspense>}
            <Configuration
              visible={configuring&&!workView&&!general&&!appearance&&!workspaceIndex&&!automationRoute&&!devicesRoute&&!connectorsRoute&&!usageStatisticsRoute&&!pluginId&&(!marketRoute||marketTools)}
              route={route}
              language={lang}
              pickerRequest={pickerRequest}
            />
            {pluginId?<WorkspaceView key={pluginId} id={pluginId} view={currentView} dark={dark} language={lang}/>:null}
            <div
              ref={bodyRef}
              className={
                "conversation-body" + (panelOverlay ? " panel-overlay" : "")
              }
              hidden={configuring}
            >
              <div className="conversation-lane" inert={!!bench && (panelOverlay||benchExpanded)}>
                {isDirect ? (
                  <header className="dh-topbar">
                    <div className="dh-topbar-start">
                      {!railOpen && (
                        <button
                          type="button"
                          className="icon-button ah-chat-float-btn"
                          aria-controls="workspace-rail"
                          aria-expanded={railOpen}
                          aria-label={L('Open workspace sidebar', '展开工作台边栏')}
                          title={L('Open workspace sidebar', '展开工作台边栏')}
                          onClick={() => setRailOpen(true)}
                        >
                          <PanelLeftOpen size={18} />
                        </button>
                      )}
                      <strong className="dh-topbar-title">
                        {snapshot?.conversation.title?.trim() || threads.find(t=>t.id===id)?.title || L('New thread', '新线程')}
                      </strong>
                      {snapshot?.conversation.project && (
                        <span className="dh-project-pill">
                          <FolderCode size={12} aria-hidden="true" />
                          <span>{snapshot.conversation.project}</span>
                        </span>
                      )}
                    </div>
                    <ChatFloatEndToolbar
                      inline
                      L={L}
                      trayButtonRef={trayButton}
                      commitButtonRef={commitButton}
                      workbenchButtonRef={teamButton}
                      trayVisible={trayVisible}
                      commitTrailVisible={commitTrailVisible}
                      workbenchOpen={!!bench}
                      pendingCount={pendingCards.length}
                      onToggleTray={toggleTray}
                      onToggleCommits={() => (commitTrailVisible ? closeCommitTrail() : openCommitTrail(commitButton.current))}
                      onToggleWorkbench={() => (bench ? closeBench() : openBench())}
                    />
                  </header>
                ) : (
                  <>
                    <ChatFloatStartToolbar
                      L={L}
                      display={display}
                      participants={participants}
                      selectedId={selected.id}
                      onSelectAgent={readAgent}
                      showRailExpand={!railOpen}
                      onExpandRail={() => setRailOpen(true)}
                    />
                    <ChatCompanion
                      actor={companionActor}
                      status={companionStatus(snapshot, L, {
                        participantId: companionActor.kind === 'worker' ? companionActor.id : undefined,
                        connected, sending, loading: loading && !localMessages.length,
                      })}
                      offer={offer}
                      openFile={item=>setFile(deliveryFile(item))}
                      panelOpen={panel}
                      visible={!configuring}
                      event={handoff.event}
                      onFinish={handoff.finish}
                      L={L}
                      onOpen={() => showPanel(!panel)}
                    />
                    <ChatFloatEndToolbar
                      L={L}
                      trayButtonRef={trayButton}
                      commitButtonRef={commitButton}
                      workbenchButtonRef={teamButton}
                      trayVisible={trayVisible}
                      commitTrailVisible={commitTrailVisible}
                      workbenchOpen={!!bench}
                      pendingCount={pendingCards.length}
                      onToggleTray={toggleTray}
                      onToggleCommits={() => (commitTrailVisible ? closeCommitTrail() : openCommitTrail(commitButton.current))}
                      onToggleWorkbench={() => (bench ? closeBench() : openBench())}
                    />
                  </>
                )}
                <ThreadPrimitive.Root
                  onClickCapture={event=>{
                    const target=event.target;
                    if(!(target instanceof Element)||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
                    const link=target.closest<HTMLAnchorElement>('a.pending-action-link');
                    if(link){linkOrigin.current=link;setLinkVisit(n=>n+1);changeTray(true)}
                  }}
                  ref={threadRef}
                  className="thread"
                  data-welcome={welcome || undefined}
                  inert={panelOverlay && panel}
                >
                  <ThreadPrimitive.Viewport className="transcript" autoScroll={false} scrollToBottomOnRunStart={false} scrollToBottomOnInitialize={false} scrollToBottomOnThreadSwitch={false}>
                    <div className="transcript-inner">
                      <ThreadPrimitive.LoadEarlier className="load-earlier">
                        {L("Load earlier messages", "加载更早的消息")}
                      </ThreadPrimitive.LoadEarlier>
                      {loading && !localMessages.length ? (
                        <div className="loading" role="status">
                          <LoaderCircle size={22} className="spin" />
                          {L("Loading conversation", "正在加载会话")}
                        </div>
                      ) : null}
                      {snapshot?.conversation.forkedFrom&&<CheckpointOrigin key={id} load={loadOrigin} open={openConversation} L={L}/>}
                      {!loading&&!snapshot?.conversation.forkedFrom&&!localMessages.length&&<ThreadPrimitive.Empty>
                        {firstChat && !isDirect ? <Suspense fallback={null}>
                          <FirstChatWelcome L={L} start={()=>p.openPersonalization?.('first')} skip={p.skipPersonalization}/>
                        </Suspense> : readonly ? (
                          <div className="empty-state">
                            <AgentAvatar id={selected.id} kind="worker" size={64}/>
                            <h1>{L("No collaboration messages yet", "暂无协作消息")}</h1>
                          </div>
                        ) : (
                          <div className={'empty-state' + (isDirect ? ' dh-empty-state' : '')}>
                            <StarterActionsBar
                              greeting={
                                isDirect
                                  ? p.preferences?.name
                                    ? L("Let's build, " + p.preferences.name, p.preferences.name + "，开始今天的任务吧")
                                    : L("Let's build", "今天想构建什么？")
                                  : p.preferences?.name
                                    ? L("What shall we work on, " + p.preferences.name + "?", p.preferences.name + "，今天想做什么？")
                                    : L("What shall we work on?", "今天想做什么？")
                              }
                              items={
                                isDirect
                                  ? [
                                      { Icon: FolderCode, label: L("Explore project", "了解项目结构"), text: L("Read this project and explain its architecture and where to start.", "阅读当前项目代码，帮我梳理目录结构与核心入口。") },
                                      { Icon: Terminal, label: L("Fix & verify", "定位并修复问题"), text: L("Run tests, diagnose any failures, and apply a verified fix.", "运行项目测试，定位问题并给出已验证的修复方案。") },
                                      { Icon: FileText, label: L("Review changes", "审查未提交改动"), text: L("Review my uncommitted git changes and highlight any risks.", "审查当前未提交的改动，指出潜在风险与优化建议。") },
                                    ]
                                  : [
                                      preferenceStarter
                                        ? { Icon: ListChecks, label: preferenceStarter.starter, text: preferenceStarter.prompt }
                                        : { Icon: ListChecks, label: L("Make a checklist", "整理清单"), text: L("Prepare a launch checklist grouped by owner.", "把发布前的检查项按负责人整理成一份清单。") },
                                      { Icon: UsersRound, label: L("Meet the team", "查看分工"), text: L("Which Agents are in this workspace and what can they do?", "我的团队里有哪些 Agent？各自负责什么？") },
                                      { Icon: FileText, label: L("Draft a brief", "起草简报"), text: L("Draft a short progress brief for this release.", "帮我起草一份发布进度简报。") },
                                    ]
                              }
                              onSelect={(text) => {
                                runtime.thread.composer.setText(text);
                                threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus();
                              }}
                            />
                          </div>
                        )}
                      </ThreadPrimitive.Empty>}
                      <ThreadPrimitive.Messages
                        components={{ UserMessage, AssistantMessage }}
                      />
                      {localMessages.map(message=><OutgoingBubble key={message.id} message={message} draftHasContext={!!quote||!!skill}
                        retry={()=>p.sends.retry(message.id)} edit={()=>void editOutgoing(message.id).catch(fail)}/>)}
                      <WorkflowCards anchor="pending"/>
                      {unansweredFailure && <p className="turn-error-notice" role="alert">
                        {L('This request could not be completed. You can continue the conversation here.', '这次请求未能完成，你可以在这里继续对话。')}
                      </p>}
                    </div>
                  </ThreadPrimitive.Viewport>
                  <div className="composer-area">
                    <button type="button" className="scroll-bottom" data-visible={!motion.atBottom||!!around} tabIndex={!motion.atBottom||around?0:-1} aria-hidden={motion.atBottom&&!around} aria-label={L("Scroll to latest", "回到最新消息")} onClick={latestMessages}>
                      <ArrowDown size={16}/>{motion.unread?<span>{L('New messages','有新消息')}</span>:around?<span>{L('Back to latest','回到最新')}</span>:null}
                    </button>
                    {error ? (
                      <ErrorNotice code={error} clear={() => setError("")} />
                    ) : null}
                    {!connected ? (
                      <div className="connection-state" role="status">
                        <RefreshCw size={14} />
                        {L(
                          "Can’t update the conversation. Reconnecting…",
                          "暂时无法更新对话，正在重连…",
                        )}
                      </div>
                    ) : null}
                    <Readiness ready={ready} />
                    {staleTeam&&!error&&<p role="alert" className="chat-send-status">
                      {L('Remove the template or load it in a new normal chat.', '请移除模板，或在新建的普通会话里加载。')}
                    </p>}
                    {livePlan?.state==='failed'&&!readonly&&<p className="chat-send-status" role="alert">
                      {L('Planning was interrupted. Send a message to try again.','方案生成中断，可发送消息重试。')}
                    </p>}
                    {readonly ? <div className="composer worker-readonly"><textarea disabled rows={1} aria-label={L("Message "+currentRouter.label+" to continue", "请与 "+currentRouter.label+" 对话")} placeholder={L("Message "+currentRouter.label+" to continue", "请与 "+currentRouter.label+" 对话")}/><button onClick={()=>selectAgent(currentRouter.id)}>{L("Message "+currentRouter.label, "前往 "+currentRouter.label)}</button></div> : <ComposerPrimitive.Root className="composer">
                      {canLoadTeam&&<input key={id} ref={teamInput} type="file" hidden accept=".yaml,.yml,.json"
                        aria-label={L('Choose team template','选择团队模板')} onChange={event=>{
                          const file=event.currentTarget.files?.[0];
                          event.currentTarget.value='';
                          if(file)void chooseTeam(file);
                        }}/>}
                      {(activeTeam||pendingTeam)&&<div className="composer-skill composer-team">
                        <UsersRound size={14} aria-hidden="true"/>
                        <span title={pendingTeam?.name??activeTeam?.name}>{L('Team','团队')} · {pendingTeam?.name??activeTeam?.name}</span>
                        {pendingTeam&&<button type="button" aria-label={L('Remove team template','移除团队模板')} onClick={()=>{
                          saveTeamDraft(null);
                          const saved=savedPending(id);
                          if(saved?.team&&!p.sends.has(saved.id))forgetPending(id,saved.id);
                          if(error.startsWith('team_template_'))setError('');
                          threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus();
                        }}><X size={13}/></button>}
                      </div>}
                      <QuotePreview quote={quote} L={L} onClear={()=>saveQuote(null)}/>
                      <div className="composer-attachments"><ComposerPrimitive.Attachments components={{Attachment:ComposerAttachment}}/></div>
                      <ComposerControls visible={!configuring} L={L} sendShortcut={p.sendShortcut} sending={outstanding?.stage==='sending'} router={isDirect ? L('Direct agent', 'Roppo') : currentRouter.label}
                        stopRequest={stoppableRun||stoppableMessage ? {pending:changingRun || (stoppableRun===run?.id && run?.state==='cancel_requested'),onClick:()=>void stopRequest()} : undefined}
                        directModelPicker={isDirect ? ({close,back,saving}) => (
                          <DirectModelPicker L={L} backend={ready?.backend} model={ready?.model}
                            load={loadDirectModels} onClose={close} onBack={back} onSaving={saving}
                            onSaved={id ? refresh : p.refreshReady}
                            save={async ({backend:backendId, model, effort}) => {
                              const target = id ?? await uploadConversation.current;
                              const next = await api<Snapshot['conversation']>(target ? '/conversations/' + target + '/model' : '/direct-models', {backendId,model,effort}, 'POST');
                              if (!id) carryInitialDraft(next.id);
                              if (next.id !== id) {close(); await openConversation(next.id, 'direct')}
                              return next;
                            }}
                          />
                        ) : undefined}
                        extraActions={taskMenuActions}
                        model={ready?.model || ready?.backend} modelBackend={ready?.backend} mode={p.approvalMode} usage={usage}
                        loadSkills={loadSkills} skill={skill} onSkillChange={saveSkill}
                        loadReferences={id ? loadReferences : undefined} onReference={quoteMessage}
                        planDraft={planDraft} onPlanDraft={(pendingTeam||readingTeam)&&!planDraft?undefined:savePlanDraft} planning={!!livePlan}
                        onDraftCleared={clearDraftBinding}
                        uploadDisabled={uploadsDisabled}
                        onContext={revealContext}
                        onUsageOpen={() => setUsageRefresh(value => value + 1)}
                        onCommitTrail={openCommitTrail} onCheckpoints={()=>openBench('checkpoints')} onOpenDiff={() => openBench('diff')} saveMode={p.saveApprovalMode}
                        onModelSaved={id ? refresh : p.refreshReady}
                        onEnter={text => {
                          if ((sending || loading || loadingAttachments || readingTeam) && text.trim()) { queuedEnter.current = text; return }
                          runtime.thread.composer.send();
                        }}/>
                    </ComposerPrimitive.Root>}
                  </div>
                </ThreadPrimitive.Root>
              </div>
              {displayedTray&&<div ref={trayPresence.ref} className="tray-presence" data-closing={trayPresence.closing||undefined}
                inert={trayPresence.closing} aria-hidden={trayPresence.closing||undefined}>
                <button type="button" className="pending-backdrop" tabIndex={-1} aria-label={L('Close pending panel','关闭待处理面板')} onClick={closeTray}/>
                <PendingTray key={(id??'')+':'+displayedTray.linkVisit} read={readHistory} clearSelection={clearSelection}
                cards={pendingCards} selectedId={displayedPendingItem} loading={!!id && (loading || snapshot?.conversation.id !== id)} close={closeTray}/></div>}
              {commitPresence.view!==null&&<div ref={commitPresence.ref} className="tray-presence"
                data-closing={commitPresence.closing||undefined} inert={commitPresence.closing} aria-hidden={commitPresence.closing||undefined}>
                <button type="button" className="pending-backdrop" tabIndex={-1} aria-label={L('Close panel','关闭面板')} onClick={()=>closeCommitTrail()}/>
                <ChatTray id="activity-tray" heading={L('Commit trail','提交轨迹')} icon={<GitCommitHorizontal size={17}/>}
                  closeLabel={L('Close commit trail','关闭提交轨迹')} close={()=>closeCommitTrail()}>
                  <CommitTrailPanel key={id} load={loadCommitHistory} active={!commitPresence.closing} L={L} locale={lang}/>
                </ChatTray>
              </div>}
              {!configuring&&<WorkspaceWorkbenchCard key={id??'new'} open={bench} request={benchRequest} requestHandled={()=>setBenchRequest(null)} conversation={id??undefined} reports={workbenchReports} overlay={panelOverlay} wordPreviews={snapshot?.wordPreviews}
                quoteTerminal={value=>{
                  const draft=runtime.thread.composer, current=draft.getState().text;
                  draft.setText((current ? current+'\n\n' : '')+value.trimEnd().split('\n').map(line=>'> '+line).join('\n')+'\n\n');
                  if(panelOverlay)closeBench();
                  requestAnimationFrame(()=>threadRef.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus());
                }}
                checkpoints={{load:loadCheckpoints, fork:forkCheckpoint, open:openConversation, revision:snapshot, lang}}
                sessionTools={isDirect ? {
                  branches:active=>active && <Suspense fallback={null}>
                    <AgentBranches key={branchRunId} assistants={branchAssistants} calls={snapshot?.calls}
                      target={branchTarget?.runId===branchRunId ? branchTarget : undefined}
                      revealMember={(runId,id)=>setBranchTarget({runId,id})}
                      start={branchStart} end={branchCall?.endedAt}
                      running={branchRunning} leadRunning={branchLeadRunning}
                      loadTeam={loadTimelineContext}
                      teamRevision={[teamUsageRevision,branchUsage?.id,branchUsage?.usageRevision,branchRunning].join('|')} L={L}
                      onStop={branchRunId && branchRunning && !readonly && !snapshot?.conversation.archived
                        ?jobId=>stopAssistant(branchRunId,jobId):undefined}/>
                  </Suspense>,
                  context:active=><ContextUsageInspector conversation={id??undefined} current={usage} L={L} direct focusOnReveal={false}
                    loadTeam={id&&active?loadTeamContext:undefined} teamRevision={teamUsageRevision}/>,
                  commits:active=><CommitTrailPanel conversation={id??undefined} load={loadCommitHistory} active={active} L={L} locale={lang}/>,
                }:undefined}
                expanded={benchExpanded} setExpanded={setBenchExpanded} close={closeBench} createConversation={openFirstBrowser} L={L}/>}
              {displayedSession && <aside ref={sessionPresence.ref} id="session-panel" aria-label={L('Session panel', '会话面板')}
                data-closing={sessionPresence.closing||undefined} inert={sessionPresence.closing} aria-hidden={sessionPresence.closing||undefined}
                className="session-panel chat-inspector team-drawer task-drawer">
                <SidebarSeparator pane="panel" controls="session-panel" label={L("Session panel","会话面板")}/>
                <div className="task-drawer-stack">
                  <div className="task-drawer-layer task-overview-layer" data-inactive={!!shownTask||undefined} inert={!!shownTask} aria-hidden={!!shownTask||undefined}>
                  <TeamOverview active={!sessionPresence.closing} snapshot={snapshot} participants={participants} routerLabel={currentRouter.label} lang={lang} L={L}
                  heartbeat={<HeartbeatCard lang={lang} L={L} read={readHeartbeat} change={changeHeartbeat}/>}
                  tab={displayedSession.contextCard==='revealed'?'activity':displayedSession.tab}
                  focusOnOpen={displayedSession.contextCard!=='revealed'}
                  setTab={tab=>{
                    if(contextRevealed&&tab!=='activity')setContextCard('shown');
                    setTeamTab(tab);
                  }}
                  close={closePanel} select={readAgent} openFile={openFile}
                  browsers={<BrowserPanel L={L} conversationId={id??undefined} routerLabel={teamName(currentRouter.label)}
                    openInWorkbench={browser=>openBench('browser',undefined,browser)} createConversation={openFirstBrowser}/>}
                  openTask={id ? (activity,source)=>{
                    taskOpener.current=source;
                    if(contextRevealed)setContextCard('shown');
                    setSelectedTask(activity.id);
                  } : undefined}
                  cards={!readonly&&displayedSession.contextCard!=='hidden'&&<ContextUsageInspector key={id??'new'}
                    conversation={id??undefined} current={usage} L={L} focusOnReveal={panelOverlay&&displayedSession.contextCard==='revealed'}
                    loadTeam={id?loadTeamContext:undefined} teamRevision={teamUsageRevision} direct={surface === 'direct'}
                    workerLabel={workerId=>workers.find(worker=>worker.id===workerId)?.label} taskLabel={ticketId=>snapshot?.tasks.find(task=>task.id===ticketId)?.title}
                    onClose={dismissContext}/>}
                  locateMessage={messageId=>{if(panelOverlay)showPanel(false);requestAnimationFrame(()=>void locateMessage(messageId))}}
                  changeSchedule={changeSchedule}
                  />
                  </div>
                  {id && taskPresence.view && <Suspense fallback={<div className="task-drawer-layer task-run-scroll"><p className="task-run-note" role="status">{L('Loading task history…','正在读取任务记录…')}</p></div>}>
                    <TaskDetail key={taskPresence.view} id={taskPresence.view} load={loadTask} retryAcceptance={retryAcceptance} closeExpiredReview={closeExpiredReview}
                    active={!sessionPresence.closing&&!taskPresence.closing} closing={taskPresence.closing}
                    layerRef={taskPresence.ref} back={backToTasks} close={closePanel} locale={lang} L={L} selectAgent={readAgent}
                    agentName={id=>id ? participants.find(agent=>agent.id===id)?.label??id : teamName(currentRouter.label)}/>
                  </Suspense>}
                </div>
              </aside>}
            </div>
            </div></SwitchView>
          </main>
        </div>
        </ComposerPrimitive.AttachmentDropzone>
        <Dialog open={route==='/chat#schedules'} onClose={closeSchedules} title={L('Scheduled tasks','定时任务')} closeLabel={L('Close','关闭')}>
          {route==='/chat#schedules'&&<SessionSchedules {...{snapshot,lang,L,changeSchedule,openFile}} locateMessage={message=>{closeSchedules();void locateMessage(message)}}
            heartbeat={<HeartbeatCard lang={lang} L={L} read={readHeartbeat} change={changeHeartbeat}/>}/>}
        </Dialog>
        {file?<DeliveryFileViewer key={file.href} file={file} L={L} onClose={()=>setFile(null)} onReveal={file.revealHref?()=>revealFile(file):undefined}/>:null}
        </InteractionProvider>
      </AssistantRuntimeProvider></WorkflowProvider>
    </Context.Provider>
  );
}
if (location.pathname === '/' && !location.search && !location.hash) history.replaceState(history.state, '', '/chat');
const slackSearchId = location.pathname === '/chat' ? new URLSearchParams(location.search).get('slack-search') : null;
const SlackSearchPage = lazy(() => import('./slack-live-search.tsx'));
createRoot(document.getElementById("root")!).render(slackSearchId === null ? <App /> : <Suspense><SlackSearchPage id={slackSearchId}/></Suspense>);
