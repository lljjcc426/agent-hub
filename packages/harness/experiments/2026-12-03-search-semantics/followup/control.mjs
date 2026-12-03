import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { reduceReports } from './receipts.mjs'
import { paths, assignments } from './case.mjs'

const [fixture, truthFile, output, dbFile] = process.argv.slice(2)
if (dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  const rows = db.prepare('SELECT task_id,type,data FROM events ORDER BY sequence').all()
  const raw = new Map(db.prepare('SELECT key,value FROM checkpoints').all().map(r => [r.key, JSON.parse(r.value)]))
  const runId = rows.find(r => r.type === 'run.started').task_id
  const reports = [...raw.entries()].filter(([k]) => k.startsWith('task/')).map(([,v]) => ({
    taskId: v.report.taskId, status: v.report.status }))
  const journal = {}, events = []
  for (const { taskId } of reports) {
    const { plan, phase, report } = raw.get('task/' + taskId)
    journal['task/' + taskId] = { plan, phase, report: { status: report.status } }
    const files = raw.get('inputs/' + taskId).files
    journal['inputs/' + taskId] = { files: Object.fromEntries(Object.entries(files).map(([p,f]) => [p,{revision:f.revision}])) }
    for (const row of rows.filter(r => r.task_id === taskId)) {
      const a = JSON.parse(row.data)
      if (row.type === 'tool.completed' && a.name === 'file_search') {
        events.push({ taskId, type: row.type, data: { attemptId:a.attemptId, name:a.name, callId:a.callId, operationId:a.operationId } })
        const key = 'tool/' + a.operationId, t = raw.get(key)
        journal[key] = Object.fromEntries(['operationId','callId','name','attemptId','taskId','phase','content','outcome'].map(k=>[k,t[k]]))
      }
      if (row.type === 'model.completed') {
        events.push({ taskId, type: row.type, data: { attemptId:a.attemptId, round:a.round } })
        const key = 'model/' + taskId + '/' + a.round
        journal[key] = { reply: { calls: raw.get(key).reply.calls } }
      }
    }
  }
  db.close()
  writeFileSync(fixture, JSON.stringify({ runId, reports, events, journal }, null, 2) + '\n')
}
const original = JSON.parse(readFileSync(fixture)), truth = JSON.parse(readFileSync(truthFile)).flask
const checks = []
function run(id, change, expected) {
  const data = structuredClone(original)
  change(data)
  const actual = reduceReports({ ...data, paths, assignments, read: k => data.journal[k] })
  assert.deepEqual(actual, expected, id)
  checks.push({ id, result: actual ? 'certified' : 'fallback' })
}
const nothing = () => {}
const firstTask = d => d.reports[0].taskId
const receiptWithHits = d => Object.values(d.journal).find(v => v.content && JSON.parse(v.content).matches.length)
function changePage(data, mapper) {
  const t = receiptWithHits(data), page = JSON.parse(t.content)
  mapper(page)
  t.content = JSON.stringify(page)
}
function changeArgs(data, mapper) {
  const target = receiptWithHits(data).callId
  const c = Object.values(data.journal).flatMap(v => v.reply?.calls ?? []).find(c => c.id === target)
  const args = JSON.parse(c.arguments)
  mapper(args)
  c.arguments = JSON.stringify(args)
}
run('actual-complete-evidence', nothing, truth)
run('unfinished-child', d=>{d.reports[0].status='failed'}, null)
run('duplicate-reported-child', d=>{d.reports[1]=d.reports[0]}, null)
run('different-run', d=>{d.runId += '-later'}, null)
run('wrong-role', d=>{d.journal['task/'+firstTask(d)].plan.provider='other'}, null)
run('missing-granted-file', d=>{delete d.journal['inputs/'+firstTask(d)].files[paths[0]]}, null)
run('nonexistent-granted-file', d=>{d.journal['inputs/'+firstTask(d)].files[paths[0]]=null}, null)
run('different-snapshot-with-no-matching-content', d=>{d.journal['inputs/'+firstTask(d)].files[paths[0]].revision='changed'}, null)
run('missing-query', d=>{d.withheld='routes.py'}, null)
run('wrong-revision-in-result', d=>changePage(d,p=>{p.matches[0].revision='stale'}), null)
run('out-of-scope-hit', d=>changePage(d,p=>{p.matches[0].path='src/other.py'}), null)
run('partial-page', d=>changePage(d,p=>{p.nextOffset=1}), null)
run('skipped-file', d=>changePage(d,p=>{p.unreadableFiles=1}), null)
run('duplicate-hit', d=>changePage(d,p=>{p.matches[0].hits.push(p.matches[0].hits[0])}), null)
run('invalid-line', d=>changePage(d,p=>{p.matches[0].hits[0].line=0}), null)
run('invalid-snippet', d=>changePage(d,p=>{p.matches[0].hits[0].snippet='wrong'}), null)
run('regex-instead-of-literal', d=>changeArgs(d,a=>{a.regex=true}), null)
run('narrower-paths', d=>changeArgs(d,a=>{a.paths=[paths[0]]}), null)
run('narrower-directory', d=>changeArgs(d,a=>{a.directory='src/flask/json'}), null)
run('continuation-page', d=>changeArgs(d,a=>{a.offset=10}), null)
run('wrong-attempt', d=>{receiptWithHits(d).attemptId += '-old'}, null)
writeFileSync(output, JSON.stringify(checks, null, 2) + '\n')
console.log(checks.length + ' reducer checks passed')
