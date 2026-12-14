import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import type {ExecutionCall} from './execution-activity.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import { attribute,decide,safe,shareable,topic,untag } from './roppo-learning.ts'
import { factId,rank,summary,wantsBrowse,type Fact } from './roppo-recall.ts'
import { putBook,readBook,sharedId,type Entry,type Notebook,type Reference,type Retraction } from './roppo-memory-store.ts'
import { RoppoExperience } from './roppo-experience.ts'
import { RoppoExtraction } from './roppo-extraction.ts'
import { RoppoEncoder } from './roppo-encoder.ts'

type RoomSource = {id:string;roomId:string;sender?:unknown;text:string;replyTo?:string;receivedBy:string[];runs:{recipientId:string}[];createdAt:number}
type Witness = {text:string;createdAt:number;sequence?:number}
type Receipt={learning?:Notebook['mode'];status:'configured'|'saved'|'updated'|'forgotten'|'restricted'|'missing'|'ambiguous'|'reset'|'pending'|'skipped';scope?:Fact['scope'];count?:number}
type Hit = {entry:Entry;book:string;text:string}
type Target={roomId?:string;exclude?:string;inRoom:boolean}
type ToolCall=ExecutionCall & {runId:string;conversationId:string}
const workTools=new Set(['workspace_shell','workspace_terminal','file_patch','file_change','direct_edit',
  'apply_artifact','latex_build','direct_delegate','connector_tool_call','web_search','web_read'])
const empty=():Notebook=>({revision:0,items:[]})
const days=(n:number)=>86400000*n
const isPersonal=(bot:ChatConversation)=>bot.executionMode==='direct'&&!bot.roppoDelivery&&!bot.archived&&bot.deletedAt===undefined
const valueOf=(source:Witness,ref:Reference)=>ref.span?source.text.slice(...ref.span):source.text
const digest=(source:Witness)=>stableDigest([source.text,source.createdAt])

export class RoppoMemory {
  private encoder=new RoppoEncoder()
  readonly experience:RoppoExperience
  readonly extraction:RoppoExtraction
  constructor(private host:Runtime){
    this.experience=new RoppoExperience(host,bot=>this.local(bot)&&this.mode(bot)!=='explicit_only'&&this.settings?.workLog!==false,
      bot=>this.epoch(bot))
    this.extraction=new RoppoExtraction(host,task=>{
      const bot=this.store.get<ChatConversation>('chat-conversation',task.conversationId)
      const run=this.store.get<ChatRun>('chat-run',task.runId)
      if(!bot||!this.local(bot)||this.mode(bot)!=='auto'||this.epoch(bot)!==task.epoch||
         !run||run.conversationId!==bot.id||run.roppoDelivery||run.cancelRequested||run.cancelled||
         this.host.memory.cleanup.blocked('chat-run',run.id,run))return
      const source=this.source(bot,{id:'user:'+run.id})
      if(!source||this.receipt(bot,'user:'+run.id))return
      return {bot,run,text:source.text}
    },({bot,run},quote)=>{
      const ref={id:'user:'+run.id},source=this.source(bot,ref)
      if(source)this.update(bot,ref,source,quote,true)
    })
  }
  private mode(bot:ChatConversation){
    return this.settings?.writeMode==='explicit_only'?'explicit_only':
      readBook(this.store,bot.id)?.mode??this.settings?.writeMode??'adaptive'
  }
  // Load local weights ahead of a first question without reading any notes
  // or sending a request. The encoder still expires after three idle minutes.
  warm(bot?:ChatConversation){
    const config=this.settings
    if(!config?.localModelDirectory||!config.enabled||this.host.scopes.enabled())return
    if(!bot||this.accessible(bot))this.encoder.warm(config)
  }
  close(){this.encoder.clear()}
  private get store(){return this.host.store}
  private get settings(){return this.host.config.roppoMemory}
  private accessible(bot:ChatConversation){
    return isPersonal(bot)&&!this.host.memory.cleanup.blocked('chat-conversation',bot.id,bot)
  }
  private local(bot:ChatConversation){
    return this.settings?.enabled!==false&&!this.host.scopes.enabled()&&this.accessible(bot)
  }
  private source(bot:ChatConversation,ref:Reference):Witness|undefined{
    const {memory,store}=this.host
    if(ref.roomId){
      const room=store.get<{owner:string;members:string[];kind:string}>('chat-roppo-room',ref.roomId)
      const msg=store.get<RoomSource>('chat-roppo-message',ref.id)
      if(!room||room.kind!=='group'||room.owner!==bot.owner||!room.members.includes(bot.id)||
        memory.cleanup.blocked('chat-roppo-room',ref.roomId,room)||!msg||msg.roomId!==ref.roomId||msg.sender||msg.replyTo||
        !msg.receivedBy.includes(bot.id)||!msg.runs.some(r=>r.recipientId===bot.id)||
        memory.cleanup.blocked('chat-roppo-message',ref.id,msg))return
      return msg
    }
    if(!ref.id.startsWith('user:'))return
    const msg=store.get<ChatMessage>('chat-message',ref.id)
    if(!msg||msg.conversationId!==bot.id||msg.role!=='user'||msg.quote||msg.skill||
      memory.cleanup.blocked('chat-message',ref.id,msg))return
    return msg
  }

