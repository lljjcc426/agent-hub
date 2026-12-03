import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import {configSchema} from '../src/config.ts'
import {FeishuSource} from '../src/connectors/feishu.ts'
import {Runtime} from '../src/runtime.ts'
import type {ModelRequest} from '../src/model.ts'
import type {SourceContext} from '../src/sources.ts'
import type {Trigger} from '../src/vendor/dsh-core/index.ts'

const cleanups:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup()})

async function fixture(loseFirstReply=false){
  const root=mkdtempSync(join(tmpdir(),'roppo-feishu-inbox-'))
  const config=configSchema.parse({stateDir:join(root,'state'),acceptMode:'off',work:{sandboxDriver:'disabled',network:false},
    execution:{router:{mode:'host'}},sources:[
      {id:'feishu',kind:'feishu',cwd:root,allowedActors:['ou_alice'],
        feishu:{cli:'fixture',chats:['oc_one','oc_two'],mentionId:'ou_bot',directMessages:true,liveEvents:true}},
    ]})
  const requests:ModelRequest[]=[],replies:{path:string;body:unknown}[]=[]
  const model={async run(request:ModelRequest){
    requests.push(request)
    const threadId=request.threadId??'private-'+requests.length,turnId='turn-'+requests.length
    request.onThread?.(threadId);request.onTurn?.(turnId)
    return {threadId,turnId,text:JSON.stringify({reply:'Reply '+requests.length})}
  }}
  let now=Date.now()
  const native=new Map<string,Record<string,unknown>>()
  let polled:string[]=[]
  let host:Runtime,source:FeishuSource,context:SourceContext
  async function connect(){
    source=new FeishuSource(config.sources[0]!,async(method,path,body)=>{
      if(method==='POST'){replies.push({path,body});if(loseFirstReply&&replies.length===1)throw Error('Reply accepted, response lost');return {message_id:'om_response'}}
      if(path==='bot/v3/info')return {bot:{open_id:'ou_bot'}}
      if(path.startsWith('im/v1/messages/'))return {items:[native.get(path.split('/').at(-1)!)]}
      const chat=new URLSearchParams(path.split('?')[1]).get('container_id')
      return {items:polled.map(id=>native.get(id)!).filter(item=>item.chat_id===chat),has_more:false}
    })
    const ready=new Promise<SourceContext>(resolve=>{source.start=resolve})
    host=new Runtime(config,{model,sources:[source],clock:()=>now})
    await host.pollSources()
    context=await ready
    await new Promise<void>(resolve=>setImmediate(resolve))
  }
  cleanups.push(async()=>{await host?.close();rmSync(root,{recursive:true,force:true})})
  await connect()
  async function live(id:string,chat='oc_one',fields:Record<string,unknown>={}){
    native.set(id,{message_id:id,chat_id:chat,chat_type:'group',create_time:String(now),
      sender:{id:'ou_alice',sender_type:'user'},body:{content:JSON.stringify({text:id})},...fields})
    await source.receiveEvent({type:'im.message.receive_v1',chat_id:chat,message_id:id,
      chat_type:fields.chat_type??'group'},context)
  }
  return {get host(){return host},get source(){return source},requests,replies,live,advance:(ms:number)=>{now+=ms},
    async poll(...ids:string[]){polled=ids;try{await source.poll(context)}finally{polled=[]}},
    async restart(){await host.close();await connect()},
    received:()=>host.store.list<Trigger>('trigger').map(trigger=>trigger.meta.messageId),
    pending:()=>host.store.list('feishu-group-inbox'),
  }
}

it('submits five messages from one group immediately, sharing the live and polling inbox',async()=>{
  const f=await fixture()
  await f.live('om_other','oc_two')
  for(let n=1;n<=4;n++)await f.live('om_'+n)
  await f.poll('om_1','om_2')
  expect(f.received()).toEqual([])
  expect(f.pending()).toHaveLength(2)
  await f.live('om_5','oc_one',{sender:{id:'ou_bob',sender_type:'user'}})
  expect(f.received()).toEqual(['om_1','om_2','om_3','om_4','om_5'])
  expect(f.pending()).toHaveLength(1)
  await f.poll('om_4','om_5')
  expect(f.pending()).toHaveLength(1)
  expect(f.received()).toHaveLength(5)
  expect(f.host.store.deliveries()).toEqual([])
})

