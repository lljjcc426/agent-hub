import type { Approval, Choice, HarnessCard, PlanMessage, Planning } from './request-cards';
export type { Approval, Choice, HarnessCard, Planning } from './request-cards';
import type { ApprovalMode, CheckpointRecord, ContextUsageSnapshot, ModelConnection, ReasoningEffort } from '../data/harness';
import type { LeadCall, TimelineAssistant } from '../components/preserved/timeline-types';
import type { PreservedToolCall } from '../components/preserved/ThinkingActivityCard';
import type { TodoPlan } from '../../../shared/todo-model';

export interface Conversation {
  id: string;
  agentName?: string;
  agentAppearance?: ChatPreferences['appearance'];
  agentAppearanceSynced?: true;
  title: string;
  titleEdited?: true;
  preview?: string;
  team?: { id: string; name: string };
  executionMode: 'direct' | 'team';
  project?: string;
  workspace?: string;
  backend?: string;
  model?: string;
  effort?: ReasoningEffort | null;
  reasoningControl?: true | number;
  sequence: number;
  updatedAt: number;
  createdAt: number;
  archived?: boolean;
  forkedFrom?: { conversation: string; point: string };
}

export interface ModelEntry {
  backend: string;
  label: string;
  model?: string;
  selected?: { model?: string; effort?: ReasoningEffort | null; contextWindow?: number | null };
}
export type Effort = ModelConnection['models'][number]['efforts'][number];
export interface ProjectEntry {
  id: string;
  label?: string;
  cwd: string;
  sandbox?: 'read-only' | 'workspace-write';
}
export interface ChatPreferences {
  name: string;
  purpose: 'general' | 'writing' | 'research' | 'coding' | 'planning';
  appearance: import('../../../../src/roppo-palette.ts').RoppoSkin;
  style: 'warm' | 'direct' | 'detailed';
}
export interface ChatPersonalization {
  revision: number;
  preferences?: ChatPreferences;
}

export interface Bootstrap {
  conversations: Conversation[];
  roppoRooms?: boolean;
  preferredId?: string;
  approvalMode: ApprovalMode;
  projects: ProjectEntry[];
  models: ModelEntry[];
  personalization?: ChatPersonalization;
  user?: { displayName: string };
  tools: Array<{ id: string; label: string; enabled: boolean; transport: string }>;
}

export interface RoppoRoom {
  id: string;
  kind: 'group' | 'private';
  title: string;
  members: Array<{ id: string; name: string; title?: string; appearance?: ChatPreferences['appearance']; unavailable: boolean }>;
  updatedAt: number;
  preview?: string;
  privateNotice?: { senderId: string; createdAt: number };
}

export interface RoomPost {
  text: string;
  mentions?: string[];
  everyone?: boolean;
  privateReply?: true;
  replyTo?: string;
  attachments?: string[];
  answers?: string[];
}
export interface RoomCard {
  kind: 'question' | 'form';
  fields: { label: string; options?: string[]; required?: boolean }[];
  answeredBy?: string;
}
export interface RoppoRoomView {
  room: RoppoRoom;
  before?: number;
  messages: Array<{
    id: string;
    text: string;
    sequence: number;
    createdAt: number;
    sender?: { id: string; name: string };
    mentions: string[];
    replyTo?: string;
    attachments?: Attachment[];
    card?: RoomCard;
    privateReply?: true;
    deliveries: Array<{ recipientId: string; state: string }>;
  }>;
}
export interface SkillEntry { id: string; name: string; description?: string; source?: string }
export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
  url: string;
  previewUrl?: string;
  thumbnailUrl?: string;
}
export interface Delivery { id: string; name: string; size: number; preview?: string; mime?: string }
export type Assistant = Omit<TimelineAssistant, 'variant'>;

export type MethodReceipt = { status: 'saved'; count: number } | { status: 'not_saved' | 'withdrawn' };

export interface Message extends PlanMessage {
  methodReceipt?: MethodReceipt;
  runId: string;
  role: 'user' | 'assistant' | 'bot';
  text: string;
  status?: string;
  sequence: number;
  createdAt: number;
  timelineAt?: number;
  commentary?: boolean;
  opening?: boolean;
  imageShare?: string;
  ticketId?: string;
  quote?: { messageId: string; text?: string; excerpt?: string; role?: 'user' | 'assistant'; label?: string; speaker?: string; speakerId?: string };
  speaker?: { id: string; label: string; kind: string };
  recipient?: { id: string };
  attachments?: Attachment[];
  deliveries?: Delivery[];
  assistants?: Assistant[];
  fileChanges?: Array<{ id?: string; path: string; added?: number; removed?: number; binary?: boolean;
    hunks: Array<{ oldStart: number; newStart: number; lines: string[] }> }>;
}
export interface Run {
  id: string;
  state: string;
  createdAt: number;
  recovery?: { reason?: string };
  startedAt?: number;
  endedAt?: number;
  foregroundEndedAt?: number;
}
export interface Call extends Omit<LeadCall, 'kind' | 'trace' | 'action'> {
  kind: string;
  foregroundEndedAt?: number;
  timelineAt?: number;
  usageRevision?: number;
  action?: string;
  target?: string;
  workerName?: string;
  shellCommand?: string;
  analysisImages?: Attachment[];
  trace?: PreservedToolCall['trace'];
}
export interface Schedule {
  id: string;
  name: string;
  active: boolean;
  revision: number;
  timing: { kind?: string; time?: string; startAt?: string; hour?: number; minute?: number; at?: number; timeZone?: string; days?: string[] };
  lastRun: { state: string; at: number } | null;
}
export interface SystemPermissionCard {
  id: string;
  runId: string;
  kind: 'desktopDriver' | 'accessibility' | 'screenRecording' | 'documents' | 'downloads' | 'desktopFolder' | 'fullDisk';
  count: number;
  opened: boolean;
  expiresAt: number;
}

export interface Snapshot {
  goalRevision?: string;
  experienceRevision?: string | null;
  conversation: Conversation;
  messages: Message[];
  hasMore: boolean;
  run: Run | null;
  contextActivity?: { id: string; runId: string; usageRevision?: number; compaction?: ContextUsageSnapshot['compaction'] };
  reply?: { runId: string; state: string } | null;
  calls: Call[];
  processImages?: Array<Attachment & { runId: string }>;
  assistants: Assistant[];
  backgroundRuns?: Array<{ id: string; createdAt: number; jobs: number; assistants: Assistant[] }>;
  systemPermissions?: SystemPermissionCard[];
  harnessCards: HarnessCard[];
  pendingCards?: Array<{ kind: string; question?: { id: string; question: string; options?: Choice[] }; approval?: Approval }>;
  approvals: Approval[];
  publicPlans?: TodoPlan[];
  planning?: Planning | null;
  schedules: Schedule[];
  deliveries: Delivery[];
  browsers?: Array<{ id: string; url?: string; title?: string; control?: string }>;
}
export type Usage = Omit<ContextUsageSnapshot, 'capacity'> & { capacity: number | null };
export interface TeamUsage {
  agentId: string | null;
  workerId: string | null;
  role: string;
  model: string | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  capacity: number | null;
  activity: string;
}
export interface Checkpoints {
  records: Array<Omit<CheckpointRecord, 'kind'> & { kind: CheckpointRecord['kind'] | 'handoff' }>;
  branches: Array<{ id: string; title: string; parent: string; at: number }>;
  before?: string;
}
