import { approvalMessage, harnessQuestion, planningCard } from './request-cards';
import { agentDisplayName, type BotProfile, type ChatMessageAttachment, type ChatMessageItem } from '../data/bots';
import { roppoVariantFor, type MascotVariant } from '../data/mascot-variant';
import { roppoAppearanceForId, type RoppoSkin } from '../../../../src/roppo-palette.ts';
import type { LeadCall, TimelineAssistant } from '../components/preserved/timeline-types';
import type { PreservedProcessEntry } from '../components/preserved/ThinkingActivityCard';
import type { CheckpointRecord, ContextUsageSnapshot, ModelConnection, ScheduledTaskItem } from '../data/harness';
import type { Assistant, Attachment, Bootstrap, Call, Checkpoints, Conversation, HarnessCard, Message, Schedule, Snapshot, TeamUsage, Usage } from './contracts';
import { threadPath } from './api';
import { imageReplyGroups } from './image-replies';

export const emptyUsage: ContextUsageSnapshot = { model: '', inputTokens: null, cachedInputTokens: null, capacity: 0 };
export const working = (state?: string) => state === 'running' || state === 'queued' || state === 'cancel_requested';
export const title = (value?: string) => value?.trim() || '新助理';
export const sizeLabel = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

function assistantName(assistant?: Assistant) {
  return assistant?.name?.trim() || assistant?.title?.trim() || assistant?.template?.trim() || undefined;
}

type TimelineWindow = Pick<TeamUsage, 'role' | 'agentId' | 'inputTokens' | 'cachedInputTokens' | 'capacity'>;
export function timelineAssistants(items: readonly Assistant[], team?: readonly TimelineWindow[]): TimelineAssistant[] {
  const readings = new Map<string, TimelineWindow>();
  for (const row of team ?? []) {
    if (row.agentId && row.role === 'subagent' && row.inputTokens !== null && !readings.has(row.agentId)) readings.set(row.agentId, row);
  }
  return items.map(item => {
    const reading = readings.get(item.id);
    return { ...item, name: assistantName(item), variant: roppoVariantFor(roppoAppearanceForId(item.id)),
      ...(reading && { inputTokens: reading.inputTokens ?? undefined, cachedInputTokens: reading.cachedInputTokens ?? undefined,
        capacity: reading.capacity ?? undefined }) };
  });
}

export function timelineCalls(calls: Call[] = []): LeadCall[] {
  return calls.flatMap(call => {
    if (call.kind !== 'tool' && call.kind !== 'status') return [];
    return [{ ...call, kind: call.kind, action: call.action ?? call.target ?? call.trace?.label ?? call.name }];
  });
}

function toolEntry(call: Call): PreservedProcessEntry {
  const workerName = call.workerName;
  return {
    key: call.id, kind: 'tool', actorLabel: workerName, at: call.timelineAt ?? call.startedAt,
    call: { id: call.id, name: call.name, kind: call.kind === 'status' ? 'status' : 'tool',
      state: call.state === 'running' || call.state === 'completed' ? call.state : 'failed',
      target: call.target || call.trace?.label, action: call.action, trace: call.trace, workerName, shellCommand: call.shellCommand,
      analysisImages: call.analysisImages?.map(projectAttachment) },
  };
}

function attachmentUrl(url?: string) {
  return url && /^\/(?:api\/chat\/conversations\/|api\/browser\/screenshots\/)/.test(url) ? url : undefined;
}

function projectAttachment(file: Attachment) {
  return {
    id: file.id, name: file.name, sizeLabel: sizeLabel(file.bytes), url: attachmentUrl(file.url),
    previewUrl: attachmentUrl(file.previewUrl), thumbnailUrl: attachmentUrl(file.thumbnailUrl),
    isImage: file.mimeType?.startsWith('image/') ?? false,
  };
}

function messageAttachments(value: Message, id: string) {
  const files: ChatMessageAttachment[] = (value.attachments ?? []).map(projectAttachment);
  for (const file of value.deliveries ?? []) {
    if (files.some(item => item.id === file.id)) continue;
    const url = threadPath(id, '/deliveries/' + encodeURIComponent(file.id));
    files.push({ id: file.id, name: file.name, sizeLabel: sizeLabel(file.size), url,
      previewUrl: file.preview === 'image' ? url + '?preview=1' : undefined, isImage: file.preview === 'image' });
  }
  return files;
}

function message(value: Message, id: string): ChatMessageItem {
  const files = messageAttachments(value, id);
  return {
    id: value.id, role: value.role === 'user' ? 'user' : 'bot',
    text: value.text, createdAt: value.createdAt,
    senderName: value.speaker?.kind === 'worker' ? value.speaker.label : undefined,
    quote: value.quote && {
      speaker: value.quote.speakerId === 'direct' ? agentDisplayName : value.quote.label || value.quote.speaker
        || (value.quote.role === 'assistant' ? agentDisplayName : ''),
      text: value.quote.excerpt ?? value.quote.text ?? '',
    },
    attachments: files.length ? files : undefined,
  };
}

