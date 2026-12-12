// Stable preference values shared by the API, the workspace, and classic Chat.
const original = ['classic', 'sage', 'blue', 'clay', 'stone'] as const
const added = ['berry', 'citrus', 'honey', 'lagoon', 'cobalt', 'iris', 'blush'] as const
export const roppoAppearances = [...original, ...added] as const
export type RoppoSkin = typeof roppoAppearances[number]
export type AddedSkin = typeof added[number]

// Keep the original numeric worker swatches 0–3 compatible with older UI records.
export const workerSkins: readonly RoppoSkin[] = [...roppoAppearances.slice(1), 'classic']

export function workerColorIndex(id: string) {
  let hash = 0
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return hash % workerSkins.length
}

// Legacy profiles have no saved appearance. Their color must not depend on list order.
export function roppoAppearanceForId(id: string): RoppoSkin {
  return workerSkins[workerColorIndex(id)]!
}

// Spread a batch of new assistants across the palette, starting with the new colors.
export function nextRoppoAppearance(used: Iterable<RoppoSkin>): RoppoSkin {
  const counts = new Map<RoppoSkin, number>()
  for (const color of used) counts.set(color, (counts.get(color) ?? 0) + 1)
  return [...added, ...original].reduce((best, color) =>
    (counts.get(color) ?? 0) < (counts.get(best) ?? 0) ? color : best)
}

export const roppoColors: Record<RoppoSkin, readonly [string, string]> = {
  classic: ['Charcoal', '经典炭黑'], sage: ['Sage', '鼠尾草绿'], blue: ['Mist blue', '雾蓝'],
  clay: ['Clay', '陶土棕'], stone: ['Stone', '岩灰'], berry: ['Berry', '莓果红'],
  citrus: ['Tangerine', '蜜橙'], honey: ['Honey', '蜂蜜黄'], lagoon: ['Lagoon', '湖水青'],
  cobalt: ['Cobalt', '钴蓝'], iris: ['Iris', '鸢尾紫'], blush: ['Blossom', '樱花粉'],
}
