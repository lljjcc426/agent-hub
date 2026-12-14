import { capture, diff, ObservationSampler, watchesInput, type Observation, type ObserverAccess, type WatchInput } from './roppo-observation.ts'
import { bindRead } from './roppo-probes.ts'
import { currentToolName } from './tool-names.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Runtime } from './runtime.ts'
import type { ChatConversation, ChatMessage, ChatRun, ChatSessions } from './chat.ts'
import type { RoppoDelivery } from './chat-roppos.ts'
import { ChatError } from './chat-errors.ts'
import { spec } from './direct-assistant-tools.ts'
import { stableDigest } from './sources.ts'
import { messageCharacters } from './execution-limits.ts'

const goalKind = 'roppo-goal'
const draftKind = 'roppo-goal-draft'
const text = z.string().trim().min(1).max(messageCharacters)
const goalId = z.string().uuid()
const revision = z.number().int().positive()
const state = z.enum(['waiting','scheduled','paused','completed','cancelled'])
const change = z.object({
  progress:text, state, wakeAt:z.string().datetime({offset:true}).optional(),
  publicText:text.optional(), privateOnly:z.boolean().optional(),
  watches:watchesInput.optional(), notify:z.boolean().optional(),
  standingUntil:z.string().datetime({offset:true}).optional().describe('End of a continuing responsibility entrusted by the user. ISO timestamp with time zone.'),
  focus:text.optional().describe('Your current line of investigation or evidence that would change your next action.'),
  feedback:z.string().trim().min(1).max(2000).optional().describe('Exact words in the latest private user message about how to handle this responsibility.'),
  alerts:z.enum(['auto','silent']).optional().describe('Set only on explicit private user preference. Silent suppresses all automatic messages.'),
}).strict()
const command = z.discriminatedUnion('action',[
  z.object({action:z.literal('list')}).strict(),
  z.object({action:z.literal('sources')}).strict(),
  z.object({action:z.literal('preview'),watches:watchesInput}).strict(),
  z.object({action:z.literal('inspect'),goalId}).strict(),
  change.omit({publicText:true}).extend({action:z.literal('create'),objective:text}),
  change.extend({action:z.literal('update'),goalId,revision,objective:text.optional(),linkIncoming:z.boolean().optional()}),
])
const actions=z.enum(['list','inspect','sources','preview','create','update'])
export const goalTool = spec('roppo_goal',
  'Persist commitments. list, inspect(goalId), sources, preview(watches), create(objective), update(goalId,revision). Writes require progress and state. Use ISO timestamps with offsets. '+
  'watches is an array of objects. Use path or connection + tool + arguments for a read. Omit to keep, [] to stop. '+
  'For a linked group only share an explicitly authorized excerpt via publicText on completion. privateOnly withdraws sharing. See tool_describe for details.',
  change.partial().extend({linkIncoming:z.boolean().optional(),action:actions,goalId:goalId.optional(),revision:revision.optional(),objective:text.optional()}))
// Keep the array shape visible even on providers that serialize untyped parameters
// as strings. The full, stricter schemas above remain authoritative on execution.
const short=z.string(),flag=z.boolean()
const modelWatch=z.strictObject({path:short,include:short,recursive:flag,connection:short,tool:short,
  arguments:z.record(short,z.unknown()),intervalSeconds:z.number(),select:short}).partial()
goalTool.modelInputSchema=spec(goalTool.name,'',z.strictObject({
  goalId:short,revision:z.number(),objective:short,progress:short,state,wakeAt:short,standingUntil:short,focus:short,
  watches:z.array(modelWatch),feedback:short,alerts:z.enum(['auto','silent']),notify:flag,
  publicText:short,privateOnly:flag,linkIncoming:flag,
}).partial().extend({action:actions})).inputSchema as NonNullable<typeof goalTool.modelInputSchema>
export const observationControl=z.object({enabled:z.boolean(),version:z.number().int().nonnegative()}).strict()
export const goalControl = z.object({action:z.enum(['pause','resume','cancel']),revision}).strict()
export type GoalWake = {goalId:string;revision:number;reason:'handoff'|'manual'|'timer'|'observation';quiet?:true}
type Status = z.infer<typeof state>|'expired'
type Review = {at:number;reason:GoalWake['reason'];progress:string;privateMessageId?:string;changes?:number}
type Source = {runId:string;room?:RoppoDelivery}
type Receipt = {privateMessageId:string;publicMessageId?:string}
type Goal = {
  id:string;owner:string;conversationId:string;actor:string;sourceId:string
  objective:string;progress:string;state:Status;revision:number;updatedAt:number
  sources:Source[];publicScope?:string;wakeAt?:number;wakeRunId?:string
  observation?:Observation;afterChange?:number
  standingUntil?:number;focus?:string;feedback?:string;alerts?:'auto'|'silent';reviews?:Review[]
  receipt?:Receipt;reason?:string;wakeReason?:GoalWake['reason']
}
type Draft = {base:number;goal:Goal;notify?:boolean;publicText?:string;fingerprint:string}
type Drafts = {conversationId:string;runId:string;items:Draft[];writes?:Record<string,{before:string;after:string}>}
const terminal = (g:Goal)=>g.state==='completed'||g.state==='cancelled'||g.state==='expired'
const expired = (g:Goal,now=Date.now())=>g.standingUntil!==undefined&&g.standingUntil<=now
const missing = ()=>new ChatError('roppo_goal_missing','No accessible goal with that ID.',404)
const conflict = ()=>new ChatError('roppo_goal_changed','Goal changed or stopped. Inspect the current goal before proceeding.',409)
const roomOf = (g:Goal)=>g.sources.find(s=>s.room)?.room

