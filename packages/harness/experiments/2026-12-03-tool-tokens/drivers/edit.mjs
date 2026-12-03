// Natural code-maintenance task, with the same specified delegation topology in both arms.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
const arm=process.argv[2]
assert.ok(['baseline','candidate','final','staged'].includes(arm))
const out=new URL('./', import.meta.url)
const build=JSON.parse(await readFile(new URL('build-' + arm + '.json',out)))
const {runHarness,createWorkspace,SqliteRunStore,createModelProvider}=await import(pathToFileURL(join(build.frozen,'dist/index.js')))
const source=Array.from({length:24}, (_,i)=>i===12 ? 'worker_timeout_seconds=20' : 'component_' + (i+1).toString().padStart(2,'0') + '_retry_count=' + (i%3+1)).join('\n') + '\n'
const expected=source.replace('worker_timeout_seconds=20','worker_timeout_seconds=35')
const root=await mkdtemp(join(tmpdir(),'roppo-qwen-one-edit-'))
const filename='worker.conf'
const options={protocol:'chat-completions',model:'qwen3-8b',baseUrl:(process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391') + '/v1',maxOutputTokens:1200,timeoutMs:240000}
const base=createModelProvider(options)
const store=new SqliteRunStore(':memory:')
const samples=[]
let attemptedQwenCalls=0
const observed={id:base.id, async step(req){
  attemptedQwenCalls++
  const result=await base.step(req)
  samples.push({owner:req.messages[0]?.content.includes('assigned task')?'child':'parent',tools:req.tools.map(t=>t.name),messages:structuredClone(req.messages),reply:{text:result.text,calls:result.calls},usage:result.usage})
  return result
}}
try {
  await writeFile(join(root,filename),source)
  const workspace=await createWorkspace(root,{writable:true,extendedTools:true})
  const plan={tasks:[{files:[filename],writeFiles:[filename],prompt:'Change only worker_timeout_seconds from 20 to 35 in worker.conf. Use the available file tools, preserve all other bytes, and submit your proposed change.'}]}
  const prompt='Make the following change using one assistant. Call delegate with exactly ' + JSON.stringify(plan) + '. Review the reported proposal and call apply_artifact with its id. Finish with a brief status. Do not edit the workspace yourself.'
  const run=await runHarness({...workspace,store,provider:observed,principal:'qwen-edit-bench',requestId:'edit',prompt,allowDelegation:true,limits:{maxSteps:14,maxToolCalls:16,maxDepth:1,maxChildren:1,maxWallMs:440000}})
  const actual=await readFile(join(root,filename),'utf8')
  const events=store.events('qwen-edit-bench',run.runId,0,1000)
  const tools=events.filter(e=>e.type==='tool.completed' || e.type==='tool.rejected').map(e=>({actor:e.taskId===run.runId?'parent':'child',name:e.data.name,type:e.type}))
  const complete=attemptedQwenCalls===samples.length && samples.every(s=>s.usage) && samples.length===events.filter(e=>e.type==='model.started').length
  const summarize=rows=>Object.fromEntries(['inputTokens','outputTokens','cachedInputTokens'].map(k=>[k,rows.every(r=>Number.isInteger(r.usage?.[k]))?rows.reduce((s,r)=>s+r.usage[k],0):null]))
  const observedTotals=summarize(samples)
  const totals=complete?observedTotals:Object.fromEntries(Object.keys(observedTotals).map(k=>[k,null]))
  const passed=run.status==='completed' && actual===expected && tools.some(t=>t.actor==='parent' && t.name==='apply_artifact' && t.type==='tool.completed') && events.filter(e=>e.type==='artifact.proposed').length===1
  const result={arm,model:options.model,source,expected,actual,prompt,build:build.distDigest,run,tools,samples,passed,complete,attemptedQwenCalls,observedTotals,totals,byRole:Object.fromEntries(['parent','child'].map(a=>[a,summarize(samples.filter(s=>s.owner===a))]))}
  await writeFile(new URL(arm+'-edit-1.json',out),JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify({arm,passed,totals,tools}))
} finally {store.close(); await rm(root,{recursive:true,force:true})}