  // Upgrade only the legacy references that still exist. On a pre-index host
  // honor the original 160-message bootstrap and never refill an empty index.
  private notebook(bot:ChatConversation,exclude?:string):Notebook{
    const current=readBook(this.store,bot.id)
    if(current)return current
    const saved=this.store.get<{items:Reference[]}>('chat-roppo-memory',bot.id)
    const refs=saved?.items??this.store.db.prepare("SELECT id FROM records WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=? "+
      "AND json_extract(body,'$.role')='user' AND id LIKE 'user:%' ORDER BY json_extract(body,'$.sequence') DESC LIMIT 160").all(bot.id)
      .reverse().map(row=>({id:String(row.id)} as Reference))
    const book=empty()
    for(const ref of refs){
      if(ref.id===exclude)continue
      const source=this.source(bot,ref)
      if(!source)continue
      const d=decide(source.text,ref.span?valueOf(source,ref):undefined,!!ref.roomId||this.settings?.writeMode==='explicit_only')
      if(d.type==='forget'||d.type==='restrict'){
        // The pre-index history has no trustworthy deletion receipt.
        book.items=[]
        continue
      }
      if(d.type!=='save'||d.personal||d.candidate&&!ref.span||!shareable(source.text))continue
      book.items=book.items.filter(f=>f.key!==d.key)
      book.items.push({id:ref.id,roomId:ref.roomId,botId:bot.id,key:d.key,digest:digest(source),at:source.createdAt,
        span:[d.start,d.start+d.text.length],revision:++book.revision,kind:d.rule?'rule':'fact'})
    }
    book.items=book.items.slice(-40)
    if(book.items.length)putBook(this.store,bot.id,book)
    else if(!saved)this.store.put('chat-roppo-memory',bot.id,{conversationId:bot.id,items:[]})
    return book
  }

  private resolve(bot:ChatConversation,entry:Entry){
    if(entry.expires!==undefined&&entry.expires<=Date.now())return
    const origin=entry.botId===bot.id?bot:this.store.get<ChatConversation>('chat-conversation',entry.botId)
    if(!origin||origin.owner!==bot.owner||!this.accessible(origin)||entry.botId!==bot.id&&entry.kind!=='profile')return
    const src=this.source(origin,entry)
    if(!src||digest(src)!==entry.digest||!(entry.personal?safe(src.text):shareable(src.text)))return
    let text=valueOf(src,entry)
    if(entry.label){
      const original=this.source(origin,entry.label)
      if(!original||digest(original)!==entry.label.digest)return
      text=valueOf(original,entry.label)+' '+text
    }
    if(entry.kind==='work'){
      const evidence=this.workEvidence(origin,entry)
      if(!evidence)return
      text=evidence+' · '+text
    }else if(entry.evidence?.some(ref=>!this.source(origin,ref)))return
    return text
  }

