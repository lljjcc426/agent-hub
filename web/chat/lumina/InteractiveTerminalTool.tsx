import { useEffect, useState } from 'react';
import { RefreshCw, TerminalSquare } from 'lucide-react';
import type { ChatSessions } from '../../../src/chat.ts';
import type { Localize } from '../composer-commands.tsx';
import { WorkTerminal, type WorkFile } from '../workbench-files.tsx';

type Jobs = ReturnType<ChatSessions['workbenchJobs']>;
const stateLabels = {
  starting: ['Starting', '正在启动'], running: ['Running', '运行中'], completed: ['Completed', '已完成'],
  failed: ['Failed', '失败'], cancelled: ['Cancelled', '已取消'], interrupted: ['Interrupted', '已中断'],
} as const;

export function InteractiveTerminalTool({ conversation, active, files, filesAvailable, L }: {
  conversation?: string; active: boolean; files: WorkFile[]; filesAvailable: boolean; L: Localize;
}) {
  const [page, setPage] = useState(0);
  const [jobId, setJobId] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Jobs>();
  const [failed, setFailed] = useState(false);
  const [showFiles, setShowFiles] = useState(false);

  useEffect(() => {
    if (!active || !conversation || showFiles) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), offset: String(offset) });
    if (jobId) query.set('jobId', jobId);
    setResult(undefined);
    setFailed(false);
    void fetch('/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/jobs?' + query, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const data = await response.json() as Jobs;
        if (!controller.signal.aborted) setResult(data);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, conversation, page, offset, jobId, attempt, showFiles]);

  function selectPage(next: number) {
    setPage(next);
    setJobId(undefined);
    setOffset(0);
  }
  function changeJob(id: string) {
    setJobId(id);
    setOffset(0);
  }
  function status(state: keyof typeof stateLabels) {
    const [en, zh] = stateLabels[state];
    return L(en, zh);
  }
  const selected = result?.selected;
  return (
    <section className="tl-shell" aria-label={L('Workspace terminal', '工作区终端')}>
      <header className="tl-bar">
        <div className="tl-bar-group">
          <TerminalSquare size={15} />
          <button type="button" className="lg-pill-btn" aria-pressed={!showFiles} onClick={() => setShowFiles(false)}>
            {L('Shell jobs', '命令作业')}
          </button>
          <button type="button" className="lg-pill-btn" aria-pressed={showFiles} disabled={!conversation}
            onClick={() => setShowFiles(true)}>
            {L('Browse files', '只读文件命令')}
          </button>
        </div>
        {!showFiles && <button type="button" className="lg-pill-btn" disabled={!conversation} onClick={() => setAttempt(n => n + 1)}>
          <RefreshCw size={13} /> {L('Refresh', '刷新')}
        </button>}
      </header>
      {showFiles && conversation ? (
        filesAvailable ? <WorkTerminal files={files} conversation={conversation} L={L} /> :
          <p className="bench-hint" role="status">{L('Workspace files are unavailable.', '工作区文件暂不可用。')}</p>
      ) : (
        <div className="tl-term-screen">
          <p>{L('View host command output here. To run a command, ask in chat.', '在这里查看宿主命令输出。请在对话中请求执行命令。')}</p>
          {!conversation ? <p role="status">{L('Open a conversation to view its jobs.', '打开会话以查看作业。')}</p> :
            failed ? <div role="alert">{L('Could not read shell jobs.', '未能读取命令作业。')}{jobId && (
              <button type="button" onClick={() => selectPage(0)}>{L('Back to latest jobs', '返回最新作业')}</button>
            )}</div> :
            !result ? <p role="status">{L('Reading shell jobs…', '正在读取命令作业…')}</p> :
            <>
              {result.jobs.length > 0 ? (
                <label>{L('Command', '命令')}{' '}
                  <select aria-label={L('Select shell job', '选择命令作业')} value={selected?.id ?? ''}
                    onChange={event => changeJob(event.target.value)}>
                    {selected && !result.jobs.some(job => job.id === selected.id) && <option value={selected.id}>{selected.command || selected.id}</option>}
                    {result.jobs.map(job => <option key={job.id} value={job.id}>{job.command || job.id} · {status(job.state)}</option>)}
                  </select>
                </label>
              ) : <p role="status">{L('No recorded shell jobs.', '没有已记录的命令作业。')}</p>}
              {(page > 0 || result.hasMore) && <div className="tl-bar-group">
                <button type="button" disabled={!page} onClick={() => selectPage(page - 1)}>{L('Newer jobs', '较新作业')}</button>
                <button type="button" disabled={!result.hasMore} onClick={() => selectPage(page + 1)}>{L('Older jobs', '较早作业')}</button>
              </div>}
              {selected && <div className="tl-term-entry">
                <pre className="tl-term-out">{selected.command}</pre>
                <span>{status(selected.state)}{typeof selected.exitCode === 'number' && ' · ' + L('Exit code ', '退出码 ') + selected.exitCode}</span>
                {selected.error && <pre className="tl-term-out is-err">{selected.error}</pre>}
                <pre className="tl-term-out">{selected.output || L('No retained output.', '暂无已保存的输出。')}</pre>
                {(selected.offset > 0 || selected.nextOffset !== null) && <div className="tl-bar-group">
                  <button type="button" disabled={!selected.offset} onClick={() => { setJobId(selected.id); setOffset(0); }}>{L('First output page', '输出首页')}</button>
                  <button type="button" disabled={selected.nextOffset === null} onClick={() => { setJobId(selected.id); setOffset(selected.nextOffset!); }}>{L('Next output page', '下一页输出')}</button>
                </div>}
              </div>}
            </>}
        </div>
      )}
    </section>
  );
}
