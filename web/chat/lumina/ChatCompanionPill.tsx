import { useEffect } from 'react';
import type { ChatSessions } from '../../../src/chat.ts';
import { RoppoCharacter } from '../roppo-character.tsx';

type Handoff = ReturnType<ChatSessions['view']>['handoffs'][number];

export function ChatCompanionPill({ visible, event, onFinish, L, onOpen }: {
  visible: boolean;
  event?: Handoff;
  onFinish: (id: string) => void;
  L: (en: string, zh: string) => string;
  onOpen: () => void;
}) {
  useEffect(() => {
    if (!event) return;
    const timer = window.setTimeout(() => onFinish(event.id), 2600);
    return () => window.clearTimeout(timer);
  }, [event, onFinish]);

  if (!visible || !event) return null;

  return (
    <div className="lum-companion-center">
      <button type="button" className="lg-glass ah-companion-capsule is-handoff" onClick={onOpen}
        aria-controls="session-panel" aria-label={L('View handoff details','查看交接详情')}>
        <span className="ah-companion-scene" aria-hidden="true">
          <RoppoCharacter phase="idle" workerId={event.from.kind === 'worker' ? event.from.id : undefined}/>
          <span className="ah-handoff-paper"/>
          <RoppoCharacter phase="idle" workerId={event.to.kind === 'worker' ? event.to.id : undefined}/>
        </span>
        <span className="ah-companion-caption">{L(`${event.from.label} → ${event.to.label}`, `${event.from.label} 交给 ${event.to.label}`)}</span>
      </button>
    </div>
  );
}
