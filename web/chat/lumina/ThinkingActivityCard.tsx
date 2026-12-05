import { useEffect, useId, useMemo, useState } from 'react';
import { BookOpen, Check, ChevronDown, Code2, FilePenLine, FolderOpen, GitFork, Globe, ListChecks, Loader2, Plug, Search, TerminalSquare, TriangleAlert, Wrench } from 'lucide-react';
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

export function ThinkingActivityCard({ calls, L, lang, actor, arrival, conversation, runId, running, startedAt, endedAt }: {
  calls: ChatCall[];
  L: Localize;
  lang: string;
  actor: (id: string) => string;
  arrival?: boolean;
  conversation: string;
  runId: string;
  running: boolean;
  startedAt: number;
  endedAt?: number;
}) {
  const [expanded, setExpanded] = useConversationSetting(conversation,'thinking:'+runId,() => true);
  const [openStep, setOpenStep] = useConversationSetting<string|undefined>(conversation,'thinking-step:'+runId,() => undefined);
  const contentId = useId();
  const time = useMemo(() => timeFormatters(lang), [lang]);
  const steps = useMemo(() => calls.filter(call => call.kind === 'tool' || call.status), [calls]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!running && !steps.length) return null;
  const elapsed = Math.max(0, (running ? now : endedAt ?? startedAt) - startedAt);
  const title = running ? L('Thinking', '正在思考') : L('Thinking activity', '思考过程');
  return <section className={'lg-glass km-sheen-host ah-transcript-card ah-thinking-compact tool-record' + (running ? ' ah-glass-elevated' : '')}
    data-arrival={arrival} data-thinking={running || undefined}>
    {running && <span className="km-sheen-beam" aria-hidden="true"/>}
    <button type="button" className="ah-thinking-head tool-record-summary" aria-expanded={steps.length ? expanded : undefined} aria-controls={contentId}
      aria-disabled={!steps.length || undefined}
      onClick={() => {if (steps.length) setExpanded(value => !value);}}>
      <span className={'rv-thought-pulse' + (running ? ' is-running' : '')} aria-hidden="true"><i/><i/><i/></span>
      <span className="ah-thinking-title">{title}{steps.length ? ' · '+L(steps.length + (steps.length === 1 ? ' step' : ' steps'), steps.length + ' 步') : ''}</span>
      <span className="ah-thinking-elapsed">{time.duration(elapsed)}</span>
      {!!steps.length && <ChevronDown size={13} className={'trace-chevron' + (expanded ? ' is-open' : '')} aria-hidden="true"/>}
    </button>
    <div id={contentId} className="ah-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}><div>
      <ol className="ah-rv-steps ah-rv-steps-compact">{steps.map(call => {
        const tool = call.kind === 'tool';
        const working = call.state === 'running';
        const failed = call.state === 'failed' || call.state === 'interrupted';
        const open = openStep === call.id;
        const action = !tool ? call.status!.label : call.trace?.kind==='command' ? L('Run command','运行命令') :
          call.trace?.kind==='read' && call.trace.label ? L('Read','读取') :
          call.trace?.kind==='search' && call.trace.label ? L('Search','搜索') : toolLabel(call,L);
        const target = call.trace?.label || (call.target && actor(call.target)) || (call.workerId && actor(call.workerId));
        const Icon = operationIcon(call);
        const StateIcon = working ? Loader2 : failed ? TriangleAlert : Check;
        const status = call.permission || !failed ? toolStatus(call,L) : call.state==='interrupted' ? L('Interrupted','已中断') : L('Failed','失败');
        const detailId = contentId + '-' + call.id;
        const details: [string, string][] = tool ? toolDetails(call, actor, time, L) : [[L('Activity', '活动'), call.status!.label]];
        return <li className={'ah-rv-row-wrap' + (open ? ' is-open' : '')} key={call.id}>
          <button type="button" className={'ah-rv-row' + (working ? ' is-working' : '')}
            aria-expanded={open} aria-controls={detailId} onClick={() => setOpenStep(open ? undefined : call.id)}>
            <Icon size={14} className="ah-rv-operation" aria-hidden="true"/>
            <span className="ah-rv-action">{action}</span><span className="ah-rv-target">{target}</span>
            <span className={'ah-rv-icon ' + (working ? 'is-running' : failed ? 'is-failed' : 'is-done')} aria-label={status}>
              <StateIcon size={11} className={working ? 'spin-icon' : ''} aria-hidden="true"/></span>
            <span className={'ah-rv-dur' + (working ? ' is-running' : '')}>
              {working || call.endedAt != null ? time.duration(Math.max(0, (call.endedAt ?? now) - call.startedAt)) : '—'}</span>
            <ChevronDown size={12} className={'ah-rv-chevron trace-chevron' + (open ? ' is-open' : '')} aria-hidden="true"/>
          </button>
          <div id={detailId} className="ah-fold" data-open={open} inert={!open} aria-hidden={!open}><div>
            <div className="ah-rv-detail"><dl>{details.map(([name,value]) => <div key={name}><dt>{name}</dt><dd><pre>{value}</pre></dd>
              <CopyButton value={value} label={L('Copy ' + name.toLowerCase(),'复制' + name)} L={L}/></div>)}</dl>
              {expanded && open && call.receipt?.kind==='shell' && <ShellDetails conversation={call.conversationId} jobId={call.receipt.jobId} L={L}/>}
            </div>
          </div></div>
        </li>;
      })}</ol>
    </div></div>
  </section>;
}
