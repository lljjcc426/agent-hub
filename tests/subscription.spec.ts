import {it,expect,afterEach,vi} from 'vitest'
import {generateKeyPairSync,sign,createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SubscriptionAccounts} from '../src/backends/subscription.ts'
import {readResponsesStream} from '../src/backends/api.ts'
import {BackendRegistry} from '../src/backends/registry.ts'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'
import sharp from 'sharp'
const roots:string[]=[],accounts:SubscriptionAccounts[]=[]
afterEach(()=>{for(const a of accounts.splice(0))a.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true})})
function stream(text:string,chunk=3){const b=Buffer.from(text);let i=0;return new ReadableStream<Uint8Array>({pull(c){if(i===b.length){c.close();return}c.enqueue(b.subarray(i,Math.min(b.length,i+chunk)));i=Math.min(b.length,i+chunk)}}).getReader()}
it('reads split UTF-8 and CRLF SSE only through a completed response',async()=>{
 const response={status:'completed',output:[{type:'message',content:[{type:'output_text',text:'完成'}]}]}
 expect(await readResponsesStream(stream('event: response.created\r\ndata: {"type":"response.created"}\r\n\r\ndata: '+JSON.stringify({type:'response.completed',response})+'\r\n\r\n',1),10000,new AbortController().signal)).toEqual(response)
})
it.each(['response.failed','response.incomplete','error'])('rejects %s after partial output',async type=>{
 const result=readResponsesStream(stream('data: {"type":"response.output_text.delta","delta":"partial"}\n\ndata: '+JSON.stringify({type,response:{error:{code:'subscription_sharing_usage_limit_exceeded'}}})+'\n\n'),10000,new AbortController().signal)
 if(type==='response.incomplete')await expect(result).rejects.toThrow(type)
 else await expect(result).rejects.toMatchObject({operation:'backend_stream',event:type,message:'Backend stream failed: provider_error'})
})
it('rejects EOF, malformed and oversized streams',async()=>{
 await expect(readResponsesStream(stream('data: {"type":"response.created"}\n\n'),10000,new AbortController().signal)).rejects.toThrow('before response.completed')
 await expect(readResponsesStream(stream('data: broken\n\n'),10000,new AbortController().signal)).rejects.toThrow('Invalid')
 await expect(readResponsesStream(stream('data: '+ 'x'.repeat(20)),10,new AbortController().signal)).rejects.toThrow('size limit')
})
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'siwc-'));roots.push(root)
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048}),jwk={...publicKey.export({format:'jwk'}),kid:'test'}
 let nonce='',refreshes=0,scope='openid resource.invoke chatgpt.tokens.use.direct offline_access',badSignature=false
 const jwt=(n:string)=>{const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'test'})).toString('base64url'),body=Buffer.from(JSON.stringify({iss:'https://auth.openai.com',aud:'oaiapp_test',sub:'subject',nonce:n,email:'test@example.invalid',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),data=header+'.'+body;return data+'.'+(badSignature?Buffer.from('invalid'):sign('RSA-SHA256',Buffer.from(data),privateKey)).toString('base64url')}
 const requests:{url:string;body:URLSearchParams}[]=[]
 const fakeFetch=(async(url:any,init?:RequestInit)=>{
  const body=new URLSearchParams(String(init?.body??''));requests.push({url:String(url),body})
  if(String(url).endsWith('openid-configuration'))return Response.json({issuer:'https://auth.openai.com',jwks_uri:'https://auth.openai.com/jwks',revocation_endpoint:'https://auth.openai.com/revoke'})
  if(String(url).endsWith('/jwks'))return Response.json({keys:[jwk]})
  if(String(url).endsWith('/revoke'))return new Response(null,{status:200})
  if(String(url).endsWith('/models'))return Response.json({models:[{slug:'sol',visibility:'list'}]})
  if(body.get('grant_type')==='refresh_token'){refreshes++;await new Promise(r=>setTimeout(r,10))}
  return Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh-'+refreshes,id_token:jwt(nonce),token_type:'Bearer',scope,expires_in:3600})
 }) as typeof fetch
 const a=new SubscriptionAccounts(root,fakeFetch);accounts.push(a)
 return {root,a,requests,setScope:(s:string)=>scope=s,setBadSignature:()=>badSignature=true,refreshes:()=>refreshes,async login(account='personal'){
  const attempt=await a.begin(account),url=new URL(attempt.url);nonce=url.searchParams.get('nonce')!
  const callback=new URL(url.searchParams.get('redirect_uri')!);callback.search=new URLSearchParams({state:url.searchParams.get('state')!,code:'synthetic-code',client_id:'oaiapp_test'}).toString()
  return {attempt,url,callback}
 }}
}
it('uses PKCE, validates identity, keeps credentials separate, serializes refresh and revokes sign-out',async()=>{
 const f=fixture(),{url,callback,attempt}=await f.login()
 expect(url.searchParams.get('client_id')).toBe('dynamic_agent_client')
 const wrong=new URL(callback);wrong.searchParams.set('state','wrong');expect((await fetch(wrong)).status).toBe(400)
 expect((await fetch(callback)).status).toBe(200);expect(f.a.status(attempt.attempt).status).toBe('completed')
 const exchange=f.requests.find(r=>r.body.get('grant_type')==='authorization_code')!
 expect(exchange.body.get('client_id')).toBe('oaiapp_test');expect(exchange.body.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'))
 expect(createHash('sha256').update(exchange.body.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
 expect(JSON.stringify(f.a.list())).not.toContain('synthetic-access')
 const path=join(f.root,'subscription-accounts/personal.json'),record=JSON.parse(readFileSync(path,'utf8'));record.expires_at=0;writeFileSync(path,JSON.stringify(record))
 const second=new SubscriptionAccounts(f.root,(f.a as any).request);accounts.push(second)
 expect(await Promise.all([f.a.credential('personal'),second.credential('personal')])).toEqual(['synthetic-access','synthetic-access']);expect(f.refreshes()).toBe(1)
 expect(await f.a.logout('personal')).toEqual({signedOut:true,revoked:true});await expect(f.a.credential('personal')).rejects.toThrow('sign-in required')
 const again=await f.a.begin('personal');expect(new URL(again.url).searchParams.get('client_id')).toBe('oaiapp_test');expect(new URL(again.url).searchParams.get('agent_name_hint')).toBeNull()
})
it.each(['scope','signature'])('does not save credentials when %s validation fails',async reason=>{
 const f=fixture();if(reason==='scope')f.setScope('openid');else f.setBadSignature()
 const {callback,attempt}=await f.login();expect((await fetch(callback)).status).toBe(400);expect(f.a.status(attempt.attempt).status).toBe('failed');expect(f.a.list()).toEqual([])
})
it('requires a subscription owner and explicit background authorization before inference',async()=>{
 const c=configSchema.parse({stateDir:'/unused',backends:{plan:{kind:'openai-responses',baseUrl:'https://api.openai.com/v1',model:'sol',subscription:{provider:'chatgpt',account:'personal',owner:{source:'local',actor:'alice'},backgroundAuthorized:true}}},execution:{backend:'plan'},sources:[{id:'local',kind:'local',cwd:'/tmp',allowedActors:['alice']}]})
 const registry=new BackendRegistry(c,{get:()=>undefined,put:()=>{}})
 await expect(registry.run({cwd:'/tmp',input:'test',instructions:'test',schema:{},principal:{source:'local',actor:'bob'}})).rejects.toThrow('owner')
})

async function ordinarySubscriptionChat(){
 const f=fixture(),{callback}=await f.login()
 expect((await fetch(callback)).status).toBe(200)
 const cwd=join(f.root,'workspace')
 mkdirSync(cwd)
 const host=new Runtime(configSchema.parse({
  stateDir:f.root,
  backends:{plan:{kind:'openai-responses',baseUrl:'https://api.openai.com/v1',model:'sol',
   parameters:{temperature:0,reasoning:{effort:'low'}},
   subscription:{provider:'chatgpt',account:'personal',owner:{source:'local',actor:'operator'},backgroundAuthorized:true}}},
  execution:{backend:'codex',workers:[]},
  sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],workspace:{mode:'source'}}],
 }))
 return host
}

