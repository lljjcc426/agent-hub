import { useState } from 'react';
import { Check, ChevronDown, GitFork, Loader2, Square, TriangleAlert } from 'lucide-react';
import type { Localize } from './composer-commands.tsx';

export type DirectAssistantRecord = {
  id: string;
  task: string;
  template?: string;
  state: string;
  report?: string;
  error?: string;
};

function stateMeta(state: string, L: Localize) {
  switch (state) {
    case 'starting':
      return { tone: 'running', label: L('Starting', '启动中') };
    case 'running':
      return { tone: 'running', label: L('Working', '执行中') };
    case 'completed':
      return { tone: 'done', label: L('Completed', '已完成') };
    case 'cancelled':
      return { tone: 'idle', label: L('Stopped', '已停止') };
    case 'failed':
      return { tone: 'error', label: L('Failed', '失败') };
    case 'interrupted':
      return { tone: 'warning', label: L('Interrupted', '已中断') };
    default:
      return { tone: 'idle', label: state };
  }
}

function AssistantRow({
  assistant,
  canStop,
  onStop,
  L,
}: {
  assistant: DirectAssistantRecord;
  canStop: boolean;
  onStop: () => Promise<void>;
  L: Localize;
}) {
  const [open, setOpen] = useState(assistant.state === 'running' || assistant.state === 'failed');
  const [stopping, setStopping] = useState(false);
  const meta = stateMeta(assistant.state, L);
  const isRunning = assistant.state === 'running' || assistant.state === 'starting';
  const hasDetails = !!(assistant.report || assistant.error || assistant.template);

  return (
    <article className="da-card transcript-card" data-state={meta.tone}>
      <div className="da-head">
        <button
          type="button"
          className="da-toggle"
          aria-expanded={open}
          disabled={!hasDetails}
          onClick={() => hasDetails && setOpen((v) => !v)}
        >
          <span className="da-icon" data-state={meta.tone} aria-hidden="true">
            {meta.tone === 'running' ? (
              <Loader2 size={14} className="spin" />
            ) : meta.tone === 'done' ? (
              <Check size={14} strokeWidth={2.5} />
            ) : meta.tone === 'error' || meta.tone === 'warning' ? (
              <TriangleAlert size={14} />
            ) : (
              <GitFork size={14} />
            )}
          </span>
          <span className="da-title-wrap">
            <span className="da-title-row">
              <strong>{assistant.template || L('Sub-agent', '临时助手')}</strong>
              <span className="da-state-pill" data-state={meta.tone}>
                {meta.label}
              </span>
            </span>
            <span className="da-task">{assistant.task}</span>
          </span>
          {hasDetails && <ChevronDown size={15} className="da-chevron" data-open={open || undefined} aria-hidden="true" />}
        </button>

        {canStop && isRunning && (
          <button
            type="button"
            className="da-stop-btn"
            disabled={stopping}
            onClick={async () => {
              setStopping(true);
              try {
                await onStop();
              } finally {
                setStopping(false);
              }
            }}
          >
            <Square size={11} aria-hidden="true" />
            <span>{L('Stop', '停止')}</span>
          </button>
        )}
      </div>

      {hasDetails && (
        <div className="da-fold" data-open={open || undefined} inert={!open} aria-hidden={!open}>
          <div>
            <div className="da-body">
              {assistant.report && <p className="da-report">{assistant.report}</p>}
              {assistant.error && (
                <p className="da-error" role="alert">
                  {assistant.error}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

export function DirectAssistantsStrip({
  assistants,
  canStop,
  onStop,
  L,
}: {
  assistants: DirectAssistantRecord[];
  canStop: boolean;
  onStop: (jobId: string) => Promise<void>;
  L: Localize;
}) {
  if (!assistants.length) return null;
  return (
    <section className="da-strip" aria-label={L('Scoped sub-agents', '本轮临时助手')}>
      {assistants.map((assistant) => (
        <AssistantRow
          key={assistant.id}
          assistant={assistant}
          canStop={canStop}
          onStop={() => onStop(assistant.id)}
          L={L}
        />
      ))}
    </section>
  );
}
