import type { Store } from './store.ts'
import { stableDigest } from './sources.ts'

// Nothing here is a second transcript. Even an extract or an experience must
// be resolved against an extant, authorized source every time it is used.
export type Reference = {id:string;roomId?:string;span?:[number,number]}
export type MemoryType = 'fact'|'rule'|'profile'|'work'|'candidate'
export type Entry = Reference & {
  botId:string; key:string; digest:string; revision:number; at:number; kind:MemoryType
  personal?:true; inferred?:true; expires?:number; evidence?:Reference[]; calls?:string[]; field?:string; label?:(Reference & {digest:string})
}
export type ExperienceControls = {learning:boolean;applying:boolean;paused:string[];locked:string[]}
export type Notebook = {experience?:ExperienceControls;items:Entry[];revision:number;epoch?:number;floor?:number;mode?:'auto'|'adaptive'|'explicit_only'}
export type Retraction = {
  book:string; botId?:string; keys:string[]; controls?:ExperienceControls; purgeExperience?:true; keepEpisodes?:string[]; all?:true; reset?:true
  // A content-free fence through the last previously accepted turn.
  floor?:number
}
export function sharedId(owner:string,store?:Store){
  // Cleared identities stay fenced; fresh chats need a fresh profile too.
  const reset=store?.db.prepare("SELECT id FROM records WHERE kind='history-personal-reset' "+
    "AND json_extract(body,'$.scopeId')=? ORDER BY rowid DESC LIMIT 1").get('@chat:'+stableDigest(owner))
  return 'profile:'+stableDigest(reset?[owner,reset.id]:owner)
}
export function readBook(store:Store,id:string){
  const book=store.get<Notebook>('roppo-notebook',id)
  return book&&Array.isArray(book.items)&&Number.isInteger(book.revision)?book:undefined
}
export function putBook(store:Store,id:string,book:Notebook){
  store.requireRoppoMemorySchema()
  store.put('roppo-notebook',id,book)
}

// Replayed by RouterMemory before a restored database can serve requests.
// Suppress by stable attribute (also covers an older revision in a backup).
export function applyRetractions(store:Store,changes:Retraction[],seq:number){
  for(const change of changes){
    const book=readBook(store,change.book)??{items:[],revision:0}
    if((book.epoch??0)>=seq)continue
    // Derived suggestions can depend on earlier cases, including a quoted correction.
    if(change.controls){
      store.requireExperienceSchema()
      book.experience=change.controls
      store.db.prepare("UPDATE records SET body=json_remove(body,'$.next') WHERE kind='roppo-episode' AND json_extract(body,'$.conversationId')=?").run(change.book)
    }
    if(change.all||change.purgeExperience){
      // Restoring an older backup may reveal rows absent at revocation time.
      // Only retain known independent sources, never store the query in the ledger.
      const keep=change.all?[]:change.keepEpisodes??[]
      store.db.prepare("DELETE FROM records WHERE kind IN ('roppo-episode','roppo-study') AND json_extract(body,'$.conversationId')=? "+
        "AND (kind='roppo-study' OR id NOT IN (SELECT value FROM json_each(?)))").run(change.book,JSON.stringify(keep))
    }
    const keys=new Set(change.keys)
    book.items=book.items.filter(x=>!change.all&&!keys.has(x.key)&&(!change.botId||x.botId!==change.botId))
    if(change.floor!==undefined)book.floor=Math.max(book.floor??0,change.floor)
    book.epoch=seq
    book.revision++
    putBook(store,change.book,book)
    if(!change.book.startsWith('profile:'))
      store.put('chat-roppo-memory',change.book,{conversationId:change.book,items:[]})
  }
}