function catalogFixture(){
 return Response.json({models:[
  {slug:'other',context_window:250000},
  {slug:'sol',context_window:500000,max_context_window:872000},
 ]})
}

function stubSubscriptionFetch(infer:(url:URL|string,init:RequestInit)=>Promise<Response>,models=catalogFixture){
 vi.stubGlobal('fetch',async(url:URL|string,init:RequestInit)=>{
  if(String(url)==='https://api.openai.com/v1/models'){
   expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-access')
   return models()
  }
  return infer(url,init)
 })
}

it.each(['original','preview','text-only'] as const)('reads a ChatGPT subscription attachment with %s image input',async mode=>{
 const host=await ordinarySubscriptionChat()
 const original=mode==='preview'
  ? await sharp(randomBytes(640*480*3),{raw:{width:640,height:480,channels:3}}).png().toBuffer()
  : await sharp({create:{width:40,height:30,channels:3,background:'#168559'}}).png().toBuffer()
 const chat=host.chat.chooseDirectModel(undefined,'owner',{backendId:'plan'}),id=randomUUID()
 const attachment=await host.chat.uploads.upload(chat.id,'owner',id,{name:'sample.png',mimeType:'image/png'},(async function*(){yield original})())
 const call={type:'function_call',namespace:'roppo',call_id:'read-image',name:'direct_attachment',arguments:JSON.stringify({id})}
 const wire:any[]=[]
 const completed=(output:unknown[])=>new Response(
  'data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output}})+'\n\n',
  {headers:{'content-type':'text/event-stream'}},
 )
 stubSubscriptionFetch(async(_url,init)=>{
  wire.push(JSON.parse(String(init.body)))
  if(wire.length===1)return completed([call])
  return completed([{type:'message',role:'assistant',content:[{type:'output_text',text:'Attachment checked.'}]}])
 },()=>Response.json({models:[
  {slug:'other',input_modalities:['text','image']},
  {slug:'sol',context_window:500000,input_modalities:mode==='text-only'?['text']:['text','image']},
 ]}))
 try{
  expect(host.config.backends.plan).not.toHaveProperty('images')
  const {runId}=host.chat.send(chat.id,'owner',{text:'Open the attached image.',attachments:[id],clientMessageId:'fixture-image'})
  await expect.poll(async()=>{
   await host.tick()
   return host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
  },{timeout:6000}).toMatchObject({state:'done'})
  expect(wire).toHaveLength(2)
  expect(wire[0].tools[0].tools).toContainEqual(expect.objectContaining({name:'direct_attachment'}))
  expect(JSON.stringify(wire[0].input)).not.toContain(original.toString('base64'))
  const output=wire[1].input.find((item:any)=>item.type==='function_call_output'&&item.call_id===call.call_id).output
  const image=output.find((item:any)=>item.type==='input_image')
  if(mode==='original')expect(image?.image_url).toBe('data:image/png;base64,'+original.toString('base64'))
  else if(mode==='preview'){
   expect(image?.image_url,JSON.stringify(output).slice(0,400)).toMatch(/^data:image\/webp;base64,/)
   expect(Buffer.byteLength(image.image_url)).toBeLessThan(512*1024)
   expect((await sharp(Buffer.from(image.image_url.split(',')[1],'base64')).metadata()).format).toBe('webp')
  }else{
   expect(image).toBeUndefined()
   expect(output[0].text).toContain('could not read this image')
  }
  expect(host.chat.view(chat.id,'owner').messages.at(-1)?.text).toBe('Attachment checked.')
  expect(host.chat.uploads.downloadVersion(chat.id,'owner',id,attachment.reference!.sha256!).content).toEqual(original)
 }finally{
  vi.unstubAllGlobals()
  await host.close()
 }
},15000)