function cardMessage(card: HarnessCard): ChatMessageItem | undefined {
  if (card.kind === 'approval') {
    const args = card.request.args ?? {};
    return { id: 'approval:' + card.id, role: 'bot',
      approvalCard: { id: card.id, title: card.request.name ?? '审批请求', scope: '当前会话',
        command: typeof args.command === 'string' ? args.command : JSON.stringify(args), status: 'pending' } };
  }
  return { id: 'question:' + card.id, role: 'bot', questionCard: harnessQuestion(card) };
}

export function transcript(snapshot: Snapshot) {
  const calls = new Map<string, Call[]>();
  for (const call of snapshot.calls ?? []) {
    if (call.kind !== 'tool' && call.kind !== 'status') continue;
    const items = calls.get(call.runId) ?? [];
    items.push(call);
    calls.set(call.runId, items);
  }
  const activity = new Map<string, PreservedProcessEntry[]>();
  for (const value of snapshot.messages) {
    if (value.commentary || value.opening) {
      const entries = activity.get(value.runId) ?? [];
      if (value.text) entries.push({ key: value.id, kind: 'commentary', at: value.timelineAt ?? value.createdAt, text: value.text });
      activity.set(value.runId, entries);
    }
  }
  const result: ChatMessageItem[] = [];
  const earlierImages = new Map<string, Attachment[]>();
  for (const image of snapshot.processImages ?? []) {
    const group = earlierImages.get(image.runId) ?? [];
    group.push(image);
    earlierImages.set(image.runId, group);
  }
  const emitted = new Set<string>();
  const appendActivity = (id: string) => {
    if (emitted.has(id)) return;
    const entries = [...(activity.get(id) ?? []), ...(calls.get(id) ?? []).map(toolEntry)];
    const images = earlierImages.get(id);
    if (!entries.length && !images?.length) return;
    entries.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (images?.length) {
      const at = entries.at(-1)?.at ?? snapshot.messages.find(message => message.runId === id)?.createdAt;
      entries.push(...images.map(image => toolEntry({
        id: 'capture:' + image.id, runId: id, kind: 'tool', name: 'browser_capture', startedAt: at ?? 0,
        state: 'completed', analysisImages: [image],
      })));
    }
    emitted.add(id);
    const active = snapshot.run?.id === id && working(snapshot.run.state);
    const lastActivity = entries.at(-1)?.at ?? 0;
    result.push({ id: 'activity:' + id, role: 'bot', processActivity: {
      entries, running: active, elapsedSeconds: Math.max(0, Math.round(((active ? Date.now() : lastActivity) - (entries[0]?.at ?? lastActivity)) / 1000)),
    } });
  };
  const messages = snapshot.messages.filter(value => !value.commentary && !value.opening);
  const deliveredNames = new Map<string, Set<string>>();
  for (const value of messages) {
    if (!value.deliveries?.length) continue;
    const names = deliveredNames.get(value.runId) ?? new Set<string>();
    for (const file of value.deliveries) names.add(file.name);
    deliveredNames.set(value.runId, names);
  }
  for (const { key, message: value, shares } of imageReplyGroups(messages)) {
    if (value.role !== 'user') appendActivity(value.runId);
    const item = message(value, snapshot.conversation.id);
    if (value.role === 'assistant' && value.speaker?.kind !== 'worker' && !value.recipient) {
      item.workflowPreviews = snapshot.workflowPreviews?.[value.runId];
      item.workflowResults = snapshot.workflowResults?.[value.id]?.map(result => ({
        ...result,
        files: result.files.filter(file => !deliveredNames.get(value.runId)?.has(file.name)),
      }));
      if (item.workflowPreviews?.length || item.workflowResults?.length) {
        item.text = item.text?.replace(/`{3}json\s*[\s\S]*?`{3}/gi, '').trim();
        if (!item.text && !item.workflowPreviews?.length)
          item.text = item.workflowResults?.flatMap(result => result.documents).join('\n\n');
      }
    }
    const plan = planningCard(snapshot.planning, value);
    if (plan) {
      Object.assign(item, plan);
      if (plan.choiceCard) item.text = '';
    }
    if (shares) {
      item.renderKey = key;
      item.imageShares = shares.map(share => ({
        id: share.id,
        files: share === value ? item.attachments ?? [] : messageAttachments(share, snapshot.conversation.id),
      }));
    }
    result.push(item);
  }
  if (snapshot.run) appendActivity(snapshot.run.id);
  for (const card of snapshot.harnessCards ?? []) {
    const item = cardMessage(card);
    if (item) result.push(item);
  }
  const harnessIds = new Set(snapshot.harnessCards?.map(card => card.id));
  for (const approval of snapshot.approvals ?? []) {
    const state = approval.state ?? approval.status;
    if (harnessIds.has(approval.id) || state && state !== 'pending') continue;
    result.push(approvalMessage(approval));
  }
  return result;
}

