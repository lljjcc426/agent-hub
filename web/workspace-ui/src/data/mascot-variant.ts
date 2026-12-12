import { roppoAppearances, type AddedSkin, type RoppoSkin } from '../../../../src/roppo-palette.ts';

// The first five variants are also persisted in existing workspace preferences.
const originalVariants = {
  classic: 'alex', sage: 'slack-manager', blue: 'x-intel', clay: 'harness-audit', stone: 'x-ops',
} as const;

export type MascotVariant = typeof originalVariants[keyof typeof originalVariants] | AddedSkin | 'grassroots-team';

function isOriginal(skin: RoppoSkin): skin is keyof typeof originalVariants {
  return Object.hasOwn(originalVariants, skin);
}

export function roppoVariantFor(skin: RoppoSkin): MascotVariant {
  return isOriginal(skin) ? originalVariants[skin] : skin;
}

const skins = new Map(roppoAppearances.map(skin => [roppoVariantFor(skin), skin]));

export function roppoSkinFor(variant: MascotVariant): RoppoSkin {
  return skins.get(variant) ?? 'classic';
}
