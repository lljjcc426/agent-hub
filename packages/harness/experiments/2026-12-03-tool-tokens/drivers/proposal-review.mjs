// Compare a full-file review with the explicit change view over one immutable proposal.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const arm = process.argv[2] || 'final'
const manifest = JSON.parse(await readFile(new URL('build-' + arm + '.json', import.meta.url)))
const moduleUrl = pathToFileURL(join(manifest.frozen, 'dist', 'runtime/proposal-review.js'))
const { reviewProposal } = await import(moduleUrl)

const endpoint = process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391'
const hash = value => createHash('sha256').update(value).digest('hex')
async function count(value) {
  const response = await fetch(new URL('/tokenize', endpoint), { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: JSON.stringify(value), add_special: false }) })
  assert.ok(response.ok)
  return (await response.json()).tokens.length
}
const before = Array.from({ length: 240 }, (_, index) => 'export const option_' + index + ' = "default"').join('\n') + '\n'
const after = before.replace('option_116 = "default"', 'option_116 = "custom"')
const base = { text: before, revision: hash(before) }
const file = { taskId: hash('child'), id: hash('proposal'), path: 'src/settings.ts',
  baseRevision: base.revision, revision: hash(after), text: after }
const full = reviewProposal(file, {}, () => base)
assert.deepEqual(full, file)
const delta = reviewProposal(file, { view: 'change' }, () => base)
assert.equal(delta.previewTruncated, false)
const change = delta.change
const oldChars = Array.from(before)
assert.equal(oldChars.slice(change.start, change.start + change.oldLength).join(''), change.before)
assert.equal(oldChars.slice(0, change.start).join('') + change.after + oldChars.slice(change.start + change.oldLength).join(''), after)
let restored = '', cursor = 0
do {
  const page = reviewProposal(file, { view: 'file', offset: cursor, limit: 217 }, () => base)
  restored += page.text
  cursor = page.nextOffset
} while (cursor !== null)
assert.equal(restored, after)
const source = moduleUrl
console.log(JSON.stringify({ mode: 'Qwen tokenizer, tool result only, no inference. Same base and proposal, one verified local change.',
  sourceSha256: hash(await readFile(source)), lines: 240, sourceBytes: Buffer.byteLength(before),
  fullTokens: await count(full), changeViewTokens: await count(delta), losslessFilePages: true }, null, 2))
