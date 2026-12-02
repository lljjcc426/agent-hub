import { useId, useMemo, useState } from 'react';
import { ChevronDown, FilePenLine, FileSearch, FileText, FolderOpen, GitFork, Globe, ListChecks, SquareTerminal, Wrench } from 'lucide-react';
import type { ChatSessions } from '../../../src/chat.ts';
import { ToolCallCard, type CallEntry } from '../../ui/agent-team.tsx';
import { activeCallDuration } from '../companion-state.ts';
import type { Localize } from '../composer-commands.tsx';
import { toolLabel, toolStatus } from '../tool-trace.tsx';
import './tool-activity.css';

type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];

function toolIcon(call: ChatCall) {
  if (call.trace?.kind === 'search' || call.name === 'direct_search') return FileSearch;
  if (call.trace?.kind === 'read' || call.name === 'direct_read' || call.name === 'router_read') return FileText;
  if (call.trace?.kind === 'command' || call.name === 'superagent_shell') return SquareTerminal;
  if (call.name === 'direct_list') return FolderOpen;
  if (call.name === 'direct_edit' || call.name === 'direct_propose') return FilePenLine;
  if (call.name === 'direct_delegate' || call.name === 'worker_manage') return GitFork;
  if (call.webBatch || call.name.includes('browser') || call.name.startsWith('opencode/web')) return Globe;
  return Wrench;
}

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

function toolEntry(call: ChatCall, actor: (id: string) => string, time: ReturnType<typeof timeFormatters>, L: Localize): CallEntry {
  const Icon = toolIcon(call);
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
  return {
    id: call.id, name: toolLabel(call, L), icon: <Icon size={15} aria-hidden="true"/>, details,
    summary: [call.workerId && actor(call.workerId), call.trace?.kind === 'resource' && call.trace.label].filter(Boolean).join(' · '),
    status: call.state === 'running' ? 'working' : call.state === 'completed' ? 'done' : 'error',
    timestamp: time.clock.format(call.startedAt),
    elapsed: call.endedAt === undefined ? '' : time.duration(Math.max(0, call.endedAt - call.startedAt)),
  };
}

export function ThinkingActivityCard({ calls, L, lang, actor, arrival }: {
  calls: ChatCall[];
  L: Localize;
  lang: string;
  actor: (id: string) => string;
  arrival?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const contentId = useId();
  const time = useMemo(() => timeFormatters(lang), [lang]);
  const tools = calls.filter(call => call.kind === 'tool');
  const steps = calls.filter(call => call.kind === 'tool' || call.status);
  if (!steps.length) return null;

  const elapsed = activeCallDuration(tools);
  return (
    <section className="lg-glass ah-transcript-card tool-record" data-arrival={arrival}>
      <button type="button" className="tool-record-summary" aria-expanded={expanded} aria-controls={contentId}
        onClick={() => setExpanded(value => !value)}>
        <Wrench size={15} aria-hidden="true"/>
        <strong>{tools.length ? L('Tool calls', '工具调用') : L('Work log', '工作记录')}</strong>
        {tools.length > 0 && <span className="tool-record-meta">{L(tools.length + ' calls', tools.length + ' 次调用')}
          {elapsed > 0 && ' · ' + time.duration(elapsed)}</span>}
        <ChevronDown size={14} className={expanded ? 'trace-chevron is-open' : 'trace-chevron'} aria-hidden="true"/>
      </button>
      <div id={contentId} className="ah-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}>
        <div>
          <ol className="tool-record-steps">
            {steps.map(call => <li key={call.id}>{call.kind === 'tool' ?
              <ToolCallCard calls={[toolEntry(call, actor, time, L)]} showHeading={false} L={L}/> :
              <div className="tool-record-note"><ListChecks size={15} aria-hidden="true"/>
                <span>{call.workerId && <strong>{actor(call.workerId)} · </strong>}{call.status!.label}</span>
              </div>}
            </li>)}
          </ol>
        </div>
      </div>
    </section>
  );
}
