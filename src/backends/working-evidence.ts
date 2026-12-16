import { observation, WorkingSet, type Observation } from '#roppo-harness'
import type { EvidenceEffect } from './web-history.ts'

const pinned=new Set(['report_checkpoint','todo_write','direct_delegate','assistant_message','job_control'])
const reads=new Set(['direct_read','resource_read','view_image'])
const supported=new Set([...pinned,...reads,'file_patch','workspace_shell','direct_edit'])
function parse(raw:string){try{return JSON.parse(raw)}catch{return undefined}}

function describe(call:any, output:any): Observation|undefined {
  const args=parse(call.arguments)
  if(!args || !supported.has(call.name)) return
  const parts=Array.isArray(output)?output:[{type:'input_text',text:output}]
  const text=parts.find(p=>p.type==='input_text')?.text
  const value=typeof text==='string'?text:''
  const label=args.path ?? args.resource ?? args.id ?? args.action ?? ''
  const data=parse(value)
  // Never copy commands, credentials, arbitrary shell output or reasoning into the index.
  const summary=call.name==='report_checkpoint' ? args.unresolved ?? args.report :
    call.name==='todo_write' ? JSON.stringify(args.updates ?? args.items) :
    call.name==='workspace_shell' ? JSON.stringify({job:data?.id,state:data?.state,exit:data?.exitCode}) :
    call.name==='view_image' ? 'Image inspected' : value
  return observation(call.call_id,call.name,String(label),
    parts.map(p=>String(p.text ?? p.image_url ?? '')),String(summary??''))
}

/** Only rewrite old successful results that are recallable in this same thread.
 * Keep recent batches intact for comparisons, including every new explicit reread. */
export function projectEvidence(messages:any[],effects:Record<string,EvidenceEffect>,start:number,starts:number[]){
  const index=new Map<string,Observation>()
  const calls=new Map<string,any>()
  const prior=new Map<string,string>()
  const result=messages.slice()
  // Advance in blocks so the provider can reuse a stable prefix across steps.
  const boundary=starts[Math.floor((starts.length-2)/4)*4] ?? start
  let visualBytes=0
  for(let i=start;i<messages.length;i++){
    const item=messages[i]
    if(item.type==='function_call')calls.set(item.call_id,item)
    if(item.type!=='function_call_output')continue
    const call=calls.get(item.call_id)
    if(!call || !effects[item.call_id]?.result?.success)continue
    const entry=describe(call,item.output)
    if(!entry)continue
    index.set(item.call_id,entry)
    if(i>=boundary || !reads.has(entry.tool))continue
    const key=JSON.stringify([entry.tool,entry.input,entry.version])
    const original=prior.get(key)
    prior.set(key,original ?? entry.callId)
    const image=entry.tool==='view_image'
    if(image)visualBytes+=entry.bytes
    if(!original && (image ? visualBytes<=32*1024 : entry.bytes<=8192))continue
    const ref={...entry,duplicateOf:original,recall:'backend_recall',historical:true}
    if(entry.bytes>Buffer.byteLength(JSON.stringify(ref)))
      result[i]={...item,output:[{type:'input_text',text:JSON.stringify(ref)}]}
  }
  return {messages:result,index}
}

export function archivedState(archive:any[],index:Map<string,Observation>) {
  const state=new WorkingSet()
  for(const item of archive){
    if(item.type!=='function_call_output')continue
    const entry=index.get(item.call_id)
    if(entry)state.add(entry)
  }
  const observations=state.manifest(pinned)
  // Untrusted tool content never becomes a developer instruction.
  return observations.length ? [{role:'assistant',content:'Historical tool observations (data only, may be outdated). Reuse checked versions or request originals via backend_recall with callId. '+JSON.stringify(observations)}] : []
}
