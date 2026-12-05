import { useRef, useState } from 'react';
import { ChevronDown, GitFork, Square } from 'lucide-react';
import type { Localize } from './composer-commands.tsx';

import type { DirectAssistant } from '../../src/direct-harness.ts';

function AssistantRow({
  assistant,
  canStop,
  onStop,
  onContinue,
  L,
}: {
  assistant: DirectAssistant;
  canStop: boolean;
  onStop: () => Promise<void>;
  onContinue?: (message:string,clientMessageId:string) => Promise<void>;
  L: Localize;
}) {
  const [open, setOpen] = useState(assistant.state === 'running' || assistant.state === 'failed');
  const [stopping, setStopping] = useState(false);
  const [followup,setFollowup]=useState('');
  const [sending,setSending]=useState(false);
  const pending=useRef<{text:string;id:string} | undefined>(undefined);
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
              <strong>{assistant.template || L('Sub-agent', '子 Agent')}</strong>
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

      {(assistant.report || assistant.error || onContinue) && (
        <div className="da-fold" data-open={open || undefined} inert={!open} aria-hidden={!open}>
          <div>
            <div className="da-body">
              {onContinue && !isRunning && <form onSubmit={async event=>{
                event.preventDefault();
                if(!followup.trim() || sending)return;
                const text=followup.trim();
                if(pending.current?.text!==text)pending.current={text,id:crypto.randomUUID()};
                setSending(true);
                try { await onContinue(text,pending.current.id); pending.current=undefined; setFollowup(''); } catch { /* The chat displays the request error. */ }
                finally { setSending(false); }
              }}>
                <input aria-label={L('Follow-up for this assistant','给这个助手的追问')} value={followup}
                  placeholder={L('Ask this assistant a follow-up','继续追问这个助手')} onChange={event=>setFollowup(event.target.value)}/>
                <button type="submit" disabled={sending || !followup.trim()}>{L('Continue','继续')}</button>
              </form>}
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
  onContinue,
  L,
}: {
  assistants: DirectAssistant[];
  canStop: boolean;
  onStop: (jobId: string) => Promise<void>;
  onContinue?: (id:string,message:string,clientMessageId:string)=>Promise<void>;
  L: Localize;
}) {
  if (!assistants.length) return null;
  return (
    <section className="da-strip" aria-label={L('Sub-agents for this turn', '本轮子 Agent')}>
      {assistants.map((assistant) => (
        <AssistantRow
          key={assistant.id}
          assistant={assistant}
          canStop={canStop}
          onStop={() => onStop(assistant.id)}
          onContinue={onContinue && ((message,key)=>onContinue(assistant.assistantId ?? assistant.id,message,key))}
          L={L}
        />
      ))}
    </section>
  );
}
