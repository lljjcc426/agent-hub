import { useEffect, useId, useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Code2, FilePenLine, FolderOpen, GitFork, Globe, ListChecks, Plug, Search, TerminalSquare, Wrench } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ProcessEntry } from '../turn-process.ts';
import { AgentCreation, SiteMarks } from '../process-marks.tsx';
import type { ChatSessions } from '../../../src/chat.ts';
import { CopyButton } from '../copy-button.tsx';
import { loadCommandHistory } from './CommandHistory.tsx';
import { useConversationSetting } from '../use-conversation-state.ts';
import type { Localize } from '../composer-commands.tsx';
import { toolLabel, toolStatus } from '../tool-trace.tsx';
import './tool-activity.css';

type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];

function timeFormatters(lang: string) {
  const unit = (unit: 'millisecond' | 'second') => new Intl.NumberFormat(lang, {
    style: 'unit', unit, unitDisplay: 'narrow', maximumFractionDigits: 1,
  });
  const milliseconds = unit('millisecond');
  const seconds = unit('second');
  return { duration: (ms: number) => ms < 1000 ? milliseconds.format(ms) : seconds.format(ms / 1000) };
}

function callReceipt(call: ChatCall, L: Localize) {
  if (call.permission) return toolStatus(call, L);
  if (call.receipt && call.receipt.kind !== 'shell') {
    const {kind, count} = call.receipt;
    if (kind === 'files') return L(`Returned ${count} file paths on this page.`, `本页返回 ${count} 个文件路径。`);
    if (kind === 'matches') return L(`Returned ${count} matches on this page.`, `本页找到 ${count} 个匹配位置。`);
    if (kind === 'bytes') return L(`Read ${count} bytes.`, `读取了 ${count} 字节。`);
  }
  if (call.state === 'failed') return L('The tool reported a failure.', '工具调用失败。');
  if (call.state === 'interrupted') return L('The call ended before a result was recorded.', '调用中断，未收到结果。');
  if (call.state === 'running') return L('Waiting for the tool to return.', '正在等待工具返回。');
  return L('The tool returned successfully.', '工具调用成功。');
}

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

function ShellDetails({conversation, jobId, L}: {conversation:string; jobId:string; L:Localize}) {
  const [job, setJob] = useState<Awaited<ReturnType<typeof loadCommandHistory>>['selected']>();
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void loadCommandHistory(conversation,{jobId,offset},controller.signal).then(result => {
      if (!controller.signal.aborted) setJob(result.selected);
    }, () => { if (!controller.signal.aborted) setJob(null); });
    return () => controller.abort();
  }, [conversation, jobId, offset]);
  if (job === undefined) return <p role="status">{L('Loading command…','正在读取命令…')}</p>;
  if (!job) return <p role="status">{L('Command details unavailable.','暂时无法读取命令详情。')}</p>;
  return <section className="ah-rv-shell" aria-label={L('Command details','命令详情')}>
    <div className="ah-rv-shell-heading"><TerminalSquare size={13} aria-hidden="true"/><span>{L('Shell','终端')}</span>
      {typeof job.exitCode==='number' && <span>{L('Exit code ','退出码 ')+job.exitCode}</span>}
    </div>
    <pre className="ah-rv-shell-command">$ {job.command}</pre>
    {(job.output || job.error) && <pre className="ah-rv-shell-output" tabIndex={0}>{[job.output,job.error].filter(Boolean).join('\n')}</pre>}
    {(job.offset>0 || job.nextOffset!==null) && <nav className="ah-rv-shell-pages">
      <button type="button" disabled={!job.offset} onClick={()=>setOffset(0)}>{L('First output page','输出首页')}</button>
      <button type="button" disabled={job.nextOffset===null} onClick={()=>setOffset(job.nextOffset!)}>{L('Next output page','下一页输出')}</button>
    </nav>}
  </section>;
}

function toolDetails(call: ChatCall, actor: (id: string) => string, time: ReturnType<typeof timeFormatters>, L: Localize) {
  const details: [string, string][] = [[L('Tool', '工具'), call.name]];
  if (call.trace?.label && call.receipt?.kind !== 'shell') {
    details.push([call.trace.kind === 'command' ? L('Command', '命令') : L('Target', '目标'), call.trace.label]);
  }
  if (call.target) details.push([L('Recipient', '接收方'), actor(call.target)]);
  details.push([L('Receipt', '调用回执'), callReceipt(call, L)]);
  if (call.webBatch?.items.length) {
    const pages = call.webBatch.items.map((page, index) => {
      const outcome = page.reused ? L('Reused', '已复用') : page.status === 'completed' ? L('Fetched', '已获取') :
        page.status === 'skipped' ? L('Skipped', '已跳过') : L('Fetch failed', '获取失败');
      return [L('Page ' + (index + 1), '网页 ' + (index + 1)), outcome, page.httpStatus && 'HTTP ' + page.httpStatus,
        time.duration(page.endedAt - page.startedAt)].filter(Boolean).join(' · ');
    });
    details.push([L('Page results', '抓取结果'), pages.join('\n')]);
  }
  return details;
}

interface StepProps {
  entry: Extract<ProcessEntry,{kind:'tool'}>
  open: boolean
  visible: boolean
  toggle: () => void
  time: ReturnType<typeof timeFormatters>
  actor: (id:string)=>string
  L: Localize
}