export function bot(row: Conversation, snapshot: Snapshot | undefined, variant: MascotVariant | undefined, primary?: string, defaultAppearance: RoppoSkin = 'classic'): BotProfile {
  const view = snapshot?.conversation.id === row.id ? snapshot : undefined;
  const messages = view ? transcript(view) : [];
  const running = working(view?.run?.state);
  return {
    id: row.id, name: row.agentName ?? agentDisplayName, conversationTitle: row.title,
    displayTitle: (row.titleEdited ? row.title : row.agentName) || row.title || agentDisplayName,
    variant: (!row.agentAppearanceSynced ? variant : undefined) ?? roppoVariantFor(row.agentAppearance ??
      (row.id === primary && !row.agentName ? defaultAppearance : roppoAppearanceForId(row.id))),
    isCoordinator: row.id === primary, preview: view?.conversation.preview ?? row.preview ?? '',
    updatedAt: row.updatedAt, forkedFrom: row.forkedFrom,
    statusPopoverText: running ? '正在处理当前请求' : '暂无运行中的请求',
    computerStatus: running ? 'running' : 'sleeping', computerTask: running ? '正在执行' : '空闲',
    routines: (view?.schedules ?? []).map(s => ({ id: s.id, title: s.name, enabled: s.active, scheduleHint: scheduleTime(s) })),
    knowledge: [], messages, quickPrompts: [],
  };
}

export function schedulesFor(snapshot?: Snapshot): ScheduledTaskItem[] {
  return (snapshot?.schedules ?? []).map(s => ({
    id: s.id, title: s.name, cron: scheduleTime(s), target: title(snapshot?.conversation.title), enabled: s.active,
    lastRun: s.lastRun ? new Date(s.lastRun.at).toLocaleString('zh-CN') + ' · ' + s.lastRun.state : '尚未运行',
  }));
}

function scheduleTime(schedule: Schedule) {
  const timing = schedule.timing;
  if (timing.time) return timing.time;
  if (timing.kind === 'once' && timing.startAt && Number.isFinite(Date.parse(timing.startAt))) {
    return new Date(timing.startAt).toLocaleString('zh-CN');
  }
  if (typeof timing.at === 'number') return new Date(timing.at).toLocaleString('zh-CN');
  if (typeof timing.hour === 'number') return [timing.hour, timing.minute ?? 0].map(n => String(n).padStart(2, '0')).join(':');
  return timing.kind ?? '';
}

export function contextUsage(usage: Usage | undefined, team: TeamUsage[] | undefined, snapshot?: Snapshot): ContextUsageSnapshot {
  return {
    ...(usage ?? emptyUsage), capacity: usage?.capacity ?? 0,
    composition: usage?.composition ? { ...usage.composition, toolOutput: usage.composition.toolOutput ?? 0, reasoning: usage.composition.reasoning ?? 0 } : undefined,
    teamActors: team?.flatMap(row => {
      if (row.inputTokens === null) return [];
      const assistant = snapshot?.assistants?.find(a => a.id === row.agentId || a.assistantId === row.agentId);
      return [{ id: row.activity, name: row.role === 'router' ? agentDisplayName : assistantName(assistant) || row.workerId || '子智能体',
        role: row.role, model: row.model ?? '', inputTokens: row.inputTokens,
        cachedInputTokens: row.cachedInputTokens ?? 0, capacity: row.capacity ?? 0, taskLabel: assistant?.shortTitle ?? '' }];
    }),
  };
}

export function checkpoints(page: Checkpoints | undefined, conversations: readonly Conversation[]): CheckpointRecord[] {
  const byId = new Map(conversations.map(row => [row.id, row]));
  const byPoint = new Map<string, NonNullable<CheckpointRecord['branches']>>();
  for (const branch of page?.branches ?? []) {
    const row = byId.get(branch.id);
    if (!row) continue;
    const siblings = byPoint.get(branch.parent) ?? [];
    siblings.push({ threadId: row.id, title: title(row.title), at: branch.at });
    byPoint.set(branch.parent, siblings);
  }
  return (page?.records ?? []).map(point => ({
    ...point, kind: point.kind === 'handoff' ? 'assistant' : point.kind,
    label: point.label || point.text.slice(0, 80), branches: byPoint.get(point.id),
  }));
}

export function modelDefaults(entries: Bootstrap['models']): ModelConnection[] {
  return entries.map(entry => {
    const model = entry.selected?.model ?? entry.model ?? '';
    return { id: entry.backend, label: entry.label, defaultModel: model,
      models: [{ id: model, contextWindow: 0, efforts: entry.selected?.effort ? [entry.selected.effort] : [] }] };
  });
}
