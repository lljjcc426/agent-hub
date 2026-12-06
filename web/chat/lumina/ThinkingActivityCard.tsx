import { useEffect, useId, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Code2, FilePenLine, FolderOpen, GitFork, Globe, ListChecks, Plug, Search, TerminalSquare, Wrench } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ProcessEntry } from '../turn-process.ts';
import { AgentCreation, SiteMarks } from '../process-marks.tsx';
import type { ChatSessions } from '../../../src/chat.ts';
import { CopyButton } from '../copy-button.tsx';
import { useConversationSetting } from '../use-conversation-state.ts';
import type { Localize } from '../composer-commands.tsx';
import { toolLabel } from '../tool-trace.tsx';
import { WebActivityStep } from './WebActivityStep.tsx';
import './tool-activity.css';

type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];

function operationIcon(call: ChatCall) {
  const kind = call.trace?.kind;
  if (kind === 'website') return Globe;
  if (kind === 'command') return TerminalSquare;
  if (kind === 'search' || /(?:search|connector_tool_search)$/.test(call.name)) return Search;
  if (kind === 'read' || /(?:_read|_attachment)$/.test(call.name)) return BookOpen;
  if (call.name === 'workspace_shell' || call.name === 'workspace_terminal') return TerminalSquare;
  if (call.name === 'direct_list') return FolderOpen;
  if (['direct_edit','direct_propose','file_patch'].includes(call.name)) return FilePenLine;
  if (call.name.includes('browser') || call.name.startsWith('opencode/web')) return Globe;
  if (call.name === 'connector_tool_call') return Plug;
  if (call.name === 'code_mode') return Code2;
  if (call.name === 'direct_delegate' || call.name === 'agent_spawn') return GitFork;
  return call.kind === 'tool' ? Wrench : ListChecks;
}

function toolDetails(call: ChatCall, actor: (id: string) => string, L: Localize) {
  const details: [string, string][] = [[L('Tool', '工具'), call.name]];
  if (call.trace?.label) {
    details.push([call.trace.kind === 'command' ? L('Command', '命令') : L('Target', '目标'), call.trace.label]);
  }
  if (call.target) details.push([L('Recipient', '接收方'), actor(call.target)]);
  if (call.trace?.sites?.length) details.push([L('Sites','站点'),call.trace.sites.join('\n')]);
  return details;
}

interface StepProps {
  open: boolean
  visible: boolean
  toggle: () => void
  actor: (id:string)=>string
  L: Localize
}

function ToolStep({call,open,visible,toggle,actor,L}:StepProps & {call:ChatCall}) {
  const id=useId(), working=call.state==='running'
  const [visited,setVisited]=useState(false)
  const sites=call.trace?.sites
  const action=call.kind!=='tool' ? call.status!.label : call.trace?.kind==='website'
    ? (call.name==='browser_control'||call.name==='workspace_browser'
      ? L('Open','打开') : L('Search','搜索'))
    : call.trace?.kind==='command' ? L('Run','运行')
    : call.trace?.kind==='read' ? L('Read','读取')
    : call.trace?.kind==='search' ? L('Search','搜索')
    : toolLabel(call,L)
  const target=sites?.join(L(', ','、')) || call.trace?.label || (call.target && actor(call.target)) || (call.workerId && actor(call.workerId))
  const label=[action,target].filter(Boolean).join(' ')
  const Icon=operationIcon(call)
  const details:[string,string][]=call.kind==='tool'?toolDetails(call,actor,L):[[L('Activity','活动'),call.status!.label]]
  return <>
    <button className="ah-rv-row process-line" type="button" aria-expanded={open} aria-controls={id}
      onClick={()=>{if(!open)setVisited(true);toggle()}} title={label}>
      {sites?.length?<SiteMarks call={call} visible={visible}/>:<Icon size={15} aria-hidden="true"/>}
      <span className={'process-label'+(working?' process-sheen':'')}>{label}</span>
      <ChevronDown className="process-chevron" size={13} aria-hidden="true"/>
    </button>
    <div id={id} className="process-fold" data-open={open} inert={!open} aria-hidden={!open}><div>
      {(visited || open) && <div className="process-detail"><dl>{details.map(([name,value])=><div key={name}>
        <dt>{name}</dt><dd>{value}</dd><CopyButton value={value} label={L('Copy '+name,'复制'+name)} L={L}/>
      </div>)}</dl></div>}
    </div></div>
  </>
}

function ProcessStep({entry,animate,...props}:StepProps & {entry:ProcessEntry;animate:boolean}) {
  // Keep the initial arrival flag across state changes and repeated snapshots of this step.
  const [arrival]=useState(animate)
  const attributes={'data-arrival':arrival||undefined}
  if(entry.kind==='tool') {
    const web=entry.call.trace?.webActivity
    const {L}=props
    const label=entry.actor==='main' ? L('Main agent','主 Agent')
      : entry.actor?.name || (entry.actor && L('Agent '+entry.actor.number,'智能体 '+entry.actor.number))
    return <li {...attributes} className="ah-rv-row-wrap">{web
      ? <WebActivityStep activity={web} call={entry.call} visible={props.visible} actor={label} open={props.open} toggle={props.toggle} L={L}/>
      : <ToolStep {...props} call={entry.call}/>}</li>
  }
  if(entry.kind==='agents')
    return <li {...attributes}><AgentCreation entry={entry} L={props.L}/></li>
  return <li {...attributes} className="process-commentary" data-message-id={entry.key}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{entry.text}</ReactMarkdown>
  </li>
}

export function ThinkingActivityCard({entries,L,actor,conversation,runId,running,startedAt,endedAt,animateSince}:{
  entries:ProcessEntry[]; L:Localize; actor:(id:string)=>string; animateSince:number
  conversation:string; runId:string; running:boolean; startedAt:number; endedAt?:number
}) {
  const key=conversation+':'+runId
  const [choice,setChoice]=useConversationSetting<{running:boolean;open:boolean}|undefined>(key,'process-fold',()=>undefined)
  const [step,setStep]=useConversationSetting<string|undefined>(key,'process-detail',()=>undefined)
  const expanded=choice?.running===running ? choice.open : running
  const [visited,setVisited]=useState(false)
  useEffect(()=>{if(expanded)setVisited(true)},[expanded])
  const id=useId()
  if(!entries.length)return running?<div className="turn-process"><span className="process-sheen">{L('Thinking','正在思考')}</span></div>:null
  const seconds=Math.max(0,Math.round(((endedAt??startedAt)-startedAt)/1000))
  const elapsed=seconds>=60?L(Math.floor(seconds/60)+'m '+seconds%60+'s',Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'):L(seconds+'s',seconds+' 秒')
  const title=running?L('Activity','执行过程'):L('Worked for '+elapsed,'用时 '+elapsed)
  return <section className="turn-process ah-thinking-compact">
    <button type="button" className="process-heading ah-thinking-head" aria-expanded={expanded} aria-controls={id}
      onClick={()=>setChoice({running,open:!expanded})}>{title}<ChevronRight size={13} className="process-chevron" aria-hidden="true"/></button>
    <div id={id} className="process-fold process-overview" data-open={expanded} inert={!expanded} aria-hidden={!expanded}><div>
      {(expanded || visited) && <ol className="process-list">{entries.map(entry=>
        <ProcessStep key={entry.key} entry={entry} animate={running && expanded && entry.at>=animateSince} visible={expanded}
          open={step===entry.key} toggle={()=>setStep(step===entry.key?undefined:entry.key)} actor={actor} L={L}/>
      )}</ol>}
    </div></div>
  </section>
}
