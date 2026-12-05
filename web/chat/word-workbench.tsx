import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { WordPreview } from '../../src/connected-apps/word-preview.ts';
import type { Localize } from './composer-commands.tsx';
import { getMotionPreference } from '../ui/motion.ts';

export type WordPreviewSummary = Omit<WordPreview, 'edits'>;
interface PreviewView {
  page: number;
  offset: number;
  top: number;
  left: number;
  sheet?: string;
}
interface PreviewFrame {
  url: string;
  html: string;
  ready: boolean;
  cursors?: number;
}
const liveWindowMs = 8000;

export function WordWorkbench({ conversation, summary, active: paneActive, L }: {
  conversation: string;
  summary: WordPreviewSummary;
  active?: boolean;
  L: Localize;
}) {
  const endpoint = '/api/chat/conversations/' + conversation + '/workbench/word/' + summary.attachmentId + '/document?operation=';
  const [selectedCopy, selectCopy] = useState<string>();
  const members=summary.collaborators;
  const copies=summary.shared ? [] : members?.filter(member=>member.phase==='applied'&&member.deliveryId)??[];
  const copy=copies.find(member=>member.key===selectedCopy)??copies[0];
  const original = endpoint + summary.key + '&view=original' + (members?.length ? '&group='+members.map(member=>member.key).join(',') : '');
  const finalDocument = summary.phase === 'applying' ? undefined :
    summary.phase === 'applied' ? endpoint+(summary.sharedHead??copy?.key??summary.key) : endpoint+summary.key+'&view=original&final=1';
  const live = useRef({ key: '', animate: false });
  if (live.current.key !== summary.key) {
    live.current = {
      key: summary.key,
      animate: summary.phase !== 'failed' && (summary.phase === 'applying' || Date.now() - summary.startedAt < liveWindowMs),
    };
  }
  const wantsOriginal = summary.phase !== 'failed' && (live.current.animate || !finalDocument);
  const [frames, setFrames] = useState<PreviewFrame[]>([]);
  const [shown, setShown] = useState<string>();
  const [errors, setErrors] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const elements = useRef(new Map<string, HTMLIFrameElement>());
  const views = useRef(new Map<string, PreviewView>());
  const switching = useRef<string | undefined>(undefined);
  const [followed, setFollowed] = useState<string>();
  const began = useRef<string | undefined>(undefined);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== 'null') return;
      const url = [...elements.current].find(([, frame]) => frame.contentWindow === event.source)?.[0];
      if (!url) return;
      const message = event.data;
      if (!message || !['ready', 'view', 'restored', 'followed'].includes(message.officePreview)) return;
      const value = message.value;
      if (!value || ![value.top, value.left, value.offset, value.page].every(Number.isFinite)) return;
      const view = { page:value.page, offset:value.offset, top:value.top, left:value.left,
        ...(typeof value.sheet === 'string' && { sheet:value.sheet }) };
      views.current.set(url, view);
      if (message.officePreview === 'ready') {
        setFrames(current => !current.some(frame=>frame.url===url&&!frame.ready) ? current :
          current.map(frame => frame.url === url ? { ...frame, ready:true, cursors:Number(value.cursors) || 0 } : frame));
      }
      if (message.officePreview === 'followed') setFollowed(url);
      if (message.officePreview === 'restored' && switching.current === url) {
        switching.current = undefined;
        setShown(url);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  useEffect(() => {
    if (!wantsOriginal) return;
    const controller = new AbortController();
    void fetchFrame(original, controller.signal);
    return () => controller.abort();
  }, [original, wantsOriginal, retry]);

  useEffect(() => {
    if (!finalDocument) return;
    const controller = new AbortController();
    void fetchFrame(finalDocument, controller.signal);
    return () => controller.abort();
  }, [finalDocument, retry]);

  async function fetchFrame(url: string, signal: AbortSignal) {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) throw Error('Preview unavailable');
      const html = await res.text();
      if (!signal.aborted) setFrames(current => current.some(frame => frame.url === url) ?
        current : [...current, { url, html, ready:false }]);
    } catch {
      if (!signal.aborted) setErrors(current => [...current, url]);
    }
  }

  useEffect(() => {
    const first = frames.find(frame => frame.url === original && frame.ready);
    const next = frames.find(frame => frame.url === finalDocument && frame.ready);
    if (next && shown === finalDocument) return;
    if (wantsOriginal && first && shown !== original && followed !== original && !errors.includes(original)) {
      switching.current = undefined;
      setShown(original);
      return;
    }
    if (!next) return;
    // Keep the active document visible until the replacement has decoded its images,
    // settled its page layout and acknowledged the current scroll position.
    if (wantsOriginal && !first && followed!==original && !errors.includes(original)) return;
    if (first?.cursors && followed !== original) return;
    let restoreTimeout: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const view = shown && views.current.get(shown);
      const target = elements.current.get(next.url)?.contentWindow;
      if (view && target) {
        switching.current = next.url;
        target.postMessage({ officePreview:'restore', value:view }, '*');
        restoreTimeout = setTimeout(() => {
          if (switching.current !== next.url) return;
          switching.current = undefined;
          setShown(next.url);
        }, 500);
      } else setShown(next.url);
    }, 0);
    return () => { clearTimeout(timer); clearTimeout(restoreTimeout); switching.current = undefined; };
  }, [finalDocument, errors, followed, frames, original, shown, wantsOriginal]);

  useEffect(() => {
    if (!shown || shown !== original || paneActive === false || began.current === original) return;
    const active = members && summary.phase==='applying';
    if (active && !summary.shared) return;
    if (!active) began.current = original;
    elements.current.get(original)?.contentWindow?.postMessage({
      officePreview:active ? 'presence' : 'show', reducedMotion:getMotionPreference().matches,
    }, '*');
  }, [original, paneActive, shown, members, summary.phase, summary.shared]);

  useEffect(() => {
    setFrames(current => {
      const kept = current.filter(frame => frame.url === shown || frame.url === original && (!finalDocument || shown !== finalDocument) || frame.url === finalDocument);
      return current.length === kept.length ? current : kept;
    });
    for (const key of views.current.keys())
      if (key !== original && key !== finalDocument && key !== shown) views.current.delete(key);
  }, [original, finalDocument, shown]);

  const downloadable=summary.shared && summary.deliveryId;
  const requested = finalDocument ?? original;
  const failed = errors.includes(requested);
  const waitingForFrame = frames.some(frame => frame.url === requested && !frame.ready);
  const waitingForOriginal = wantsOriginal && frames.some(frame => frame.url === original && !frame.ready);
  useEffect(() => {
    if (!waitingForFrame && !waitingForOriginal) return;
    const pending = new Set([...(waitingForFrame?[requested]:[]),...(waitingForOriginal?[original]:[])]);
    const ping = setInterval(() => {
      for (const url of pending) elements.current.get(url)?.contentWindow?.postMessage({ officePreview:'status' }, '*');
    }, 500);
    const timer = setTimeout(() => {
      setFrames(current => current.filter(frame => !pending.has(frame.url) || frame.ready));
      setErrors(current => [...current, ...pending]);
    }, 20000);
    return () => { clearInterval(ping); clearTimeout(timer); };
  }, [requested, original, waitingForFrame, waitingForOriginal]);
  return <div className="bench-word">
    {downloadable && summary.phase==='applied' && shown===finalDocument &&
      <a className="bench-word-shared-download icon-button" aria-label={L('Download Word','下载 Word')}
        title={L('Download Word','下载 Word')} href={'/api/chat/conversations/'+conversation+'/deliveries/'+downloadable} download><Download size={15}/></a>}
    {copies.length>1 && followed===original && <div className="bench-word-versions" role="group" aria-label={L('Assistant copies','助手副本')}>
      {copies.map(member=><button type="button" key={member.key} aria-pressed={copy?.key===member.key}
        onClick={()=>selectCopy(member.key)}>{member.actor}</button>)}
    </div>}
    {frames.map(frame => <iframe
      key={frame.url}
      ref={node => {
        if (node) elements.current.set(frame.url, node);
        else elements.current.delete(frame.url);
      }}
      sandbox="allow-scripts"
      className="bench-word-frame"
      data-visible={frame.url === shown}
      aria-hidden={frame.url !== shown}
      tabIndex={frame.url === shown ? 0 : -1}
      title={summary.name}
      srcDoc={frame.html}
    />)}
    {failed ? <div className={shown ? "bench-word-error" : "bench-reader-idle"} role="alert">
      <span>{L('Document preview unavailable','无法预览文档')}</span>
      <button type="button" onClick={() => { setErrors([]); setRetry(value => value + 1); }}>{L('Retry','重试')}</button>
    </div> : !shown && <div className="bench-reader-idle" role="status">{L('Loading document…','正在加载文档…')}</div>}
  </div>;
}