it.each(['none', 'connect', 'stream', 'catalog unavailable'] as const)(
 'runs ordinary subscription Chat and preserves completed tool results (%s)',
 async fault=>{
 const host=await ordinarySubscriptionChat()
 const requests:{url:string;authorization:string|null;body:any;wire:string}[]=[]
 const retry=fault==='connect'||fault==='stream'
 let catalogRequests=0
 const call={type:'function_call',namespace:'roppo',call_id:'read-fixture',name:'direct_read',arguments:'{"path":"note.txt"}'}
 stubSubscriptionFetch(async(url,init)=>{
  const wire=String(init.body)
  requests.push({url:String(url),authorization:new Headers(init.headers).get('authorization'),body:JSON.parse(wire),wire})
  if(requests.length===2 && fault==='connect')throw new TypeError('Simulated connection reset')
  if(requests.length===2 && fault==='stream')
   return new Response('data: {"type":"response.created"}\n\n',{headers:{'content-type':'text/event-stream'}})
  const output=requests.length===1?[call]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I read the subscription fixture.'}]}]
  const usage={input_tokens:requests.length*24,output_tokens:5}
  const frame=new TextEncoder().encode('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output,usage}})+'\n\n')
  // Real subscription responses sometimes omit this header. A byte body preserves its absence.
  return new Response(frame,requests.length===1?undefined:{headers:{'content-type':'text/event-stream'}})
 },()=>{
  catalogRequests++
  return fault==='catalog unavailable'?Response.json({}, {status:503}):catalogFixture()
 })
 try {
  const chat=host.chat.chooseDirectModel(undefined,'owner',{backendId:'plan'})
  const directory=await host.chat.prepareWorkbench(chat.id,'owner')
  writeFileSync(join(directory,'note.txt'),'subscription fixture marker')
  const {runId}=host.chat.send(chat.id,'owner',{text:'Read the fixture note.',clientMessageId:'fixture-read'})
  await expect.poll(async()=>{
   await host.tick()
   return host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
  },{timeout:5000}).toMatchObject({state:'done'})
  expect(requests).toHaveLength(retry?3:2)
  if(retry){
   expect(requests[2]!.wire).toBe(requests[1]!.wire)
   expect(host.store.db.prepare("SELECT json_extract(body,'$.scope') AS scope FROM audit WHERE json_extract(body,'$.type')='model.retry'").all())
    .toEqual([{scope:'inference'}])
  }
  for(const request of requests){
   expect(request).toMatchObject({url:'https://api.openai.com/v1/responses',authorization:'Bearer synthetic-access',
    body:{model:'sol',store:false,stream:true,reasoning:{effort:'low'}}})
   expect(Array.isArray(request.body.input)).toBe(true)
   expect(request.body).not.toHaveProperty('max_output_tokens')
   expect(request.body).not.toHaveProperty('temperature')
   expect(request.body.tools).toMatchObject([{type:'namespace',name:'roppo',tools:expect.arrayContaining([expect.objectContaining({type:'function',name:'direct_read'})])}])
  }
  expect(requests[1]!.body.input).toContainEqual(call)
  expect(requests[1]!.body.input).toContainEqual({type:'function_call_output',namespace:'roppo',call_id:call.call_id,name:call.name,
   output:[{type:'input_text',text:expect.stringContaining('subscription fixture marker')}]})
  expect(host.store.list('backend-binding')).toMatchObject([{id:'plan',harnessMode:'model-api'}])
  expect(host.store.list<{name:string;runId:string}>('chat-call').filter(item=>item.runId===runId&&item.name==='direct_read'))
   .toHaveLength(1)
  expect(host.chat.view(chat.id,'owner').messages.at(-1)?.text).toBe('I read the subscription fixture.')
  const reading=host.chat.contextUsage(chat.id,'owner')
  expect(reading).toMatchObject({inputTokens:requests.length*24,capacity:fault==='catalog unavailable'?null:500000})
  expect(catalogRequests).toBe(1)
  if(fault==='none'){
   // Reopen a conversation with a reading saved before subscription capacity was recorded.
   const receipt=host.store.get<Record<string,unknown>>('agent-configuration',reading.activity!)!
   host.store.put('agent-configuration',reading.activity!,{...receipt,contextWindows:{}})
   await expect(host.chat.contextUsageWithCatalog(chat.id,'owner')).resolves.toMatchObject({inputTokens:48,capacity:500000})
   await expect(host.chat.contextUsageWithCatalog(chat.id,'owner',reading.activity!)).resolves.toMatchObject({inputTokens:48,capacity:null})
   const account=join(host.config.stateDir,'subscription-accounts/personal.json')
   const saved=JSON.parse(readFileSync(account,'utf8'))
   writeFileSync(account,JSON.stringify({...saved,access_token:undefined}))
   await expect(host.chat.contextUsageWithCatalog(chat.id,'owner')).resolves.toMatchObject({inputTokens:48,capacity:null})
   expect(catalogRequests).toBe(1)
  }
 } finally {
  vi.unstubAllGlobals()
  await host.close()
 }
},10000)

it.each([
 { name:'visible output', event:{type:'response.output_text.delta', delta:'partial reply'}, attempts:1 },
 { name:'reported usage', event:{type:'response.created', response:{usage:{input_tokens:23, output_tokens:0}}}, attempts:1 },
 { name:'an exhausted connection retry budget', event:undefined, attempts:4 },
])('does not replay an ordinary subscription chat after $name',async({event,attempts})=>{
 const host=await ordinarySubscriptionChat()
 const sent:string[]=[]
 stubSubscriptionFetch(async(_url,init)=>{
  sent.push(String(init.body))
  if(!event)throw new TypeError('Simulated connection reset')
  return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}})
 })
 try {
  const chat=host.chat.chooseDirectModel(undefined,'owner',{backendId:'plan'})
  const {runId}=host.chat.send(chat.id,'owner',{text:'Answer once.',clientMessageId:'fixture-no-replay'})
  await expect.poll(async()=>{
   await host.tick()
   return host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
  },{timeout:12000}).toMatchObject({state:'failed',error:'connection_network_failed'})
  expect(sent).toHaveLength(attempts)
  expect(new Set(sent).size).toBe(1)
  const retries=host.store.db.prepare("SELECT json_extract(body,'$.scope') AS scope FROM audit WHERE json_extract(body,'$.type')='model.retry'").all()
  expect(retries).toEqual(Array.from({length:attempts-1},()=>({scope:'inference'})))
 } finally {
  vi.unstubAllGlobals()
  await host.close()
 }
},15000)

