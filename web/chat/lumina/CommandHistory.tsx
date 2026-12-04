import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ChatSessions } from '../../../src/chat.ts'
import type { Localize } from '../composer-commands.tsx'

type Jobs = ReturnType<ChatSessions['workbenchJobs']>
export async function loadCommandHistory(conversation: string, {page=0, offset=0, jobId}: {page?:number; offset?:number; jobId?:string}, signal: AbortSignal): Promise<Jobs> {
  const query = new URLSearchParams({page:String(page),offset:String(offset)});
  if (jobId) query.set('jobId',jobId);
  const response = await fetch('/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/jobs?' + query, {signal});
  if (!response.ok) throw Error('Command history unavailable');
  return response.json();
}
export function CommandHistory({conversation,L}:{conversation:string;L:Localize}) {
  const [page, setPage] = useState(0);
  const [jobId, setJobId] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Jobs>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!conversation) return;
    const controller = new AbortController();
    setResult(undefined);
    setFailed(false);
    void loadCommandHistory(conversation,{page,offset,jobId},controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [conversation, page, offset, jobId, attempt]);

  function selectPage(next: number) {
    setPage(next);
    setJobId(undefined);
    setOffset(0);
  }
  function changeJob(id: string) {
    setJobId(id);
    setOffset(0);
  }
  const selected=result?.selected
  return <section className="term-history" aria-label={L('Command history','命令历史')}>
    <header><strong>{L('Command history','命令历史')}</strong><button className="term-icon" title={L('Refresh history','刷新历史')} aria-label={L('Refresh history','刷新历史')} onClick={()=>setAttempt(n=>n+1)}><RefreshCw size={14}/></button></header>
    {failed ? <p role="status">{L('Could not load command history.','未能读取命令历史。')} <button onClick={()=>selectPage(0)}>{L('Return to latest','返回最近记录')}</button></p> :
      !result ? <p role="status">{L('Loading commands…','正在读取命令…')}</p> :
      !result.jobs.length ? <p>{L('No recorded commands in this chat.','此对话还没有批处理命令记录。')}</p> : <>
        <select aria-label={L('Recorded command','已记录的命令')} value={selected?.id??''} onChange={event=>changeJob(event.target.value)}>
          {selected&&!result.jobs.some(job=>job.id===selected.id)&&<option value={selected.id}>{selected.command||L('Command','命令')}</option>}
          {result.jobs.map(job=><option key={job.id} value={job.id}>{job.command||L('Command','命令')}</option>)}
        </select>
        {(page>0||result.hasMore)&&<nav><button disabled={!page} onClick={()=>selectPage(page-1)}>{L('Newer commands','较新命令')}</button><button disabled={!result.hasMore} onClick={()=>selectPage(page+1)}>{L('Older commands','较早命令')}</button></nav>}
        {selected&&<><pre className="term-history-command">{selected.command}</pre>
          {selected.error&&<pre>{selected.error}</pre>}
          <pre>{selected.output||L('No output recorded.','没有已记录的输出。')}</pre>
          {typeof selected.exitCode==='number'&&<small>{L('Exit code ','退出码 ')+selected.exitCode}</small>}
          {(selected.offset>0||selected.nextOffset!==null)&&<nav><button disabled={!selected.offset} onClick={()=>{setJobId(selected.id);setOffset(0)}}>{L('First output page','输出首页')}</button><button disabled={selected.nextOffset===null} onClick={()=>{setJobId(selected.id);setOffset(selected.nextOffset!)}}>{L('Next output page','下一页输出')}</button></nav>}
        </>}
      </>}
  </section>
}
