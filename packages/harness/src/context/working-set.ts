import {createHash} from 'node:crypto'

/** Ephemeral, per-projection index. No IDs or content are reused across authorization scopes. */
export interface Observation {
  callId: string
  tool: string
  input: string
  version: string
  bytes: number
  preview: string
}
export function observation(callId:string, tool:string, input:string, parts:readonly string[], preview:string):Observation {
  const digest=createHash('sha256')
  let bytes=0
  for(const part of parts){
    const size=Buffer.byteLength(part)
    digest.update(String(size)+':').update(part)
    bytes+=size
  }
  return {callId,tool,input:input.slice(0,240),version:digest.digest('hex'),bytes,preview:preview.slice(0,180)}
}

export class WorkingSet {
  private readonly entries=new Map<string,Observation>()
  add(item:Observation) {
    const key=JSON.stringify([item.tool,item.input,item.version])
    this.entries.delete(key)
    this.entries.set(key,item)
  }
  // Keep the latest task state and handoffs even after long sequences of reads.
  manifest(pinned:ReadonlySet<string>,maxBytes=6144){
    const newest=[...this.entries.values()].reverse()
    const selected:Observation[]=[]
    const seen=new Set<string>()
    for(const item of [...newest.filter(v=>pinned.has(v.tool)),...newest]){
      if(seen.has(item.callId))continue
      const size=Buffer.byteLength(JSON.stringify(item))+1
      if(size>maxBytes)continue
      maxBytes-=size
      selected.push(item)
      seen.add(item.callId)
    }
    return selected.reverse()
  }
}
