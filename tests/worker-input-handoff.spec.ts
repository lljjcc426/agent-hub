import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {it,expect,vi} from 'vitest'
import {configSchema} from '../src/config.ts'
import type {ModelRequest} from '../src/model.ts'
import {Runtime} from '../src/runtime.ts'

it('keeps status nudges on the live worker and applies substantive follow-ups through the active model turn once',async()=>{
 const root=mkdtempSync(join(tmpdir(),'chat-inflight-input-'))
 let allowResponse!:()=>void
 const responseGate=new Promise<void>(resolve=>{allowResponse=resolve})
 const initial='Check the application window',change='Use the second window instead'
 const prompts:string[]=[]
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[]
  for await(const chunk of req)chunks.push(chunk)
  const wire=Buffer.concat(chunks).toString(),input=JSON.parse(wire)
  const task=input.tools?.some((t:{function:{name:string}})=>t.function.name==='superagent_desktop')
  if(task){prompts.push(wire);if(prompts.length===1)await responseGate}
  res.writeHead(200,{'content-type':'text/event-stream'})
  const emit=(delta:unknown,reason:string|null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',
   created:1,model:'sample',choices:[{index:0,delta,finish_reason:reason}]})+'\n\n')
  const call=task&&prompts.length===1
  const notice=task&&input.messages?.flatMap((m:{role:string,content:unknown})=>{
   if(m.role!=='user'||typeof m.content!=='string')return []
   try{const data=JSON.parse(m.content.replace(/^Source input within the existing mandate: /,''));return data.kind==='chat_task_clarification'?[data]:[]}catch{return []}
  }).at(-1)
  const claim=notice&&!(input.messages as {tool_call_id?:string}[]).some(m=>m.tool_call_id==='claim')
  const receipt=input.messages?.find((m:{tool_call_id?:string})=>m.tool_call_id==='claim')
  const result={...(receipt&&typeof receipt.content==='string'?{appliedChatInputs:[JSON.parse(receipt.content).inputId]}:{}),state:'ready',summary:'Window checked',reply:'Window checked',question:null,askedBy:null,handbacks:[],files:[]}
  emit(call?{role:'assistant',tool_calls:[{index:0,id:'window',type:'function',function:{name:'superagent_desktop',
   arguments:JSON.stringify({action:'get_window_state',arguments:{pid:123,window_id:123,include_screenshot:false},requestId:'window'})}}]}:
   claim?{role:'assistant',tool_calls:[{index:0,id:'claim',type:'function',function:{name:'superagent_read',arguments:JSON.stringify({resource:notice.resource})}}]}:{role:'assistant',content:JSON.stringify(result)},null)
  emit({},call||claim?'tool_calls':'stop');res.end('data: [DONE]\n\n')
 })
 await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
 const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1'
 let host:Runtime|undefined
 try{
  const h=host=await Runtime.create(configSchema.parse({stateDir:join(root,'state'),turnTimeoutMs:30000,
   watchdog:{enabled:false},work:{network:false,sandboxDriver:process.platform==='darwin'?'seatbelt':'bubblewrap'},
   backends:{api:{kind:'openai-chat',model:'sample',baseUrl}},execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},
    workers:[{id:'builder',backend:'api'}]},sources:[{id:'local',kind:'local',cwd:root,workspace:{mode:'directory'},allowedActors:['owner']}]}))
  h.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'org',name:'Team',
   managers:[JSON.stringify(['local','owner'])],workerIds:['builder'],sourceIds:['local'],backendIds:['api']}})
  const chat=h.chat.create('owner'),send=(text:string,id=randomUUID())=>h.chat.send(chat.id,'owner',{text,clientMessageId:id,locale:'en'})
  const desktop=vi.spyOn(h.desktop,'call').mockImplementation(async()=>{throw Error('Obsolete desktop request reached its handler')})
  const rerouted:string[]=[],threads:string[]=[],steering:string[]=[]
  const native=h.model.run.bind(h.model)
  vi.spyOn(h.model,'run').mockImplementation(async(r:ModelRequest)=>{
   if(r.role==='worker'){
    const result=await native({...r,onThread:id=>{threads.push(id);r.onThread?.(id)},onActive:control=>r.onActive?.({...control,steer:async(text,ack)=>{steering.push(text);await control.steer(text,ack)}})})
    return result
   }
   const threadId=r.threadId??randomUUID(),turnId=randomUUID()
   r.onThread?.(threadId);r.onTurn?.(turnId)
   const input=JSON.parse(r.input),text=input.trigger?.text
   if(input.kind==='user_message'){
    rerouted.push(text)
    const command=text===initial?{action:'start',operationId:'initial-goal',expectedRevision:0,title:initial,objective:initial,authorizationQuote:initial,
     criteria:[{id:'window',description:'Confirm the window'}],nodes:[{id:'check',title:'Inspect the window',instruction:initial,workerId:'builder',criterionIds:['window']}]}:
     {action:'send',ticketId:h.store.tickets.list()[0]!.id,requestId:'follow-'+input.trigger.id,revision:h.settings.current().revision,text}
    const receipt=await r.onTool!(text===initial?'router_goal':'worker_manage',command,randomUUID())
    if(!receipt.success)throw Error(JSON.stringify(receipt.contentItems))
   }
   return {threadId,turnId,text:JSON.stringify({reply:'Received.'})}
  })
  const until=(check:()=>void)=>vi.waitFor(async()=>{await h.tick();check()},{timeout:25000,interval:30})
  send(initial)
  await until(()=>expect(prompts).toHaveLength(1))
  const original=h.store.tickets.list()[0]!,assignment=original.assignments.at(-1)!.id
  const revision=()=>h.scopes.ownership(original.id)!.dataRevision
  const before=revision()
  for(const nudge of ['继续','please continue','接着做']){
   const msg=send(nudge)
   await until(()=>expect(h.store.get('router-result','router:'+msg.runId)).toBeDefined())
   expect(h.chat.view(chat.id,'owner').run?.state).toBe('running')
  }
  expect(rerouted).toEqual([initial]);expect(revision()).toBe(before)
  const key=randomUUID(),sent=send(change,key)
  expect(send(change,key).runId).toBe(sent.runId)
  await until(()=>expect(steering.some(text=>JSON.parse(text).kind==='chat_task_clarification')).toBe(true))
  allowResponse()
  await until(()=>expect(h.store.get<{workerReceipt?:{state:string}}>('chat-run',sent.runId)?.workerReceipt?.state).toBe('read'))
  await until(()=>expect(prompts.some(p=>p.includes(change))).toBe(true))
  expect(h.store.tickets.get(original.id)?.assignments.at(-1)?.id).toBe(assignment)
  expect(new Set(threads).size).toBe(1)
  expect(desktop).not.toHaveBeenCalled()
  const history=h.store.get<any>('backend-thread',threads[0]!)
  expect(history.effects.window.result).toMatchObject({success:false})
  expect(history.effects.window.result.contentItems[0].text).toContain('not dispatched')
  expect(h.store.tickets.get(original.id)!.inputs.filter(i=>i.kind==='trigger'&&h.store.triggers.get(i.triggerId)?.text===change)).toHaveLength(1)
 }finally{allowResponse();await host?.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));rmSync(root,{recursive:true,force:true})}
},65000)