  private books(bot:ChatConversation,exclude?:string):[string,Notebook][]{
    const profile=sharedId(bot.owner,this.store)
    return [[bot.id,this.notebook(bot,exclude)],[profile,readBook(this.store,profile)??empty()]]
  }
  private retract(bot:ChatConversation,changes:Retraction[]){
    this.host.memory.retractRoppo(bot.owner,changes)
    this.encoder.invalidate()
  }
  remove(bot:ChatConversation){
    if(bot.roppoDelivery)return
    const profile=sharedId(bot.owner,this.store),changes:Retraction[]=[]
    if(readBook(this.store,bot.id)||this.store.get('chat-roppo-memory',bot.id))
      changes.push({book:bot.id,keys:[],all:true})
    if(readBook(this.store,profile)?.items.some(e=>e.botId===bot.id))
      changes.push({book:profile,keys:[],botId:bot.id})
    if(changes.length)this.retract(bot,changes)
  }
  leave(bot:ChatConversation,roomId:string){
    const book=readBook(this.store,bot.id)
    const keys=book?.items.filter(e=>e.roomId===roomId).map(e=>e.key)
    if(keys?.length)this.retract(bot,[{book:bot.id,keys}])
  }
  // Every turn, including a recovery, must retire stale provider history.
  epoch(bot:ChatConversation){
    const local=readBook(this.store,bot.id)?.epoch??0
    const shared=readBook(this.store,sharedId(bot.owner,this.store))?.epoch??0
    return Math.max(local,shared)
  }

