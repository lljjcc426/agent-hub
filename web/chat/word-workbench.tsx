import { useEffect, useState } from 'react';
import type { WordPreview } from '../../src/connected-apps/word-preview.ts';
import type { Localize } from './composer-commands.tsx';

export type WordPreviewSummary = Omit<WordPreview, 'edits'>;

export function WordWorkbench({ conversation, summary, L }: {
  conversation: string;
  summary: WordPreviewSummary;
  L: Localize;
}) {
  const path = '/api/chat/conversations/' + conversation + '/workbench/word/' + summary.attachmentId;
  const query = new URLSearchParams({ operation: summary.key });
  const detailUrl = path + '?' + query;
  if (summary.phase !== 'applied') query.set('view','original');
  const documentUrl = path + '/document?' + query;
  const [detail,setDetail] = useState<{ url:string; value:WordPreview }>();
  const [document,setDocument] = useState<{ url:string; html?:string }>();
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    void fetch(detailUrl,{signal:controller.signal}).then(async res => {
      if (res.ok && !controller.signal.aborted) {
        const value = await res.json() as WordPreview;
        if (!controller.signal.aborted) setDetail({ url:detailUrl, value });
      }
    }).catch(()=>{});
    return () => controller.abort();
  },[detailUrl]);
  useEffect(()=>{
    const controller = new AbortController();
    void fetch(documentUrl,{signal:controller.signal}).then(async res => {
      const html = res.ok ? await res.text() : undefined;
      if (!controller.signal.aborted) setDocument({ url:documentUrl, html });
    }).catch(()=>{
      if (!controller.signal.aborted) setDocument({ url:documentUrl });
    });
    return () => controller.abort();
  },[documentUrl,retry]);
  const status = summary.phase === 'applied'
    ? L('Changes applied','已更新为修改后的文档')
    : summary.phase === 'applying'
      ? L('Preview · changes pending','拟改预览 · 正在应用')
      : L('Batch failed · original document','批次失败 · 显示原文档');
  const edits = detail?.url === detailUrl ? detail.value.edits : [];
  const result = document?.url === documentUrl ? document : undefined;
  const delivery = summary.phase === 'applied' && summary.deliveryId;
  return <div className="bench-word">
    <div className="bench-word-toolbar">
      <span role="status">{status}</span>
      {delivery && <a href={'/api/chat/conversations/'+conversation+'/deliveries/'+delivery}>
        {L('Download Word','下载 Word')}
      </a>}
    </div>
    {summary.phase !== 'applied' && !!edits.length && <details open className="bench-word-edits">
      <summary>{L('Proposed edits','拟改内容')} · {edits.length}</summary>
      <ol>{edits.map(edit => <li key={edit.target}>
        <del>{edit.oldText}</del><ins>{edit.newText}</ins>
      </li>)}</ol>
    </details>}
    {result?.html ? <iframe sandbox="" className="bench-word-frame" title={summary.name} srcDoc={result.html}/>
      : result ? <div className="bench-reader-idle" role="alert">
        <span>{L('Word preview unavailable','无法预览 Word 文档')}</span>
        <button type="button" onClick={()=>{setDocument(undefined);setRetry(n=>n+1)}}>{L('Retry','重试')}</button>
      </div> : <div className="bench-reader-idle" role="status">{L('Loading Word preview…','正在加载 Word 预览…')}</div>}
  </div>;
}
