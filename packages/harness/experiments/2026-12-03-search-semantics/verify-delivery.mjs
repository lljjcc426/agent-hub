// Scripted calls exercise the repeat condition. They have no model token metric.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [baseline, repeated, evidence, root, out] = process.argv.slice(2)
const results = {}
for (const [arm, dir] of Object.entries({ baseline, repeated, evidence })) {
  const { createWorkspace, runHarness, SqliteRunStore } = await import(pathToFileURL(join(dir,'dist/index.js')))
  const workspace = await createWorkspace(root,{ extendedTools:true })
  const file = 'src/_pytest/config/argparsing.py'
  const inputs = [{ query:'argparsing.py', paths:[file] }, { query:'argparsing.py', paths:[file] },
    { query:'argparsing.py', paths:['src/_pytest/helpconfig.py'] },
    { query:'pytestdebug.log',paths:['src/_pytest/helpconfig.py'] }, { query:'pytestdebug.log',paths:['src/_pytest/helpconfig.py'] }]
  const pages = []
  let turn = 0
  const provider = { id:'scripted', async step(req) {
    if (turn) pages.push(JSON.parse(req.messages.findLast(m=>m.role==='tool').content))
    if (turn === inputs.length) return {text:'done',calls:[]}
    const index = turn++
    return {text:'',calls:[{id:'s'+index,name:'file_search',arguments:JSON.stringify(inputs[index])}]}
  } }
  const store = new SqliteRunStore(':memory:')
  try {
    const result = await runHarness({ ...workspace, store, provider, principal:'study', requestId:'control', prompt:'Run the search control',
      limits:{maxSteps:9,maxToolCalls:8} })
    assert.equal(result.status,'completed')
    assert.equal(pages.length,5)
    const hints = pages.map(x=>Boolean(x.runtimeHint)), names = pages.map(x=>x.filenameEvidence?.exactCount ?? null)
    assert.deepEqual(hints,arm === 'repeated' ? [false,true,false,false,false] : Array(5).fill(false))
    assert.deepEqual(names,arm === 'evidence' ? [1,1,0,null,null] : Array(5).fill(null))
    assert.ok(pages.every(page=>!Object.hasOwn(page,'searchedRevision')))
    results[arm] = { hints, filenameExactCounts:names, pages:pages.map(({runtimeHint,filenameEvidence,...original})=>original) }
  } finally {store.close()}
}
assert.deepEqual(results.repeated.pages,results.baseline.pages)
assert.deepEqual(results.evidence.pages,results.baseline.pages)
writeFileSync(out,JSON.stringify(results,null,2)+'\n')