  private update(bot:ChatConversation,ref:Reference,source:Witness,selection?:string,automatic=false):Receipt|undefined{
    if(!ref.roomId&&source.sequence!==undefined&&source.sequence<=(readBook(this.store,bot.id)?.floor??-1))return
    const mode=this.mode(bot)
    if(!ref.roomId&&!selection&&this.settings?.writeMode!=='explicit_only'){
      const command=source.text.trim().replace(/[。.!！]$/u,'').toLowerCase()
      const learning=new Map<string,Notebook['mode']>([['开启自动学习','auto'],['关闭自动学习','explicit_only'],
        ['恢复自适应记忆','adaptive'],['enable automatic learning','auto'],['disable automatic learning','explicit_only']]).get(command)
      if(learning){
        this.retract(bot,[{book:bot.id,keys:[],floor:source.sequence}])
        const book=readBook(this.store,bot.id)!
        book.mode=learning
        putBook(this.store,bot.id,book)
        return {status:'configured',learning}
      }
    }
    const d=decide(source.text,selection,mode==='explicit_only'||!!ref.roomId&&!selection)
    if(d.type==='skip')return
    if(d.type==='reset'){
      if(ref.roomId)return
      this.retract(bot,[{book:bot.id,keys:[],reset:true,floor:source.sequence}])
      return {status:'reset'}
    }
    const books=this.books(bot,ref.id)
    const all=books.flatMap(([book,v])=>v.items.map(entry=>({book,entry})))
    const hits=()=>all.flatMap(h=>{
      const text=this.resolve(bot,h.entry)
      return text?[{...h,text}]:[]
    }).sort((a,b)=>b.entry.at-a.entry.at||b.entry.revision-a.entry.revision)
    const latest=()=>hits().find(x=>x.entry.kind!=='candidate'&&x.entry.kind!=='work')
    if(d.type==='forget'||d.type==='restrict'){
      if(ref.roomId)return
      let selected:Hit[]=[]
      if(d.all)selected=hits().filter(h=>h.entry.botId===bot.id)
      else if(d.last){
        const last=latest()
        if(last)selected=[last]
      }else{
        const query=topic(d.query)
        if(!query)return {status:'ambiguous'}
        const candidates=hits()
        const exact=candidates.filter(x=>attribute(x.text)===query||topic(x.text)===query||
          x.entry.field==='name'&&/^(?:名字|姓名|昵称|称呼|name)$/u.test(query)||
          x.entry.field==='timezone'&&/^(?:时区|timezone)$/u.test(query)||
          x.entry.field==='language'&&/^(?:语言|language)$/u.test(query))
        selected=exact.length?exact:candidates.filter(x=>{
          const key=attribute(x.text)
          return topic(x.text).includes(query)||!!key&&query.includes(key)
        })
        if(new Set(selected.map(x=>x.entry.key)).size>1)return {status:'ambiguous'}
      }
      if(d.type==='restrict'&&selected.some(h=>h.entry.botId!==bot.id))return {status:'ambiguous'}
      const keys=new Set(selected.map(h=>h.entry.key))
      const changes=books.flatMap<Retraction>(([book,v])=>{
        if(d.all){
          if(book===bot.id)return [{book,keys:[],all:true as const}]
          return v.items.some(e=>e.botId===bot.id)?[{book,keys:[],botId:bot.id}]:[]
        }
        const found=v.items.filter(e=>keys.has(e.key)).map(e=>e.key)
        return found.length?[{book,keys:found}]:[]
      })
      // Even when no long-term fact exists the provider may still remember.
      if(!changes.some(c=>c.book===bot.id))changes.push({book:bot.id,keys:[],floor:source.sequence})
      else changes.find(c=>c.book===bot.id)!.floor=source.sequence
      const local=changes.find(c=>c.book===bot.id)!
      local.purgeExperience=true
      let cases=0
      if(!d.all){
        const sources=new Set(selected.flatMap(({entry})=>[entry.id,...(entry.evidence?.map(e=>e.id)??[])]))
        const result=this.experience.independent(bot,d.last?'':topic(d.query),sources)
        local.keepEpisodes=result.keep
        cases=result.count
      }
      this.retract(bot,changes)
      if(d.type==='restrict'){
        const own=readBook(this.store,bot.id)!
        for(const {entry} of selected){
          if(entry.botId!==bot.id||entry.kind==='candidate')continue
          own.items.push({...entry,personal:true,kind:entry.kind==='profile'?'fact':entry.kind,revision:++own.revision})
        }
        putBook(this.store,bot.id,own)
      }
      return {status:selected.length||cases||d.all?d.type==='restrict'?'restricted':'forgotten':'missing',count:selected.length+cases}
    }
    if(d.type!=='save'||ref.roomId&&d.personal)return
    const relative=d.relative?latest():undefined
    if(d.relative&&(!relative||ref.roomId||relative.entry.kind==='profile'))return {status:'ambiguous'}
    const key=relative?.entry.key??d.key
    const matches=all.filter(h=>h.entry.key===key)
    const existing=matches.find(h=>h.entry.kind!=='candidate')
    const privateValue=automatic||d.personal||!!existing?.entry.personal
    const profile=d.field&&!privateValue&&!ref.roomId&&!selection
    if(profile&&d.field==='name'&&this.store.get<{preferences?:{name:string}}>('settings','chat-personalization:'+bot.owner)?.preferences?.name)
      return {status:'skipped'}
    const book=profile?sharedId(bot.owner,this.store):bot.id
    const prior=matches.find(h=>h.book===book)?.entry
    if(prior?.id===ref.id&&prior.kind!=='candidate')return {status:'saved'}
    if(existing&&(selection||existing.entry.at>source.createdAt||!d.explicit&&!d.correct&&
      (existing.entry.kind==='profile'&&!profile||!existing.entry.inferred&&!profile)))return {status:'skipped'}
    if(ref.roomId&&existing&&(existing.entry.roomId!==ref.roomId||privateValue))return {status:'skipped'}
    if(selection&&all.some(h=>h.entry.id===ref.id&&h.entry.kind!=='candidate'))return {status:'skipped'}
    if(existing&&d.candidate)return {status:'skipped'}
    if(existing&&!d.explicit&&!d.correct&&existing.entry.digest===digest(source))return {status:'saved'}
    const candidate=d.candidate&&!selection
    let label=relative?.entry.label
    if(relative&&!label&&relative.entry.span){
      const [start]=relative.entry.span
      const prefix=relative.text.search(/(?:是|改成|改为|为|叫|[:：]| is | are )/iu)
      if(prefix<=0)return {status:'ambiguous'}
      label={id:relative.entry.id,roomId:relative.entry.roomId,digest:relative.entry.digest,span:[start,start+prefix]}
    }
    const evidence=prior?.kind==='candidate'&&prior.id!==ref.id&&this.resolve(bot,prior)===d.text
      ?[...prior.evidence??[],{id:prior.id}]:[]
    const pending=candidate&&evidence.length+1<(this.settings?.interestThreshold??3)
    const kind=profile?'profile':pending?'candidate':d.rule||candidate?'rule':'fact'
    if(existing){
      const changes=matches.map(h=>({book:h.book,keys:[key],floor:h.book===bot.id?source.sequence:undefined}))
      if(!changes.some(h=>h.book===bot.id))changes.push({book:bot.id,keys:[],floor:source.sequence})
      this.retract(bot,changes)
    }
    const index=readBook(this.store,book)??empty()
    index.items=index.items.filter(e=>e.key!==key&&(!e.expires||e.expires>Date.now()))
    if(pending&&index.items.filter(e=>e.kind==='candidate').length>=64)
      index.items.splice(index.items.findIndex(e=>e.kind==='candidate'),1)
    index.items.push({id:ref.id,roomId:ref.roomId,span:[d.start,d.start+d.text.length],botId:bot.id,
      key,digest:digest(source),at:source.createdAt,revision:++index.revision,kind,field:d.field,
      ...(label&&{label}),...(privateValue&&{personal:true}),...(!d.explicit&&!d.correct&&{inferred:true}),
      ...(evidence.length&&{evidence}),...((candidate||automatic)&&{expires:Date.now()+days(pending?14:90)})})
    putBook(this.store,book,index)
    return {status:pending?'pending':existing?'updated':'saved',scope:privateValue?'private':profile?'profile':ref.roomId?'room':'bot'}
  }

