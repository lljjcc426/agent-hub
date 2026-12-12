import { useReducedMotionConfig } from 'framer-motion';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { BlobMascot, MASCOT_SKIN_OPTIONS, type MascotVariant } from './BlobMascot';
import { gestures, type Gesture } from './roppo-gestures';

const names: Record<Gesture, [string, string]> = {
  wave: ['挥手', 'Wave'], bounce: ['弹跳', 'Bounce'], spin: ['转圈', 'Spin'], wink: ['眨眼', 'Wink'],
  heart: ['送心', 'Heart'], bow: ['鞠躬', 'Bow'], peek: ['捉迷藏', 'Peekaboo'], dance: ['跳舞', 'Dance'],
};

export function RoppoActions({ onPlay }: { onPlay: (kind: Gesture) => void }) {
  const english = useInterfacePreferences().language === 'en';
  const label = english ? 'Actions' : '动作';
  const reducedMotion = useReducedMotionConfig();
  if (reducedMotion) return null;
  return (
    <div className="roppo-actions">
      <div className="roppo-palette-heading">{label}</div>
      <div role="group" aria-label={label}>
        {gestures.map(kind => <button type="button" key={kind} onClick={() => onPlay(kind)}>
          {names[kind][english ? 1 : 0]}
        </button>)}
      </div>
    </div>
  );
}

interface RoppoPaletteProps {
  variant: MascotVariant;
  onChange: (next: MascotVariant) => void;
  compact?: boolean;
  disabled?: boolean;
}

export function RoppoPalette({ variant, onChange, compact, disabled }: RoppoPaletteProps) {
  const english = useInterfacePreferences().language === 'en';
  const label = english ? 'Color' : '颜色';
  const current = MASCOT_SKIN_OPTIONS.find(option => option.variant === variant);
  return (
    <div className="roppo-palette" data-compact={compact || undefined}>
      {!compact && <div className="roppo-palette-heading">
        <span>{label}</span>
        <span>{english ? current?.english : current?.label}</span>
      </div>}
      <div className="roppo-swatches" role="group" aria-label={compact ? (english ? 'Default appearance' : '默认形象') : label}>
        {MASCOT_SKIN_OPTIONS.map(option => {
          const name = english ? option.english : option.label;
          return <button key={option.variant} type="button" title={name} aria-label={name}
            aria-pressed={option.variant === variant} disabled={disabled}
            onClick={() => onChange(option.variant)}>
            <BlobMascot variant={option.variant} state="idle" size={compact ? 31 : 38}
              interactive={false} animated={false} />
          </button>;
        })}
      </div>
    </div>
  );
}
