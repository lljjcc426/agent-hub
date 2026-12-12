import {createHash} from 'node:crypto'
import type {Store} from './store.ts'

export interface ApiSample {method:string;path:string;measurement:'http-request'|'cli-operation';ok:boolean;durationMs:number}
interface Bucket extends Omit<ApiSample,'ok'|'durationMs'> {day:string;source:string;provider:'feishu';count:number;failures:number;totalMs:number;maxMs:number}
const dayAt=(now:number)=>new Date(now+8*3600_000).toISOString().slice(0,10)
/** Calendar months, clamped at month end, using Beijing business dates. */
export function retentionDay(now:number){
  const [year,month,day]=dayAt(now).split('-').map(Number) as [number,number,number]
  const target=new Date(Date.UTC(year,month-3,1)),last=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate()
  target.setUTCDate(Math.min(day,last));return target.toISOString().slice(0,10)
}
export function interfacePath(path:string){
  const p=path.split('?')[0]!.replace(/^\//,'').replace(/^open-apis\//,'')
  if(['bot/v3/info','auth/v3/tenant_access_token/internal','im/v1/messages'].includes(p))return '/open-apis/'+p
  if(/^im\/v1\/messages\/[^/]+\/resources\/[^/]+$/.test(p))return '/open-apis/im/v1/messages/:message_id/resources/:file_key'
  if(/^im\/v1\/messages\/[^/]+\/reply$/.test(p))return '/open-apis/im/v1/messages/:message_id/reply'
  if(/^im\/v1\/messages\/[^/]+$/.test(p))return '/open-apis/im/v1/messages/:message_id'
  if(/^im\/v1\/chats\/[^/]+\/members$/.test(p))return '/open-apis/im/v1/chats/:chat_id/members'
  if(/^typed\/threads\/[^/]+$/.test(p))return 'cli:thread-messages-list'
  return 'other'
}
export class ApiUsage {
  private prunedDay=''
  constructor(private store:Store,private clock=Date.now){}
  private prune(){
    const today=dayAt(this.clock());if(today===this.prunedDay)return
    this.store.db.prepare("DELETE FROM records WHERE kind='api-usage' AND json_extract(body,'$.day')<?").run(retentionDay(this.clock()))
    this.prunedDay=today
  }
  record(source:string,sample:ApiSample){
    this.prune()
    const day=dayAt(this.clock()),path=interfacePath(sample.path),method=sample.method.toUpperCase(),measurement=sample.measurement
    const id=createHash('sha256').update(JSON.stringify([day,source,method,path,measurement])).digest('hex')
    const old=this.store.get<Bucket>('api-usage',id),ms=Number.isFinite(sample.durationMs)?Math.max(0,Math.round(sample.durationMs)):0
    this.store.put('api-usage',id,{day,source,provider:'feishu',method,path,measurement,count:(old?.count??0)+1,failures:(old?.failures??0)+(sample.ok?0:1),totalMs:(old?.totalMs??0)+ms,maxMs:Math.max(old?.maxMs??0,ms)})
  }
  snapshot(){
    this.prune()
    const daily=this.store.list<Bucket>('api-usage').sort((a,b)=>b.day.localeCompare(a.day)||a.source.localeCompare(b.source)||a.path.localeCompare(b.path))
    const grouped=new Map<string,any>()
    for(const row of daily){const key=JSON.stringify([row.source,row.method,row.path,row.measurement]),old=grouped.get(key)??{source:row.source,provider:row.provider,method:row.method,path:row.path,measurement:row.measurement,count:0,failures:0,totalMs:0,maxMs:0};old.count+=row.count;old.failures+=row.failures;old.totalMs+=row.totalMs;old.maxMs=Math.max(old.maxMs,row.maxMs);grouped.set(key,old)}
    const interfaces=[...grouped.values()].map(({totalMs,...row})=>({...row,successes:row.count-row.failures,averageMs:Math.round(totalMs/row.count)})).sort((a,b)=>b.count-a.count)
    return {scope:'Roppo Feishu connector operations only; excludes other applications and CLI internal HTTP calls. Not the provider quota ledger.',retention:{months:2,timezone:'Asia/Shanghai',granularity:'day',from:retentionDay(this.clock()),through:dayAt(this.clock())},interfaces,daily}
  }
}
