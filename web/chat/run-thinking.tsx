import type { ChatRunState } from '../../src/chat.ts'
import type { ExecutionCall } from '../../src/execution-activity.ts'
import { ThinkingState, type ThinkingStep } from '../ui/run-visualizations.tsx'
import type { Localize } from './composer-commands.tsx'
import { ToolCallDetail, toolLabel } from './tool-trace.tsx'

import {activeCallDuration} from './companion-state.ts'

export function ThinkingActivity({calls,runState,live,L,locale,actor,arrival}: {
  calls: ExecutionCall[]
  runState?: ChatRunState
  live: boolean
  L: Localize
  locale: string
  actor: (id?:string)=>string
  arrival?: boolean
}) {
  const stopped=runState==='failed'||runState==='cancelled'||runState==='paused'
  const running=!stopped&&runState!=='completed'&&calls.some(call=>call.state==='running')
  const ticking=running&&live
  const now=Date.now(),elapsed=activeCallDuration(calls,ticking?now:undefined)
  const owners=new Map(calls.map(call=>[call.id,call.workerId]))
  const steps:ThinkingStep[]=[]
  for(const call of calls){
    const isTool=call.kind==='tool'
    const failed=call.state==='failed'||call.state==='interrupted'
    if(!isTool&&!call.status&&!failed)continue
    const workerId=call.workerId??(call.parentId?owners.get(call.parentId):undefined)
    const owner=workerId?actor(workerId):call.kind==='subagent'||call.agentId?L('Subagent','子 Agent'):actor()
    const action=isTool?toolLabel(call,L):call.status?.label??L('Model execution','模型执行')
    const label=owner+L(': ','：')+action
    const state=call.state==='running'?'working':call.state==='completed'?'done':'recorded'
    steps.push({id:call.id,label,state,kind:call.trace?.kind==='search'||call.name==='opencode/websearch'?'search':undefined,
      content:isTool
        ?<ToolCallDetail call={call} label={label} active={ticking&&state==='working'} locale={locale} L={L} actor={actor}/>
        :undefined})
  }
  return <div className="chat-thinking-activity transcript-card" data-arrival={arrival}>
    <ThinkingState steps={steps} state={running?'running':stopped?'recorded':'done'}
      elapsedMs={elapsed} liveSince={ticking?now-elapsed:undefined} defaultExpanded={ticking} scrollable L={L}/>
  </div>
}
