import type { MascotVariant } from '../../data/mascot-variant.ts';
import type { TodoPlan } from '../../../../shared/todo-model.ts';

export type AssistantState =
  | 'starting'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type StageActivity =
  | 'list'
  | 'search'
  | 'read'
  | 'edit'
  | 'command'
  | 'connector';

export interface AssistantStage {
  id: string;
  at: number;
  activity: StageActivity;
}

export type PeerKind = 'question' | 'reply' | 'message';
export type PeerState = 'queued' | 'entering' | 'entered' | 'held' | 'cancelled';

export interface AssistantPeerEvent {
  id: string;
  sequence: number;
  kind: PeerKind;
  state: PeerState;
  sourceActivation: string;
  targetActivation?: string;
  to: string;
  senderName?: string;
  recipientName?: string;
  sentAt?: number;
  deliveredAt?: number;
}

export interface ContextReading {
  inputTokens?: number;
  cachedInputTokens?: number;
  capacity?: number;
}

export interface TimelineAssistant extends ContextReading {
  id: string;
  assistantId?: string;
  name?: string;
  runId: string;
  parentTaskId?: string;
  parentAssistantId?: string;
  delegationDepth?: number;
  title?: string;
  template?: string;
  task: string;
  shortTitle?: string;
  variant: MascotVariant;
  state: AssistantState;
  stageReview?: 'pending' | 'accept' | 'revise' | 'superseded' | 'awaiting-user' | 'stopped';
  collected?: boolean;
  blocked?: boolean;
  error?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  collectedAt?: number;
  stages?: AssistantStage[];
  peerEvents?: AssistantPeerEvent[];
  dependencies?: string[];
  waitingFor?: string[];
  todo?: TodoPlan;
}

export interface LeadCall {
  id: string;
  runId: string;
  kind: 'tool' | 'status';
  agentId?: string;
  name: string;
  action: string;
  trace?: { kind?: 'read' | 'search' | 'command' | 'website' | 'edit'; label?: string };
  startedAt: number;
  endedAt?: number;
  state: 'running' | 'completed' | 'failed';
}