  observe(bot:ChatConversation,ref:Reference,text:string){
    if(!this.local(bot))return
    this.host.memory.reconcile()
    const source=this.source(bot,ref)
    if(!source||source.text!==text)return
    if(!readBook(this.store,bot.id))this.notebook(bot,ref.id)
    const receipt=this.update(bot,ref,source)
    if(receipt?.status==='saved'||receipt?.status==='updated')this.encoder.warm(this.settings)
    if(receipt)this.store.put('roppo-receipt',stableDigest([bot.id,ref.id]),receipt)
  }
  receipt(bot:ChatConversation,id:string){
    return this.store.get<Receipt>('roppo-receipt',stableDigest([bot.id,id]))
  }
  select(bot:ChatConversation,ref:Reference,text:string){
    const message=this.source(bot,ref)
    if(!message||!this.local(bot)||!shareable(message.text)||!message.text.includes(text)||
        this.receipt(bot,ref.id)?.status==='ambiguous')
      throw new ChatError('roppo_fact_unavailable','Choose an eligible fact from this user message.',400)
    const saved=this.update(bot,ref,message,text,!ref.roomId&&this.mode(bot)==='auto')
    if(!saved||!['saved','updated'].includes(saved.status))throw new ChatError('roppo_fact_unavailable','Not a durable fact.',400)
    return {remembered:true,scope:saved.scope}
  }

  private managed(bot:ChatConversation):Fact[]{
    const row=this.store.db.prepare("SELECT id FROM records WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=? "+
      "AND id LIKE 'user:%' ORDER BY json_extract(body,'$.sequence') DESC LIMIT 1").get(bot.id)
    const trigger=row&&this.store.triggers.get(String(row.id).slice(5))
    if(!trigger)return []
    try{
      const scope=this.host.scopes.context(trigger,bot.discussion)
      if(!scope||!this.host.agentMemory.enabled(scope))return []
      return this.host.memory.query(scope,{limit:1000}).items.flatMap(f=>
        f.entryId===scope.route.entryId&&f.owner===scope.actor&&shareable(f.content)&&f.content.length<=400
          ?[{id:f.id,text:f.content,at:f.createdAt,revision:f.revision,scope:'managed' as const,kind:'fact' as const}]:[])
    }catch{return []}
  }

  private candidates(bot:ChatConversation,target:Target,selected?:ReadonlyMap<string,string>):Fact[]{
    if(!this.accessible(bot)||this.settings?.enabled===false)return []
    if(this.host.scopes.enabled())return target.inRoom?this.managed(bot):[]
    const name=this.store.get<{preferences?:{name?:string}}>('settings','chat-personalization:'+bot.owner)?.preferences?.name
    return this.books(bot,target.exclude).flatMap(([book,index])=>index.items.flatMap((entry):Fact[]=>{
      if(selected&&!selected.has(entry.id+'#'+entry.revision))return []
      if(entry.id===target.exclude||entry.kind==='candidate'||entry.kind==='profile'&&entry.field==='name'&&name)return []
      if(target.inRoom&&(entry.personal||entry.roomId&&entry.roomId!==target.roomId))return []
      if(book!==bot.id&&entry.kind!=='profile')return []
      const text=this.resolve(bot,entry)
      if(!text)return []
      return [{text,at:entry.at,id:entry.id,kind:entry.kind,revision:entry.revision,
        scope:entry.personal?'private':entry.roomId?'room':entry.kind==='profile'?'profile':'bot',
        ...(entry.field&&{field:entry.field}),...(entry.roomId&&{source:entry.roomId})}]
    }))
  }