it('replies once per authorized private message in its own session across restart',async()=>{
  const f=await fixture()
  async function untilReplies(n:number){
    for(let attempt=0;attempt<100&&f.replies.length<n;attempt++){
      await f.host.tick()
      await new Promise<void>(resolve=>setTimeout(resolve,4))
    }
    expect(f.replies).toHaveLength(n)
  }
  const dm={chat_type:'p2p'}
  await f.live('om_first','oc_private',dm)
  await f.live('om_first','oc_private',dm)
  await f.live('om_forbidden','oc_intruder',{...dm,sender:{id:'ou_intruder',sender_type:'user'}})
  expect(f.pending()).toEqual([])
  expect(f.received()).toEqual(['om_first'])
  await untilReplies(1)
  const recorded=f.host.store.list('delivery-provider-receipt')
  expect(recorded).toMatchObject([{providerAccepted:true,remoteMessageId:'om_response'}])
  await f.restart()
  expect(f.host.store.list('delivery-provider-receipt')).toEqual(recorded)
  await f.live('om_second','oc_private',dm)
  await untilReplies(2)
  expect(f.requests).toHaveLength(2)
  expect(f.requests.map(request=>request.threadId)).toEqual([undefined,'private-1'])
  expect(f.replies).toMatchObject([
    {path:'im/v1/messages/om_first/reply',body:{reply_in_thread:false}},
    {path:'im/v1/messages/om_second/reply',body:{reply_in_thread:false}},
  ])
  expect(f.host.scopes.bindings()).toMatchObject([{nativeId:'oc_private',privateActor:'["feishu","ou_alice"]'}])
  const trigger=f.host.store.list<Trigger>('trigger').find(t=>t.meta.messageId==='om_second')!
  expect(f.host.routerIngress.authority(trigger.id).strength).toBe('explicit')
  f.host.updateSettings(f.host.settings.current().revision,{sources:f.host.config.sources.map(s=>({...s,allowedActors:[]}))})
  expect(()=>f.host.routerIngress.authority(trigger.id)).toThrow()
})

it('keeps the real outbox uncertain after an accepted reply loses its acknowledgement',async()=>{
  const f=await fixture(true)
  await f.live('om_lost_outbox','oc_private',{chat_type:'p2p'})
  await expect.poll(async()=>{
    await f.host.tick()
    return f.host.store.deliveries().map(message=>message.status)
  }).toContain('uncertain')
  const message=f.host.store.deliveries().find(m=>m.status==='uncertain')!
  const {feishuReplyUuid}=await import('#roppo-harness')
  expect(f.replies).toMatchObject([{path:'im/v1/messages/om_lost_outbox/reply',body:{uuid:feishuReplyUuid(message.id)}}])
  await f.restart()
  await f.host.tick()
  expect(f.host.store.deliveries().find(m=>m.id===message.id)?.status).toBe('uncertain')
  expect(f.host.store.list('delivery-provider-receipt')).toEqual([])
  expect(f.replies).toHaveLength(1)
})

it('waits two minutes from the first message across a restart and leaves an empty inbox idle',async()=>{
  const f=await fixture()
  await f.host.tick()
  expect(f.pending()).toEqual([])
  expect(f.received()).toEqual([])
  await f.live('om_first')
  f.advance(95_000)
  await f.live('om_next')
  await f.restart()
  f.advance(24_999)
  await f.host.tick()
  expect(f.received()).toEqual([])
  f.advance(1)
  await f.host.tick()
  expect(f.received()).toEqual(['om_first','om_next'])
  expect(f.pending()).toEqual([])
  f.advance(240_000)
  await f.host.tick()
  expect(f.received()).toHaveLength(2)
  expect(f.host.store.deliveries()).toEqual([])
})

