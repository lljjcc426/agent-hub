// Node >=22.19. Frozen builds: see build-{baseline,staged}.json and their package archives.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const endpoint = process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391'
const digest = value => createHash('sha256').update(value).digest('hex')
async function treeDigest(root) {
  const hash = createHash('sha256')
  async function visit(prefix) {
    const items = await readdir(join(root, prefix), { withFileTypes: true })
    for (const entry of items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const file = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) await visit(file)
      else hash.update(file).update('\0').update(await readFile(join(root, file)))
    }
  }
  await visit('')
  return hash.digest('hex')
}
const specs = [
  { path: 'routing.ts', term: 'ROUTE_047', prefix: 'ROUTE', index: 47 },
  { path: 'limits.ts', term: 'LIMIT_063', prefix: 'LIMIT', index: 63 },
]
const initial = Object.fromEntries(specs.map(({ path, prefix }) => [path,
  Array.from({ length: 96 }, (_, i) => `export const ${prefix}_${String(i).padStart(3, '0')} = false;`).join('\n') + '\n']))
const expected = Object.fromEntries(specs.map(({ path, term }) => [path, initial[path].replace(term + ' = false;', term + ' = true;')]))
const answer = text => ({ text, calls: [] })
async function execute(arm, commit) {
  const manifest = JSON.parse(await readFile(new URL('./build-' + arm + '.json', import.meta.url)))
  assert.equal(manifest.base, commit)
  assert.equal(await treeDigest(join(manifest.frozen, 'dist')), manifest.distDigest)
  const { runHarness, createWorkspace, SqliteRunStore } = await import(pathToFileURL(join(manifest.frozen, 'dist/index.js')))
  const dir = await mkdtemp(join(tmpdir(), 'roppo-two-writer-'))
  const store = new SqliteRunStore(':memory:')
  const receipts = [], mutationArgs = [], artifactIds = [], finished = []
  const taskPrompt = ({ path, term }) => `Change ${term} from false to true in ${path}.`
  const readDisk = async () => Object.fromEntries(await Promise.all(specs.map(async ({ path }) => [path, await readFile(join(dir, path), 'utf8')])))
  const call = (id, name, args) => ({ text: '', calls: [{ name, id, arguments: JSON.stringify(args) }] })
  try {
    for (const [file, text] of Object.entries(initial)) await writeFile(join(dir, file), text)
    const workspace = await createWorkspace(dir, { writable: true, extendedTools: true })
    const result = await runHarness({ ...workspace, store, allowDelegation: true, principal: 'writer-test', requestId: 'pair', prompt: 'parent',
      limits: { concurrency: 2, maxChildren: 2, maxSteps: 30 }, provider: { id: 'fixed-action-provider', step: async ({ messages }) => {
        const actor = messages.find(m => m.role === 'user').content
        const last = messages.at(-1)
        const spec = specs.find(item => taskPrompt(item) === actor)
        if (last.role === 'tool') {
          const prior = messages.findLast(m => m.role === 'assistant' && m.calls.some(c => c.id === last.callId))
          receipts.push({ actor: spec?.path || 'parent', name: prior.calls.find(c => c.id === last.callId).name, content: last.content })
        }
        if (spec) {
          const { path, term } = spec
          if (last.role === 'user') return arm === 'baseline' ? call('lookup', 'file_read', { path }) : call('lookup', 'file_search', { query: term })
          if (last.callId === 'lookup') {
            const page = JSON.parse(last.content)
            assert.equal(page.nextOffset, null)
            let mutation
            if (arm === 'baseline') {
              assert.equal(page.text, initial[path]); mutation = call('stage', 'file_edit', { path, revision: page.revision, text: page.text.replace(term + ' = false;', term + ' = true;') })
            } else {
              const [hit] = page.matches; assert.equal(page.matches.length, 1); assert.equal(hit.path, path); assert.equal(hit.hits.length, 1)
              const oldText = hit.hits[0].snippet; assert.equal(hit.hits[0].line, spec.index + 1); assert.equal(oldText, term + ' = false;')
              mutation = call('stage', 'file_patch', { path, revision: hit.revision, edits: [{ oldText, newText: oldText.replace('false', 'true') }] })
            }
            mutationArgs.push({ actor: path, name: mutation.calls[0].name, content: mutation.calls[0].arguments }); return mutation
          }
          assert.equal(last.callId, 'stage'); assert.equal(JSON.parse(last.content).revision, digest(expected[path])); return answer('Staged ' + path)
        }
        assert.equal(actor, 'parent')
        if (last.role === 'user') return call('batch', 'delegate', { tasks: specs.map(item => ({ prompt: taskPrompt(item), files: [item.path], writeFiles: [item.path] })) })
        if (last.callId === 'batch') {
          assert.deepEqual(await readDisk(), initial)
          for (const [i, report] of JSON.parse(last.content).entries()) {
            const artifact = report.artifacts[0], { path } = specs[i]
            assert.equal(report.status, 'completed'); assert.equal(artifact.path, path); assert.equal(artifact.baseRevision, digest(initial[path])); assert.equal(artifact.revision, digest(expected[path])); artifactIds.push(artifact.id)
          }
          assert.equal(new Set(artifactIds).size, 2);return call('accept0', 'apply_artifact', { id: artifactIds[0] })
        }
        const reply = JSON.parse(last.content);const index = finished.length
        assert.equal(reply.revision, digest(expected[specs[index].path]));finished.push(reply.path)
        return index === 0 ? call('accept1', 'apply_artifact', { id: artifactIds[1] }) : answer('finished')
      } } })
    assert.equal(result.status, 'completed', result.output);assert.equal(result.output, 'finished');assert.equal(receipts.length, 7);assert.equal(mutationArgs.length,2);assert.deepEqual(finished,specs.map(s=>s.path))
    const disk = await readDisk();assert.deepEqual(disk, expected)
    return { commit, distDigest: manifest.distDigest, finalFiles: Object.fromEntries(Object.entries(disk).map(([path,text])=>[path,{sha256:digest(text),bytes:Buffer.byteLength(text)}])), receipts, mutationArgs }
  } finally { store.close();await rm(dir,{force:true,recursive:true}) }
}
async function measure(row) {
  const res = await fetch(new URL('/tokenize',endpoint), {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({content:row.content,add_special:false})});assert.ok(res.ok)
  return { ...row, bytes:Buffer.byteLength(row.content),tokens:(await res.json()).tokens.length }
}
async function counts(arm,sha) {
  const run=await execute(arm,sha);run.receipts=await Promise.all(run.receipts.map(measure));run.mutationArgs=await Promise.all(run.mutationArgs.map(measure))
  const sum=rows=>rows.reduce((total,row)=>total+row.tokens,0)
  run.counts={writerToolReceipts:sum(run.receipts.filter(row=>row.actor!=='parent')),parentToolReceipts:sum(run.receipts.filter(row=>row.actor==='parent')),allToolReceipts:sum(run.receipts),writerMutationArguments:sum(run.mutationArgs)}
  return run
}
const baseline=await counts('baseline','192ba3cd1bc1fd12c90150f52ffd0514b7eee539')
const candidate=await counts('staged','a2d077ba73cfa2e1430cfbc6d34f0b0b523e24fe')
assert.deepEqual(baseline.finalFiles,candidate.finalFiles)
const model=await (await fetch(new URL('/v1/models',endpoint))).json()
console.log(JSON.stringify({ tokenizer:model.data[0].id,method:'Two independent per-file authors. A fixed provider routes actions through the genuine delegate, file tools, proposal and parent apply paths. Raw tool result text and raw mutation argument strings measured individually by the Qwen tokenizer with add_special=false. No model inference; template overhead, all prompts, repeated history, tool schemas, non-mutation call arguments, text generation and total model usage are unmeasured.',initialFileBytes:Object.fromEntries(Object.entries(initial).map(([path,text])=>[path,Buffer.byteLength(text)])),baseline,candidate },null,2))