  review(bot:ChatConversation,text='',offset=0){
    if(!this.local(bot))throw new ChatError('roppo_managed_memory','Use workspace memory controls.',403)
    const items=this.candidates(bot,{inRoom:false}).filter(f=>!text||topic(f.text).includes(topic(text)))
      .sort((a,b)=>b.at-a.at||b.revision-a.revision)
    const end=Math.min(items.length,offset+12)
    return {items:items.slice(offset,end),total:items.length,...(end<items.length&&{nextOffset:end})}
  }

  context(bot:ChatConversation,inRoom:boolean,exclude?:string,question='',roomId?:string){
    return rank(this.candidates(bot,{inRoom,exclude,roomId}),question)
  }

  async prepare(bot:ChatConversation,question:string,run:ChatRun,signal:AbortSignal){
    const room=run.roppoDelivery,exclude=room?.messageId??'user:'+run.id
    const target={inRoom:!!room,roomId:room?.roomId,exclude}
    const browse=wantsBrowse(question)
    const allow=!room?.sender&&!run.feedback&&!run.planApproval&&!run.resumeAssistantId&&(!room||!browse)
    this.host.memory.reconcile()
    const epoch=this.epoch(bot)
    const started=performance.now()
    const receipt=room?.sender?undefined:this.receipt(bot,exclude)
    const isControl=receipt&&['reset','configured','forgotten','restricted','ambiguous','missing'].includes(receipt.status)
    const initial=allow&&!isControl?this.candidates(bot,target):[]
    const scores=browse||receipt||!this.local(bot)||room?.mode==='auto'||!shareable(question)
      ?new Map<string,number>()
      :await this.encoder.score(this.settings,bot.id,untag(question),
        // A configured remote embedding provider may see ordinary searchable
        // facts, never private-only notes, work receipts or the shared profile.
        this.settings?.embedding?initial.filter(f=>f.scope==='bot'||f.scope==='room'):initial,signal)
    signal.throwIfAborted()
    const facts=rank(initial,question,scores,browse)
    const ids=new Map(facts.map(f=>[factId(f),stableDigest(f)]))
    const validate=()=>{
      if(this.epoch(bot)!==epoch)throw new ChatError('roppo_memory_changed','Memory changed. Retry this turn.')
      if(!ids.size)return
      const current=new Map(this.candidates(bot,target,ids).map(f=>[factId(f),f]))
      for(const [id,hash] of ids){
        const f=current.get(id)
        if(!f||stableDigest(f)!==hash)throw new ChatError('roppo_memory_changed','A memory source changed. Retry this turn.')
      }
    }
    validate()
    const evidence=facts.map(f=>({id:f.id,revision:f.revision,kind:f.kind,scope:f.scope}))
    // Content-free trace for diagnostics and recall tests. Do not expose the
    // other candidates, the question, or similarity values to the transcript.
    if(allow&&(initial.length||receipt))this.store.put('roppo-recall',run.id,{
      conversationId:bot.id,method:scores.size?'hybrid':'lexical',evidence,bytes:Buffer.byteLength(JSON.stringify(facts)),
      at:Date.now(),elapsedMs:Math.round(performance.now()-started),epoch})
    // An empty search (including a cold fallback) is not evidence about the
    // owner. Keep unrelated, ordinary direct turns on their existing prompt.
    const emptyRecall=allow&&!receipt&&!facts.length&&!!(room||bot.roppoProfile||initial.length)
    return {facts,receipt,validate,epoch,emptyRecall}
  }

  private outcome(bot:ChatConversation,runId:string,id:string){
    const call=this.store.get<ToolCall>('chat-call',id)
    if(!call||call.kind!=='tool'||call.conversationId!==bot.id||call.runId!==runId||
      !workTools.has(call.name)||call.permission||!call.endedAt||!['completed','failed'].includes(call.state)||
      this.host.memory.cleanup.blocked('chat-call',id,call))return
    return call.name+' '+call.state
  }

