import { useState } from 'react';
import { ChevronDown, Wrench } from 'lucide-react';
import type { ChatSessions } from '../../../src/chat.ts';
import { toolLabel } from '../tool-trace.tsx';

type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];
type Localize = (en: string, zh: string) => string;

export function ThinkingActivityCard({ calls, L, arrival }: {
  calls: ChatCall[];
  L: Localize;
  arrival?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const tools = calls.filter(call => call.kind === 'tool');
  if (!tools.length) return null;

  return (
    <section className="lg-glass ah-transcript-card tool-record" data-arrival={arrival}>
      <button type="button" className="tool-record-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Wrench size={14} aria-hidden="true"/>
        <span>{L(`Tool calls (${tools.length})`, `工具调用（${tools.length}）`)}</span>
        <ChevronDown size={14} className={`trace-chevron ${expanded ? 'is-open' : ''}`} aria-hidden="true"/>
      </button>
      <div className="ah-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}>
        <div>
          <ol className="tool-record-list">
            {tools.map(call => <li key={call.id}>{toolLabel(call, L)}</li>)}
          </ol>
        </div>
      </div>
    </section>
  );
}
