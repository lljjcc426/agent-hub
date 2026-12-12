// Stable preference values shared by the API, the workspace, and classic Chat.
export const roppoAppearances = [
  'classic', 'sage', 'blue', 'clay', 'stone',
  'berry', 'citrus', 'honey', 'lagoon', 'cobalt', 'iris', 'blush',
] as const
export type RoppoSkin = typeof roppoAppearances[number]
export type AddedSkin = Exclude<RoppoSkin, 'classic' | 'sage' | 'blue' | 'clay' | 'stone'>

export const roppoColors: Record<RoppoSkin, readonly [string, string]> = {
  classic: ['Charcoal', '经典炭黑'], sage: ['Sage', '鼠尾草绿'], blue: ['Mist blue', '雾蓝'],
  clay: ['Clay', '陶土棕'], stone: ['Stone', '岩灰'], berry: ['Berry', '莓果红'],
  citrus: ['Tangerine', '蜜橙'], honey: ['Honey', '蜂蜜黄'], lagoon: ['Lagoon', '湖水青'],
  cobalt: ['Cobalt', '钴蓝'], iris: ['Iris', '鸢尾紫'], blush: ['Blossom', '樱花粉'],
}