it('cancels an ordinary subscription chat during inference backoff',async()=>{
 const host=await ordinarySubscriptionChat()
 const fetch=vi.fn(async()=>{throw new TypeError('Simulated connection reset')})
 stubSubscriptionFetch(fetch)
 try {
  const chat=host.chat.chooseDirectModel(undefined,'owner',{backendId:'plan'})
  const {runId}=host.chat.send(chat.id,'owner',{text:'Stop during retry.',clientMessageId:'fixture-cancel-retry'})
  await expect.poll(async()=>{
   await host.tick()
   return host.store.db.prepare("SELECT 1 AS queued FROM audit WHERE json_extract(body,'$.scope')='inference'").get()
  },{interval:10,timeout:4500}).toEqual({queued:1})
  await host.chat.cancel(chat.id,'owner',runId)
  expect(host.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+runId))
   .toEqual({state:'cancelled'})
  expect(fetch).toHaveBeenCalledTimes(1)
 } finally {
  vi.unstubAllGlobals()
  await host.close()
 }
})

it('retries a parent inference after a completed assistant without creating another assistant',async()=>{
 const host=await ordinarySubscriptionChat()
 const sent:string[]=[]
 const toolCall={type:'function_call',namespace:'roppo',call_id:'delegate-once',name:'direct_delegate',
  arguments:JSON.stringify({tasks:[{title:'Verify marker',task:'Report the fixture marker.',files:[]}]})}
 const answer=(text:string)=>{return {type:'message',role:'assistant',content:[{type:'output_text',text}]}}
 stubSubscriptionFetch(async(_url,init)=>{
  sent.push(String(init.body))
  if(sent.length===3)throw new TypeError('Simulated parent connection reset')
  const output=sent.length===1?[toolCall]:[answer(sent.length===2?'Marker confirmed.':'Assistant confirmed the marker.')]
  const frame={type:'response.completed',response:{status:'completed',output}}
  return new Response('data: '+JSON.stringify(frame)+'\n\n',{headers:{'content-type':'text/event-stream'}})
 })
 try{
  const chat=host.chat.chooseDirectModel(undefined,'owner',{backendId:'plan'})
  const {runId}=host.chat.send(chat.id,'owner',{text:'Ask one assistant to confirm the marker.',
   clientMessageId:'fixture-assistant-once',allowSubagents:true})
  await expect.poll(async()=>{
   await host.tick()
   return host.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
  },{timeout:6000}).toMatchObject({state:'done'})
  expect(sent).toHaveLength(4)
  expect(sent[2]).toContain('Marker confirmed.')
  expect(sent[3]).toBe(sent[2])
  expect(host.work.list('direct:'+runId).filter(work=>work.kind==='agent'))
   .toMatchObject([{state:'completed'}])
  expect(host.chat.view(chat.id,'owner').messages.at(-1)?.text).toBe('Assistant confirmed the marker.')
 }finally{
  vi.unstubAllGlobals()
  await host.close()
 }
},10000)
