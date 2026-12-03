// Build benchmark prompts from the same SQLite archive and task projection used by runHarness.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { SqliteRunStore } from '../dist/index.js'
import { projectContext } from '../dist/context/projection.js'

const [dataFile, outDir] = process.argv.slice(2)
const data = JSON.parse(readFileSync(dataFile, 'utf8'))
const scores = [],
  selected = []
const limitBytes = 5600,
  perStratum = 4
const instruction =
  'Answer using only the dated conversation records. Give a short direct answer, without explanation. If the records do not establish the answer, reply "no information available". Resolve relative dates against the record date.'
function material(messages) {
  // Render chronological retained messages plus the exact quote bodies selected by projection.
  return messages
    .slice(0, -1)
    .flatMap((m) => {
      if (m.role === 'system') return []
      if (!m.content.startsWith('Quoted historical records')) return [m.content]
      return JSON.parse(m.content.slice(m.content.indexOf('\n') + 1)).map((x) => x.text.trimEnd())
    })
    .join('\n')
}
for (const sample of data) {
  const store = new SqliteRunStore(':memory:')
  const conv = sample.conversation,
    scope = sample.sample_id
  const history = []
  const sessions = Object.keys(conv)
    .filter((k) => /^session_\d+$/.test(k))
    .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
  for (const key of sessions) {
    const lines = conv[key].map(
      (turn) =>
        '[' +
        turn.dia_id +
        ' ' +
        conv[key + '_date_time'] +
        '] ' +
        turn.speaker +
        ': ' +
        turn.text +
        (turn.blip_caption ? ' [image: ' + turn.blip_caption + ']' : ''),
    )
    history.push(...lines)
    const id = store.claim(scope, key, 'seed').run.runId
    store.attachSession(scope, id, 'dialogue', 'fixed', 3)
    store.journal(scope, id).put('transcript', { messages: [{ role: 'user', content: lines.join('\n') }] })
    store.finish(scope, id, 'completed', '')
  }
  const active = store.claim(scope, 'evaluation', 'frozen').run.runId
  const recent = store.attachSession(scope, active, 'dialogue', 'fixed', 3),
    archive = store.sessionEvidence(scope, active)
  const byCat = new Map()
  for (const [i, qa] of sample.qa.entries()) {
    const id = scope + '/' + i
    if (!byCat.has(qa.category)) byCat.set(qa.category, [])
    byCat.get(qa.category).push({
      id,
      hash: createHash('sha256')
        .update('roppo-v1/' + id)
        .digest('hex'),
    })
  }
  const picked = new Set(
    [...byCat.values()].flatMap((list) =>
      list
        .sort((a, b) => a.hash.localeCompare(b.hash))
        .slice(0, perStratum)
        .map((x) => x.id),
    ),
  )
  for (const [i, qa] of sample.qa.entries()) {
    const id = scope + '/' + i,
      query = qa.question
    const messages = [{ role: 'system', content: instruction }, ...recent, { role: 'user', content: query }]
    const view = projectContext(messages, [], messages.length - 1, new Set(), limitBytes, archive)
    const ranked = material(view.messages)
    let size = 0,
      at = history.length
    const max = limitBytes - Buffer.byteLength(query) - Buffer.byteLength(instruction)
    while (at > 0 && size + Buffer.byteLength(history[at - 1]) + 1 <= max)
      size += Buffer.byteLength(history[--at]) + 1
    const tail = history.slice(at).join('\n')
    const gold = qa.evidence ?? []
    const hits = (s) => [...new Set(Array.from(s.matchAll(/\[(D\d+:\d+)\s/g), (m) => m[1]))]
    const evidence = { ranked: hits(ranked), recent: hits(tail) }
    scores.push({ id, category: qa.category, gold, evidence })
    if (picked.has(id))
      selected.push({
        id,
        category: qa.category,
        question: query,
        instruction,
        ranked,
        recent: tail,
        answer: qa.answer ?? '',
        evidence: gold,
      })
  }
  store.close()
}
writeFileSync(outDir + '/retrieval.json', JSON.stringify(scores))
writeFileSync(outDir + '/selected.json', JSON.stringify(selected))
console.log(JSON.stringify({ questions: scores.length, paired: selected.length, limitBytes, perStratum }))
