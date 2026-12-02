// Same content, steps and native file tools in each arm. Measures exact Qwen template inputs without generating tokens.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const out=new URL('./',import.meta.url)
const version=process.argv[2]??'candidate'
assert.ok(['candidate','release','final','seek'].includes(version))
const arm = version === 'seek' ? 'latest' : version
const build = JSON.parse(await readFile(new URL('build-' + arm + '.json', out)))
if (version === 'seek') {
  const handoff = await readFile(join(build.frozen, 'dist/runtime/handoff.js'))
  build.distDigest = 'handoff.js sha256 ' + createHash('sha256').update(handoff).digest('hex')
}
const {runHarness,createWorkspace,SqliteRunStore}=await import(pathToFileURL(join(build.frozen,'dist/index.js')))
const endpoint=process.env.ROPPO_TOKEN_URL || 'http://127.0.0.1:19391'
async function post(path,body) {
  const response=await fetch(endpoint+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  assert.equal(response.status,200)
  return response.json()
}
function wireMessages(items) {
  return items.map(m=>{
    if(m.role==='tool') return {role:'tool',tool_call_id:m.callId,content:m.content}
    if(m.role==='assistant' && m.calls.length) return {role:'assistant',content:m.content||null,tool_calls:m.calls.map(c=>({type:'function',id:c.id,function:{name:c.name,arguments:c.arguments}}))}
    return {role:m.role,content:m.content}
  })
}
async function exactInput(messages,tools) {
  const wire={messages:wireMessages(messages)}
  if(tools.length) wire.tools=tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}))
  const {prompt}=await post('/apply-template',wire)
  const r=await post('/tokenize',{content:prompt,add_special:true,parse_special:true})
  return r.tokens.length
}
const root=await mkdtemp(join(tmpdir(),'roppo-replay-'))
const src=i=>['decision '+['ALPHA','BRAVO','DELTA'][i],...Array.from({length:80},(_,j)=>'check '+String(j+1).padStart(2,'0')+' service '+(i+1)+' endpoints passed integration tests at revision '+(2023+j)), 'evidence '+['CARD7','BIRD4','TREE9'][i]].join('\n')
const acts=(name,args,id)=>({text:'',calls:[{id,name,arguments:JSON.stringify(args)}]})
const say=text=>({text,calls:[]})
try {
  for(let i=0;i<3;i++)await writeFile(join(root,'audit-'+i+'.txt'),src(i))
  await writeFile(join(root,'release.txt'),'release manifest 924')
  const workspace=await createWorkspace(root)
  // Validate template equivalence on real production-provider requests visible in the live Direct control.
  const ctl=JSON.parse(await readFile(new URL('calibration.json',out)))
  const calibration=[]
  for(const [idx,s] of ctl.samples.entries()){
    const messages=s.messages.slice(0,idx===0?1:3)
    const specs=workspace.tools.filter(t=>s.tools.includes(t.name))
    const count=await exactInput(messages,specs)
    calibration.push({ours:count,reported:s.usage.inputTokens})
  }
  const results=[]
  for(const mode of (version==='seek'?['tail','tail-seek']:['head','tail','short','direct']))for(const delivery of ['inline','compact']){
    const store=new SqliteRunStore(':memory:')
    const samples=[]
    const tail=mode.startsWith('tail')
    const expected=tail?'CARD7':'ALPHA'
    const provider={id:'replay',async step({messages,tools}){
      const last=messages.at(-1)
      const child=messages[0].role==='system'&&messages[0].content.includes('assigned task')
      const prompt=messages.find(m=>m.role==='user').content
      const tokens=await exactInput(messages,tools)
      samples.push({role:child?'child':'parent',input:tokens,visibleToolReplyBytes:messages.filter(m=>m.role==='tool').reduce((sum,m)=>sum+Buffer.byteLength(m.content),0),tools:tools.map(t=>t.name)})
      if(child){
        const i=Number(prompt.match(/audit-(\d)/)[1])
        if(last.role==='user')return acts('file_read',{path:'audit-'+i+'.txt',limit:8000},'read')
        const text=JSON.parse(last.content).text
        return say(mode==='short'?text.split('\n')[0]:text)
      }
      if(last.role==='user'){
        if(mode==='direct')return acts('file_read',{path:'audit-0.txt'},'read-root')
        return acts('delegate',{tasks:[0,1,2].map(i=>({prompt:'Return data from audit-'+i+'.txt',files:['audit-'+i+'.txt']}))},'delegate')
      }
      const reports=messages.find(m=>m.role==='tool'&&m.callId==='delegate')
      if(mode==='direct')return say(JSON.parse(last.content).text.split('\n')[0].split(' ')[1])
      const first=JSON.parse(reports.content)[0]
      const pages=messages.filter(m=>m.role==='tool'&&m.callId.startsWith('page-')).map(m=>JSON.parse(m.content))
      let cursor=pages.length?pages.at(-1).nextOffset:first.nextOffset
      if(mode==='tail-seek' && first.truncated && !pages.length){
        assert.ok(Number.isSafeInteger(first.characters))
        cursor=Math.max(0,first.characters-128)
      }
      if(tail && cursor!=null){
        return acts('task_result',{id:first.taskId,offset:cursor,limit:2048},'page-'+pages.length)
      }
      if(!messages.some(m=>m.role==='tool'&&m.callId==='meta'))return acts('file_read',{path:'release.txt'},'meta')
      const body=first.output??(first.preview??'')+pages.map(p=>p.output).join('')
      return say(tail?body.split('\n').at(-1).split(' ')[1]:body.split('\n')[0].split(' ')[1])
    }}
    const run=await runHarness({...workspace,provider,store,principal:'trace',prompt:'Check the release record',requestId:mode,allowDelegation:mode!=='direct',reportDelivery:delivery, limits:{maxSteps:18,maxToolCalls:20,maxChildren:3,concurrency:3,maxDepth:1,maxWallMs:60000}})
    const passed=run.status==='completed'&&run.output===expected
    assert.ok(passed,JSON.stringify({delivery,mode,run}))
    const sum=(rows,k)=>rows.reduce((a,s)=>a+s[k],0)
    results.push({delivery,mode,passed,samples,input:sum(samples,'input'),parent:sum(samples.filter(s=>s.role==='parent'),'input'),child:sum(samples.filter(s=>s.role==='child'),'input'),visibleToolReplyBytes:sum(samples,'visibleToolReplyBytes')})
    store.close()
  }
  await writeFile(new URL(version==='candidate'?'replay.json':'replay-'+version+'.json',out),JSON.stringify({build:build.distDigest,method:'Fixed actions and report text, live Qwen template plus GGUF tokenizer, no inference or generated tokens. Includes every role and repeated turn input.',calibration,reportBytes:Buffer.byteLength(src(0)),results},null,2)+'\n', {flag:'wx'})
  console.log(JSON.stringify({calibration,results:results.map(({delivery,mode,input,parent,child})=>({delivery,mode,input,parent,child}))}))
} finally {await rm(root,{recursive:true,force:true})}