  // A completed turn is not proof of the model's claims. Index the owner's
  // request and link the actual transfer receipt or a user-confirmed outcome.
  recordWork(run:ChatRun){
    if(run.roppoDelivery||run.feedback||run.planApproval||run.skill||run.resumeAssistantId||this.host.scopes.enabled())return
    const bot=this.store.get<ChatConversation>('chat-conversation',run.conversationId)
    if(!bot||!this.local(bot))return
    const id='user:'+run.id,source=this.source(bot,{id})
    if(!source||!shareable(source.text)||this.receipt(bot,id)||!source.text.trim()||source.text.length>1800)return
    const mode=this.mode(bot)
    if(mode==='explicit_only')return
    if(this.settings?.workLog===false&&mode!=='auto')return
    const confirmed=/^(?:我(?:已|已经)?确认|最终决定|确定采用|验收通过|已确认|I (?:have )?confirm(?:ed)?\b|we decided\b)/iu.test(source.text)
    const receipts=this.store.db.prepare("SELECT id FROM records WHERE kind='chat-message' AND id LIKE 'direct-file:%' AND json_extract(body,'$.runId')=? LIMIT 4").all(run.id)
    // Use only host-recorded outcomes, never tool inputs, responses, shell
    // commands or credentials. A tool completion does not certify the goal.
    const calls=this.store.db.prepare("SELECT id FROM records WHERE kind='chat-call' "+
      "AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=? "+
      "AND json_extract(body,'$.kind')='tool' ORDER BY rowid DESC LIMIT 32").all(bot.id,run.id)
      .map(x=>String(x.id)).filter(key=>this.outcome(bot,run.id,key)).slice(0,8).reverse()
    if(!confirmed&&!receipts.length&&!calls.length){
      if(mode==='auto'&&!readBook(this.store,bot.id)?.items.some(e=>e.id===id))
        this.extraction.enqueue(bot,run,source.text,this.epoch(bot))
      return
    }
    if(this.settings?.workLog===false)return
    const index=this.notebook(bot,id)
    if(index.items.some(e=>e.id===id))return
    index.items.push({id,botId:bot.id,key:stableDigest(['work',run.id]),at:source.createdAt,digest:digest(source),
      span:[0,Math.min(240,source.text.length)],kind:'work',personal:true,revision:++index.revision,
      ...(calls.length&&{calls}),evidence:receipts.map(r=>({id:String(r.id)})),expires:Date.now()+days(365)})
    putBook(this.store,bot.id,index)
  }
  private workEvidence(bot:ChatConversation,entry:Entry){
    const runId=entry.id.slice(5)
    const job=this.store.db.prepare("SELECT state FROM jobs WHERE id=?").get('direct:'+runId)
    if(!job||job.state!=='done')return
    const files:string[]=[]
    for(const ref of entry.evidence??[]){
      const msg=this.store.get<ChatMessage>('chat-message',ref.id)
      if(!msg||msg.conversationId!==bot.id||msg.runId!==runId||!msg.deliveries?.length||
        this.host.memory.cleanup.blocked('chat-message',ref.id,msg)||!safe(msg.text))return
      for(const file of msg.deliveries){
        const live=this.store.get<{published:boolean;runId:string;conversationId:string;name:string}>('chat-delivery',file.id)
        if(!live?.published||live.runId!==runId||live.conversationId!==bot.id||live.name!==file.name||
          this.host.memory.cleanup.blocked('chat-delivery',file.id,live))return
        files.push(live.name.slice(0,120)+' (/api/chat/conversations/'+bot.id+'/deliveries/'+file.id+')')
      }
    }
    const outcomes=(entry.calls??[]).map(id=>this.outcome(bot,runId,id))
    if(outcomes.some(x=>!x))return
    const status=[...(files.length?['Delivered '+files.join(', ')]:[]),
      ...(outcomes.length?['Tool status only, goal unverified: '+outcomes.join(', ')]:[])]
    return new Date(entry.at).toISOString().slice(0,10)+' '+(status.join('. ')||'User confirmed')
  }

  // Extractive, short-lived summary. Rebuild from eligible sources rather
  // than persisting generated prose that could outlive its evidence.
  shortTerm(bot:ChatConversation,question:string,before:number){
    if(!this.local(bot)||before<18)return
    const floor=Math.max(bot.modelHistoryStart??0,readBook(this.store,bot.id)?.floor??0)
    const rows=this.store.db.prepare("SELECT body FROM records WHERE kind='chat-message' AND id LIKE 'user:%' "+
      "AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.sequence')>=? AND json_extract(body,'$.sequence')<? "+
      "ORDER BY json_extract(body,'$.sequence') DESC LIMIT 80").all(bot.id,floor,before)
    const prior=rows.slice(8).flatMap(row=>{
      const msg=JSON.parse(String(row.body)) as ChatMessage
      if(!this.source(bot,msg)||this.receipt(bot,msg.id)||!shareable(msg.text))return []
      return [msg]
    })
    return summary(prior,question)
  }
}
