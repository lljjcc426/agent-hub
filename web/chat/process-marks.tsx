import { useState } from 'react'
import { Globe } from 'lucide-react'
import { AgentAvatar, workerColorIndex } from './agent-avatar.tsx'
import type { ProcessCall, ProcessEntry } from './turn-process.ts'
import type { Localize } from './composer-commands.tsx'
import docker from '../../src/ui/assets/docker-docs.png'
import gitlab from '../../src/ui/assets/gitlab-docs.png'
import github from '../../src/ui/assets/github-black.svg?url'

export function AgentCreation({entry,L}:{entry:Extract<ProcessEntry,{kind:'agents'}>;L:Localize}) {
  const used=new Set<number>()
  const names=entry.agents.map(a=>a.name??L('Agent '+a.number,'智能体 '+a.number))
  return <div className="process-line process-created">
    <span className="process-marks" aria-hidden="true">{entry.agents.map(agent=>{
      let variant=workerColorIndex(agent.id)
      while(used.size<4 && used.has(variant))variant=(variant+1)%4
      used.add(variant)
      return <AgentAvatar key={agent.id} id={agent.id} variant={variant} kind="worker" size={21}/>
    })}</span>
    <span className="process-names" title={names.join(', ')}>{names.join(L(', ','、'))}</span>
    <span>{L(entry.agents.length===1?'agent created':'agents created','智能体已创建')}</span>
  </div>
}

export function SiteMark({host,url}:{host:string;url?:string}) {
  const [failed,setFailed]=useState<string>()
  if(host==='github.com'||host.endsWith('.github.com'))return <span className="process-github" style={{maskImage:'url('+github+')'}}/>
  const src=host==='docs.docker.com'?docker:host==='docs.gitlab.com'?gitlab:url
  return src && failed!==src ? <img src={src} alt="" width={16} height={16} loading="lazy" onError={()=>setFailed(src)}/> : <Globe size={16}/>
}
export function SiteMarks({call,visible}:{call:ProcessCall;visible:boolean}) {
  return <span className="process-marks process-sites" aria-hidden="true">{call.trace?.sites?.slice(0,4).map((host,i)=>
    <SiteMark key={host} host={host} url={visible && (call.state==='completed'||call.state==='running') && !call.permission
      ? '/api/chat/conversations/'+call.conversationId+'/calls/'+call.id+'/icons/'+i+'?state='+call.state:undefined}/>)}</span>
}
