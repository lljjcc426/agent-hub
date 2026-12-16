import { protocolBytes } from '../context-budget.ts'

import { archivedState } from './working-evidence.ts'
import type { Observation } from '#roppo-harness'

export const directResponsesHistoryBytes = 192 * 1024

// Base64 is transport overhead, not linguistic context. Reserve a separate
// visual weight for view_image; the API adapter still checks exact wire bytes.
export function workingBytes(messages:any[], index?:Map<string,Observation>){
  if(!index?.size)return protocolBytes(messages)
  let visual=0
  const text=messages.map(m=>{
    if(m.type!=='function_call_output'||index.get(m.call_id)?.tool!=='view_image'||!Array.isArray(m.output))return m
    return {...m,output:m.output.map((part:any)=>{
      if(part.type!=='input_image')return part
      visual+=4096
      return {type:'input_image'}
    })}
  })
  return protocolBytes(text)+visual
}

interface Turn {
  id: string
  wireStart: number
  responseStarts?: number[]
}

/** Keep complete Responses batches together, including encrypted reasoning and
 * paired function results. Canonical history stays available through backend_recall. */
export function responsesWorkingWindow(messages: any[], turn: Turn, budget: number, index = new Map<string,Observation>()) {
  const starts = turn.responseStarts ?? []
  if(starts.length<5 || workingBytes(messages.slice(turn.wireStart),index)<=budget)return
  const controls=messages.slice(turn.wireStart).flatMap((entry,index)=>
    entry.role==='user' ? [{entry,index:index+turn.wireStart}] : [])
  // Reconstruct cut points from immutable response batches. Advance only on
  // pressure, then leave headroom for further appends instead of moving the
  // prefix on almost every step. Always preserve the newest pair of batches.
  const controlsBytes=workingBytes(controls.map(c=>c.entry),index)
  const sizes=starts.map((pos,i)=>workingBytes(messages.slice(pos,starts[i+1]),index))
  let first=0, used=controlsBytes
  for(let i=0;i<sizes.length;i++){
    used+=sizes[i]!
    if(used<=budget)continue
    while(first<i-1 && used>budget*0.65)used-=sizes[first++]!
  }
  let best: any[] | undefined
  for(let i=Math.max(1,first);i<=starts.length-2;i++){
    const start=starts[i]!
    const archive=messages.slice(turn.wireStart,start)
    const calls=archive.filter(message=>message.type==='function_call')
    const handoffs=calls.filter(({name})=>name==='direct_delegate' || name==='assistant_message').slice(-6)
    const receipts=[...new Set([...handoffs,...calls.slice(-6)])].map(({name,call_id})=>({tool:name,callId:call_id}))
    const reference={
      role:'developer',
      content:'Earlier steps in this assignment are retained. Read saved handoffs with backend_recall before assigning a child again. Page the original turn to recover other missing details. ' +
        JSON.stringify({turnId:turn.id,recentReceipts:receipts}),
    }
    best=[...controls.filter(({index})=>index<start).map(({entry})=>entry),reference,...archivedState(archive,index),...messages.slice(start)]
    if(workingBytes(best,index)<=budget)break
  }
  return best
}
