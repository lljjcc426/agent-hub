import { useEffect } from 'react';
import type { ChatSessions } from '../../../src/chat.ts';
import type { CompanionStatus } from '../companion-state.ts';
import { RoppoCharacter } from '../roppo-character.tsx';
import { useSpotlight } from './use-spotlight.ts';

type Snapshot = ReturnType<ChatSessions['view']>;
type Actor = { id: string; label: string; kind: 'router' | 'worker' };
type Handoff = Snapshot['handoffs'][number];
type Localize = (en: string, zh: string) => string;

/**
 * Ported Lumina ChatCompanionPill:
 * Floating solid-opaque vertical capsule with RoppoCharacter, animated handoff paper arc,
 * optical kinetic sheen beam when active, and full non-truncating caption.
 */
export function ChatCompanionPill({
  visible,
  actor,
  event,
  onFinish,
  status,
  L,
  panelOpen,
  onOpen,
}: {
  visible: boolean;
  actor: Actor;
  event?: Handoff;
  onFinish?: (id: string) => void;
  status: CompanionStatus;
  L: Localize;
  panelOpen: boolean;
  onOpen: () => void;
}) {
  const spotlight = useSpotlight();

  useEffect(() => {
    if (!event || !onFinish) return;
    const timer = window.setTimeout(() => onFinish(event.id), 2600);
    return () => window.clearTimeout(timer);
  }, [event, onFinish]);

  if (!visible) return null;

  const isHandoff = !!event;
  const activeGlow =
    isHandoff ||
    status.phase === 'thinking' ||
    status.phase === 'working' ||
    status.phase === 'reviewing' ||
    status.phase === 'waiting';

  const caption = isHandoff
    ? L(`${event.from.label} → ${event.to.label}`, `${event.from.label} 交给 ${event.to.label}`)
    : status.label || actor.label;

  return (
    <div className="lum-companion-center">
      <button
        type="button"
        style={{ pointerEvents: 'auto' }}
        className={`lg-glass lg-spotlight km-sheen-host ah-companion-capsule ${
          isHandoff ? 'is-handoff' : ''
        } ${activeGlow ? 'ah-glass-elevated' : ''}`}
        aria-expanded={panelOpen}
        aria-controls="session-panel"
        aria-label={L('Open team & task overview', '查看团队与多 Agent 任务树')}
        onClick={onOpen}
        onPointerMove={spotlight.onPointerMove}
        onPointerLeave={spotlight.onPointerLeave}
      >
        {activeGlow && <span className="km-sheen-beam" aria-hidden="true" />}
        <span className="ah-companion-scene">
          {isHandoff ? (
            <>
              <RoppoCharacter
                phase="idle"
                workerId={event.from.kind === 'worker' ? event.from.id : undefined}
              />
              <span className="ah-handoff-paper" aria-hidden="true" />
              <RoppoCharacter
                phase="idle"
                workerId={event.to.kind === 'worker' ? event.to.id : undefined}
              />
            </>
          ) : (
            <RoppoCharacter
              phase={status.phase}
              workerId={actor.kind === 'worker' ? actor.id : undefined}
            />
          )}
        </span>
        <span className="ah-companion-caption">{caption}</span>
      </button>
    </div>
  );
}