it('keeps addressed requests and topic replies immediate and drops recalled pending messages',async()=>{
  const f=await fixture()
  await f.live('om_pending')
  await f.live('om_pending','oc_one',{deleted:true,update_time:String(Date.now()+2000)})
  await f.live('om_direct','oc_one',{mentions:[{id:'ou_bot'}]})
  await f.live('om_topic','oc_one',{root_id:'om_root'})
  expect(f.received()).toEqual(['om_direct','om_topic'])
  f.advance(120_000)
  await f.host.tick()
  expect(f.received()).toEqual(['om_direct','om_topic'])
  expect(f.pending()).toEqual([])
})

it('binds an admitted message, returns the provider reply ID, and prevents delegation of the outbound action',async()=>{
  const {ConnectorManager,feishuReplyUuid}=await import('#roppo-harness')
  const f=await fixture()
  await f.live('om_bound','oc_one',{chat_type:'p2p'})
  const trigger=f.host.store.list<Trigger>('trigger').find(t=>t.meta.messageId==='om_bound')!
  expect(trigger.channel?.address.chat).toBe('oc_one')
  let allowed=true
  const manager=new ConnectorManager()
  manager.register(f.source.threadConnection(trigger,{principal:'owner',revision:'v1',allowReply:true,authorize:()=>{if(!allowed)throw Error('ended')}}))
  const scope=manager.bind('owner',[{connection:'feishu',tool:'message_read'},{connection:'feishu',tool:'reply'}])
  const ctx={principal:'owner',runId:'r',taskId:'r',operationId:'durable-op',signal:AbortSignal.timeout(4000)}
  expect(await scope.tools[0]!.execute({},ctx)).toMatchObject({status:'available',message:{id:'om_bound'}})
  expect(()=>scope.narrow([{connection:'feishu',tool:'reply'}])).toThrow()
  await expect(scope.tools[1]!.execute({text:'answer',recipient:'oc_two'},ctx)).rejects.toThrow()
  expect(await scope.tools[1]!.execute({text:'answer'},ctx)).toEqual({accepted:true,uuid:feishuReplyUuid('durable-op'),messageId:'om_response'})
  allowed=false
  await expect(scope.tools[1]!.execute({text:'again'},ctx)).rejects.toThrow()
  expect(f.replies.map(r=>r.path)).toEqual(['im/v1/messages/om_bound/reply'])
})

it('reconciles an accepted Feishu reply after a lost response and process-store reopen without sending twice',async()=>{
 const {ConnectorManager,SqliteRunStore,runHarness}=await import('#roppo-harness')
 const f=await fixture(true)
 await f.live('om_lost','oc_one',{chat_type:'p2p'})
 const trigger=f.host.store.list<Trigger>('trigger').find(t=>t.meta.messageId==='om_lost')!
 const dir=mkdtempSync(join(tmpdir(),'feishu-outcome-'));cleanups.push(async()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'run.db'),manager=new ConnectorManager()
 manager.register(f.source.threadConnection(trigger,{principal:'owner',revision:'v1',allowReply:true,authorize:()=>{}}))
 const options={principal:'owner',scopeKey:'trigger',prompt:'send',requestId:'test',connectors:manager.bind('owner',[{connection:'feishu',tool:'reply'}]),
   provider:{id:'test',step:async({messages}:{messages:readonly {role:string;content:string}[]})=>messages.at(-1)?.role==='tool'?
     {text:messages.at(-1)!.content,calls:[]}:{text:'',calls:[{id:'one',name:'feishu__reply',arguments:JSON.stringify({text:'answer'})}]}}}
 let store=new SqliteRunStore(file)
 try {
   const first=await runHarness({...options,store})
   expect(first.status).toBe('failed')
   const op=store.events('owner',first.runId).find(e=>e.type==='tool.unknown')!.data.operationId as string
   store.close();store=new SqliteRunStore(file)
   expect(f.replies.map(r=>r.path)).toEqual(['im/v1/messages/om_lost/reply'])
   store.reconcile('owner',first.runId,op,{executed:true,result:{messageId:'om_confirmed'}})
   expect((await runHarness({...options,store,resume:true})).output).toContain('om_confirmed')
   expect(f.replies).toHaveLength(1)
 } finally {store.close()}
})
