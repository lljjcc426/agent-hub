import { messageAttempt, uncertainDelivery, type MessageAttempt } from './message-attempt';
import { questionCommand, type QuestionCard } from './request-cards';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineUsage } from '../../../../src/usage-contract';
import type { MascotVariant } from '../components/BlobMascot';
import { roppoSkinFor } from '../data/mascot-variant';
import type { ApprovalMode, AttachedFileItem, ChatSkillItem, DirectProject, ModelConnection, QuotedMessageRef, ReasoningEffort } from '../data/harness';
import type { ChoiceOption } from '../data/bots';
import { requestIndicatorMs } from '../data/roppo-request';
import { readTeamFile, savedDraftTeam, saveDraftTeam, teamDraftError, type TeamDraft } from '../../../shared/team-template-draft';
import { chat, command, preferences, request, threadPath, visibleEvents, WorkspaceRequestError } from './api';
import type { Attachment, Bootstrap, Checkpoints, Conversation, Effort, SkillEntry, Snapshot, TeamUsage, Usage } from './contracts';
import { bot, checkpoints, contextUsage, modelDefaults, schedulesFor, title, working } from './projection';
import { useContextReading } from './useContextReading';
import { collaborationTimeline } from './timeline';

interface Capabilities {
  models: string[];
  catalogUnavailable?: boolean;
  reasoning?: { efforts?: Effort[]; toggle?: boolean; supportsMaxTokens?: boolean; mandatory?: boolean };
}

