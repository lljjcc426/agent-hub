import { useCallback, type PointerEvent } from 'react';

/**
 * Tracks pointer coordinates relative to an element and writes CSS custom
 * properties (--mx, --my, --spot-opacity) for Apple Liquid Glass specular
 * rim highlights without causing React re-renders.
 */
export function useSpotlight() {
  const onPointerMove = useCallback((e: PointerEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    el.style.setProperty('--mx', `${x.toFixed(1)}px`);
    el.style.setProperty('--my', `${y.toFixed(1)}px`);
    el.style.setProperty('--spot-opacity', '1');
  }, []);

  const onPointerLeave = useCallback((e: PointerEvent<HTMLElement>) => {
    e.currentTarget.style.setProperty('--spot-opacity', '0');
  }, []);

  return { onPointerMove, onPointerLeave };
}
