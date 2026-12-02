/** Records must be authorized by the caller before indexing. Offsets are Unicode code points. */
export interface EvidencePassage {
  id: string
  text: string
  origin: string
  date?: string
}
const stop = new Set(
  'a an the to for in is was were be been at on of with and or as by it this that what which does did do have has had how when give please from about using who would can could should their they she he his her'.split(
    ' ',
  ),
)

export function evidenceTerms(text: string): string[] {
  const words: string[] = []
  for (const match of text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\p{Script=Han}+)/gu, ' $1 ')
    .matchAll(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu)) {
    const word = match[0]
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = [...word]
      if (chars.length === 1) words.push(word)
      for (let i = 1; i < chars.length; i++) words.push(chars[i - 1]! + chars[i]!)
    } else if (!stop.has(word)) {
      words.push(
        word.length > 5 && word.endsWith('ies')
          ? word.slice(0, -3) + 'y'
          : word.length > 4 && word.endsWith('s') && !word.endsWith('ss')
            ? word.slice(0, -1)
            : word,
      )
    }
  }
  return words
}

/** Split without altering any original character. Line boundaries keep unrelated log entries apart. */
export function passages(text: string, maxChars = 440): string[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw RangeError('Invalid passage size')
  const result: string[] = []
  for (const line of text.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    const chars = Array.from(line)
    for (let i = 0; i < chars.length; i += maxChars) result.push(chars.slice(i, i + maxChars).join(''))
  }
  return result
}

/** BM25 over an authorized collection. Frequencies, tie breaks and original IDs are reproducible. */
export class EvidenceIndex {
  private readonly postings = new Map<string, [number, number][]>()
  private readonly lengths: number[] = []
  private readonly average: number
  constructor(private readonly entries: readonly EvidencePassage[]) {
    let total = 0
    for (const [i, entry] of entries.entries()) {
      const tokens = evidenceTerms(entry.text + ' ' + (entry.date ?? ''))
      this.lengths.push(tokens.length)
      total += tokens.length
      const counts = new Map<string, number>()
      for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1)
      for (const [t, n] of counts) {
        let list = this.postings.get(t)
        if (!list) this.postings.set(t, (list = []))
        list.push([i, n])
      }
    }
    this.average = total / Math.max(1, entries.length) || 1
  }
  search(query: string, limit: number): EvidencePassage[] {
    const scores = new Map<number, number>()
    for (const term of new Set(evidenceTerms(query))) {
      const list = this.postings.get(term)
      if (!list) continue
      const idf = Math.log1p((this.entries.length - list.length + 0.5) / (list.length + 0.5))
      for (const [i, tf] of list) {
        const norm = 1.2 * (0.25 + (0.75 * this.lengths[i]!) / this.average)
        scores.set(i, (scores.get(i) ?? 0) + (idf * tf * 2.2) / (tf + norm))
      }
    }
    return [...scores]
      .sort(([a, x], [b, y]) => y - x || b - a)
      .slice(0, limit)
      .map(([i]) => this.entries[i]!)
  }
}

export interface SessionEvidence {
  readonly through: number
  search(query: string, limit: number): EvidencePassage[]
  read(id: string): EvidencePassage | undefined
}