interface Draft {
  text: string;
  skill: ChatSkillItem | null;
  planMode: boolean;
  quote: QuotedMessageRef | null;
  attachments: AttachedFileItem[];
}
function draftAttachment(file: Attachment, conversationId: string): AttachedFileItem {
  return {
    id: file.id, name: file.name, sizeBytes: file.bytes, conversationId,
    previewUrl: file.mimeType?.startsWith('image/') ? file.thumbnailUrl ?? file.previewUrl : undefined,
  };
}
const teamError = (code: string) => teamDraftError(code, (_en, zh) => zh);
const locale = () => ({ locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fromLocation = () => {
  const id = location.hash.match(/^#conversation\/([^/]+)(?:\/.*)?$/)?.[1] ?? '';
  return validId.test(id) ? id : '';
};
const fail = (report: (message: string) => void, error: unknown) => {
  if (!(error instanceof DOMException && error.name === 'AbortError')) report(error instanceof Error ? error.message : '操作未完成，请稍后重试。');
};

function waitingForFirstReply(view?: Snapshot) {
  if (!view?.run) return false;
  const run = view.run;
  if (!working(run.state) || view.systemPermissions?.length || view.harnessCards.length || view.pendingCards?.length ||
    view.approvals.some(card => (card.state ?? card.status) === 'pending') ||
    view.planning?.state === 'review' || view.planning?.state === 'question') return false;
  return !view.messages.some(message => message.runId === run.id && message.role !== 'user' &&
    !message.commentary && !message.opening && message.text.trim()) &&
    !view.calls.some(call => call.runId === run.id && call.kind === 'tool' && call.state === 'running') &&
    !view.publicPlans?.some(plan => plan.todo && plan.live && plan.runId === run.id &&
      plan.steps.some(step => step.state === 'running'));
}

export function useWorkspace(report: (message: string) => void, teamView?: 'branches' | 'context') {
  const [startup, setStartup] = useState<Bootstrap>();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const latestConversations = useRef(conversations);
  latestConversations.current = conversations;
  const [selected, setSelected] = useState(fromLocation);
  const [primary, setPrimary] = useState('');
  const [teamDraft, setTeamDraft] = useState(() => savedDraftTeam(selected || null));
  const [readingTeam, setReadingTeam] = useState(false);
  const teamDrafts = useRef(new Map<string, TeamDraft | null>());
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [points, setPoints] = useState<Checkpoints>();
  const [skills, setSkills] = useState<ChatSkillItem[]>([]);
  const [modelCatalog, setModelCatalog] = useState<ModelConnection[]>([]);
  const [approvalMode, setApproval] = useState<ApprovalMode>('ask');
  const [variants, setVariants] = useState<Record<string, MascotVariant>>(() => preferences.read('variants', {}));
  const capabilityCache = useRef(new Map<string, { result: Promise<Capabilities>; expires: number }>());
  const requestedCapability = useRef(new Map<string, string>());
  const [attachments, setAttachments] = useState<AttachedFileItem[]>([]);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState('');
  const [requesting, setRequesting] = useState<ReadonlySet<string>>(() => new Set());
  const requestTimers = useRef(new Map<string, number>());
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlier, setEarlier] = useState<Snapshot['messages']>([]);
  const [earlierCalls, setEarlierCalls] = useState<Snapshot['calls']>([]);
  const [timelineChoice, chooseTimeline] = useState<string>();
  const [hasEarlier, setHasEarlier] = useState(true);
  const selection = useRef(selected);
  const pendingCreation = useRef<Promise<Conversation> | undefined>();
  const activeSend = useRef<{ id: string; clientMessageId: string } | undefined>();
  const submitting = useRef(false);
  const retry = useRef<MessageAttempt>();
  const discardRetry = useCallback(() => { retry.current = undefined; }, []);
  const current = snapshot?.conversation.id === selected ? snapshot : undefined;
  const selectedRow = current?.conversation ?? conversations.find(item => item.id === selected);
  const rootCall = current?.contextActivity ?? current?.calls.filter(call => call.kind === 'direct' || call.kind === 'router').at(-1);
  const initialModel = !selected ? startup?.models.find(entry => entry.selected) : undefined;
  const contextPath = selected && current ? threadPath(selected, '/context') : initialModel ? chat + '/context' : undefined;
  const { value: usage, refresh: refreshUsage } = useContextReading<Usage>(contextPath,
    [rootCall?.id, rootCall?.usageRevision, current?.run?.state].join(':'),
    selectedRow?.backend ?? initialModel?.backend, selectedRow?.model ?? initialModel?.selected?.model);
  const timelineRound = useMemo(() => teamView === 'branches' && current
    ? collaborationTimeline(current, timelineChoice, earlier, earlierCalls) : undefined,
    [current, teamView, timelineChoice, earlier, earlierCalls]);
  const teamRun = timelineRound?.id;
  const teamPath = selected && teamView && (teamView === 'context' || teamRun)
    ? threadPath(selected, '/team-context') + (teamRun ? '?timeline=1&run=' + encodeURIComponent(teamRun) : '') : undefined;
  const revision = useMemo(() => teamPath ? (timelineRound?.calls ?? current?.calls ?? []).filter(call =>
    call.kind === 'worker' || call.kind === 'subagent' || call.kind === 'router' || (teamRun && call.kind === 'direct'))
    .map(call => [call.id, call.usageRevision, call.state].join(':')).join('|') : '',
    [current?.calls, teamPath, teamRun, timelineRound]);
  const { value: readings, refresh: refreshTeam } = useContextReading<TeamUsage[] | TimelineUsage>(teamPath, revision);
  const team = Array.isArray(readings) ? readings : undefined;
  const timeline = Array.isArray(readings) ? undefined : readings;
  selection.current = selected;
  const isSending = sending === selected && !!selected;
  const isRunning = isSending || working(current?.run?.state) || current?.reply?.state === 'running';
  const requestingConversations = useMemo(() => {
    if (!selected || (!isSending && !waitingForFirstReply(current)) || requesting.has(selected)) return requesting;
    return new Set([...requesting, selected]);
  }, [current, isSending, requesting, selected]);
  const showRequest = useCallback((id: string) => {
    window.clearTimeout(requestTimers.current.get(id));
    setRequesting(previous => previous.has(id) ? previous : new Set([...previous, id]));
    requestTimers.current.set(id, window.setTimeout(() => {
      requestTimers.current.delete(id);
      setRequesting(previous => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }, requestIndicatorMs));
  }, []);
  useEffect(() => {
    const timers = requestTimers.current;
    return () => { for (const timer of timers.values()) window.clearTimeout(timer); timers.clear(); };
  }, []);
  const canLoadTeam = !!startup && !isRunning && (!selected || (
    selectedRow?.executionMode === 'direct' && !selectedRow.sequence &&
    !selectedRow.archived && !selectedRow.forkedFrom && !selectedRow.team
  ));
  const restoreTeam = useCallback((id: string) => {
    const saved = teamDrafts.current.get(id);
    return saved === undefined ? savedDraftTeam(id || null) : saved;
  }, []);
  const saveTeam = useCallback((id: string, value: TeamDraft | null) => {
    teamDrafts.current.set(id, value);
    saveDraftTeam(id || null, value);
    if (selection.current === id) setTeamDraft(value);
  }, []);
  const loadTeamFile = useCallback(async (file: File) => {
    if (!canLoadTeam) throw new Error(teamError('team_template_requires_new_chat'));
    if (readingTeam) return;
    const id = selection.current;
    setReadingTeam(true);
    try { saveTeam(id, await readTeamFile(file)); }
    catch (error) {
      const reason = error instanceof Error ? teamError(error.message) : undefined;
      throw new Error(reason ?? teamError('team_template_unreadable'));
    } finally { setReadingTeam(false); }
  }, [canLoadTeam, readingTeam, saveTeam]);

  const upsert = useCallback((row: Conversation) => {
    setConversations(list => {
      const previous = list.find(item => item.id === row.id);
      if (previous && (previous.updatedAt > row.updatedAt || previous.sequence > row.sequence)) return list;
      return [{ ...previous, ...row }, ...list.filter(item => item.id !== row.id)].sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }, []);
  const beginDirectorySync = useCallback(() => {
    // Reconcile deletions even after a hidden tab reconnects. A local create
    // or delete that completed during this request wins over its stale snapshot.
    const before = new Set(latestConversations.current.map(row => row.id));
    return ({ conversationIds, assistants }: { conversationIds: string[]; assistants: Conversation[] }) => {
      const visible = new Set(conversationIds ?? before);
      setConversations(rows => {
        const next = new Map(rows.filter(row => !before.has(row.id) || visible.has(row.id)).map(row => [row.id, row]));
        for (const row of assistants) {
          const old = next.get(row.id);
          if (!old && before.has(row.id)) continue;
          if (old && (old.updatedAt > row.updatedAt || old.sequence > row.sequence)) continue;
          next.set(row.id, { ...old, ...row });
        }
        return [...next.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      });
    };
  }, []);
  const select = useCallback((id: string, hash = true) => {
    if (selection.current === id) return;
    retry.current = undefined;
    selection.current = id;
    setSelected(id);
    setTeamDraft(restoreTeam(id));
    setEarlier([]);
    setEarlierCalls([]);
    chooseTimeline(undefined);
    setHasEarlier(true);
    setAttachments([]);
    setPoints(undefined);
    if (hash) history.replaceState(null, '', id ? '/chat#conversation/' + id : '/chat');
  }, [restoreTeam]);
  const refresh = useCallback(async (id = selection.current, signal?: AbortSignal) => {
    if (!id) return;
    const view = await request<Snapshot>(threadPath(id) + '?withPending=1&workspacePreview=1&toolCommands=1', { signal });
    if (signal?.aborted || selection.current !== id) return;
    setSnapshot(view);
    upsert(view.conversation);
  }, [upsert]);

  const reloadWorkspace = useCallback(async (signal?: AbortSignal) => {
    const data = await request<Bootstrap>(chat + '/workspace-bootstrap?recent=1', { signal });
    if (signal?.aborted) return;
    setStartup(data);
    setConversations(data.conversations);
    setApproval(data.approvalMode);
    capabilityCache.current.clear();
    setModelCatalog(modelDefaults(data.models));
    const first = data.conversations.find(item => item.id === data.preferredId && !item.forkedFrom)
      ?? data.conversations.find(item => !item.forkedFrom) ?? data.conversations[0];
    setPrimary(first?.id ?? '');
    if (!data.conversations.some(item => item.id === selection.current))
      select(first?.id ?? '', !location.hash.startsWith('#roppo-room/'));
  }, [select]);
  useEffect(() => {
    const controller = new AbortController();
    void reloadWorkspace(controller.signal).catch(error => fail(report, error));
    const follow = () => { const id = fromLocation(); if (id) select(id, false); };
    window.addEventListener('hashchange', follow);
    return () => { controller.abort(); window.removeEventListener('hashchange', follow); };
  }, [report, reloadWorkspace, select]);

  const hasOtherConversations = conversations.length > 1;
  const needsMorePreviews = (startup?.conversations.length ?? 0) > 40;
  const reloadModels = useCallback(async (signal?: AbortSignal) => {
    const models = await request<Bootstrap['models']>(chat + '/direct-models', { signal });
    if (signal?.aborted) return;
    capabilityCache.current.clear();
    setStartup(data => data && { ...data, models });
    setModelCatalog(modelDefaults(models));
  }, []);
  useEffect(() => {
    if (!hasOtherConversations) return;
    const controller = new AbortController();
    let inFlight = false;
    const refreshPreviews = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const data = await request<{ previews: Array<Required<Pick<Conversation, 'id' | 'sequence' | 'updatedAt' | 'preview'>>> }>(
          chat + '/workspace-previews', { signal: controller.signal });
        if (controller.signal.aborted) return;
        const byId = new Map(data.previews.map(item => [item.id, item]));
        setConversations(rows => {
          let changed = false;
          const next = rows.map(row => {
            const item = byId.get(row.id);
            if (!item || item.sequence < row.sequence || item.updatedAt < row.updatedAt || item.preview === row.preview) return row;
            changed = true;
            return { ...row, preview: item.preview };
          });
          return changed ? next : rows;
        });
      } catch { /* A disconnected tab can retry the next time it is visible. */ }
      finally { inFlight = false; }
    };
    window.addEventListener('focus', refreshPreviews);
    document.addEventListener('visibilitychange', refreshPreviews);
    // Defer older previews until after the selected conversation has had a head start.
    const initial = needsMorePreviews ? window.setTimeout(refreshPreviews, 600) : undefined;
    const timer = window.setInterval(refreshPreviews, 30_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearTimeout(initial);
      window.removeEventListener('focus', refreshPreviews);
      document.removeEventListener('visibilitychange', refreshPreviews);
    };
  }, [hasOtherConversations, needsMorePreviews]);

  // The event stream carries revision notices. Read one ownership-checked snapshot
  // at a time and coalesce notices received while the request is in flight.
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    let busy = false;
    let dirty = false;
    let timer = 0;
    const read = async () => {
      if (controller.signal.aborted) return;
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        await refresh(selected, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || selection.current !== selected) return;
        if (error instanceof WorkspaceRequestError && (error.code === 'conversation_missing' || error.code === 'conversation_reset')) {
          setSnapshot(undefined);
          await reloadWorkspace(controller.signal).catch(reason => fail(report, reason));
        } else fail(report, error);
      } finally {
        busy = false;
        if (dirty && !controller.signal.aborted) { dirty = false; schedule(); }
      }
    };
    const schedule = () => {
      if (!timer) timer = window.setTimeout(() => { timer = 0; void read(); }, 80);
    };
    let first = true;
    const unsubscribe = visibleEvents(threadPath(selected, '/events'), stream => {
      // Every new stream announces the current revision. 'open' alone is not a change.
      stream.addEventListener('change', () => {
        if (!first) return schedule();
        window.clearTimeout(timer);
        timer = 0;
        first = false;
        void read();
      });
      stream.addEventListener('reset', () => location.reload());
      // A conversation removed while hidden can reject the stream before it opens.
      stream.addEventListener('error', () => {
        if (stream.readyState === EventSource.CLOSED && !controller.signal.aborted) schedule();
      });
    });
    request<{ attachments: Attachment[] }>(threadPath(selected, '/attachments'), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setAttachments(prev => {
        const merged = new Map(prev.map(file => [file.id, file]));
        for (const file of value.attachments) merged.set(file.id, draftAttachment(file, selected));
        return [...merged.values()];
      });
    }).catch(() => {});
    // A buffered or unavailable stream must not prevent an ordinary HTTP read.
    if (first) timer = window.setTimeout(() => { first = false; timer = 0; void read(); }, 180);
    return () => { controller.abort(); unsubscribe(); window.clearTimeout(timer); };
  }, [selected, refresh, reloadWorkspace, report]);

  const shouldLoadSkills = !!selected || !!startup;
  useEffect(() => {
    if (!shouldLoadSkills) return;
    const controller = new AbortController();
    const query = selected ? '?conversation=' + encodeURIComponent(selected) : '';
    request<{ items: SkillEntry[] }>(chat + '/skills' + query, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setSkills(data.items.map(item => ({
        id: item.id, name: item.name, description: item.description ?? '', source: item.source ?? '',
        promptHint: '按技能 ' + item.name + ' 处理。',
      })));
    }).catch(() => {});
    return () => controller.abort();
  }, [selected, shouldLoadSkills]);

  const loadCapabilities = useCallback(async (backend?: string) => {
    if (!backend) return;
    const info = startup?.models.find(item => item.backend === backend);
    if (!info) return;
    const model = selectedRow?.backend === backend ? selectedRow.model : info.selected?.model ?? info.model;
    const params = new URLSearchParams({ backend, ...(model ? { model } : {}) });
    const allowed = new Set<Effort>(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    const key = params.toString();
    const cache = capabilityCache.current;
    // Switching between two models on one connection may complete out of order.
    requestedCapability.current.set(backend, key);
    let entry = cache.get(key);
    if (!entry || entry.expires <= Date.now()) {
      if (!entry && cache.size >= 32) cache.delete(cache.keys().next().value!);
      const result = request<Capabilities>('/model-connections/capabilities?' + key);
      entry = { result, expires: Date.now() + 120_000 };
      cache.set(key, entry);
      void result.catch(() => {
        if (cache.get(key) === entry) cache.delete(key);
      });
    }
    const data = await entry.result;
    if (data.catalogUnavailable) entry.expires = Math.min(entry.expires, Date.now() + 10_000);
    if (cache.get(key) !== entry || requestedCapability.current.get(backend) !== key) return;
    setModelCatalog(items => items.map(item => item.id !== backend ? item : {
      ...item,
      models: Array.from(new Set([model ?? item.defaultModel, ...data.models])).filter(Boolean).map(id => ({
        id, contextWindow: (selectedRow?.backend === backend && selectedRow.model === id ? usage?.capacity : undefined)
          ?? (info.selected?.model === id ? info.selected.contextWindow : undefined) ?? 0,
        efforts: id === model ? [
          ...(data.reasoning?.efforts ?? []).filter(effort => allowed.has(effort)),
          ...(data.reasoning?.toggle ? ['enabled' as const] : []),
        ] : [],
        supportsMaxTokens: id === model && data.reasoning?.supportsMaxTokens,
        mandatory: id === model && data.reasoning?.mandatory,
      })),
    }));
  }, [startup, selectedRow?.backend, selectedRow?.model, usage?.capacity]);

  const setPersonalization = useCallback((personalization: NonNullable<Bootstrap['personalization']>) => {
    setStartup(data => data && { ...data, personalization });
  }, []);
  const applyVariant = useCallback((id: string, next: MascotVariant) => {
    if (latestConversations.current.find(row => row.id === id)?.agentName) {
      void command<Conversation>(threadPath(id), { appearance: roppoSkinFor(next) }, 'PATCH')
        .then(upsert).catch(error => fail(report, error));
      return;
    }
    setVariants(prev => {
      const value = { ...prev, [id]: next };
      preferences.write('variants', value);
      return value;
    });
  }, [report, upsert]);
  const create = useCallback(async (options?: { project?: DirectProject; name?: string; variant?: MascotVariant }) => {
    const name = options?.name?.trim();
    const assistantSkin = !options?.project && name && options?.variant ? roppoSkinFor(options.variant) : undefined;
    // The empty workspace renders a placeholder coordinator. Give it its own
    // conversation before adding the first assistant, even on a second tab.
    if (assistantSkin && !latestConversations.current.some(row => !row.project && !row.forkedFrom)) {
      const { conversation } = await command<{ conversation: Conversation }>(chat + '/space?mode=direct', {});
      upsert(conversation);
      setPrimary(conversation.id);
    }
    const row = options?.project
      ? await command<Conversation>(chat + '/projects', { sourceId: options.project.id })
      : assistantSkin
        ? await command<Conversation>(chat + '/roppos/assistants', { name, appearance: assistantSkin })
        : await command<Conversation>(chat + '/conversations?mode=direct', {});
    const renamed = name && !assistantSkin
      ? await command<Conversation>(threadPath(row.id), { title: name }, 'PATCH')
      : row;
    upsert(renamed);
    setPrimary(prev => prev || renamed.id);
    if (options?.variant && !assistantSkin) applyVariant(renamed.id, options.variant);
    select(renamed.id);
    return renamed;
  }, [select, upsert, applyVariant]);
  const moveDraftTeam = useCallback((id: string) => {
    const template = restoreTeam('');
    if (!template) return;
    saveTeam(id, template);
    saveTeam('', null);
  }, [restoreTeam, saveTeam]);
  const ensureThread = useCallback(async () => {
    if (selection.current) return selection.current;
    const running = pendingCreation.current ??= create();
    try {
      const row = await running;
      moveDraftTeam(row.id);
      return row.id;
    } finally {
      if (pendingCreation.current === running) pendingCreation.current = undefined;
    }
  }, [create, moveDraftTeam]);
  const rename = useCallback(async (id: string, heading: string) => {
    const row = await command<Conversation>(threadPath(id), { title: heading }, 'PATCH');
    upsert(row);
    setSnapshot(view => view?.conversation.id === id &&
      view.conversation.sequence <= row.sequence && view.conversation.updatedAt <= row.updatedAt
      ? { ...view, conversation: { ...view.conversation, ...row } } : view);
  }, [upsert]);
  const remove = useCallback(async (id: string) => {
    await request(threadPath(id), { method: 'DELETE' });
    if (restoreTeam(id)) saveTeam(id, null);
    const remaining = conversations.filter(item => item.id !== id);
    setConversations(list => list.filter(item => item.id !== id));
    setPrimary(prev => prev === id ? (remaining.find(item => !item.forkedFrom) ?? remaining[0])?.id ?? '' : prev);
    if (selection.current === id) select(remaining[0]?.id ?? '');
  }, [conversations, restoreTeam, saveTeam, select]);
  const chooseModel = useCallback(async (backendId: string, model: string, effort: ReasoningEffort | null, tokens?: number) => {
    if (effort === 'budget' && !tokens) return;
    const reasoningControl = effort === 'enabled' ? true : effort === 'budget' ? tokens : undefined;
    const id = selection.current;
    const path = id ? threadPath(id, '/model') : chat + '/direct-models';
    const row = await command<Conversation>(path, { backendId, ...(model ? { model } : {}), effort: reasoningControl ? null : effort, reasoningControl });
    upsert(row);
    if (selection.current !== id) return;
    if (row.id === id) await refresh(row.id);
    else {
      if (!id) moveDraftTeam(row.id);
      select(row.id);
    }
  }, [moveDraftTeam, refresh, select, upsert]);
  const changeApproval = useCallback(async (mode: ApprovalMode) => {
    const value = await command<{ approvalMode: ApprovalMode }>(chat + '/space', { approvalMode: mode }, 'PATCH');
    setApproval(value.approvalMode);
  }, []);

  const upload = useCallback(async (files: AttachedFileItem[]) => {
    setUploading(count => count + 1);
    try {
      const id = await ensureThread();
      const uploaded = await Promise.allSettled(files.map(async draft => {
        if (!draft.file) throw new Error('附件没有可上传的文件内容。');
        const file = draft.file;
        return request<Attachment>(threadPath(id, '/attachments/' + draft.id) + '?name=' + encodeURIComponent(file.name),
          { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      }));
      if (selection.current === id) {
        setAttachments(list => [...list, ...uploaded.flatMap(item => item.status === 'fulfilled'
          && !list.some(existing => existing.id === item.value.id)
          ? [draftAttachment(item.value, id)] : [])]);
      }
      const rejected = uploaded.find(item => item.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;
    } finally { setUploading(count => count - 1); }
  }, [ensureThread]);
  const removeAttachment = useCallback(async (id: string) => {
    const target = selection.current;
    await request(threadPath(target, '/attachments/' + encodeURIComponent(id)), { method: 'DELETE' });
    if (selection.current === target) setAttachments(list => list.filter(file => file.id !== id));
  }, []);
  const send = useCallback(async (draft: Draft) => {
    if (uploading) throw new Error('附件仍在上传。');
    if (readingTeam) throw new Error('正在读取团队模板。');
    if (teamDraft && draft.planMode) throw new Error(teamError('team_template_requires_direct'));
    if (submitting.current) throw new Error('消息正在提交。');
    submitting.current = true;
    const previous = retry.current;
    retry.current = undefined;
    let id = selection.current;
    try {
      id = await ensureThread();
      const fields = {
        text: draft.text,
        ...(draft.skill ? { skillId: draft.skill.id } : {}),
        ...(teamDraft ? { teamTemplate: teamDraft.source } : {}),
        ...(draft.quote ? { quote: { messageId: draft.quote.messageId } } : {}),
        ...(draft.planMode ? { startPlan: true } : {}),
        attachments: draft.attachments.filter(file => file.conversationId === id).map(file => file.id),
      };
      const attempt = messageAttempt(id, fields, current?.planning?.state === 'question' ? current.planning.id : undefined, previous);
      if (teamDraft && !canLoadTeam && attempt !== previous) throw new Error(teamError('team_template_requires_new_chat'));
      const { clientMessageId, planningId } = attempt;
      activeSend.current = { id, clientMessageId };
      setSending(id);
      showRequest(id);
      try {
        await command(threadPath(id, '/messages'), { ...fields, clientMessageId, planningId, ...locale() });
        if (selection.current === id) chooseTimeline(undefined);
      } catch (error) {
        if (selection.current === id && uncertainDelivery(error)) retry.current = attempt;
        throw error;
      }
      const savedTeam = restoreTeam(id);
      if (teamDraft && savedTeam?.source === teamDraft.source && savedTeam.name === teamDraft.name) saveTeam(id, null);
      if (selection.current === id) setAttachments(list => list.filter(file => !draft.attachments.some(sent => sent.id === file.id)));
      await refresh(id).catch(error => fail(report, error));
      return selection.current === id;
    } catch (error) {
      if (selection.current !== id) { fail(report, error); return false; }
      const reason = error instanceof WorkspaceRequestError ? teamError(error.code) : undefined;
      if (reason) throw new Error(reason);
      throw error;
    } finally {
      submitting.current = false;
      activeSend.current = undefined;
      setSending('');
    }
  }, [canLoadTeam, current, ensureThread, readingTeam, refresh, report, restoreTeam, saveTeam, showRequest, teamDraft, uploading]);
  const stop = useCallback(async (target = selection.current) => {
    if (!target) return;
    const sending = activeSend.current;
    if (sending?.id === target) {
      await command(threadPath(target, '/cancel'), { clientMessageId: sending.clientMessageId });
    } else {
      const view = current?.conversation.id === target ? current : await request<Snapshot>(threadPath(target));
      if (view?.run) await command(threadPath(target, '/cancel'), { runId: view.run.id });
    }
    await refresh(target);
  }, [current, refresh]);

  const answerApproval = useCallback(async (cardId: string, approve: boolean) => {
    const id = selection.current;
    const card = current?.harnessCards?.find(item => item.id === cardId && item.kind === 'approval');
    await (card
      ? command(threadPath(id, '/harness-cards'), { runId: card.runId, id: cardId, kind: 'approval', decision: approve ? 'allow' : 'deny' })
      : command(threadPath(id, '/approvals'), { id: cardId, value: approve ? 'accept' : 'decline' }));
    await refresh(id);
  }, [current?.harnessCards, refresh]);
  const answerQuestion = useCallback(async (card: QuestionCard, answers: string[]) => {
    const id = selection.current;
    const request = questionCommand(card, answers);
    if (!request || id !== current?.conversation.id) throw new Error('请检查问题状态和答复内容。');
    await command(threadPath(id, request.route), request.body);
    await refresh(id).catch(error => fail(report, error));
  }, [current?.conversation.id, refresh, report]);
  const answerChoice = useCallback(async (cardId: string, choice: ChoiceOption) => {
    const id = selection.current;
    await command(threadPath(id, '/decisions'), { messageId: cardId, answer: choice.label, ...locale() });
    await refresh(id);
  }, [refresh]);
  const cancelPlan = useCallback(async (planId: string) => {
    const id = selection.current;
    await command(threadPath(id, '/planning'), { planId, action: 'cancel' });
    await refresh(id);
  }, [refresh]);
  const confirmPlan = useCallback(async (messageId: string) => {
    const id = selection.current;
    await command(threadPath(id, '/planning'), { messageId, action: 'confirm' });
    await refresh(id);
  }, [refresh]);
  const loadInspector = useCallback(async (target: 'context' | 'checkpoints') => {
    const id = selection.current;
    if (!id) return;
    if (target === 'context') {
      await Promise.all([refreshUsage(), refreshTeam()]);
    } else {
      const data = await request<Checkpoints>(threadPath(id, '/checkpoints'));
      if (selection.current === id) setPoints(data);
    }
  }, [refreshUsage, refreshTeam]);
  const fork = useCallback(async (point: string) => {
    const id = selection.current;
    const branch = await command<Conversation>(threadPath(id, '/checkpoints'), { point, operationId: crypto.randomUUID() });
    upsert(branch);
    select(branch.id);
  }, [select, upsert]);
  const loadOlder = useCallback(async () => {
    const oldest = earlier[0] ?? current?.messages[0];
    if (!oldest || loadingEarlier || !hasEarlier || (earlier.length === 0 && !current?.hasMore)) return;
    setLoadingEarlier(true);
    try {
      const data = await request<Snapshot>(threadPath(selected) + '?toolCommands=1&before=' + oldest.sequence);
      if (selection.current === selected) {
        setEarlier(prev => [...data.messages, ...prev.filter(item => !data.messages.some(value => value.id === item.id))]);
        setEarlierCalls(prev => [...new Map([...data.calls, ...prev].map(call => [call.id, call])).values()]);
        setHasEarlier(data.hasMore);
      }
    } finally { setLoadingEarlier(false); }
  }, [current, earlier, hasEarlier, loadingEarlier, selected]);

  const changeSchedule = useCallback(async (id: string, action: 'toggle' | 'run') => {
    const target = selection.current;
    const schedule = current?.schedules?.find(item => item.id === id);
    if (!schedule) return;
    await command(threadPath(target, '/schedules'), {
      id, operationId: crypto.randomUUID(), expectedRevision: schedule.revision,
      ...(action === 'run' ? { runNow: true } : { active: !schedule.active }),
    }, 'PATCH');
    await refresh(target);
  }, [current?.schedules, refresh]);
  const bots = useMemo(() => {
    const view = current && earlier.length ? { ...current, messages: [...earlier.filter(item => !current.messages.some(last => last.id === item.id)), ...current.messages] } : current;
    return conversations.map(value => bot(value, view, variants[value.id], primary, startup?.personalization?.preferences?.appearance));
  }, [conversations, current, earlier, variants, primary, startup?.personalization?.preferences?.appearance]);

  return {
    roppoRoomsEnabled: startup?.roppoRooms === true, beginDirectorySync,
    bots, selected, select, selectedRow, current, skills, modelCatalog, loadCapabilities, reloadModels, reloadWorkspace, approvalMode,
    personalization: startup?.personalization, setPersonalization,
    projects: (startup?.projects ?? []).map(item => ({ id: item.id, label: item.label ?? item.cwd.split('/').at(-1) ?? item.id,
      cwd: item.cwd, branch: '' } satisfies DirectProject)),
    connectors: (startup?.tools ?? []).map(item => ({ id: item.id, name: item.label, category: item.transport,
      connected: item.enabled, statusText: item.enabled ? '已启用' : '已停用', latencyMs: 0 })),
    title: title(selectedRow?.title), user: startup?.user?.displayName,
    effort: selectedRow?.reasoningControl === true ? 'enabled' as const
      : typeof selectedRow?.reasoningControl === 'number' ? 'budget' as const
      : (selected ? selectedRow?.effort : startup?.models[0]?.selected?.effort) ?? null,
    isRunning, requestingConversations, canLoadTeam, teamDraft, readingTeam, loadTeamFile,
    removeTeamDraft: () => saveTeam(selection.current, null),
    attachments, upload, removeAttachment, uploading: uploading > 0,
    create, ensureThread, rename, remove, chooseModel, changeApproval, send, discardRetry, stop, answerApproval, answerQuestion, answerChoice, confirmPlan, cancelPlan, refresh,
    applyVariant, usage: contextUsage(usage, team, current, initialModel?.selected?.contextWindow ?? undefined), checkpoints: checkpoints(points, conversations), loadInspector, fork, loadOlder,
    timeline, timelineRound, chooseTimeline,
    canLoadOlder: hasEarlier && (!!earlier.length || !!current?.hasMore), loadingEarlier,
    schedules: schedulesFor(current), changeSchedule, report,
  };
}
