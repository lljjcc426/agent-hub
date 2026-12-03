import type { LucideIcon } from 'lucide-react';

export interface StarterActionItem {
  Icon: LucideIcon;
  label: string;
  text: string;
}

/**
 * Ported Lumina StarterActionsBar:
 * Greeting and suggested prompts for the active mode.
 */
export function StarterActionsBar({
  greeting,
  items,
  onSelect,
}: {
  greeting: string;
  items: StarterActionItem[];
  onSelect: (text: string) => void;
}) {
  return (
    <div className="ah-empty-wrap">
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
