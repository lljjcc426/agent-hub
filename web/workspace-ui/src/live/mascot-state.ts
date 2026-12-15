import { useEffect, useRef, useState } from 'react';
import type { RoppoBotState } from '../engine/roppo-player.js';
import type { Call, Snapshot } from './contracts';

type Activity = Pick<Snapshot, 'run' | 'calls' | 'approvals' | 'pendingCards' | 'planning' | 'harnessCards' | 'systemPermissions'>;

export function activityPose(view: Activity | null | undefined, running: boolean, listening: boolean): RoppoBotState {
  const run = view?.run;
  if (view && (run?.state === 'waiting' || run?.state === 'blocked' ||
    view.systemPermissions?.length || view.harnessCards.some(card => card.runId === run?.id) || view.pendingCards?.length ||
    view.approvals.some(card => (card.state ?? card.status) === 'pending') ||
    view.planning?.state === 'question' || view.planning?.state === 'review')) return 'waiting';
  if (!running) return listening ? 'listening' : 'idle';
  if (!view || !run || run.state !== 'running') return 'thinking';

  // Multiple tools can overlap. Ignore calls from older turns and detached work.
  let tool: Call | undefined;
  for (const call of view.calls) {
    if (call.runId !== run.id || call.kind !== 'tool' || call.state !== 'running' ||
      call.foregroundEndedAt != null || call.endedAt != null) continue;
    if (!tool || call.startedAt >= tool.startedAt) tool = call;
  }
  if (!tool) return 'thinking';
  const kind = tool.trace?.kind;
  if (kind === 'search' || kind === 'website' || tool.name === 'direct_search') return 'searching';
  if (kind === 'read' || tool.name === 'direct_read') return 'reading';
  if (kind === 'command' || kind === 'edit' || tool.name === 'direct_edit' || tool.name === 'workspace_shell') return 'coding';
  return 'working';
}

type Turn = { chat?: string; id?: string; state?: string };

export function justCompleted(previous: Turn | undefined, next: Turn) {
  return !!previous && !!next.chat && !!next.id && next.chat === previous.chat && next.id === previous.id &&
    (previous.state === 'running' || previous.state === 'queued') && next.state === 'completed';
}

export function useMascotState(view: Snapshot | null | undefined, running: boolean, listening: boolean, requesting: boolean): RoppoBotState {
  const previous = useRef<Turn>();
  const [finished, setFinished] = useState<Turn>();
  const chat = view?.conversation.id;
  const id = view?.run?.id;
  const state = view?.run?.state;
  useEffect(() => {
    const next = { chat, id, state };
    const celebrate = justCompleted(previous.current, next);
    previous.current = next;
    setFinished(celebrate ? next : undefined);
  }, [chat, id, state]);

  // A short answer can arrive while the first-reply ring still covers the avatar.
  useEffect(() => {
    if (!finished || requesting) return;
    const timer = window.setTimeout(() => setFinished(undefined), 1600);
    return () => window.clearTimeout(timer);
  }, [finished, requesting]);

  const activity = activityPose(view, running, listening);
  return activity === 'idle' && finished && finished.chat === chat && finished.id === id &&
    state === 'completed' ? 'celebrate' : activity;
}
