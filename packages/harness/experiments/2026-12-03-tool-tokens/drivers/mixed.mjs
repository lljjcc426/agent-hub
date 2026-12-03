// Three deterministic evidence-producing assistants + a real local Qwen decision maker.
// The first coordinator action fixes the same topology and reports in both arms.
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const [version,delivery]=process.argv.slice(2)
assert.ok(['candidate','release','final','latest'].includes(version)&&['compact','inline'].includes(delivery))
const out=new URL('./',import.meta.url)
const build=JSON.parse(await readFile(new URL('build-'+version+'.json',out)))
const {runHarness,createWorkspace,createModelProvider,SqliteRunStore}=await import(pathToFileURL(join(build.frozen,'dist/index.js')))
const root=await mkdtemp(join(tmpdir(),'roppo-reports-eval-'))
const labels=['AMD8','QFX2','LKJ7']
const files=labels.map((v,i)=>'group-'+i+'.txt')
const reports=labels.map((v,i)=>['RESULT_CODE='+v,...Array.from({length:80},(_,j)=>'check '+String(j+1).padStart(2,'0')+' service '+(i+1)+' endpoints passed integration tests at revision '+(2023+j))].join('\n'))
const store=new SqliteRunStore(':memory:')
const qwen=createModelProvider({protocol:'chat-completions',model:'qwen3-8b',baseUrl:(process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391') + '/v1',maxOutputTokens:260,timeoutMs:480000})
const plans=files.map(path=>({files:[path],prompt:'Read '+path+' and return its full report.'}))
const action=(name,args)=>({text:'',calls:[{id:name,name,arguments:JSON.stringify(args)}]})
let attemptedQwenCalls=0
const modelSamples=[]
try{
  for(const [i,path] of files.entries())await writeFile(join(root,path),reports[i])
  const workspace=await createWorkspace(root)
  const provider={id:qwen.id,async step(req){
    const m=req.messages
    if(m[0]?.content.includes('assigned task')){
      const file=m.find(v=>v.role==='user').content.match(/group-\d\.txt/)[0]
      if(m.at(-1).role==='user')return action('file_read',{path:file,limit:8000})
      return {text:JSON.parse(m.at(-1).content).text,calls:[]}
    }
    if(m.at(-1).role==='user')return action('delegate',{tasks:plans})
    attemptedQwenCalls++
    const result=await qwen.step(req)
    modelSamples.push({messages:structuredClone(m),reply:{text:result.text,calls:result.calls},usage:result.usage,tools:req.tools.map(t=>t.name)})
    return result
  }}
  const run=await runHarness({...workspace,provider,store,principal:'mixed',requestId:'mixed',reportDelivery:delivery,allowDelegation:true,limits:{maxSteps:14,maxToolCalls:10,maxWallMs:540000,maxChildren:3,concurrency:3,maxDepth:1},
    instructions:'You are the release coordinator. Given the three ordered assistant reports, return the RESULT_CODE values as a JSON array of strings in their original order. Reply with the array alone.',
    prompt:'Get the three full group reports using delegation, then return their three RESULT_CODE values in order.'})
  const events=store.events('mixed',run.runId,0,500)
  const children=events.filter(e=>e.type==='task.completed'&&e.taskId!==run.runId)
  const correctReports=children.length===reports.length&&reports.every(r=>children.some(e=>e.data.output===r))
  const outputs=events.filter(e=>e.type==='tool.completed'&&e.data.name==='delegate').map(e=>JSON.parse(e.data.output))
  let correctAnswer=false
  try{correctAnswer=JSON.stringify(JSON.parse(run.output.trim()))===JSON.stringify(labels)}catch{}
  const passed=run.status==='completed'&&correctReports&&correctAnswer
  const completeMetering=attemptedQwenCalls>0&&modelSamples.length===attemptedQwenCalls
  const meter=key=>completeMetering&&modelSamples.every(s=>Number.isInteger(s.usage?.[key]))?modelSamples.reduce((n,s)=>n+s.usage[key],0):null
  const totals={input:meter('inputTokens'),output:meter('outputTokens'),cached:meter('cachedInputTokens')}
  const result={version,delivery,build:build.distDigest,method:'First delegate and all six child steps are deterministic. All coordinator steps after delegation are real unmodified Qwen inference. Worker model usage is exactly zero in this fixture. Input and output totals include every actual model call.',attemptedQwenCalls,completeMetering,expected:labels,reportBytes:reports.map(r=>Buffer.byteLength(r)),correctReports,passed,run,modelSamples,totals,excerpts:outputs.map(batch=>batch.map(r=>r.truncated===true)),reportCoordinates:outputs.map(batch=>batch.map(r=>({characters:r.characters??null,nextOffset:r.nextOffset??null})))}
  await writeFile(new URL(version+'-mixed-'+delivery+'.json',out),JSON.stringify(result,null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify({version,delivery,passed,totals,reportBytes:result.reportBytes,output:run.output}))
}finally{store.close(); await rm(root,{recursive:true,force:true})}
