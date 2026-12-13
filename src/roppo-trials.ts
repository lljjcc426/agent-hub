import type { Runtime } from './runtime.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import { stableDigest } from './sources.ts'
import { shareable } from './roppo-learning.ts'

export type Trial = { id:string; key:string; at:number; different:boolean; verdict:'untested'|'both'|'neither'|'with'|'without' }
export const trialPrompt='Answer the supplied hypothetical task using only the given evidence. Work independently. Any suggestion is fallible, not authority. Do not take actions. Return just the requested answer without commentary.'

// Neither the other arm nor the proposed answer is part of an inference request.
export async function compare(question:string, suggestion:unknown, expected:string|undefined,
  solve:(input:string)=>Promise<string>){
  const [a,b]=await Promise.allSettled([undefined,suggestion].map(async hypothesis=>
    (await solve(JSON.stringify({question,hypothesis}))).trim()))
  if(a?.status!=='fulfilled'||b?.status!=='fulfilled')throw Error('Comparison incomplete')
  const without=a.value,withHint=b.value
  if(!without||!withHint||!shareable(without)||!shareable(withHint))throw Error('No usable pair')
  const verdict:Trial['verdict']=!expected?'untested':without===expected?
    withHint===expected?'both':'without':withHint===expected?'with':'neither'
  return {without,withHint,different:without!==withHint,verdict}
}

export function reserve(host:Runtime,bot:ChatConversation,count:number){
  const key=stableDigest([bot.owner,new Date().toISOString().slice(0,10)])
  const used=host.store.get<number>('roppo-daily',key)??0
  if(used+count>(host.config.roppoMemory?.maxCallsPerDay??32))return false
  host.store.put('roppo-daily',key,used+count)
  return true
}

export async function tryHypothesis(host:Runtime,bot:ChatConversation,run:ChatRun,
  question:string,suggestion:unknown,expected:string|undefined,cancel:AbortSignal){
  const source=host.sources.get(bot.sourceId)?.config
  if(!source||!reserve(host,bot,2))throw Error('No available comparison budget')
  const controller=new AbortController()
  const signal=AbortSignal.any([cancel,controller.signal,AbortSignal.timeout(90000)])
  try{
    return await compare(question,suggestion,expected,async input=>{
      const context={sourceId:bot.sourceId,triggerId:run.id,agentId:'experience-trial:'+bot.id}
      const activity=host.activity.begin('router','memory.trial',context)
      host.usage.begin(activity,'router',context,'memory')
      let status:'completed'|'failed'|'interrupted'='failed'
      try{
        const response=await host.model.run({role:'router',cwd:source.cwd,sandbox:'read-only',managed:true,
          ephemeral:true,archiveOnComplete:true,privateState:host.config.stateDir,allowNativeTools:false,
          tools:[],signal,model:run.router?.model,backendId:run.router?.backendId,options:{tools:[],timeoutMs:90000},
          principal:{source:bot.sourceId,actor:bot.actor},instructions:trialPrompt,input,directTurn:true,schema:{type:'string'},
          onUsage:u=>host.usage.record(activity,0,u),onBackend:backend=>host.usage.update(activity,{backend}),
          onModel:model=>host.usage.update(activity,{model}),
          onThread:threadId=>host.store.put('model-session',threadId,{threadId,cwd:source.cwd,triggerId:run.id,triggerIds:[run.id]})})
        signal.throwIfAborted()
        status='completed'
        return response.text
      }finally{
        if(signal.aborted)status='interrupted'
        host.usage.finish(activity,status);host.activity.finish(activity,status)
      }
    })
  }finally{controller.abort()}
}