/** A private commitment belongs to an owner and a Roppo, never to the current model thread.
 * Only source references cross the room boundary. The room cannot inspect private progress. */
export class RoppoGoals {
  private sampler=new ObservationSampler()
  private nextScan=0
  private scanning?:Promise<void>
  private closed=false
  constructor(private host:Runtime, private chat:ChatSessions){
    host.store.db.exec(`CREATE INDEX IF NOT EXISTS roppo_goal_bot ON records(json_extract(body,'$.conversationId')) WHERE kind='roppo-goal';
      CREATE INDEX IF NOT EXISTS roppo_goal_watch ON records(json_extract(body,'$.state'))
        WHERE kind='roppo-goal' AND json_extract(body,'$.observation') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS roppo_goal_expiry ON records(json_extract(body,'$.standingUntil'))
        WHERE kind='roppo-goal' AND json_extract(body,'$.standingUntil') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS roppo_goal_due ON records(json_extract(body,'$.wakeAt')) WHERE kind='roppo-goal' AND json_extract(body,'$.state')='scheduled'`)
  }
  private rows(bot:ChatConversation,includeClosed:boolean){
    return this.host.store.db.prepare(`SELECT body FROM records WHERE kind='roppo-goal' AND json_extract(body,'$.conversationId')=?
      AND (? OR json_extract(body,'$.state') NOT IN ('completed','cancelled','expired')) ORDER BY json_extract(body,'$.updatedAt') DESC`)
      .all(bot.id,Number(includeClosed)).map(row=>JSON.parse(String(row.body)) as Goal)
      .filter(g=>g.owner===bot.owner&&!this.host.memory.cleanup.blocked(goalKind,g.id,g))
  }
  private source(bot:ChatConversation,s:Source){
    const store=this.host.store,run=store.get<ChatRun>('chat-run',s.runId)
    if(!run||run.cancelRequested||run.cancelled||run.goalWake||run.feedback||run.resumeAssistantId||run.startPlan||
       this.host.memory.cleanup.blocked('chat-run',run.id,run))throw missing()
    const c=store.get<ChatConversation>('chat-conversation',run.conversationId)
    if(!c||c.owner!==bot.owner||c.sourceId!==bot.sourceId||c.actor!==bot.actor||c.archived||c.deletedAt||
       this.host.memory.cleanup.blocked('chat-conversation',c.id,c))throw missing()
    const mandate=this.host.routerIngress.directAuthority(run.id,c.discussion)
    if(mandate.actor.id!==bot.actor||mandate.actor.source!==bot.sourceId)throw missing()
    if(s.room){
      if(s.room.recipientId!==bot.id||stableDigest(s.room)!==stableDigest(run.roppoDelivery))throw missing()
      return this.chat.roppos.goalSource(bot,run)
    }
    const m=store.get<ChatMessage>('chat-message','user:'+run.id)
    if(c.id!==bot.id||run.roppoDelivery||!m||m.role!=='user'||m.conversationId!==bot.id||
       this.host.memory.cleanup.blocked('chat-message',m.id,m))throw missing()
    return m
  }
  private check(bot:ChatConversation,g:Goal){
    if(g.owner!==bot.owner||g.conversationId!==bot.id||g.actor!==bot.actor||g.sourceId!==bot.sourceId||
       this.host.memory.cleanup.blocked(goalKind,g.id,g))throw missing()
    for(const source of g.sources)this.source(bot,source)
    return g
  }
  private get(bot:ChatConversation,id:string){
    const g=this.host.store.get<Goal>(goalKind,id)
    if(!g)throw missing()
    return this.check(bot,g)
  }
  private visible(bot:ChatConversation,includeClosed=false){
    return this.rows(bot,includeClosed).filter(g=>{
      try{this.check(bot,g);return true}catch{return false}
    })
  }
  private summary(g:Goal,includeReviews=false){
    return {goalId:g.id,revision:g.revision,objective:g.objective,progress:g.progress,state:g.state,
      wakeAt:g.wakeAt===undefined?undefined:new Date(g.wakeAt).toISOString(),reason:g.reason,
      standingUntil:g.standingUntil?new Date(g.standingUntil).toISOString():undefined,focus:g.focus,feedback:g.feedback,alerts:g.alerts,
      ...(includeReviews&&g.reviews&&{reviews:g.reviews}),
      ...(g.observation&&{watches:g.observation.inputs,checkedAt:this.sampler.checked(g.id,g.observation),
        unavailableSince:g.observation.unavailableSince,change:g.observation.pending}),
      publicScope:g.publicScope,receipt:g.receipt,updatedAt:g.updatedAt}
  }
  private detail(bot:ChatConversation,g:Goal){
    return {...this.summary(g,true),inputs:g.sources.map(s=>{
      const m=this.source(bot,s)
      return {channel:s.room?'group':'private',messageId:m.id,text:m.text,
        attachments:m.attachments?.map(({id,name,bytes,mimeType})=>({id,name,bytes,mimeType}))}
    })}
  }
  private setting(id:string){
    return this.host.store.get<z.infer<typeof observationControl>>('settings','roppo-observation:'+id)??{enabled:true,version:0}
  }
  options(owner:string,id:string){
    this.chat.roppo(owner,id)
    return this.setting(id)
  }
  async configure(owner:string,id:string,input:z.infer<typeof observationControl>){
    const bot=this.chat.roppo(owner,id),store=this.host.store
    const stops:string[]=[]
    const setting=store.atomic(()=>{
      const current=this.setting(id)
      if(input.version!==current.version)throw conflict()
      if(input.enabled===current.enabled)return current
      const next={enabled:input.enabled,version:current.version+1}
      store.put('settings','roppo-observation:'+id,next)
      if(!next.enabled)for(const g of this.rows(bot,false)){
        if(!g.observation)continue
        if(g.wakeRunId)stops.push(g.wakeRunId)
        // Drop subscriptions. Re-enabling never silently recreates a previous grant.
        // Preserve an independently scheduled review even if a file wake preempted it.
        const timer=g.wakeReason==='observation'?g.afterChange:g.wakeAt
        const state=g.state==='paused'?'paused':timer?'scheduled':'waiting'
        store.put(goalKind,g.id,{...g,observation:undefined,revision:g.revision+1,updatedAt:Date.now(),state,
          afterChange:undefined,wakeRunId:undefined,wakeAt:timer,wakeReason:timer?'timer':undefined})
        this.sampler.forget(g.id)
      }
      this.chat.changed(id)
      return next
    })
    await Promise.all(stops.map(run=>this.chat.cancel(id,owner,run).catch(()=>store.audit({type:'roppo.observation.stop_failed'}))))
    return setting
  }
  // Include only a version stamp in the main snapshot. Streaming can finish without a new message sequence.
  stamp(id:string){
    const rows=this.host.store.db.prepare(`SELECT id,json_extract(body,'$.revision') AS version FROM records
      WHERE kind='roppo-goal' AND json_extract(body,'$.conversationId')=? ORDER BY id`).all(id)
    const {version}=this.setting(id)
    return rows.length||version?stableDigest([version,rows]):undefined
  }
  list(owner:string,id:string){
    return this.visible(this.chat.roppo(owner,id),true).map(g=>{
      const busy=g.wakeRunId&&this.host.store.db.prepare("SELECT 1 FROM jobs WHERE id=? AND state IN ('pending','running','background')").get('direct:'+g.wakeRunId)
      return {...this.summary(g,true),...(busy&&{state:'running' as const})}
    })
  }
  context(bot:ChatConversation,run:ChatRun){
    if(run.roppoDelivery||run.feedback||run.resumeAssistantId||run.startPlan)return
    const goals=this.visible(bot)
    if(!goals.length)return
    return {wake:run.goalWake,goals:goals.slice(0,12).map(g=>({...this.summary(g),objective:g.objective.slice(0,480),progress:g.progress.slice(0,600)})),
      current:run.goalWake?this.detail(bot,this.get(bot,run.goalWake.goalId)):undefined,
      more:goals.length>12}
  }
  roomContext(bot:ChatConversation,d:RoppoDelivery){
    if(d.sender||d.kind!=='group'||!['direct','reply'].includes(d.mode??''))return
    const goals=this.visible(bot).filter(g=>roomOf(g)?.roomId===d.roomId)
    // Only original group text, never a private title, progress, subsequent edits or file names.
    return goals.length?goals.slice(0,12).map(g=>({goalId:g.id,request:this.source(bot,g.sources.find(s=>s.room)!).text.slice(0,240)})):undefined
  }
  readRoomFile(bot:ChatConversation,id:string,offset:number){
    for(const g of this.visible(bot))for(const s of g.sources)
      if(s.room?.files?.includes(id))return this.chat.roppos.readAttachment(bot.owner,s.room,id,offset)
  }
  private drafts(run:ChatRun):Drafts{
    return this.host.store.get<Drafts>(draftKind,run.id)??{runId:run.id,conversationId:run.conversationId,items:[]}
  }
  private init(bot:ChatConversation,objective:string):Goal{
    return {id:randomUUID(),owner:bot.owner,conversationId:bot.id,sourceId:bot.sourceId,actor:bot.actor,
      objective,progress:'',revision:0,state:'waiting',updatedAt:Date.now(),sources:[]}
  }
  private stage(run:ChatRun,g:Goal,fingerprint:string,publicText?:string,notify?:boolean){
    const drafts=this.drafts(run)
    const previous=drafts.items.find(x=>x.fingerprint===fingerprint)
    if(previous)return previous.goal
    if((run.goalWake&&drafts.items.length)||drafts.items.some(x=>x.goal.id===g.id))
      throw new Error('This goal already has a pending change in this turn.')
    const goal={...g,revision:g.revision+1,updatedAt:Date.now(),reason:undefined,wakeRunId:undefined}
    drafts.items.push({base:g.revision,goal,fingerprint,publicText,notify})
    this.host.store.put(draftKind,run.id,drafts)
    return goal
  }
  take(bot:ChatConversation,run:ChatRun,input:{goalId?:string;publicScope?:string;waitForInput?:string}){
    const room=run.roppoDelivery
    if(!room)throw missing()
    const s={runId:run.id,room},m=this.source(bot,s)
    const g=input.goalId?this.get(bot,input.goalId):this.init(bot,m.text)
    if(input.goalId&&(roomOf(g)?.roomId!==room.roomId||terminal(g)))throw missing()
    if(g.state==='paused')throw new Error('The owner paused this commitment. Resume it privately before adding new work.')
    if(input.publicScope&&(!m.text.includes(input.publicScope)||room.privateOnly))
      throw new Error('Use an exact quote of the user’s group publishing instruction or omit publicScope.')
    const fingerprint=stableDigest([room.messageId,input.goalId,input.publicScope,input.waitForInput])
    const existing=this.drafts(run).items[0]
    if(existing&&existing.fingerprint!==fingerprint)throw conflict()
    g.publicScope=room.privateOnly?undefined:input.publicScope??g.publicScope
    g.sources.push(s)
    // The agent can park work it already performed here without spending another model turn.
    // Preserve any private progress on a follow-up without revealing it to this room.
    const wait=input.waitForInput
    if(wait)g.progress=[g.progress,wait].filter(Boolean).join('\n')
    g.state=wait?'waiting':'scheduled'
    g.wakeAt=wait?undefined:Date.now()
    g.wakeReason=wait?undefined:'handoff'
    const saved=this.stage(run,g,fingerprint)
    return {goalId:saved.id,accepted:true,continuation:wait?'waiting':'private'}
  }
  async call(bot:ChatConversation,run:ChatRun,args:unknown,workspace:string,allowed:(name:string)=>boolean){
    const input=command.parse(args)
    if(run.roppoDelivery||run.feedback||run.resumeAssistantId||run.startPlan||run.conversationId!==bot.id)throw missing()
    if(input.action==='list'||input.action==='inspect'){
      // Allow the author to verify its own uncommitted changes without exposing them to parallel turns.
      const staged=this.drafts(run).items.map(d=>this.check(bot,d.goal))
      if(input.action==='inspect')return this.detail(bot,staged.find(g=>g.id===input.goalId)??this.get(bot,input.goalId))
      const visible=this.visible(bot,true).filter(g=>!staged.some(d=>d.id===g.id))
      return [...staged,...visible].map(g=>this.summary(g))
    }
    const setting=this.setting(bot.id)
    if(input.action==='sources'){
      if(!setting.enabled)return {enabled:false}
      const apps=allowed('connector_tool_call')&&allowed('connector_tool_search')
        ?Array.from(this.host.connectedApps.openAll(bot.owner)).flatMap(({grant,provider,isCurrent})=>{
          const reads=provider.tools.filter(t=>t.effect==='read'&&!provider.liveViews?.[t.name]).map(t=>t.name)
          return isCurrent()&&reads.length?[{connection:grant.id,reads}]:[]
        }):[]
      return {enabled:true,file:allowed('direct_read'),directory:allowed('direct_read')&&allowed('direct_list'),select:allowed('code_mode'),apps}
    }
    if(!setting.enabled&&(input.action==='preview'||input.watches?.length))
      throw new Error('The owner disabled observations for this assistant. Manual follow-up and independently requested timers remain available.')
    if(input.action==='preview'){
      const requests=run.goalWake?this.get(bot,run.goalWake.goalId).sources.map(s=>this.source(bot,s).text):[this.source(bot,{runId:run.id}).text]
      const reads=this.bind(bot,input.watches,allowed)
      const snapshot=await capture(input.watches,{workspace,stateDir:this.host.config.stateDir,allowed,requests,reads})
      return {entries:Object.keys(snapshot).length,digest:stableDigest(snapshot),registered:false}
    }
    const g=input.action==='create'?this.init(bot,input.objective):this.get(bot,input.goalId)
    if(terminal(g)||expired(g)||input.action==='update'&&input.revision!==g.revision)throw conflict()
    // Match private work in the private turn only. No private goal ID or title is exposed to the group.
    if(input.action==='update'&&input.linkIncoming){
      if(run.goalWake?.reason!=='handoff'||run.goalWake.goalId===g.id||roomOf(g)||g.state==='paused')throw conflict()
      this.validateWake(bot,run)
      const incoming=this.get(bot,run.goalWake.goalId)
      if(incoming.sources.length!==1||!roomOf(incoming))throw conflict()
      g.sources.push(...incoming.sources)
      g.publicScope=incoming.publicScope
    }else if(run.goalWake&&run.goalWake.goalId!==g.id)throw conflict()
    if(input.state==='scheduled'?!input.wakeAt||Date.parse(input.wakeAt)<=Date.now():input.wakeAt!==undefined)
      throw new Error('Only scheduled goals require wakeAt, an ISO date with time zone in the future.')
    if(!run.goalWake){
      const s={runId:run.id}
      this.source(bot,s)
      g.sources.push(s)
    }
    if(input.standingUntil){
      const until=Date.parse(input.standingUntil)
      if(until<=Date.now()||run.goalWake&&until!==g.standingUntil&&
        !(run.goalWake.reason==='handoff'&&g.standingUntil===undefined&&g.sources.length===1&&roomOf(g)))
        throw new Error('Use the user’s future end date. Background checks cannot change the agreed duration.')
      g.standingUntil=until
    }
    if(g.standingUntil&&input.wakeAt&&Date.parse(input.wakeAt)>=g.standingUntil)
      throw new Error('Choose a review before the remit ends, or wait for input.')
    if(input.feedback||input.alerts){
      if(run.goalWake||input.feedback&&!this.source(bot,{runId:run.id}).text.includes(input.feedback))
        throw new Error('Only the owner can give feedback. Quote the latest private message exactly.')
      if(input.feedback)g.feedback=input.feedback
      if(input.alerts)g.alerts=input.alerts
    }
    if(input.focus)g.focus=input.focus
    // Preserve every original request in sources. An updated description never changes channel permission.
    if(input.action==='update'&&input.objective&&!run.goalWake)g.objective=input.objective
    if(input.action==='update'&&input.privateOnly)g.publicScope=undefined
    const publicText=input.action==='update'?input.publicText:undefined
    if(g.alerts==='silent'&&g.publicScope)throw new Error('Clarify the outstanding group delivery before silencing automatic messages.')
    if(g.publicScope&&input.state==='completed'&&!publicText)
      throw new Error('A requested group result is missing. Supply the authorized publicText, keep waiting, or set privateOnly if the user withdrew publication.')
    if(publicText&&(!g.publicScope||!roomOf(g)||input.state!=='completed'))
      throw new Error('No authorized group delivery. Complete privately or clarify the audience.')
    if(input.state==='completed'||input.state==='cancelled'||input.watches?.length===0)delete g.observation
    else if(input.watches&&stableDigest(input.watches)!==stableDigest(g.observation?.inputs??[])){
      const reads=this.bind(bot,input.watches,allowed)
      const access={workspace,allowed,reads,stateDir:this.host.config.stateDir,requests:g.sources.map(s=>this.source(bot,s).text)}
      const snapshot=await capture(input.watches,access)
      this.check(bot,g)
      this.validateWake(bot,run)
      g.observation={workspace,epoch:setting.version,inputs:input.watches,bindings:reads.map(r=>r.revision),snapshot,checkedAt:Date.now()}
    }
    if(g.observation)delete g.observation.pending
    g.progress=input.progress
    const keepDeadline=run.goalWake?.reason==='observation'&&input.state==='waiting'&&g.wakeAt!==undefined
    g.state=keepDeadline?'scheduled':input.state
    if(!keepDeadline)g.wakeAt=input.wakeAt?Date.parse(input.wakeAt):undefined
    g.wakeReason=g.wakeAt?'timer':undefined
    const saved=this.stage(run,g,stableDigest(input),publicText,input.notify)
    return {staged:true,...this.summary(saved),delivery:run.goalWake?.quiet&&!this.shouldReply(run)?'Quiet progress saved on turn success.':publicText?'Group excerpt and private answer commit together when this turn succeeds.':'Private answer only.'}
  }
  /** Refuse superseded wakes, including after a crash or a change of ownership. */
  validateWake(bot:ChatConversation,run:ChatRun){
    const wake=run.goalWake
    if(!wake)return
    const g=this.get(bot,wake.goalId)
    if(g.wakeRunId!==run.id||g.revision!==wake.revision||terminal(g)||expired(g)||g.state==='paused'||
      !this.chat.currentPermissionEpoch(bot.owner,run.permissionEpoch))throw conflict()
  }
  private newerInput(run:ChatRun,g:Goal){
    const room=roomOf(g)
    return this.host.store.db.prepare(`SELECT 1 FROM records WHERE kind='chat-run'
      AND rowid>(SELECT rowid FROM records WHERE kind='chat-run' AND id=?)
      AND (json_extract(body,'$.conversationId')=? OR
        (json_extract(body,'$.roppoDelivery.roomId')=? AND json_extract(body,'$.roppoDelivery.recipientId')=?
        AND json_extract(body,'$.roppoDelivery.sender') IS NULL))
      AND json_extract(body,'$.goalWake') IS NULL AND json_extract(body,'$.cancelRequested') IS NULL LIMIT 1`)
      .get(run.id,g.conversationId,room?.roomId??'',g.conversationId)
  }
  /** Called inside Direct's reply transaction. Never publish a draft on a failed turn. */
  settle(run:ChatRun,privateMessageId:string){
    const store=this.host.store
    const drafts=store.get<Drafts>(draftKind,run.id)
    if(!drafts)return
    const bot=this.chat.roppo(this.owner(run),run.roppoDelivery?.recipientId??run.conversationId)
    this.validateWake(bot,run)
    for(const draft of drafts.items){
      const g=this.check(bot,draft.goal)
      const current=store.get<Goal>(goalKind,g.id)
      if((current?.revision??0)!==draft.base||expired(g)||current&&(terminal(current)||expired(current)))throw conflict()
      if(run.goalWake?.quiet&&this.newerInput(run,g))throw conflict()
      const delivered=this.shouldReply(run)
      if(run.goalWake?.quiet){
        const entry:Review={at:Date.now(),reason:run.goalWake.reason,progress:g.progress.slice(0,1200),
          changes:current?.observation?.pending?.total,privateMessageId:delivered?privateMessageId:undefined}
        g.reviews=[...(current?.reviews??[]).slice(-11),entry]
      }
      if(!run.roppoDelivery&&delivered&&(g.state==='completed'||run.goalWake?.quiet)){
        const answer=store.get<ChatMessage>('chat-message',privateMessageId)
        if(answer?.runId!==run.id||answer.conversationId!==bot.id||answer.status!=='complete'||this.newerInput(run,g))throw conflict()
        const room=roomOf(g)
        const publicMessageId=draft.publicText&&room&&g.publicScope
          ?this.chat.roppos.publishGoal(bot,room,draft.publicText):undefined
        if(g.state==='completed')g.receipt={privateMessageId,publicMessageId}
      }
      // On linkIncoming the provisional handoff is consumed in this same transaction.
      if(run.goalWake&&g.id!==run.goalWake.goalId)
        store.db.prepare("DELETE FROM records WHERE kind='roppo-goal' AND id=?").run(run.goalWake.goalId)
      // The group has no private candidate list. Before parking a new intake, give the
      // private agent one chance to find already supplied material. Never name or
      // select a match here, or expose that list in the group tool response.
      if(run.roppoDelivery&&!draft.base&&g.state==='waiting'&&
        this.visible(bot).some(other=>!roomOf(other)&&other.state!=='paused')){
        g.state='scheduled'
        g.wakeReason='handoff'
        g.wakeAt=Date.now()
      }
      if(g.observation)this.access(bot,g)
      store.put(goalKind,g.id,g)
      this.sampler.forget(g.id)
      this.chat.changed(bot.id)
    }
    this.discard(run.id)
    return drafts.items.map(d=>d.goal.id)
  }
  // Some APIs return a bare tool-protocol opener as their entire final answer.
  // Scope the fallback to a real staged update. A receipt cannot substitute for
  // a requested final result, and ordinary examples should pass through intact.
  replyText(run:ChatRun,text:string){
    if(run.roppoDelivery||!/^\s*<(?:[\w.-]+:)?function_calls>\s*$/u.test(text))return text
    const drafts=this.drafts(run).items
    if(!drafts.length)return text
    if(run.goalWake||drafts.some(d=>d.goal.state==='completed'))throw new Error('Missing final answer for the personal commitment.')
    const zh=run.locale?.startsWith('zh')??run.openingLocale==='zh-CN'
    if(drafts.every(d=>d.goal.alerts==='silent'))
      return zh?'委托已更新。后续核验只记录进度，不主动发消息。':'Commitment updated. Future checks will record progress silently.'
    return zh?'委托已更新，可在长期委托中查看。':'Commitment updated. See your personal goals for details.'
  }
  shouldReply(run:ChatRun){
    if(!run.goalWake?.quiet)return true
    const draft=this.drafts(run).items[0]
    return !!draft&&draft.goal.alerts!=='silent'&&(draft.goal.state==='completed'||draft.notify===true)
  }
  private bind(bot:ChatConversation,inputs:WatchInput[],allowed:(name:string)=>boolean){
    if(inputs.some(i=>i.select)&&!allowed('code_mode'))throw conflict()
    return inputs.flatMap(i=>{
      if('path' in i)return []
      if(!allowed('connector_tool_call'))throw conflict()
      return [bindRead(this.host,bot.owner,i)]
    })
  }
  private access(bot:ChatConversation,g:Goal):ObserverAccess{
    const source=this.host.store.get<ChatRun>('chat-run',g.sources.at(-1)!.runId)!
    const live=this.host.config.execution.direct?.tools
    const granted=source.router?.options?.tools
    const allowed=(name:string)=>[live,granted].every(tools=>!tools||tools.some(t=>currentToolName(t)===name))
    const setting=this.setting(bot.id)
    if(!setting.enabled||setting.version!==(g.observation!.epoch??0))throw conflict()
    const workspace=g.observation!.workspace
    const config=this.host.sources.get(bot.sourceId)?.config
    if(!this.chat.currentPermissionEpoch(g.owner,source.permissionEpoch)||!allowed(goalTool.name)||
      (g.observation!.inputs.some(i=>'path' in i)&&!allowed('direct_read'))||
      !config?.enabled||!config.allowedActors.includes(bot.actor)||!config.capabilities.events||
      workspace!==(bot.directPrepared?.cwd??bot.directSession?.cwd))throw conflict()
    const reads=this.bind(bot,g.observation!.inputs,allowed)
    if(stableDigest(reads.map(r=>r.revision))!==stableDigest(g.observation!.bindings??[]))throw conflict()
    return {stateDir:this.host.config.stateDir,workspace,allowed,reads,requests:g.sources.map(s=>this.source(bot,s).text)}
  }
  /** No host tick waits on a filesystem read. Re-read the owner and goal after I/O. */
  async observe(now:number){
    const store=this.host.store
    const rows=store.db.prepare(`SELECT id FROM records WHERE kind='roppo-goal'
      AND json_extract(body,'$.observation') IS NOT NULL AND json_extract(body,'$.state') IN ('waiting','scheduled')`).all()
    for(const row of rows){
      if(this.closed)return
      const g=store.get<Goal>(goalKind,String(row.id))
      if(!g?.observation||terminal(g)||expired(g,now)||g.state==='paused'||g.wakeReason==='observation'||g.wakeReason==='manual'||g.wakeReason==='handoff')continue
      if(g.wakeRunId){
        const job=store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+g.wakeRunId)
        if(job&&['pending','running','background','paused','blocked'].includes(String(job.state)))continue
        // No acknowledged update. Keep the evidence available to the owner;
        // never replay possible external effects on a timer.
        store.put(goalKind,g.id,{...g,state:'paused',wakeRunId:undefined,reason:'Review interrupted observation.',revision:g.revision+1})
        this.chat.changed(g.conversationId)
        continue
      }
      if(!this.sampler.due(g.id,g.revision,g.observation,now))continue
      try{
        const bot=this.chat.roppo(g.owner,g.conversationId)
        this.check(bot,g)
        const next=await this.sampler.check(g.id,g.revision,g.observation,this.access(bot,g),now)
        if(this.closed||!next||store.get<Goal>(goalKind,g.id)?.revision!==g.revision)continue
        this.access(this.chat.roppo(g.owner,g.conversationId),g)
        g.observation=next
        if(next.pending){
          g.afterChange=g.wakeAt
          g.state='scheduled'
          g.wakeReason='observation'
          g.wakeAt=now
        }
        store.put(goalKind,g.id,{...g,revision:g.revision+1,updatedAt:now})
        this.chat.changed(g.conversationId)
      }catch{
        if(this.closed||store.get<Goal>(goalKind,g.id)?.revision!==g.revision)continue
        store.put(goalKind,g.id,{...g,state:'paused',wakeAt:undefined,reason:'Review source and permissions.',revision:g.revision+1})
        this.chat.changed(g.conversationId)
      }
    }
  }
  async close(){this.closed=true;await this.scanning}

  // Only trust a successful version-checked edit by this very wake. Retain the
  // full precondition for a chain of edits. Never guess authorship by timestamp.
  written(run:ChatRun,path:string,before:string,after:string){
    if(!run.goalWake?.quiet)return
    const drafts=this.drafts(run)
    const writes=drafts.writes??={}
    const previous=writes[path]
    if(previous&&previous.after!==before)return
    writes[path]={before:previous?.before??before,after}
    this.host.store.put(draftKind,run.id,drafts)
  }
  // Compare the input snapshot again before delivering a result. Never let
  // a slow inference publish a result after its evidence has been replaced.
  async confirmObservation(run:ChatRun){
    if(!run.goalWake?.quiet)return true
    const bot=this.chat.roppo(this.owner(run),run.conversationId)
    const g=this.get(bot,run.goalWake.goalId)
    if(!g.observation)return true
    const snapshot=await capture(g.observation.inputs,this.access(bot,g))
    this.validateWake(bot,run)
    this.access(bot,g)
    const drafts=this.drafts(run)
    for(const [path,{before,after}] of Object.entries(drafts.writes??{})){
      const original=g.observation.snapshot[path]
      if(snapshot[path]===after&&(original===before||before==='new'&&(!original||original==='absent'))){
        g.observation.snapshot[path]=after
        const next=drafts.items[0]?.goal.observation
        if(next&&stableDigest(next.inputs)===stableDigest(g.observation.inputs))next.snapshot[path]=after
      }
    }
    if(!diff(g.observation.snapshot,snapshot,Date.now())){
      if(drafts.writes)this.host.store.put(draftKind,run.id,drafts)
      return true
    }
    this.discard(run.id)
    this.host.store.put(goalKind,g.id,{...g,revision:g.revision+1,wakeRunId:undefined,
      state:g.wakeAt?'scheduled':'waiting',wakeReason:g.wakeAt?'timer':undefined})
    this.sampler.forget(g.id)
    this.chat.changed(bot.id)
    return false
  }
  private owner(run:ChatRun){
    const c=this.host.store.get<ChatConversation>('chat-conversation',run.conversationId)
    if(!c)throw missing()
    return c.owner
  }
  discard(runId:string){
    this.host.store.db.prepare("DELETE FROM records WHERE kind='roppo-goal-draft' AND id=?").run(runId)
  }
  async control(owner:string,id:string,key:string,input:z.infer<typeof goalControl>){
    const store=this.host.store
    let stop:string|undefined
    const summary=store.atomic(()=>{
      const g=this.get(this.chat.roppo(owner,id),key)
      if(terminal(g)||expired(g)||input.revision!==g.revision)throw conflict()
      const previous=g.wakeRunId
      g.revision++
      g.state=input.action==='resume'?'scheduled':input.action==='pause'?'paused':'cancelled'
      g.updatedAt=Date.now()
      g.wakeAt=g.state==='scheduled'?g.updatedAt:undefined
      g.wakeRunId=undefined
      g.wakeReason=g.state==='scheduled'?'manual':undefined
      g.reason=undefined
      if(input.action==='cancel')delete g.observation
      this.sampler.forget(g.id)
      store.put(goalKind,g.id,g)
      if(previous&&store.db.prepare("SELECT 1 FROM jobs WHERE id=? AND state IN ('pending','running','background','paused','blocked')").get('direct:'+previous)
        &&this.chat.requestCancel(id,owner,previous))stop=previous
      this.chat.changed(id)
      return this.summary(g)
    })
    if(stop)await this.chat.cancel(id,owner,stop)
    return summary
  }
  // The agreed time limit holds even when no source changed or the user paused.
  // Invalidate the revision before asking Direct to stop a running check.
  private expire(now:number){
    const store=this.host.store
    const due=store.db.prepare(`SELECT body FROM records WHERE kind='roppo-goal'
      AND json_extract(body,'$.standingUntil') IS NOT NULL AND json_extract(body,'$.standingUntil')<=?
      AND json_extract(body,'$.state') NOT IN ('completed','cancelled','expired')`).all(now)
    for(const row of due){
      const g:Goal=JSON.parse(String(row.body))
      const runId=g.wakeRunId
      store.put(goalKind,g.id,{...g,state:'expired',updatedAt:now,revision:g.revision+1,reason:undefined,
        wakeAt:undefined,afterChange:undefined,wakeReason:undefined,wakeRunId:undefined,observation:undefined})
      this.sampler.forget(g.id)
      this.chat.changed(g.conversationId)
      if(runId)void this.chat.cancel(g.conversationId,g.owner,runId).catch(()=>store.audit({type:'roppo.goal.stop_failed'}))
    }
  }
  /** One-shot wake. Admission and claiming the occurrence share the jobs transaction.
   * An unacknowledged turn waits for input instead of polling the model in a loop. */
  tick(now:number){
    const store=this.host.store
    this.expire(now)
    if(!this.closed&&!this.scanning&&this.nextScan<=now){
      this.nextScan=now+500
      this.scanning=this.observe(now).catch(()=>{store.audit({type:'roppo.observation.error'})}).finally(()=>{this.scanning=undefined})
    }
    const due=store.db.prepare(`SELECT id FROM records WHERE kind='roppo-goal'
      AND json_extract(body,'$.state')='scheduled' AND json_extract(body,'$.wakeAt')<=?
      ORDER BY json_extract(body,'$.wakeAt')`).all(now)
    for(const row of due){
      const g=store.get<Goal>(goalKind,String(row.id))!
      if(this.host.memory.cleanup.blocked(goalKind,g.id,g))continue
      try{
        const bot=this.chat.roppo(g.owner,g.conversationId)
        this.check(bot,g)
        if(g.observation)this.access(bot,g)
        const source=store.get<ChatRun>('chat-run',g.sources.at(-1)!.runId)!
        if(store.db.prepare(`SELECT 1 FROM jobs WHERE kind='direct' AND state IN ('pending','running','background','paused','blocked','uncertain')
          AND json_extract(payload,'$.conversationId') IN (?,?) LIMIT 1`)
          .get(bot.id,source.conversationId))continue
        const allowed=this.host.config.execution.direct?.tools
        if(!this.chat.currentPermissionEpoch(g.owner,source.permissionEpoch)||allowed&&!allowed.includes(goalTool.name))throw conflict()
        store.atomic(()=>{
          const wake:GoalWake={goalId:g.id,revision:g.revision+1,reason:g.wakeReason??'timer',
            ...((g.observation||g.standingUntil||g.alerts==='silent')&&g.wakeReason!=='handoff'&&{quiet:true as const})}
          const {runId}=this.chat.enqueueGoal(bot,wake,source)
          store.put(goalKind,g.id,{...g,revision:wake.revision,state:'waiting',wakeAt:wake.reason==='observation'?g.afterChange:undefined,afterChange:undefined,wakeReason:undefined,wakeRunId:runId,updatedAt:now})
        })
      }catch{
        store.put(goalKind,g.id,{...g,revision:g.revision+1,state:'paused',wakeAt:undefined,updatedAt:now,reason:'Review source and permissions before resuming.'})
        this.chat.changed(g.conversationId)
      }
    }
  }
}
