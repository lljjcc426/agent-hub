import type { ChatSessions } from '../../src/chat.ts'

type Snapshot = ReturnType<ChatSessions['view']>
export type ProcessCall = Snapshot['calls'][number]
type Message = Snapshot['messages'][number]
type Assistant = Snapshot['assistants'][number]
export type ProcessEntry =
  | {kind:'tool'; key:string; at:number; call:ProcessCall}
  | {kind:'commentary'; key:string; at:number; text:string}
  | {kind:'agents'; key:string; at:number; agents:{id:string; name?:string; number:number}[]}

export function turnProcess(calls:ProcessCall[], messages:Message[], assistants:Assistant[]):ProcessEntry[] {
  const entries:ProcessEntry[] = messages.filter(m=>m.commentary && m.text.trim()).map(m=>({
    kind:'commentary', key:m.id, at:m.timelineAt??m.createdAt, text:m.text,
  }))
  const delegations = calls.filter(call=>call.name==='direct_delegate')
  const created = new Map<string, Extract<ProcessEntry,{kind:'agents'}>>()
  const replaced = new Set<string>()
  assistants.forEach((agent,index)=>{
    if (agent.assistantId && agent.assistantId!==agent.id) return
    const candidates = delegations.filter(call=>agent.creationGroup
      ? call.trace?.creationGroup===agent.creationGroup
      : call.startedAt<=agent.createdAt && agent.createdAt<=(call.endedAt??Infinity) &&
        (!call.agentId ? agent.parentTaskId===agent.runId : call.agentId===agent.parentTaskId))
    const call = candidates.length===1 ? candidates[0] : undefined
    const key = 'created:'+(call?.id??agent.creationGroup??agent.id)
    const group = created.get(key)??{kind:'agents' as const,key,at:call?.timelineAt??call?.startedAt??agent.createdAt,agents:[]}
    group.agents.push({id:agent.assistantId??agent.id,name:agent.title||agent.template,number:index+1})
    created.set(key,group)
    if (call && (call.state==='completed'||call.state==='running')) replaced.add(call.id)
  })
  for (const call of calls) if (!replaced.has(call.id)) {
    const at = call.kind==='tool' ? call.timelineAt??call.startedAt : call.status?.updatedAt??call.startedAt
    entries.push({kind:'tool',key:call.id,at,call})
  }
  entries.push(...created.values())
  return entries.sort((a,b)=>a.at-b.at)
}
