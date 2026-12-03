import { useState } from 'react';
import { ChevronDown, GitFork, Square } from 'lucide-react';
import type { Localize } from './composer-commands.tsx';

import type { DirectAssistant } from '../../src/direct-harness.ts';

function AssistantRow({
  assistant,
  canStop,
  onStop,
  L,
}: {
  assistant: DirectAssistant;
  canStop: boolean;
  onStop: () => Promise<void>;
  L: Localize;
}) {
  const [open, setOpen] = useState(assistant.state === 'running' || assistant.state === 'failed');
  const [stopping, setStopping] = useState(false);
  const isRunning = assistant.state === 'running' || assistant.state === 'starting';
  const hasDetails = !!(assistant.task || assistant.report || assistant.error);

  return (
    <article className="da-card transcript-card">
      <div className="da-head">
        <button
          type="button"
          className="da-toggle"
          aria-expanded={open}
          disabled={!hasDetails}
          onClick={() => hasDetails && setOpen((v) => !v)}
        >
          <span className="da-icon" aria-hidden="true">
            <GitFork size={14} />
          </span>
          <span className="da-title-wrap">
            <span className="da-title-row">
              <strong>{assistant.template || L('Sub-agent', '临时助手')}</strong>
            </span>
            <span className="da-task" data-open={open || undefined}>{assistant.task}</span>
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

      {(assistant.report || assistant.error) && (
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
  assistants: DirectAssistant[];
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
