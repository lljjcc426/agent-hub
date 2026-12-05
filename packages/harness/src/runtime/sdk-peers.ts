import { PeerTeam, peerInput, type PeerState, type PeerLetter } from './peer-team.js'
import type { ExecutionLog } from './journal.js'
import type { JsonObject, ToolDefinition, WorkspaceFiles } from '../contracts/index.js'

export const peerTools:ToolDefinition[]=[
  {name:'team_board',description:'Read team progress since a cursor, or list addressable peers in a child.',
    inputSchema:{type:'object',properties:{since:{type:'integer',minimum:0},offset:{type:'integer',minimum:0}},additionalProperties:false}},
  {name:'message_peer',description:'Send a short message to a sibling. Set question=true to request a reply, or replyTo to answer one.',
    inputSchema:{type:'object',properties:{id:{type:'string'},text:{type:'string',minLength:1,maxLength:1600},question:{const:true},replyTo:{type:'string'}},required:['id','text'],additionalProperties:false}},
]

/** Journal checkpoints bind a batch to a model step before admitting it to the transcript. */
export class SdkPeers {
  readonly room:PeerTeam
  constructor(private readonly log:ExecutionLog){
    this.room=new PeerTeam({read:()=>log.read('peers')?.team as unknown as PeerState|undefined,
      write:s=>log.commit('peers',{team:s as unknown as JsonObject}),atomic:fn=>fn()})
  }
  register(id:string,parent:string,name:string,scope:string){
    if(this.room.member(id))return
    this.log.commit('peer-scope/'+id,{scope})
    this.room.record({id,parent,name,activation:id,state:'starting'})
  }
  state(id:string,state:string){
    const member=this.room.member(id)
    if(member && member.state!==state){
      const {revision,...data}=member
      this.room.record({...data,state})
      if(state==='cancelled'||state==='failed')this.room.cancel(id)
    }
  }
  private authorize(from:string,to:string,atDelivery=false){
    const a=this.log.read('peer-scope/'+from)?.scope,b=this.log.read('peer-scope/'+to)?.scope
    if(!a || a!==b)throw Error('Peer source scopes do not match')
    // Before a scheduled sibling starts, only its declared scope is known. At admission both snapshots must match.
    const source=this.log.read('inputs/'+from)?.files as WorkspaceFiles|undefined
    const target=this.log.read('inputs/'+to)?.files as WorkspaceFiles|undefined
    if (source && (target || atDelivery) && Object.entries(source).some(([path, file]) =>
      !target || !Object.hasOwn(target,path) || file?.revision!==target[path]?.revision || file?.text!==target[path]?.text))
      throw Error('Peer snapshot has changed')

  }
  call(name:string,from:string,op:string,args:JsonObject){
    if(name==='team_board'){
      if(!this.room.member(from))return this.room.board(Number(args.since??0))
      const offset=Number(args.offset??0), roster=this.room.roster(from)
      return {peers:roster.slice(offset,offset+8),...(offset+8<roster.length && {nextOffset:offset+8})}
    }
    const to=String(args.id),target=this.room.member(to)
    if(!target || ['completed','closing'].includes(target.state))throw Error('Peer task has already closed')
    this.authorize(from,to)
    return this.room.send({id:op,from,to,text:String(args.text),...(args.question && {question:true as const}),...(args.replyTo && {replyTo:String(args.replyTo)})})
  }
  input(task:string,turn:number){
    const key='peer-input/'+task+'/'+turn
    const saved=this.log.read(key)
    const retry=this.room.due(task).filter(letter=>this.log.read('peer-remind/'+letter.id)?.nextTurn===turn)
    const batch=((saved?.letters as unknown as PeerLetter[]|undefined)??[...this.room.pending(task),...retry]).filter(letter=>{
      try {this.authorize(letter.from,task,true);return true}
      catch {this.room.transition([letter.id],'queued','held');return false}
    })
    if(!batch.length)return
    if(!saved)this.log.commit(key,{letters:batch as unknown as JsonObject[]})
    this.room.transition(batch.map(l=>l.id),'queued','entered')
    this.state(task,'running')
    return JSON.stringify(peerInput(batch))
  }
  async beforeFinish(task:string,turn:number,signal:AbortSignal){
    const due=this.room.due(task)
    if(due.length){
      const fresh=due.filter(l=>!this.log.read('peer-remind/'+l.id))
      if(fresh.length){
        for(const l of fresh)this.log.commit('peer-remind/'+l.id,{nextTurn:turn+1})
        return true
      }
      throw Error('An incoming peer question still needs an answer')
    }
    this.state(task,'idle')
    const waiting=AbortSignal.any([signal,AbortSignal.timeout(60000)])
    for(;;){
      const revision=this.room.revision
      if(this.room.pending(task).length){this.state(task,'running');return true}
      const wanted=new Set(this.room.waiting(task).map(l=>l.to))
      const running=this.room.roster(task).some(p=>wanted.has(p.id) && p.state==='running')
      if(!wanted.size)return false
      if(!running)throw Error('The peer question needs coordination before this task can finish')
      try{await this.room.changed(revision,waiting)}catch{signal.throwIfAborted();throw Error('Peer reply deadline reached')}
    }
  }
}
