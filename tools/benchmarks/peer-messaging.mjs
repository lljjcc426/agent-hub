// node --import tsx tools/benchmarks/peer-messaging.mjs <output-dir> <relay|peer|after> <pair> [--route-only]
import {execFileSync} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Runtime} from '../../src/runtime.ts'
import {configSchema} from '../../src/config.ts'

const [output,route,pair,mode]=process.argv.slice(2)
const routeOnly=mode==='--route-only'
if(mode&&!routeOnly)throw Error('Unknown benchmark mode')
if(!output||!['peer','relay','after'].includes(route)||!pair)throw Error('Supply an output directory, route and pair ID')
const out=resolve(output);mkdirSync(out,{recursive:true})
const root=realpathSync(mkdtempSync(join(out,route+'-'+pair+'-'))),cwd=join(root,'project')
mkdirSync(cwd)
const code=i=>createHash('sha256').update(pair+'-'+i).digest('hex').slice(0,6).toUpperCase()
const index=parseInt(code(7).at(-1),16)%3
const key='case-'+code(index),answer='E-'+code(index+3)
const padding='\n'+('Fixture metadata. '.repeat(24))+'\n' // Above the small-file inline threshold.
writeFileSync(join(cwd,'client.txt'),'Current failing client case: '+key+padding)
writeFileSync(join(cwd,'server.txt'),[0,1,2].map(i=>'case-'+code(i)+' => E-'+code(i+3)).join('\n')+padding)
const config=configSchema.parse({stateDir:join(root,'state'),port:0,model:'gpt-6-luna',codex:process.env.ROPPO_BENCH_CODEX||'codex',
  directTurnTimeoutMs:240000,execution:{backend:'codex',direct:{effort:'low'},router:{mode:'assessment'},workers:[]},
  work:{sandboxDriver:'disabled',network:true},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
const h=new Runtime(config), chat=h.chat.create('owner',{cwd,sourceId:'local'},'direct')
// Observe the real host boundary. Every tool call and inference still runs through the ordinary product.
const activity=[]
const runModel=h.runModel.bind(h)
h.runModel=(request,...rest)=>{
  const invoke=request.onTool
  if(!request.directTurn || !invoke)return runModel(request,...rest)
  const child=request.role==='subagent'
  // Disable the other transport in the controlled comparison. Luna still chooses each tool, argument and response.
  const hideMessage=routeOnly && (route==='relay' && child || route==='peer' && !child)
  const tools=hideMessage ? request.tools?.filter(t=>t.name!=='assistant_message') : request.tools
  let input=request.input
  if(routeOnly && route==='relay' && child){
    const payload=JSON.parse(input)
    delete payload.peers
    input=JSON.stringify(payload)
  }
  return runModel({...request,tools,input,onTool:async(name,args,id)=>{
    if(hideMessage && name==='assistant_message')return {success:false,contentItems:[{type:'inputText',text:'This communication route is disabled for this comparison.'}]}
    const row={name,agent:request.activity?.agentId,args}
    activity.push(row)
    const result=await invoke(name,args,id)
    row.success=result.success
    return result
  }},...rest)
}
h.chat.chooseDirectModel(chat.id,'owner',{backendId:'codex',model:'gpt-6-luna',effort:'low'})
const files=['client.txt','server.txt']
const client='You own the client. Consult only client.txt. Identify its case. '
const server='You own the API. Consult only server.txt. Remember the mappings. '
const tasks=[
  {title:'Client',files,task:client+(route==='peer'
    ? 'Use the supplied peers roster. Send API one question with your case ID, scope=peer and question=true. Finish this step when sent. On receiving the error code, report case=<case ID> error=<error code>.'
    : 'Report your case ID to the lead. Only the lead communicates with the API. When the lead sends you an error code, report case=<your original case ID> error=<the supplied code>.')},
  {title:'API',files,task:server+(route==='peer'
    ? 'Return READY until a teammate asks a question. Send its sender the matching error code using scope=peer and replyTo=<question ID>. Your report to the lead is READY.'
    : 'Communicate only with the lead. Return READY first. When the lead sends a case ID, return the matching error code.')},
]
if(route==='after'){tasks[0].key='client';tasks[0].task=client+'Report the case only.';tasks[1].after=['client'];tasks[1].task=server+'Using the upstream case, report exactly case=... error=... .'}
const instructions=route==='peer'
  ? 'The children exchange the question and answer. Return the completed Client report verbatim. If it failed, return INCOMPLETE.'
  :route==='after'?'Relay just the downstream answer.'
  : 'Take the case in the Client report. Call assistant_message on API: "Return the server error code for <case>." Then call assistant_message on Client: "The API returned <code> for <case>. Confirm with case=<case> error=<code>." Fill the placeholders with the actual values. Return that Client report verbatim.'
const text='Resolve the client/API contract mismatch. You are the lead. Call direct_delegate in the foreground with the following exact assignments. Keep the task text intact. '+JSON.stringify({tasks})+' '+instructions+' Use only the provided coordination tools. The lead does not read either file.'
const start=Date.now(), {runId}=h.chat.send(chat.id,'owner',{text,clientMessageId:randomUUID()})
try{
  let job
  while(Date.now()-start<360000){await h.tick();job=h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId);if(job&&!['pending','running','background'].includes(job.state))break;await delay(100)}
  const elapsedMs=Date.now()-start
  const usage=h.store.list('model-usage').filter(u=>u.triggerId===runId).map(u=>({role:u.role,model:u.model,state:u.state,steps:Object.values(u.steps??{}).map(({inputTokens,outputTokens,cachedInputTokens})=>({inputTokens,outputTokens,cachedInputTokens}))}))
  const totals=usage.flatMap(u=>u.steps).reduce((sum,s)=>({input:sum.input+(s.inputTokens??0),output:sum.output+(s.outputTokens??0),cached:sum.cached+(s.cachedInputTokens??0)}),{input:0,output:0,cached:0})
  const final=h.store.list('chat-message').filter(m=>m.runId===runId&&m.role==='assistant'&&!m.commentary).at(-1)?.text??''
  const work=h.work.list('direct:'+runId).filter(w=>w.kind==='agent').map(w=>({id:w.id,name:w.timelineTitle,stable:w.assistantId??w.id,state:w.state,report:w.result?.report,error:w.error}))
  const tools=h.store.list('execution-call').filter(c=>c.triggerId===runId&&c.kind==='tool').map(c=>({name:c.name,agent:c.agentId,state:c.state}))
  const team=h.store.get('direct-team',runId)?.team
  const letters=team?.letters.map(({from,to,question,replyTo,state,text})=>({from,to,question,replyTo,state,text}))??[]
  const relays=activity.filter(t=>!t.agent&&t.name==='assistant_message'&&t.args?.id&&t.args?.message&&t.success)
  const parents=relays.length
  const who=id=>work.find(w=>w.id===id||w.stable===id)?.name
  const readPaths=activity.filter(t=>t.name==='direct_read'&&t.success).map(t=>({actor:who(t.agent),path:t.args.path}))
  const readOK=readPaths.some(r=>r.actor==='Client'&&r.path==='client.txt')&&readPaths.some(r=>r.actor==='API'&&r.path==='server.txt')&&
    readPaths.every(r=>r.path===({Client:'client.txt',API:'server.txt'})[r.actor])&&
    !activity.some(t=>['direct_search','workspace_shell','file_read'].includes(t.name)&&t.success)
  const correct=final.includes(key)&&final.includes(answer)&&work.some(w=>w.name===(route==='after'?'API':'Client')&&w.report?.includes(key)&&w.report.includes(answer))
  const verified=job?.state==='done'&&correct&&readOK&&work.every(w=>w.state==='completed')&&usage.length>0&&usage.every(u=>u.model==='gpt-6-luna'&&u.steps.length&&u.steps.every(s=>s.inputTokens!=null&&s.outputTokens!=null))&&
    (route==='peer'?parents===0&&letters.some(l=>l.question&&l.state==='entered'&&who(l.from)==='Client'&&who(l.to)==='API'&&l.text.includes(key))&&letters.some(l=>l.replyTo&&l.state==='entered'&&who(l.from)==='API'&&who(l.to)==='Client'&&l.text.includes(answer)):route==='relay'?letters.length===0&&relays.some(r=>who(r.args.id)==='API'&&r.args.message.includes(key))&&relays.some(r=>who(r.args.id)==='Client'&&r.args.message.includes(answer)):true)
  const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
  const data={route,pair,routeOnly,sha,runId,elapsedMs,job,verified,correct,readOK,readPaths,parents,relays,totals,usage,work,tools,letters,final}
  writeFileSync(join(out,route+'-'+pair+'.json'),JSON.stringify(data,null,2))
  console.log(JSON.stringify({route,pair,elapsedMs,verified,correct,parents,totals,final,job}))
  if(!verified)process.exitCode=1
}finally{await h.close()}
