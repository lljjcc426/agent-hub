import type { LucideIcon } from 'lucide-react';
import { Terminal } from 'lucide-react';
import { RoppoCharacter } from '../roppo-character.tsx';

export interface StarterActionItem {
  Icon: LucideIcon;
  label: string;
  text: string;
}

/**
 * Ported Lumina StarterActionsBar:
 * Clean greeting + animated RoppoCharacter (Hub) or Terminal badge (Direct) + tactile pill starters.
 */
export function StarterActionsBar({
  greeting,
  mode,
  items,
  onSelect,
}: {
  greeting: string;
  mode: 'direct' | 'team';
  items: StarterActionItem[];
  onSelect: (text: string) => void;
}) {
  return (
    <div className="ah-empty-wrap">
      {mode === 'direct' ? (
        <span className="dh-empty-badge" aria-hidden="true">
          <Terminal size={20} />
        </span>
      ) : (
        <RoppoCharacter phase="idle" />
      )}
      <h1 className="ah-empty-greeting">{greeting}</h1>
      <div className="ah-starter-row">
        {items.map(({ Icon, label, text }) => (
          <button
            key={label}
            type="button"
            className="lg-pill-btn ah-starter-btn"
            onClick={() => onSelect(text)}
          >
            <Icon size={15} style={{ color: 'var(--lum-blue)' }} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
