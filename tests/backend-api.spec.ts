import {channel} from 'node:diagnostics_channel'
import {createServer,type Server,type ServerResponse} from 'node:http'
import type {Socket} from 'node:net'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,it,expect} from 'vitest'
import {ApiModel,type ThreadStore} from '../src/backends/api.ts'
import {BackendRegistry} from '../src/backends/registry.ts'
import {backendDefinition,type ApiDefinition} from '../src/backend-config.ts'
import {stableDigest} from '../src/sources.ts'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'
import type {ModelRequest} from '../src/model.ts'
import {TransientModelError} from '../src/model.ts'
import {ContextBudgetExceeded,scopeBudget} from '../src/context-budget.ts'
import {routerReadSpec} from '../src/resources.ts'
const servers:Server[]=[],roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();await Promise.all(servers.splice(0).map(s=>new Promise<void>(r=>{s.closeAllConnections();s.close(()=>r())})));for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});delete process.env.AGENTHUB_FIXTURE_KEY})
const kinds=['openai-chat','openai-responses','anthropic'] as const
type Kind=typeof kinds[number]
function memory():ThreadStore{const records=new Map<string,any>();return {get:(k,id)=>structuredClone(records.get(k+':'+id)),put:(k,id,v)=>{records.set(k+':'+id,structuredClone(v))}}}
async function server(fn:(body:any,url:string,headers:any)=>any){
 const requests:any[]=[],s=createServer(async(req,res)=>{try{let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);requests.push({path:req.url,body,headers:req.headers});const value=await fn(body,req.url!,req.headers);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value))}catch{res.writeHead(400,{'content-type':'application/json'});res.end('{"error":"fixture validation failed"}')}});servers.push(s)
 await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return {url:'http://127.0.0.1:'+(s.address() as any).port,requests}
}
function output(kind:Kind,text:string,calls:{id:string;name:string;args:any}[]=[]):any{
 if(kind==='openai-chat')return {choices:[{finish_reason:calls.length?'tool_calls':'stop',message:{role:'assistant',content:text||null,reasoning_content:'fixture reasoning',...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args)}}))}:{})}}]}
 if(kind==='anthropic')return {stop_reason:calls.length?'tool_use':'end_turn',content:[...(text?[{type:'text',text}]:[]),...calls.map(c=>({type:'tool_use',id:c.id,name:c.name,input:c.args}))]}
 return {status:'completed',output:[{type:'reasoning',id:'rs-fixture-'+Math.random(),summary:[],encrypted_content:'opaque-fixture'},...(text?[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]:[]),...calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}))]}
}
const definition=(kind:Kind,url:string,extra:any={}):ApiDefinition=>backendDefinition.parse({kind,baseUrl:url+'/v1',model:'fixture-model',requestTimeoutMs:3000,...extra}) as ApiDefinition
const schema={type:'object',additionalProperties:false,properties:{answer:{type:'string'}},required:['answer']}
const request=(extra:Partial<ModelRequest>={}):ModelRequest=>({cwd:tmpdir(),instructions:'Synthetic test',input:'read marker',schema,managed:true,tools:[{type:'function',name:'read_marker',description:'Read a synthetic marker',inputSchema:{type:'object',additionalProperties:false,properties:{path:{type:'string'}},required:['path']}}],...extra})
it.each(kinds)('%s publishes an accepted unphased tool preamble once before dispatch',async kind=>{
 let count=0
 const f=await server(()=>++count===1?output(kind,'I will read the marker.',[{id:'read',name:'read_marker',args:{path:'marker.txt'}}]):output(kind,'Report with marker.'))
 const events:string[]=[]
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 const result=await model.run(request({directTurn:true,schema:{},
   onOutput:event=>{if(event.phase==='commentary'&&event.type==='end')events.push(event.text!)},
   onTool:async()=>{events.push('read_marker');return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(events).toEqual(['I will read the marker.','read_marker'])
 expect(result.text).toBe('Report with marker.')
})
it('commits an explicit Responses final before dispatching another call in the same model run',async()=>{
 let turn=0
 const report='| A | B |\n|---|---|\n| 1 | 2 |'
 const f=await server(()=>{
   if(++turn>1)return output('openai-responses','Verification finished.')
   const value=output('openai-responses',report,[{id:'read',name:'read_marker',args:{path:'marker.txt'}}])
   value.output.find((item:any)=>item.type==='message').phase='final_answer'
   return value
 })
 const events:string[]=[]
 const result=await new ApiModel('test',definition('openai-responses',f.url),memory(),10000)
   .run(request({directTurn:true,schema:{},onOutput:event=>{if(event.type==='commit')events.push(event.text!)},
     onTool:async()=>{events.push('dispatch');return {success:true,contentItems:[]}}}))
 expect(events).toEqual([report,'dispatch'])
 expect(result.text).toBe('Verification finished.')
})
it.each(kinds)('%s integrates streaming text with the managed tool loop without replaying tools',async kind=>{
 const frame=(v:any)=>'data: '+(typeof v==='string'?v:JSON.stringify(v))+'\n\n',requests:any[]=[],deltas:string[]=[],commentary:string[]=[];let tools=0,finalSent=false,sawLive=false
 const fixture=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const b=JSON.parse(raw);requests.push(b)
  const tool=requests.length===1,text=JSON.stringify({answer:'Streamed marker'}),call={id:'stream-tool',name:'read_marker',args:{path:'marker.txt'}}
  let data:any[]=[],terminal:any
  if(kind==='openai-responses'){
   data=tool?[]:[{type:'response.output_text.delta',item_id:'answer',content_index:0,delta:text.slice(0,12)},{type:'response.output_text.delta',item_id:'answer',content_index:0,delta:text.slice(12)}]
   terminal={type:'response.completed',response:output(kind,tool?'':text,tool?[call]:[])}
   const id=tool?'progress-before-tool':'progress-before-reply',note=tool?'Reading the marker.':'I found the marker.'
   const item={id,type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:note}]}
   data.unshift({type:'response.output_item.added',item:{...item,content:[]}},{type:'response.output_text.delta',item_id:id,content_index:0,delta:note},{type:'response.output_item.done',item})
   const {phase:_,...completedItem}=item
   terminal.response.output.unshift(completedItem)
  }else if(kind==='openai-chat'){
   data=tool?[{choices:[{index:0,delta:{tool_calls:[{index:0,id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]},finish_reason:'tool_calls'}]}]:[{choices:[{index:0,delta:{content:text.slice(0,12)}}]},{choices:[{index:0,delta:{content:text.slice(12)},finish_reason:'stop'}]}]
   terminal='[DONE]'
  }else{
   data=[{type:'message_start',message:{id:'m',model:'fixture-model'}},{type:'content_block_start',index:0,content_block:tool?{type:'tool_use',id:call.id,name:call.name,input:{}}:{type:'text',text:''}},...(tool?[{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(call.args)}}]:[{type:'content_block_delta',index:0,delta:{type:'text_delta',text:text.slice(0,12)}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:text.slice(12)}}]),{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn'}}]
   terminal={type:'message_stop'}
  }
  res.writeHead(200,{'content-type':'text/event-stream'});for(const d of data)res.write(frame(d))
  setTimeout(()=>{if(!tool)finalSent=true;res.end(frame(terminal))},30)
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const model=new ApiModel('stream',definition(kind,'http://127.0.0.1:'+(fixture.address() as any).port),memory(),5000)
 const result=await model.run(request({onOutput:e=>{if(e.phase==='commentary'){if(e.type==='end')commentary.push(e.text!);return}if(e.type==='delta'){deltas.push(e.text??'');if(!finalSent)sawLive=true}},onTool:async(name,args)=>{tools++;expect(name).toBe('read_marker');expect(args).toEqual({path:'marker.txt'});return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(requests.every(b=>b.stream===true)).toBe(true);expect(tools).toBe(1);expect(sawLive).toBe(true)
 expect(JSON.parse(deltas.join(''))).toEqual({answer:'Streamed marker'});expect(JSON.parse(result.text)).toEqual({answer:'Streamed marker'})
 if(kind==='openai-responses'){
  expect(commentary).toEqual(['Reading the marker.','I found the marker.'])
  expect(requests[1].input).toContainEqual({type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Reading the marker.',annotations:[]}]})
 }
})
it('returns a completed API turn before EOF and reuses the connection after Harness cleanup',async()=>{
 const sockets=new Set<Socket>()
 const replies:ServerResponse[]=[]
 const fixture=createServer((req,res)=>{
  req.once('end',()=>{
   sockets.add(req.socket)
   replies.push(res)
   res.writeHead(200,{'content-type':'text/event-stream'})
   const response=output('openai-responses','Completed reply.')
   res.write('data: '+JSON.stringify({type:'response.completed',response})+'\n\n')
  })
  req.resume()
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const url='http://127.0.0.1:'+(fixture.address() as {port:number}).port
 const model=new ApiModel('test',definition('openai-responses',url),memory(),5000)
 const trailers=channel('undici:request:trailers')
 let drained=0
 const observe=(event:unknown)=>{
  const {request}=event as {request?:{origin?:string;path?:string}}
  if(request?.origin===url&&request.path==='/v1/responses')drained++
 }
 trailers.subscribe(observe)
 try{
  for(const index of [0,1]){
   const result=await model.run(request({directTurn:true,schema:{},tools:[],onOutput:()=>{}}))
   expect(result.text).toBe('Completed reply.')
   expect(replies[index]?.writableEnded).toBe(false)
   replies[index]!.end('data: [DONE]\n\n')
   await expect.poll(()=>drained,{timeout:2000}).toBe(index+1)
  }
  expect(sockets.size).toBe(1)
 }finally{
  trailers.unsubscribe(observe)
  for(const reply of replies)if(!reply.writableEnded)reply.end()
 }
})

it('closes an unfinished Responses body when the active request is aborted',async()=>{
 let opened!:()=>void
 const openedResponse=new Promise<void>(resolve=>{opened=resolve})
 let closed=false
 const fixture=createServer((req,res)=>{
  req.once('end',()=>{
   res.once('close',()=>{closed=true})
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: {"type":"response.created"}\n\n')
   opened()
  })
  req.resume()
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const url='http://127.0.0.1:'+(fixture.address() as {port:number}).port
 const model=new ApiModel('test',definition('openai-responses',url),memory(),5000)
 const controller=new AbortController()
 const stopped=expect(model.run(request({signal:controller.signal,onOutput:()=>{}}))).rejects.toThrow('Operator stopped')
 await openedResponse
 controller.abort(Error('Operator stopped'))
 await stopped
 await expect.poll(()=>closed,{timeout:1500}).toBe(true)
})

function results(kind:Kind,b:any){return kind==='openai-chat'?b.messages.filter((m:any)=>m.role==='tool'):kind==='anthropic'?b.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content.filter((c:any)=>c.type==='tool_result'):[]):b.input.filter((i:any)=>i.type==='function_call_output')}
it.each(kinds)('forks an in-flight %s thread without executing the parent tool twice',async kind=>{
 let effects=0,parent='',child=''
 const wire=await server(body=>{
   const history=JSON.stringify(body.messages ?? body.input)
   if(history.includes('child query'))return output(kind,JSON.stringify({answer:'child saw parent marker'}))
   if(results(kind,body).length)return output(kind,JSON.stringify({answer:'parent complete'}))
   return output(kind,'',[{id:'only-once',name:'read_marker',args:{path:'marker.txt'}}])
 })
 const model=new ApiModel('test',definition(kind,wire.url),memory(),10000)
 const result=await model.run(request({input:'parent marker',onThread:id=>{parent=id},onTool:async()=>{
   effects++
   const answer=await model.run(request({forkFromThreadId:parent,input:'child query',onTool:async()=>{throw Error('Replayed parent action')}}))
   child=answer.threadId
   return {success:true,contentItems:[{type:'inputText',text:'real parent result'}]}
 }}))
 expect(effects).toBe(1)
 expect(child).not.toBe(parent)
 expect(result.threadId).toBe(parent)
 expect(wire.requests).toHaveLength(3)
 const fork=wire.requests[1]!.body
 expect(JSON.stringify(fork)).toContain('parent marker')
 expect(JSON.stringify(results(kind,fork))).toContain('Pending in the parent')
 expect(JSON.stringify(wire.requests[2]!.body)).toContain('real parent result')
 expect(JSON.stringify(wire.requests[2]!.body)).not.toContain('child query')
})

it('writes automatic Chat memory through an API backend',async()=>{
 const kind='openai-responses',text='The project release branch is integration.'
 const wire=await server(()=>output(kind,JSON.stringify({memories:[{
  action:'add',target:null,kind:'fact',topic:'release branch',content:text,importance:4,
  source:0,quote:text,expiresAt:null,inferred:false,scope:'entry',condition:'',
 }],topics:[]})))
 const root=mkdtempSync(join(tmpdir(),'roppo-api-chat-memory-'));roots.push(root)
 let now=Date.now()
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
  backends:{api:definition(kind,wire.url,{outputFormat:'prompt'})},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }),{clock:()=>now});hosts.push(host)
 host.scopes.command({action:'scope.put',operationId:'seed-api-memory-scope',expectedRevision:0,scope:{
  id:'test',tenantId:'test',name:'Memory test',managers:[JSON.stringify(['local','operator'])],
  sourceIds:['local'],workerIds:[],backendIds:['api'],
 }})
 const chat=host.chat.create('owner')
 host.chat.send(chat.id,'owner',{clientMessageId:'automatic-memory',text,openingLocale:'en'})
 expect(host.agentMemory.observations()).toMatchObject([{state:'pending'}])
 now+=91_000
 host.agentMemory.tick()
 await host.agentMemory.drain()

 expect(wire.requests).toHaveLength(1)
 expect(host.agentMemory.observations()).toMatchObject([{state:'done'}])
 const context=host.agentMemory.context(host.agentMemory.observations()[0]!)
 expect(host.agentMemory.applicable(context)).toMatchObject([{state:'active',origin:'extracted',content:text,learning:{quote:text}}])
})

it('loads Router and Worker built-in definitions on demand through ordinary Chat work',async()=>{
 const kind='openai-responses',inspected:string[]=[]
 const wire=await server(body=>{
  if(body.instructions?.includes('Review the Worker report'))return output(kind,'{"reply":"Finished.","decision":"answer","nextStep":""}')
  const router=body.tools?.some((tool:any)=>tool.name==='worker_manage'),name=router?'worker_manage':'connector_tool_search'
  const schema=body.tools?.find((tool:any)=>tool.name===name)?.parameters
  expect(schema).toEqual({type:'object',properties:{},additionalProperties:true})
  const replies=results(kind,body)
  const call=(id:string,tool:string,args:object)=>({id,name:tool,args})
  if(!replies.length)return output(kind,'',[
   ...(router?[call('opening','chat_opening',{text:'I will ask the Worker to inspect its connections.'})]:[]),
   call(router?'router-lookup':'worker-lookup','tool_describe',{name}),
  ])
  if(replies.some((value:any)=>value.call_id===(router?'assign':'list-connections'))){
   return output(kind,router?'{"reply":"Assigned."}':JSON.stringify({state:'ready',summary:'Inspected available connections.',reply:'',question:null,askedBy:null,decision:null,handbacks:[],files:[]}))
  }
  const result=replies.find((value:any)=>value.call_id===(router?'router-lookup':'worker-lookup'))
  const details=JSON.parse(result.output[0].text)
  expect(details).toMatchObject({name,inputSchema:{properties:router?{action:{}}:{connection:{},tool:{}}}})
  inspected.push(name)
  return output(kind,'',router?[call('assign',name,{action:'assign',revision:0,requestId:'inspect-connections',id:'reader',text:'Inspect available connections'})]:
   [call('list-connections',name,{})])
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-progressive-chat-'));roots.push(root)
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},backends:{api:definition(kind,wire.url)},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[{id:'reader',backend:'api'}]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner')
 const {runId}=host.chat.send(chat.id,'owner',{clientMessageId:'progressive-chat',text:'Have a Worker inspect its available tool connections.',openingLocale:'en'})
 for(let i=0;i<500&&!host.activity.list().some(call=>call.name==='connector_tool_search'&&call.state==='completed');i++){
  await host.tick();await new Promise(resolve=>setTimeout(resolve,5))
 }
 expect(inspected).toEqual(['worker_manage','connector_tool_search'])
 expect(host.chat.opening(runId)).toBeTruthy()
 expect(host.activity.list().filter(call=>call.name==='worker_manage'&&call.state==='completed')).toHaveLength(1)
 expect(host.activity.list().filter(call=>call.name==='connector_tool_search'&&call.state==='completed')).toHaveLength(1)
 expect(host.activity.list().some(call=>call.name==='tool_describe')).toBe(false)
})

it('admits up to 32 independent reads and preserves write order and provider result pairing',async()=>{
 const calls=[...Array.from({length:33},(_,i)=>({id:'read-'+i,name:'router_read',args:{path:'read-'+i}})),
  {id:'write',name:'write_marker',args:{path:'write'}},{id:'last',name:'router_read',args:{path:'last'}}]
 const f=await server(body=>results('openai-responses',body).length?output('openai-responses','{"answer":"done"}'):output('openai-responses','',calls))
 const model=new ApiModel('test',definition('openai-responses',f.url),memory(),5000)
 const inputSchema=request().tools![0]!.inputSchema
 const started:string[]=[],completed:string[]=[]
 let release!:()=>void,full!:()=>void
 const barrier=new Promise<void>(resolve=>{release=resolve}),atLimit=new Promise<void>(resolve=>{full=resolve})
 const run=model.run(request({tools:['router_read','write_marker'].map(name=>({type:'function',name,description:name,inputSchema})),
  onTool:async(name,_args,id)=>{
   started.push(id)
   if(started.length===32)full()
   if(id==='read-0')await barrier
   else if(id.startsWith('read-')){await barrier;await new Promise(ok=>setTimeout(ok,5))}
   if(name==='write_marker')expect(completed).toHaveLength(33)
   if(id==='last')expect(completed.at(-1)).toBe('write')
   completed.push(id)
   return {success:true,contentItems:[{type:'inputText',text:id}]}
  }}))
 try{
  await Promise.race([run,atLimit])
  expect(started).toEqual(calls.slice(0,32).map(c=>c.id))
 }finally{release();await run}
 expect(completed.at(-1)).toBe('last')
 expect(results('openai-responses',f.requests[1].body).map((r:any)=>[r.call_id,r.output[0].text])).toEqual(calls.map(c=>[c.id,c.id]))
})

it.each([
 {name:'the connection default',connectionLimit:2},
 {name:'the connection policy ceiling',connectionLimit:8,policyLimit:2},
])('counts Worker Code Mode child calls against $name',async({connectionLimit,policyLimit})=>{
 const kind='openai-responses'
 let observed:boolean[]|undefined
 const wire=await server(body=>{
  const toolResults=results(kind,body)
  if(body.instructions?.includes('Review the Worker report'))
   return output(kind,JSON.stringify({reply:'The catalog was read.',decision:'answer',nextStep:''}))
  if(body.tools?.some((tool:{name:string})=>tool.name==='worker_manage')){
   expect(body.tools.some((tool:{name:string})=>tool.name==='code_mode')).toBe(false)
   return toolResults.length?output(kind,'{"reply":"Assigned."}'):output(kind,'',[{id:'assign',name:'worker_manage',args:{
    action:'assign',revision:0,requestId:'read-catalog',id:'reader',text:'Read the task resource catalog',
   }}])
  }
  if(toolResults.length){
   observed=JSON.parse(toolResults[0].output[0].text)
   return output(kind,JSON.stringify({state:'ready',summary:'Finished reading.',reply:'',question:null,askedBy:null,decision:null,handbacks:[],files:[]}))
  }
  return output(kind,'',[{id:'script',name:'code_mode',args:{
   source:'const all=await Promise.all([1,2,3].map(()=>tools.resource_read({resource:"catalog"}))); return all.map(r=>r.success)',
  }}])
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-code-mode-limit-'));roots.push(root)
 const host=new Runtime(configSchema.parse({
  stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
  backends:{api:definition(kind,wire.url,{maxToolCalls:connectionLimit,...(policyLimit?{limits:{maxToolCalls:policyLimit}}:{})})},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[{id:'reader',backend:'api'}]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner')
 host.chat.send(chat.id,'owner',{clientMessageId:'code-mode-limit',text:'Have a Worker read its resource catalog.'})
 for(let i=0;i<500&&host.chat.view(chat.id,'owner').run?.state!=='completed';i++){await host.tick();await new Promise(r=>setTimeout(r,3))}
 expect(host.chat.view(chat.id,'owner').run?.state).toBe('completed')
 expect(observed).toEqual([true,false,false])
 expect(host.activity.list().filter(call=>call.name==='resource_read'&&call.workerId==='reader'&&call.state==='completed')).toHaveLength(1)
})

it.each(kinds)('%s budgets full instructions, tools and provider parameters before HTTP',async kind=>{
 const f=await server(()=>output(kind,'{"answer":"never"}')),store=memory()
 const model=new ApiModel('test',definition(kind,f.url,{parameters:{metadata:{padding:'x'.repeat(9000)}}}),store,10000)
 const receipts:any[]=[]
 await expect(model.run(request({contextBudget:scopeBudget(8000),input:'tiny',instructions:'system'.repeat(500),onBudget:r=>receipts.push(r)}))).rejects.toBeInstanceOf(ContextBudgetExceeded)
 expect(f.requests).toHaveLength(0);expect(receipts.at(-1).bytes).toBeGreaterThan(8000)
})
it('projects ordinary chat at the measured 90% boundary and keeps the current tool receipt',async()=>{
 const previous='Previous context '.repeat(1000), current='Current question', evidence='Current result'
 const inputs:number[]=[]
 let calls=0
 const f=await server((body,path)=>{
  const contents=body.messages.map((message:any)=>message.content)
  if(path.endsWith('/input_tokens'))
   return {input_tokens:contents.includes(current)&&contents.includes(previous)
    ? contents.includes(evidence)?270000:269999
    : 500}
  if(!contents.includes(current))return output('openai-chat','Saved the previous turn')
  if(!contents.includes(evidence)){
   expect(contents).toContain(previous)
   return output('openai-chat','',[{id:'current-result',name:'read_marker',args:{path:'marker'}}])
  }
  expect(contents).not.toContain(previous)
  expect(contents).toContain(current)
  expect(results('openai-chat',body)).toEqual([{role:'tool',tool_call_id:'current-result',content:evidence}])
  expect(body.tools.some((tool:any)=>tool.function.name==='backend_recall')).toBe(true)
  return output('openai-chat','Finished with the current result')
 })
 const store=memory()
 const model=new ApiModel('test',definition('openai-chat',f.url,{
  maxOutputTokens:768,compaction:{models:{'fixture-model':{context:300000,output:768,triggerRatio:0.9}}},
 }),store,10000)
 const first=await model.run(request({directTurn:true,schema:{},input:previous}))
 const second=await model.run(request({
  directTurn:true,schema:{},threadId:first.threadId,input:current,
  onUsage:usage=>{if(usage.requestInputTokens!==undefined)inputs.push(usage.requestInputTokens)},
  onTool:async()=>{calls++;return {success:true,contentItems:[{type:'inputText',text:evidence}]}},
 }))
 expect(second.text).toBe('Finished with the current result')
 expect(second.threadId).toBe(first.threadId)
 expect(calls).toBe(1)
 expect(inputs).toEqual([269999,500])
 const saved=store.get<any>('backend-thread',second.threadId)
 expect(saved.messages[0].content).toBe(previous)
 expect(saved.effects['current-result'].result.contentItems[0].text).toBe(evidence)
 expect(f.requests.map(r=>r.path.endsWith('/input_tokens'))).toEqual([true,false,true,false,true,true,false])
})
it.each([280000,299233])('handles %i irreducible input tokens within the configured context window',async tokens=>{
 const f=await server((_,path)=>path.endsWith('/input_tokens')?{input_tokens:tokens}:output('openai-chat','Received'))
 const model=new ApiModel('test',definition('openai-chat',f.url,{
  maxOutputTokens:768,compaction:{models:{'fixture-model':{context:300000,output:768,triggerRatio:0.9}}},
 }),memory(),10000)
 const result=model.run(request({directTurn:true,schema:{}}))
 if(tokens===280000)expect((await result).text).toBe('Received')
 else await expect(result).rejects.toThrow('room for 299232')
 expect(f.requests.filter(r=>!r.path.endsWith('/input_tokens'))).toHaveLength(tokens===280000?1:0)
})
it.each(kinds)('%s retains a full oversized tool result and sends a complete receipt reference',async kind=>{
 let effects=0
 const f=await server(b=>results(kind,b).length?output(kind,'{"answer":"done"}'):output(kind,'',[{id:'effect-once',name:'read_marker',args:{path:'marker'}}]))
 const store=memory(),saved:any[]=[],model=new ApiModel('test',definition(kind,f.url),store,10000)
 const r=await model.run(request({contextBudget:scopeBudget(12000),retainToolResult:(id,result)=>{saved.push({id,result});return id},onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'完整结果'.repeat(5000)}]}}}))
 expect(effects).toBe(1);expect(saved[0].result.contentItems[0].text.length).toBe(20000)
 expect(JSON.stringify(f.requests[1].body)).toContain('receiptId');expect(JSON.stringify(f.requests[1].body)).not.toContain('完整结果')
 expect(store.get<any>('backend-thread',r.threadId).effects['effect-once'].result).toEqual(saved[0].result)
})
it.each(kinds)('%s directs oversized Router results to its available reader',async kind=>{
 const f=await server(b=>results(kind,b).length?output(kind,'{"answer":"done"}'):output(kind,'',[{id:'large-list',name:'read_marker',args:{path:'workers'}}]))
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000),base=request()
 await model.run({...base,role:'router',tools:[...base.tools!,routerReadSpec],contextBudget:scopeBudget(12000),retainToolResult:()=> 'activity:large-list',onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'catalog '.repeat(1000)}]})})
 expect(JSON.stringify(results(kind,f.requests[1].body))).toContain('with router_read and follow nextOffset')
 expect(JSON.stringify(results(kind,f.requests[1].body))).not.toContain('with resource_read')
})

it.each(['inline','paged'])('uses a real %s Worker catalog, configures its shared Worker and creates Worker eleven',async mode=>{
 let step=0,resource='',catalog='',revision=0
 const wire=await server(body=>{
  const call=(name:string,args:any)=>output('openai-chat','',[{id:'call-'+step++,name,args}])
  if(step===0)return call('worker_manage',{action:'list'})
  const last=JSON.parse(body.messages.filter((m:any)=>m.role==='tool').at(-1).content)
  if(last.status==='retained'){
   expect(last.notice).toContain('router_read');resource=last.resource
   return call('router_read',{resource,offset:0,limit:20000})
  }
  if(typeof last.text==='string'||Array.isArray(last.workers)){
   if(last.text)catalog+=last.text
   if(last.nextOffset!=null)return call('router_read',{resource,offset:last.nextOffset,limit:20000})
   const list=Array.isArray(last.workers)?last:JSON.parse(JSON.parse(catalog).contentItems[0].text);revision=list.revision
   expect(list.policy).toMatchObject({maxWorkers:12,backends:['codex','connected-api']})
   expect(list.workers[0]).toMatchObject({shared:true,canConfigure:true})
   return call('worker_manage',{action:'configure',id:'worker-1',revision,requestId:'configure',patch:{backend:list.connections.find((c:any)=>c.label==='DeepSeek').id,effort:'minimal'}})
  }
  if(last.worker?.id==='worker-1')return call('worker_manage',{action:'create',revision:last.revision,requestId:'create',profile:{id:'worker-11',backend:'connected-api'}})
  expect(last.worker.id).toBe('worker-11');return output('openai-chat','{"reply":"Configured the existing Worker and added a spare."}')
 })
 const root=mkdtempSync(join(tmpdir(),'router-catalog-'));roots.push(root)
 const h=new Runtime(configSchema.parse({stateDir:join(root,'state'),backends:{'connected-api':{...definition('openai-chat',wire.url),label:'DeepSeek'}},execution:{router:{mode:'host',backend:'connected-api'},management:{enabled:true,maxWorkers:12,backends:['codex']},workers:Array.from({length:10},(_,i)=>({id:'worker-'+(i+1),backend:'codex',prompt:'Keep the task independent. '.repeat(140)}))},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}));hosts.push(h)
 h.scopes.command({action:'scope.put',operationId:'external',expectedRevision:0,scope:{id:'external',tenantId:'external',name:'External',managers:[JSON.stringify(['local','operator'])],workerIds:['worker-1'],backendIds:['codex'],sourceIds:['local']}})
 if(mode==='paged'){
  const id='@chat:'+stableDigest('owner')
  h.scopes.command({action:'scope.put',operationId:'narrower-context',expectedRevision:0,scope:{id,tenantId:id,name:'Chat',managers:[JSON.stringify(['local','operator'])],sourceIds:['local'],workerIds:h.config.execution.workers!.map(w=>w.id),backendIds:['codex','connected-api'],contextBytes:256000}})
 }
 const c=h.chat.create('owner');h.chat.send(c.id,'owner',{clientMessageId:'catalog-check',text:'Configure the existing Worker and add a spare'})
 for(let i=0;i<500&&h.chat.view(c.id,'owner').run?.state!=='completed';i++){await h.tick();await new Promise(r=>setTimeout(r,3))}
 expect(h.chat.view(c.id,'owner').run?.state).toBe('completed')
 expect(Boolean(resource)).toBe(mode==='paged')
 expect(h.config.execution.workers).toHaveLength(11)
 expect(h.config.execution.workers![0]).toMatchObject({backend:'connected-api',effort:'minimal'})
 expect(h.activity.list().filter(c=>c.name==='worker_manage'&&c.action==='list')).toHaveLength(1)
 expect(h.activity.list().filter(c=>c.state==='failed')).toEqual([])
})
it.each(kinds)('%s closes all tool pairs without effects if generated calls exhaust the context',async kind=>{
 const calls=Array.from({length:5},(_,i)=>({id:'c'+i,name:'read_marker',args:{path:'x'.repeat(3000)}}))
 const f=await server(()=>output(kind,'',calls)),store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 let effects=0,id=''
 await expect(model.run(request({contextBudget:scopeBudget(8000),onThread:x=>{id=x},onTool:async()=>{effects++;return {success:true,contentItems:[]}}}))).rejects.toBeInstanceOf(ContextBudgetExceeded)
 const t=store.get<any>('backend-thread',id);expect(effects).toBe(0);expect(t.pending).toBeUndefined();expect(Object.keys(t.effects)).toHaveLength(5)
 expect(t.turns[0].items.filter((i:any)=>i.type==='functionCallOutput')).toHaveLength(5)
 expect(f.requests).toHaveLength(1)
})
it.each(kinds)('%s recovers a reset connection in the same session without repeating a completed tool',async kind=>{
 const bodies:any[]=[]
 const root=mkdtempSync(join(tmpdir(),'api-recovery-'));roots.push(root);writeFileSync(join(root,'marker.txt'),'retained-tool-result')
 const fixture=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk
  const b=JSON.parse(raw);bodies.push(b)
  if(bodies.length===3){clock+=30000;req.socket.destroy();return}
  const answer=bodies.length===1?output(kind,JSON.stringify({action:'accept',title:'Read marker',scope:'Read marker.txt',reason:'Requested',rules:[],ruleAssessments:[],targetTicketId:null})):
   bodies.length===2?output(kind,'',[{id:'read-once',name:'resource_read',args:{resource:'files/marker.txt'}}]):output(kind,JSON.stringify({state:'ready',summary:'Read',reply:'retained-tool-result',question:null,askedBy:null,handbacks:[],decision:null}))
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(answer))
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const url='http://127.0.0.1:'+(fixture.address() as any).port
 const config=configSchema.parse({stateDir:join(root,'state'),port:0,work:{sandboxDriver:'disabled'},execution:{backend:'test'},backends:{test:definition(kind,url)},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['alice']}]})
 let clock=Date.parse('2026-12-31T23:59:45Z')
 const host=new Runtime(config,{clock:()=>clock});hosts.push(host)
 host.receive('local','alice',{id:'request',thread:'recovery',text:'Read marker.txt',addressed:true})
 for(let n=0;n<600;n++){await host.tick();await new Promise(r=>setTimeout(r,5));if(host.store.deliveries().some(d=>d.text==='retained-tool-result'&&d.status==='sent'))break}
 expect(host.store.deliveries().some(d=>d.text==='retained-tool-result'&&d.status==='sent')).toBe(true)
 expect(bodies).toHaveLength(4);expect(JSON.stringify(bodies[3])).toContain('retained-tool-result')
 const envelope=(body:any)=>JSON.parse((body.messages??body.input).findLast((m:any)=>m.role==='user'&&typeof m.content==='string').content)
 const initial=envelope(bodies[1]),retry=envelope(bodies[3])
 expect(initial.runtimeContext).toMatchObject({role:'worker',channel:'local',timeZoneSource:'host'})
 expect(Date.parse(retry.runtimeContext.localTime)-Date.parse(initial.runtimeContext.localTime)).toBe(30000)
 expect(retry.runtimeContext.eventAt).toBe(initial.runtimeContext.eventAt)
 expect(JSON.parse(retry.previousInput)).not.toHaveProperty('runtimeContext')
 const ticket=host.status().tickets[0]!,thread=host.store.get<any>('backend-thread',ticket.run!.threadId!)
 expect(Object.keys(thread.effects)).toEqual(['read-once'])
 expect(thread.turns.map((t:any)=>t.status)).toEqual(['failed','completed'])
 expect(host.store.list<any>('execution-call').filter(c=>c.name==='resource_read')).toHaveLength(1)
})

it.each(['request timeout','response reset'])('classifies %s as transient but not a user/turn cancellation',async mode=>{
 const fixture=createServer((_req,res)=>{
  if(mode==='response reset'){res.writeHead(200,{'content-type':'application/json','content-length':'1000'});res.write('{');setTimeout(()=>res.destroy(),10)}
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const url='http://127.0.0.1:'+(fixture.address() as any).port
 const d=definition('openai-chat',url,{requestTimeoutMs:100})
 await expect(new ApiModel('test',d,memory(),3000).run(request())).rejects.toBeInstanceOf(TransientModelError)
 const abort=new AbortController();abort.abort(Error('Operator stopped'))
 await expect(new ApiModel('test',d,memory(),3000).run(request({signal:abort.signal}))).rejects.toThrow('Operator stopped')
 if(mode==='request timeout'){
  const model=new ApiModel('test',definition('openai-chat',url,{requestTimeoutMs:3000}),memory(),100)
  try{await model.run(request());throw Error('Expected turn deadline')}catch(error){expect(error).not.toBeInstanceOf(TransientModelError);expect(String(error)).toContain('deadline')}
 }
})

it('completes a Direct chat turn beyond the host deadline when its deadline is disabled',async()=>{
 const reply='Completed after the old deadline'
 const wire=await server(async()=>{
  await new Promise(resolve=>setTimeout(resolve,1250))
  return output('openai-chat',reply)
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-direct-no-deadline-'));roots.push(root)
 const cwd=join(root,'project');mkdirSync(cwd)
 const host=new Runtime(configSchema.parse({
  stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},turnTimeoutMs:1000,directTurnTimeoutMs:0,
  backends:{api:definition('openai-chat',wire.url,{requestTimeoutMs:0})},execution:{backend:'api'},
  sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner',undefined,'direct',{backendId:'api'})
 host.chat.send(chat.id,'owner',{clientMessageId:'without-deadline',text:'Reply after waiting'})
 await expect.poll(async()=>{
  await host.tick()
  const state=host.chat.view(chat.id,'owner').run?.state
  return state==='completed'||state==='failed'
 },{timeout:4000}).toBe(true)
 const view=host.chat.view(chat.id,'owner')
 expect(view.messages.at(-1)?.text).toBe(reply)
 expect(view.run?.state).toBe('completed')
})

it.each(kinds)('%s acknowledges source steering only when it enters the next persisted model step',async kind=>{
 let control:any,consumed=0,release!:()=>void,calls=0,threadId=''
 const gate=new Promise<void>(r=>{release=r})
 const f=await server(async b=>{calls++;if(calls===1){await gate;return output(kind,'{"answer":"old"}')}expect(JSON.stringify(b)).toContain('new source input');return output(kind,'{"answer":"new"}')})
 const store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 const running=model.run(request({onActive:c=>{control=c},onThread:id=>{threadId=id}}))
 while(calls===0)await new Promise(r=>setTimeout(r,2))
 await control.steer('new source input',()=>{consumed++;expect(JSON.stringify(store.get('backend-thread',threadId))).toContain('new source input')})
 // The callback is not an enqueue receipt. The in-flight old response cannot finish this turn.
 expect(consumed).toBe(0);release()
 expect(JSON.parse((await running).text).answer).toBe('new');expect(consumed).toBe(1);expect(calls).toBe(2)
})
it('rejects steering received after output acceptance, even before the host run promise resolves',async()=>{
 const f=await server(()=>output('openai-chat','{"answer":"done"}'))
 const backing=memory()
 let control:Parameters<NonNullable<ModelRequest['onActive']>>[0]
 let delivered=false,late:Promise<string>|undefined
 const store:ThreadStore={get:backing.get,put(kind,id,value){
  backing.put(kind,id,value)
  if(!late&&kind==='backend-thread'&&(value as any)?.turns.at(-1)?.harnessAudit?.events.at(-1)?.type==='task.completed'){
   late=control.steer('late input',()=>{delivered=true}).then(()=>'accepted',error=>(error as Error).message)
  }
 }}
 const model=new ApiModel('test',definition('openai-chat',f.url),store,10000)
 const result=await model.run(request({onActive:c=>{control=c}}))
 expect(JSON.parse(result.text).answer).toBe('done')
 expect(await late).toMatch(/no longer accepts input/i)
 expect(delivered).toBe(false)
})

it.each(kinds)('%s executes a real HTTP tool loop and resumes persisted history without Codex',async kind=>{
 let calls=0
 const fixture=await server((b,path,h)=>{
  expect(path).toBe('/v1/'+(kind==='openai-chat'?'chat/completions':kind==='anthropic'?'messages':'responses'))
  if(kind==='anthropic'){expect(h['anthropic-version']).toBe('2023-06-01');expect(h['x-api-key']).toBe('synthetic-fixture-key')}
  else expect(h.authorization).toBe('Bearer synthetic-fixture-key')
  if(++calls===1){expect(b.tools[0][kind==='openai-chat'?'function':'name']).toBeDefined();return output(kind,'',[{id:'first-call',name:'read_marker',args:{path:'marker.txt'}}])}
  expect(JSON.stringify(b)).toContain('marker-value');expect(results(kind,b)).toHaveLength(1)
  if(kind==='openai-responses'){expect(b.store).toBe(false);expect(b.input.some((i:any)=>i.type==='reasoning'&&i.encrypted_content==='opaque-fixture')).toBe(true)}
  if(kind==='openai-chat')expect(b.messages.some((m:any)=>m.reasoning_content==='fixture reasoning')).toBe(true)
  return output(kind,'{"answer":"marker-value"}')
 })
 process.env.AGENTHUB_FIXTURE_KEY='synthetic-fixture-key';const store=memory(),d=definition(kind,fixture.url,{apiKeyEnv:'AGENTHUB_FIXTURE_KEY'}),model=new ApiModel('test',d,store,10000);let effects=0
 const first=await model.run(request({onTool:async(name,args)=>{effects++;expect(name).toBe('read_marker');expect(args).toEqual({path:'marker.txt'});return {success:true,contentItems:[{type:'inputText',text:'marker-value'}]}}}))
 expect(JSON.parse(first.text).answer).toBe('marker-value');expect(effects).toBe(1)
 const resumed=await new ApiModel('test',d,store,10000).run(request({threadId:first.threadId,input:'continue',onTool:async()=>{throw Error('Unexpected replay')}}))
 expect(resumed.threadId).toBe(first.threadId);expect(resumed.turnId).not.toBe(first.turnId)
 const history=await model.history(first.threadId,tmpdir());expect(history.turns.map((t:any)=>t.status)).toEqual(['completed','completed'])
 expect(JSON.stringify(store.get('backend-thread',first.threadId))).not.toContain('synthetic-fixture-key')
})
it.each(kinds)('%s returns scoped tool errors for unknown tools or invalid arguments without invoking them',async kind=>{
 let n=0,executed=0
 const f=await server(b=>++n===1?output(kind,'',[{id:'unknown',name:'native_shell',args:{path:'x'}},{id:'invalid',name:'read_marker',args:{path:42}}]):(expect(results(kind,b)).toHaveLength(2),output(kind,'{"answer":"blocked"}')))
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 await expect(model.run(request({onTool:async()=>{executed++;throw Error('Must not execute')}}))).resolves.toMatchObject({text:'{"answer":"blocked"}'})
 expect(executed).toBe(0)
})
it.each(kinds)('%s explains malformed JSON and schema errors without replaying completed tools',async kind=>{
 let step=0,effects=0
 const f=await server(b=>{
  step++
  if(step===1)return output(kind,'',[{id:'read-once',name:'read_marker',args:{path:'marker.txt'}}])
  if(step===2)return output(kind,'{"answer":"line one\nline two"}')
  const messages=kind==='openai-responses'?b.input:b.messages,feedback=messages.at(-1).content
  expect(feedback).toContain('do not repeat completed tools')
  if(step===3){expect(feedback).toMatch(/control character/);expect(feedback).toContain('escape line breaks as \\n');return output(kind,'{"answer":42}')}
  expect(feedback).toContain('data/answer must be string')
  return output(kind,JSON.stringify({answer:'line one\nline two'}))
 })
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 const result=await model.run(request({onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(JSON.parse(result.text)).toEqual({answer:'line one\nline two'});expect(effects).toBe(1);expect(f.requests).toHaveLength(4)
})
it.each(kinds)('%s bounds malformed final-output repair instead of accepting an invalid report',async kind=>{
 const f=await server(()=>output(kind,'{"wrong":true}')),model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 await expect(model.run(request())).rejects.toThrow('JSON schema');expect(f.requests).toHaveLength(3)
})
it.each(kinds)('%s refuses duplicate call IDs before repeating side effects',async kind=>{
 let effects=0;const f=await server(()=>output(kind,'',[{id:'repeat',name:'read_marker',args:{path:'x'}}]))
 await expect(new ApiModel('test',definition(kind,f.url),memory(),10000).run(request({onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'x'}]}}}))).rejects.toThrow('repeated tool call ID')
 expect(effects).toBe(1)
})
it.each(kinds)('%s recovers a lost tool receipt without replaying the side effect',async kind=>{
 let n=0,effects=0,snapshot:any
 const f=await server(b=>++n===1?output(kind,'',[{id:'effect',name:'read_marker',args:{path:'x'}}]):(expect(JSON.stringify(results(kind,b))).toContain('not replayed'),output(kind,'{"answer":"inspected"}')))
 const store=memory(),d=definition(kind,f.url),model=new ApiModel('test',d,store,10000),abort=new AbortController();let id=''
 await expect(model.run(request({signal:abort.signal,onThread:x=>id=x,onTool:async()=>{snapshot=store.get('backend-thread',id);effects++;abort.abort();throw Error('receipt lost')}}))).rejects.toThrow()
 store.put('backend-thread',id,snapshot)
 await new ApiModel('test',d,store,10000).run(request({threadId:id,input:'inspect interrupted work',onTool:async()=>{effects++;throw Error('must not replay')}}))
 expect(effects).toBe(1)
})
it('pins existing conversations to their backend while new roles select different backends',async()=>{
 const a=await server(()=>output('openai-chat','{"answer":"A"}')),b=await server(()=>output('anthropic','{"answer":"B"}')),config=configSchema.parse({execution:{backend:'a',roles:{worker:'b'}},backends:{a:definition('openai-chat',a.url),b:definition('anthropic',b.url)},sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}]})
 const store=memory(),registry=new BackendRegistry(config,store),first=await registry.run(request({role:'worker'}));expect(JSON.parse(first.text).answer).toBe('B')
 config.execution.roles.worker='a'
 expect(JSON.parse((await registry.run(request({role:'worker'}))).text).answer).toBe('A')
 expect(JSON.parse((await registry.run(request({threadId:first.threadId}))).text).answer).toBe('B')
 ;(config.backends.b as ApiDefinition).baseUrl=a.url+'/v1'
 await expect(new BackendRegistry(config,store).run(request({threadId:first.threadId}))).rejects.toThrow('explicit migration')
})
it('reserves the codex backend ID so legacy native conversations cannot be reinterpreted as API sessions',()=>{
 const config=configSchema.parse({backends:{codex:definition('anthropic','https://example.com')},sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}]})
 expect(()=>new BackendRegistry(config,memory())).toThrow('reserved')
})
it.each(kinds)('%s preserves tool/image ordering and applies prompt refresh and steering at the next step',async kind=>{
 let n=0,control:any
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR5cAAAAASUVORK5CYII='
 const f=await server(b=>{
  if(++n===1)return output(kind,'',[{id:'image',name:'read_marker',args:{path:'image'}},{id:'text',name:'read_marker',args:{path:'text'}}])
  expect(JSON.stringify(b)).toContain('updated-instructions');expect(JSON.stringify(b)).toContain('steering-marker');expect(results(kind,b)).toHaveLength(2)
  if(kind==='openai-chat'){const m=b.messages,first=m.findIndex((x:any)=>x.role==='tool');expect(m[first+1].role).toBe('tool');expect(m[first+2].content[1].type).toBe('image_url')}
  if(kind==='anthropic')expect(results(kind,b)[0].content[0].source.media_type).toBe('image/png')
  if(kind==='openai-responses')expect(results(kind,b)[0].output[0]).toMatchObject({type:'input_image',image_url:png})
  return output(kind,'{"answer":"image-handled"}')
 })
 await new ApiModel('test',definition(kind,f.url,{images:true}),memory(),10000).run(request({onActive:c=>control=c,onTool:async(_name,args)=>{await control.refresh('updated-instructions');await control.steer('steering-marker');return {success:true,contentItems:(args as any).path==='image'?[{type:'inputImage',imageUrl:png}]:[{type:'inputText',text:'text-marker'}]}}}))
})
it.each([{turn:5000,request:3000},{turn:0,request:0}])('cancels an in-flight API request with deadlines $turn/$request and retains an interrupted turn',async deadlines=>{
 let received!:()=>void
 const started=new Promise<void>(resolve=>{received=resolve})
 const f=await server(()=>{received();return new Promise(()=>{})}),store=memory()
 const model=new ApiModel('test',definition('openai-chat',f.url,{requestTimeoutMs:deadlines.request}),store,deadlines.turn)
 let thread=''
 await expect(model.run(request({onThread:id=>thread=id,onActive:c=>{void started.then(()=>c.interrupt())}}))).rejects.toThrow()
 expect((await model.history(thread,tmpdir())).turns[0].status).toBe('interrupted')
})
it('rejects unsafe endpoints and protocol-owned parameter overrides before network access',()=>{
 for(const baseUrl of ['http://example.com/v1','https://key:secret@example.com','https://example.com/v1?api_key=x'])expect(()=>definition('openai-chat',baseUrl)).toThrow()
 for(const parameters of [{messages:[]},{tools:[]},{model:'override'},{store:true},{n:5},{max_completion_tokens:1000000}])expect(()=>definition('openai-chat','https://example.com',{parameters})).toThrow('cannot replace')
 for(const parameters of [{output_config:{format:{}}},{text:{format:{}}}])expect(()=>definition('openai-chat','https://example.com',{parameters})).toThrow('managed by AgentHub')
})
it.each(['anthropic','openai-responses'] as const)('%s preserves provider output options alongside the managed response schema',async kind=>{
 const parameters=kind==='anthropic'?{thinking:{type:'disabled'},output_config:{effort:'high'}}:{text:{verbosity:'low'}}
 const f=await server(body=>{if(kind==='anthropic'){expect(body.thinking).toEqual({type:'disabled'});expect(body.output_config).toMatchObject({effort:'high',format:{schema}})}else expect(body.text).toMatchObject({verbosity:'low',format:{schema}});return output(kind,'{"answer":"valid"}')})
 await new ApiModel('test',definition(kind,f.url,{parameters,outputFormat:'json-schema'}),memory(),10000).run(request())
})
it.each(kinds)('%s maps structured output to the protocol-specific server schema field',async kind=>{
 const f=await server(b=>{
  if(kind==='openai-chat')expect(b.response_format.json_schema.schema).toEqual(schema)
  else if(kind==='openai-responses')expect(b.text.format.schema).toEqual(schema)
  else expect(b.output_config.format.schema).toEqual(schema)
  return output(kind,'{"answer":"valid"}')
 })
 await new ApiModel('test',definition(kind,f.url,{outputFormat:'json-schema'}),memory(),10000).run(request())
})
it('enforces the tool-call budget before a large batch can execute any tool',async()=>{
 let calls=0;const f=await server(()=>output('openai-chat','',[{id:'one',name:'read_marker',args:{path:'x'}},{id:'two',name:'read_marker',args:{path:'x'}}]))
 await expect(new ApiModel('test',definition('openai-chat',f.url,{maxToolCalls:1}),memory(),10000).run(request({onTool:async()=>{calls++;return {success:true,contentItems:[]}}}))).rejects.toThrow('budget')
 expect(calls).toBe(0)
})
it.each(kinds.flatMap(kind=>[{kind,separate:false},{kind,separate:true}]))('$kind executes managed subagents without Codex (separate connection=$separate)',async({kind,separate})=>{
 const root=mkdtempSync(join(tmpdir(),'api-delegation-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'delegated-file-marker')
 let childRequests=0
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Delegate',scope:'Delegate reading input.txt',rules:[],ruleAssessments:[],reason:'Synthetic request',targetTicketId:null}))
  const values=results(kind,b).map((r:any)=>{const text=kind==='openai-chat'?r.content:JSON.stringify(kind==='anthropic'?r.content:r.output);try{return JSON.parse(kind==='openai-chat'?text:(kind==='anthropic'?r.content[0].text:r.output[0].text))}catch{return {raw:text}}})
  const ready={state:'ready',summary:'Delegation complete',reply:'delegated-file-marker',question:null,askedBy:null,handbacks:[],decision:null}
  if(instructions.includes('You are a managed subagent')){childRequests++;expect(b.model).toBe(separate?'child-model':'parent-model');expect(b.parent_option).toBe(separate?undefined:true);return JSON.stringify(values).includes('delegated-file-marker')?output(kind,JSON.stringify(ready)):output(kind,'',[{id:'child-read',name:'resource_read',args:{resource:'files/input.txt'}}])}
  const job=values.find((v:any)=>v.id&&v.kind==='agent')
  if(!job)return output(kind,'',[{id:'spawn',name:'agent_spawn',args:{prompt:'Read input.txt using resources, report its contents.',requestId:'child-one'}}])
  const latest=values.filter((v:any)=>v.id===job.id).at(-1)
  if(latest.state==='completed')return output(kind,JSON.stringify(ready))
  return output(kind,'',[{id:'wait-'+values.length,name:'job_control',args:{id:job.id,action:'wait',yieldMs:1000}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api',roles:separate?{subagent:'child'}:{},workers:[{id:'one',backend:'api',model:'parent-model',parameters:{parent_option:true}}]},backends:{api:definition(kind,f.url),child:definition(kind,f.url,{model:'child-model'})},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}]})
 const host=new Runtime(config);hosts.push(host);host.receive('local','operator',{id:'one',thread:'delegation',addressed:true,text:'Delegate reading input.txt to a managed child'})
 for(let i=0;i<200&&!host.store.deliveries().some(d=>d.kind==='reply'&&d.status==='sent');i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 expect(childRequests).toBeGreaterThanOrEqual(2);expect(host.work.list().some(w=>w.kind==='agent'&&w.state==='completed')).toBe(true)
 expect(host.store.deliveries().some(d=>d.kind==='reply'&&d.text==='delegated-file-marker'&&d.status==='sent')).toBe(true)
})
it.each(kinds)('%s runs the actual Runtime routing/file/result/follow-up path with a missing Codex binary',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-runtime-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'api-backend-file-marker')
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Read',scope:'Read input.txt',rules:[],ruleAssessments:[],reason:'Synthetic human request',targetTicketId:null}))
  if(JSON.stringify(results(kind,b)).includes('api-backend-file-marker'))return output(kind,JSON.stringify({state:'ready',summary:'Read actual file',reply:'api-backend-file-marker',question:null,askedBy:null,handbacks:[],decision:null}))
  return output(kind,'',[{id:'read-'+Math.random(),name:'resource_read',args:{resource:'files/input.txt'}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:definition(kind,f.url)},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}]})
 let host=new Runtime(config);hosts.push(host);expect((await host.setup.check()).status).toBe('ok')
 host.receive('local','operator',{id:'one',thread:'topic',addressed:true,text:'Read input.txt'})
 for(let i=0;i<150&&!host.store.deliveries().some(d=>d.kind==='reply'&&d.status==='sent');i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 const ticket=host.store.tickets.list()[0]!,run=host.store.get<any>('run',ticket.id);expect(run.result).toBe('api-backend-file-marker');expect(run.backendId).toBe('api')
 await host.close();hosts.splice(hosts.indexOf(host),1);host=new Runtime(config);hosts.push(host)
 host.receive('local','operator',{id:'two',thread:'topic',addressed:true,text:'Read it again'})
 for(let i=0;i<150&&host.store.tickets.get(ticket.id)!.assignments.length<2;i++){await host.tick();await new Promise(r=>setTimeout(r,5))}
 for(let i=0;i<150&&host.store.tickets.get(ticket.id)!.assignments.at(-1)!.state!=='ended';i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 expect(host.store.get<any>('run',ticket.id).threadId).toBe(run.threadId)
 expect(host.store.tickets.get(ticket.id)!.assignments.at(-1)!.state).toBe('ended')
 await expect(host.takeover(ticket.id)).rejects.toThrow('no native desktop takeover');expect(host.store.get<any>('run',ticket.id).phase).not.toBe('human')
})
it.skipIf(!['darwin','linux'].includes(process.platform)).each(kinds)('%s direct image-capable connection executes a real managed shell through the platform sandbox with no Codex binary',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-shell-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'shell-api-marker')
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Command',scope:'Write and read result.txt with a sandboxed command',rules:[],ruleAssessments:[],reason:'Synthetic request',targetTicketId:null}))
  const receipts=results(kind,b)
  const latest=receipts.at(-1)
  if(latest){
    const job=JSON.parse(kind==='openai-chat'?latest.content:(kind==='anthropic'?latest.content:latest.output)[0].text)
    if(job.state==='running')return output(kind,'',[{id:'wait-'+receipts.length,name:'job_control',args:{action:'wait',id:job.id,yieldMs:1000}}])
    if(job.state!=='completed'||job.exitCode!==0||!job.output.includes('shell-api-marker'))throw Error('Shell did not return the expected output')
    return output(kind,JSON.stringify({state:'ready',summary:'Command verified',reply:'shell-api-marker',question:null,askedBy:null,handbacks:[],decision:null}))
  }
  return output(kind,'',[{id:'shell',name:'workspace_shell',args:{command:'printf shell-api-marker > result.txt; cat result.txt',requestId:'one',yieldMs:1000}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:{...definition(kind,f.url),images:true}},work:{sandboxDriver:process.platform==='linux'?'bubblewrap':'seatbelt',network:false},sources:[{id:'local',kind:'local',cwd,sandbox:'workspace-write',allowedActors:['operator']}]})
 const host=new Runtime(config);hosts.push(host);host.receive('local','operator',{id:'one',thread:'shell',addressed:true,text:'Write and read result.txt with a sandboxed command'})
 for(let i=0;i<200&&!host.store.deliveries().some(d=>d.kind==='reply'&&d.status==='sent');i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,10))}
 expect(host.work.list()).toEqual([expect.objectContaining({kind:'shell',state:'completed',exitCode:0})])
 expect(host.work.list()[0]!.cwd.startsWith(join(config.stateDir,'work'))).toBe(true)
 expect(host.store.deliveries().some(d=>d.kind==='reply'&&d.text==='shell-api-marker'&&d.status==='sent')).toBe(true)
})

it.each(kinds)('%s assesses proactive messages, delegates and receives results in one persistent Router conversation',async kind=>{
 let step=0
 const decision={action:'accept',title:'Correct label',scope:'Correct the agreed typo',reason:'Agreed correction',rules:['typo'],targetTicketId:null,ruleAssessments:[{id:'typo',matched:true,reason:'Existing copy standard'}],direction:{implementation_requested:true,target_basis:'existing-standard',requires_design_decision:false,evidence:'Match the agreed existing label'},intent_evidence:'Correct the typo on the settings page to the agreed existing label'}
 const wire=await server(body=>{
  const instructions=body.instructions??body.system??body.messages?.[0]?.content??''
  if(!instructions.startsWith('You are the persistent Router'))return output(kind,JSON.stringify({state:'ready',summary:'Fixture checked',reply:'Worker fixture evidence',question:null,askedBy:null,handbacks:[],decision:null}))
  const turns=body.input??body.messages,latest=turns.findLast((m:any)=>m.role==='user'&&typeof m.content==='string')
  if(latest?.content.includes('"kind":"worker_result"'))return output(kind,JSON.stringify({reply:'Router verified fixture evidence'}))
  const actions=[{id:'context',name:'orchestrator_eval',args:{}},{id:'decision',name:'orchestrator_eval_decide',args:decision},{id:'assign',name:'worker_manage',args:{action:'assign',id:'one',revision:0,requestId:'once',text:decision.scope}}]
  const call=actions[step++];return output(kind,JSON.stringify({reply:''}),call?[call]:[])
 })
 const root=mkdtempSync(join(tmpdir(),'router-api-parity-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),port:0,acceptMode:'auto',rules:[{id:'typo',instruction:'Fix agreed copy errors'}],backends:{fixture:{kind,baseUrl:wire.url,model:'fixture'}},execution:{router:{mode:'host',backend:'fixture'},management:{enabled:true},workers:[{id:'one',backend:'fixture'}]},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['alice']}]})
 const host=new Runtime(config);hosts.push(host)
 host.receive('local','alice',{id:'one',thread:'topic',text:'Correct the typo to match the existing label',addressed:false})
 for(let i=0;i<400&&!host.store.deliveries().some(d=>d.text==='Router verified fixture evidence');i++){await host.tick();await new Promise(r=>setTimeout(r,5))}
 expect(host.routerIngress.get('local:one')?.state).toBe('accepted');expect(host.store.tickets.list()).toHaveLength(1)
 expect(host.store.deliveries().filter(d=>!d.channel.address.routerInbox).map(d=>d.text)).toEqual(['Router verified fixture evidence'])
 const router=host.store.list<any>('router-session')[0],thread=host.store.get<any>('backend-thread',router.threadId)
 expect(thread.turns).toHaveLength(2);expect(thread.turns[0].items.filter((i:any)=>i.type==='functionCall').map((i:any)=>i.name)).toEqual(['orchestrator_eval','orchestrator_eval_decide','worker_manage'])
 expect(host.store.list('backend-thread')).toHaveLength(2)
})
it.each(kinds)('%s keeps ephemeral memory runs tool-free and does not retain their payload',async kind=>{
 const f=await server(()=>output(kind,'{"answer":"done"}')),store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 const result=await model.run(request({role:'router',ephemeral:true,tools:[],input:'synthetic sensitive memory input'}))
 expect(store.get('backend-thread',result.threadId)).toBeUndefined()
 expect(JSON.stringify(f.requests[0].body.tools??[])).not.toContain('backend_recall')
 await expect(model.run(request({ephemeral:true,threadId:result.threadId}))).rejects.toThrow('cannot resume')
})
it.each(kinds)('%s preserves structured business terms through the actual Runtime report path',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-decision-'));roots.push(root)
 const decision={target:{label:'Local report proposal',version:'v2'},amount:{value:'12.50',currency:'USD'},recipient:{id:'local-reviewer',label:'Local reviewer'},validForSeconds:7200}
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Review report',scope:'Ask a local question only',rules:[],ruleAssessments:[],reason:'Synthetic human request',targetTicketId:null}))
  return output(kind,JSON.stringify({state:'blocked',summary:'Choose a local proposal.',reply:'Choose a local proposal.',question:'Use this report?',askedBy:null,handbacks:[],decision}))
 })
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:definition(kind,f.url)},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}));hosts.push(host)
 host.receive('local','operator',{id:'one',thread:'topic',addressed:true,text:'Ask me which local proposal to use.'})
 for(let i=0;i<200&&!host.store.list('business-decision').length;i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 const records=host.store.list<any>('business-decision');expect(records).toHaveLength(1)
 expect(records[0]).toMatchObject({status:'pending',actor:{source:'local',id:'operator'},target:{...decision.target,amount:decision.amount,recipient:decision.recipient}})
 expect(records[0].expiresAt-records[0].createdAt).toBe(7200000);expect(host.store.list('approval')).toEqual([])
})

it('requires an isolated activation and keeps a plain evidence reader tool-free',async()=>{
 const endpoint=await server(()=>output('openai-responses','2,4'))
 const model=new ApiModel('local',definition('openai-responses',endpoint.url),memory(),5000)
 const base=request({role:'worker',tools:[],suppliedText:true,allowNativeTools:false,sandbox:'read-only'})
 for(const override of [{threadId:'old'},{role:'router' as const},{onTool:async()=>({success:true,contentItems:[]})},{allowNativeTools:true}]){
  await expect(model.run({...base,...override})).rejects.toThrow('fresh, tool-free')
 }
 expect(endpoint.requests).toHaveLength(0)
 expect((await model.run(base)).text).toBe('2,4')
 expect(endpoint.requests[0]!.body.instructions).toBe(base.instructions)
 expect(endpoint.requests[0]!.body.tools??[]).toEqual([])
})
