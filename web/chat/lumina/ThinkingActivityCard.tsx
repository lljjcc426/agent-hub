import { useEffect, useId, useMemo, useState } from 'react';
import { Check, ChevronDown, ListChecks, Loader2, TriangleAlert } from 'lucide-react';
import type { ChatSessions } from '../../../src/chat.ts';
import { CopyButton } from '../copy-button.tsx';
import { useSpotlight } from './use-spotlight.ts';
import { activeCallDuration } from '../companion-state.ts';
import type { Localize } from '../composer-commands.tsx';
import { toolLabel, toolStatus } from '../tool-trace.tsx';
import './tool-activity.css';

type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];

function timeFormatters(lang: string) {
  const clock = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const unit = (unit: 'millisecond' | 'second') => new Intl.NumberFormat(lang, {
    style: 'unit', unit, unitDisplay: 'narrow', maximumFractionDigits: 1,
  });
  const milliseconds = unit('millisecond');
  const seconds = unit('second');
  return { clock, duration: (ms: number) => ms < 1000 ? milliseconds.format(ms) : seconds.format(ms / 1000) };
}

function callReceipt(call: ChatCall, L: Localize) {
  if (call.permission) return toolStatus(call, L);
  if (call.receipt) {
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

function toolDetails(call: ChatCall, actor: (id: string) => string, time: ReturnType<typeof timeFormatters>, L: Localize) {
  const details: [string, string][] = [[L('Tool', '工具'), call.name]];
  if (call.trace?.label) {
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

export function ThinkingActivityCard({ calls, L, lang, actor, arrival }: {
  calls: ChatCall[];
  L: Localize;
  lang: string;
  actor: (id: string) => string;
  arrival?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const [openStep, setOpenStep] = useState<string>();
  const contentId = useId();
  const time = useMemo(() => timeFormatters(lang), [lang]);
  const spotlight = useSpotlight();
  const steps = calls.filter(call => call.kind === 'tool' || call.status);
  const running = steps.some(call => call.state === 'running');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!steps.length) return null;
  const elapsed = activeCallDuration(steps, now);
  const title = running ? L('Running', '正在执行') : L('Execution trace', '执行轨迹');
  return <section className={'lg-glass lg-spotlight km-sheen-host ah-transcript-card ah-thinking-compact tool-record' + (running ? ' ah-glass-elevated' : '')}
    data-arrival={arrival} {...spotlight}>
    {running && <span className="km-sheen-beam" aria-hidden="true"/>}
    <button type="button" className="ah-thinking-head tool-record-summary" aria-expanded={expanded} aria-controls={contentId}
      onClick={() => setExpanded(value => !value)}>
      <span className={'rv-thought-pulse' + (running ? ' is-running' : '')} aria-hidden="true"><i/><i/><i/></span>
      <span className="ah-thinking-title">{title} · {L(steps.length + (steps.length === 1 ? ' step' : ' steps'), steps.length + ' 步')}</span>
      <span className="ah-thinking-elapsed">{time.duration(elapsed)}</span>
      <ChevronDown size={13} className={'trace-chevron' + (expanded ? ' is-open' : '')} aria-hidden="true"/>
    </button>
    <div id={contentId} className="ah-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}><div>
      <ol className="ah-rv-steps ah-rv-steps-compact">{steps.map(call => {
        const tool = call.kind === 'tool';
        const working = call.state === 'running';
        const failed = call.state === 'failed' || call.state === 'interrupted';
        const open = openStep === call.id;
        const action = tool ? toolLabel(call, L) : call.status!.label;
        const target = call.trace?.label || (call.target && actor(call.target)) || (call.workerId && actor(call.workerId));
        const Icon = working ? Loader2 : failed ? TriangleAlert : tool ? Check : ListChecks;
        const detailId = contentId + '-' + call.id;
        const details: [string, string][] = tool ? toolDetails(call, actor, time, L) : [[L('Activity', '活动'), call.status!.label]];
        return <li className={'ah-rv-row-wrap' + (open ? ' is-open' : '')} key={call.id}>
          <button type="button" className={'ah-rv-row' + (working ? ' is-working' : '')}
            aria-expanded={open} aria-controls={detailId} onClick={() => setOpenStep(open ? undefined : call.id)}>
            <span className={'ah-rv-icon ' + (working ? 'is-running' : failed ? 'is-failed' : 'is-done')} aria-label={toolStatus(call,L)}>
              <Icon size={12} className={working ? 'spin-icon' : ''} aria-hidden="true"/></span>
            <span className="ah-rv-action" title={action}>{action}</span><span className="ah-rv-target" title={target || undefined}>{target}</span>
            <span className={'ah-rv-dur' + (working ? ' is-running' : '')} title={time.clock.format(call.startedAt)}>
              {working || call.endedAt != null ? time.duration(Math.max(0, (call.endedAt ?? now) - call.startedAt)) : '—'}</span>
          </button>
          <div id={detailId} className="ah-fold" data-open={open} inert={!open} aria-hidden={!open}><div>
            <div className="ah-rv-detail"><dl>{details.map(([name,value]) => <div key={name}><dt>{name}</dt><dd><pre>{value}</pre></dd>
              <CopyButton value={value} label={L('Copy ' + name.toLowerCase(),'复制' + name)} L={L}/></div>)}</dl></div>
          </div></div>
        </li>;
      })}</ol>
    </div></div>
  </section>;
}
