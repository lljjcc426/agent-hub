// Evaluate raw session retrieval without a generative judge. Do not expose answer-bearing session IDs to the ranker.
import { createReadStream, writeFileSync } from 'node:fs'
import { EvidenceIndex, passages } from '../dist/index.js'
const [file, out] = process.argv.slice(2)
async function* examples() {
  let buf = '',
    start = -1,
    depth = 0,
    inString = false,
    escape = false,
    offset = 0
  for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
    buf += chunk
    for (; offset < buf.length; offset++) {
      const c = buf[offset]
      if (inString) {
        if (escape) escape = false
        else if (c === '\\') escape = true
        else if (c === '"') inString = false
        continue
      }
      if (c === '"') {
        inString = true
        continue
      }
      if (c === '{') {
        if (!depth) start = offset
        depth++
      }
      if (c === '}') {
        depth--
        if (!depth) {
          yield JSON.parse(buf.slice(start, offset + 1))
          buf = buf.slice(offset + 1)
          offset = -1
          start = -1
        }
      }
    }
  }
  if (depth || inString) throw Error('Incomplete dataset')
}
const results = []
for await (const row of examples()) {
  const records = []
  for (const [i, session] of row.haystack_sessions.entries()) {
    for (const turn of session) {
      for (const text of passages(turn.content))
        records.push({ id: String(i), origin: turn.role, date: row.haystack_dates[i], text })
    }
  }
  const ranked = new EvidenceIndex(records).search(row.question, records.length)
  const ids = [...new Set(ranked.map((p) => row.haystack_session_ids[Number(p.id)]))].slice(0, 5)
  const recent = row.haystack_session_ids.slice(-5)
  results.push({
    id: row.question_id,
    type: row.question_type,
    abstention: row.question_id.endsWith('_abs'),
    gold: row.answer_session_ids,
    ranked: ids,
    recent,
  })
}
writeFileSync(out, JSON.stringify(results))
const groups = ['all', ...new Set(results.map((r) => r.type))]
for (const g of groups) {
  const group = results.filter((r) => (g === 'all' || r.type === g) && r.gold.length && !r.abstention)
  const scores = {}
  for (const m of ['ranked', 'recent']) {
    scores[m] = {
      recall5:
        group.reduce((n, r) => n + r.gold.filter((id) => r[m].includes(id)).length / r.gold.length, 0) /
        group.length,
      allEvidence5: group.filter((r) => r.gold.every((id) => r[m].includes(id))).length / group.length,
    }
  }
  console.log(JSON.stringify({ group: g, n: group.length, ...scores }))
}
