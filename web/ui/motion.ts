import type { AppearanceMotionPreference } from '../shared/appearance-store.ts'

export function getMotionPreference(): AppearanceMotionPreference {
  return window.roppoAppearance?.motionPreference ?? matchMedia('(prefers-reduced-motion: reduce)')
}