function ToolStep({entry:{call},open,visible,toggle,time,actor,L}:StepProps) {
  const id=useId(), working=call.state==='running', failed=call.state==='failed'||call.state==='interrupted'
  const [visited,setVisited]=useState(false)
  const sites=call.trace?.sites
  const action=call.kind!=='tool' ? call.status!.label : call.trace?.kind==='website'
    ? (call.name==='browser_control'||call.name==='workspace_browser'
      ? L(working?'Opening':'Opened',working?'正在打开':'已打开') : L(working?'Searching':'Searched',working?'正在搜索':'已搜索'))
    : call.trace?.kind==='command' ? L(working?'Running':'Ran',working?'正在运行':'已运行')
    : call.trace?.kind==='read' ? L(working?'Reading':'Read',working?'正在读取':'已读取')
    : call.trace?.kind==='search' ? L(working?'Searching':'Searched',working?'正在搜索':'已搜索')
    : toolLabel(call,L)
  const target=sites?.join(L(', ','、')) || call.trace?.label || (call.target && actor(call.target)) || (call.workerId && actor(call.workerId))
  const label=[action,target].filter(Boolean).join(' ')
  const Icon=operationIcon(call)
  const details:[string,string][]=call.kind==='tool'?toolDetails(call,actor,time,L):[[L('Activity','活动'),call.status!.label]]
  if(sites?.length)details.push([L('Sites','站点'),sites.join('\n')])
  const error=failed?L(call.state==='interrupted'?'Interrupted':'Failed',call.state==='interrupted'?'已中断':'失败'):undefined
  return <li className="ah-rv-row-wrap">
    <button className="ah-rv-row process-line" type="button" aria-expanded={open} aria-controls={id}
      onClick={()=>{if(!open)setVisited(true);toggle()}} title={label}>
      {sites?.length?<SiteMarks call={call} visible={visible}/>:<Icon size={15} aria-hidden="true"/>}
      <span className={'process-label'+(working?' process-sheen':'')}>{label}</span>
      {(error || call.permission) && <small>{error??toolStatus(call,L)}</small>}
      <ChevronDown className="process-chevron" size={13} aria-hidden="true"/>
    </button>
    <div id={id} className="process-fold" data-open={open} inert={!open} aria-hidden={!open}><div>
      {(visited || open) && <div className="process-detail"><dl>{details.map(([name,value])=><div key={name}>
        <dt>{name}</dt><dd>{value}</dd><CopyButton value={value} label={L('Copy '+name,'复制'+name)} L={L}/>
      </div>)}</dl>
      {(visited || visible && open) && call.receipt?.kind==='shell' && <ShellDetails conversation={call.conversationId} jobId={call.receipt.jobId} L={L}/>}
      </div>}
    </div></div>
  </li>
}

export function ThinkingActivityCard({entries,L,lang,actor,conversation,runId,running,startedAt,endedAt}:{
  entries:ProcessEntry[]; L:Localize; lang:string; actor:(id:string)=>string
  conversation:string; runId:string; running:boolean; startedAt:number; endedAt?:number
}) {
  const key=conversation+':'+runId
  const [choice,setChoice]=useConversationSetting<{running:boolean;open:boolean}|undefined>(key,'process-fold',()=>undefined)
  const [step,setStep]=useConversationSetting<string|undefined>(key,'process-detail',()=>undefined)
  const expanded=choice?.running===running ? choice.open : running
  const [visited,setVisited]=useState(false)
  useEffect(()=>{if(expanded)setVisited(true)},[expanded])
  const id=useId(), time=useMemo(()=>timeFormatters(lang),[lang])
  if(!entries.length)return running?<div className="turn-process"><span className="process-sheen">{L('Thinking','正在思考')}</span></div>:null
  const seconds=Math.max(0,Math.round(((endedAt??startedAt)-startedAt)/1000))
  const elapsed=seconds>=60?L(Math.floor(seconds/60)+'m '+seconds%60+'s',Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'):L(seconds+'s',seconds+' 秒')
  const title=running?L('Activity','执行过程'):L('Worked for '+elapsed,'用时 '+elapsed)
  return <section className="turn-process ah-thinking-compact">
    <button type="button" className="process-heading ah-thinking-head" aria-expanded={expanded} aria-controls={id}
      onClick={()=>setChoice({running,open:!expanded})}>{title}<ChevronRight size={13} className="process-chevron" aria-hidden="true"/></button>
    <div id={id} className="process-fold process-overview" data-open={expanded} inert={!expanded} aria-hidden={!expanded}><div>
      {(expanded || visited) && <ol className="process-list">{entries.map(entry=>entry.kind==='tool'?
        <ToolStep key={entry.key} entry={entry} visible={expanded} open={step===entry.key} toggle={()=>setStep(step===entry.key?undefined:entry.key)} time={time} actor={actor} L={L}/>:
        entry.kind==='agents'?<li key={entry.key}><AgentCreation entry={entry} L={L}/></li>:
        <li key={entry.key} className="process-commentary" data-message-id={entry.key}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{entry.text}</ReactMarkdown></li>
      )}</ol>}
    </div></div>
  </section>
}
