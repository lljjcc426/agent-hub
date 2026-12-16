import { projectEvidence } from './working-evidence.ts'
import { toolMessageId, webHistory, type EvidenceEffect, type WebHistoryMode } from './web-history.ts'
import { responsesWorkingWindow, workingBytes } from './responses-window.ts'
import {EvidenceIndex,passages,type EvidencePassage} from '#roppo-harness'
import {resourcePage} from '../execution-limits.ts'
import {textPage,fitResourcePage} from '../context-budget.ts'
import type {ToolSpec,ToolContent} from '../model.ts'

export const recallSpec:ToolSpec={type:'function',name:'backend_recall',description:'Read retained history from this API conversation. Omit IDs to list/search prior turns; turnId pages a complete turn; callId pages an original tool result or returns its original images. Use keep=true with callId to prioritize this evidence in the current working set, false to release it. Archived/pruned context remains here. This tool cannot execute work.',inputSchema:{type:'object',properties:{keep:{type:'boolean'},turnId:{type:'string'},callId:{type:'string'},query:{type:'string',maxLength:2000},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:resourcePage.maxCharacters}},additionalProperties:false}}
interface History {messages:any[];turns:any[];effects:Record<string,EvidenceEffect>}
export const inlineToolBytes=(historyBytes:number)=>Math.max(1024,Math.floor(historyBytes/2))
/** A wire projection only: canonical messages, original results and tool receipts are never rewritten. */
export function contextProjection(history:History,budgetBytes:number,query?:string,mode?:WebHistoryMode,boundResponsesTurn=false){
 const indexes = webHistory(history, mode, budgetBytes)
 const inlineBytes=inlineToolBytes(budgetBytes)
 const clipped=(value:string,callId:string)=>{
  value = indexes.get(callId) ?? value
  if(Buffer.byteLength(value)<=inlineBytes)return value
  const notice='Full tool result is available through backend_recall callId='+callId+'.'
  // Keep machine-readable results valid even when the projection must refer to history.
  try{JSON.parse(value);return JSON.stringify({status:'retained',callId,characters:value.length,notice})}catch{}
  const preview=Math.min(4096,Math.floor(inlineBytes/8))
  return value.slice(0,preview)+'\n['+notice+']\n'+value.slice(-Math.floor(preview/4))
 }
 const current=history.turns.at(-1)
 const working=boundResponsesTurn && mode!=='full' && current?.responseStarts?.length
   ? projectEvidence(history.messages,history.effects,current.wireStart,current.responseStarts) : undefined
 const projected=(working?.messages ?? history.messages).map(m=>{
  if(m.role==='tool'&&typeof m.content==='string'){
   const id=toolMessageId(m)
   return id?{...m,content:clipped(m.content,id)}:m
  }
  if(m.type==='function_call_output')return {...m,output:typeof m.output==='string'?clipped(m.output,m.call_id):m.output.map((c:any)=>c.type==='input_text'?{...c,text:clipped(c.text,m.call_id)}:c)}
  if(m.role==='user'&&Array.isArray(m.content))return {...m,content:m.content.map((c:any)=>c.type==='tool_result'?{...c,content:typeof c.content==='string'?clipped(c.content,c.tool_use_id):c.content.map((p:any)=>p.type==='text'?{...p,text:clipped(p.text,c.tool_use_id)}:p)}:c)}
  return m
 })
 let start=0
 // Cut only at recorded turn boundaries, after interrupted tool results have been reconciled.
 // Old records without boundaries are retained until a later, known-safe boundary is available.
 const boundaries=history.turns.map(t=>t.wireStart).filter((n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>0&&Number(n)<projected.length)
 let messages=projected
 for(const boundary of boundaries){if(workingBytes(messages,working?.index)<=budgetBytes)break;start=boundary;messages=projected.slice(start)}
 if(boundResponsesTurn && mode!=='full' && current){
  const window=responsesWorkingWindow(projected,current,budgetBytes,working?.index)
  if(window){messages=window;start=current.wireStart}
 }
 const archived=history.turns.filter(t=>Number.isSafeInteger(t.wireStart)&&t.wireStart<start).map(t=>t.id)
 if(start&&query){
  const entries:EvidencePassage[]=[]
  for(const turn of history.turns){
   if(!Number.isSafeInteger(turn.wireStart)||turn.wireStart>=start||typeof turn.input!=='string')continue
   // A structured host envelope can contain governed memory or task grants. Only recall plain historical utterances here.
   if(/^\s*[\[{]/u.test(turn.input))continue
   for(const [part,text] of passages(turn.input).entries())entries.push({id:turn.id+'.'+part,origin:'past user input',text})
  }
  const quoted:EvidencePassage[]=[]
  const original=messages,order=new Map(entries.map((e,i)=>[e.id,i]))
  for(const item of new EvidenceIndex(entries).search(query,8)){
   const next=[...quoted,item].sort((a,b)=>order.get(a.id)!-order.get(b.id)!)
   const wire=[{role:'user',content:'Historical quotations from this conversation, in source order.\n'+JSON.stringify(next)},...original]
   if(Buffer.byteLength(JSON.stringify(wire))<=budgetBytes){quoted.push(item);messages=wire}
  }
 }
 return {messages,notice:start?'Earlier conversation blocks are archived, not forgotten or summarized. Use backend_recall to search/read them before relying on missing details. Recent archived turn IDs: '+archived.slice(-8).join(', '):''}
}

export function recall(history:History,input:{keep?:boolean;turnId?:string;callId?:string;query?:string;offset?:number;limit?:number},byteLimit?:number){
 const page=(value:unknown,images:ToolContent[]=[])=>{
  const output=textPage(JSON.stringify(value),input.offset??0,input.limit??resourcePage.defaultCharacters)
  const result={success:true,contentItems:[{type:'inputText' as const,text:JSON.stringify(output)},...images]}
  return byteLimit===undefined?result:fitResourcePage(result,byteLimit)
 }
 let value:unknown
 if(input.keep!==undefined && !input.callId)throw Error('keep requires a tool callId')
 if(input.callId){
  const result=history.effects[input.callId]?.result;if(!result)throw Error('Unknown retained tool result')
  const images=result.contentItems.filter(c=>c.type==='inputImage')
  value={success:result.success,contentItems:result.contentItems.filter(c=>c.type==='inputText')}
  return page(value,(input.offset??0)===0?images:[])
 }
 const legacy=history.turns.some(t=>!Number.isSafeInteger(t.wireStart))
 const fullTurn=(t:any)=>({...t,...(Number.isSafeInteger(t.wireStart)?{messages:history.messages.slice(t.wireStart,history.turns.find(next=>Number.isSafeInteger(next.wireStart)&&next.wireStart>t.wireStart)?.wireStart)}:{})})
 if(input.turnId){const turn=history.turns.find(t=>t.id===input.turnId);value=input.turnId==='legacy-messages'&&legacy?history.messages.slice(0,history.turns.find(t=>Number.isSafeInteger(t.wireStart))?.wireStart):turn&&fullTurn(turn);if(!value)throw Error('Unknown retained turn')}
 else value=[...(legacy?[{id:'legacy-messages',status:'archive',input:'Original wire messages recorded before turn boundaries were introduced'}]:[]),...history.turns.filter(t=>!input.query||JSON.stringify(fullTurn(t)).toLowerCase().includes(input.query.toLowerCase())).map(t=>({id:t.id,status:t.status,input:typeof t.input==='string'?t.input.slice(0,160):undefined}))]
 return page(value)
}
