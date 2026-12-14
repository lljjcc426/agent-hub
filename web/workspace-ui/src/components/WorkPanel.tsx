import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotionConfig } from 'framer-motion';
import { AlertCircle, ChevronLeft, ChevronRight, LoaderCircle, Search, type LucideIcon } from 'lucide-react';
import { request } from '../live/api';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { RoppoButton, RoppoInput, RoppoSwitch, ROPPO_SPRING_GLIDE } from './ui/RoppoPrimitives';

export type WorkScope = { conversationId: string; version: string };

export function useWorkDate() {
  const { language } = useInterfacePreferences();
  return (value: string | number, time = false) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '—';
    return date.toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', {
      dateStyle: 'medium', timeStyle: time ? 'short' : undefined, hour12: false,
    });
  };
}

// Keep the last readable snapshot on screen. A deferred GET must never replace a newer write.
export function useWorkResource<T>(path: string | undefined, version: string, active = true) {
  const t = useUiText();
  const [data, setData] = useState<T>();
  const [failure, setFailure] = useState<'read' | 'write'>();
  const error = failure === 'read' ? t('暂时无法读取，请重试。')
    : failure === 'write' ? t('未能确认更改，请核对最新状态后重试。') : '';
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);

  // Revalidate visible data on return without polling or disturbing the selection.
  useEffect(() => {
    if (!active || !path) return;
    function resume() {
      if (document.visibilityState === 'visible') setRevision(n => n + 1);
    }
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [active, path]);

  useEffect(() => {
    if (!path) {
      setData(undefined);
      setFailure(undefined);
      return;
    }
    if (pending || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    request<T>(path, { signal }).then(next => {
      if (signal.aborted) return;
      setData(next);
      setFailure(previous => previous === 'read' ? undefined : previous);
    }).catch(() => {
      if (!signal.aborted) setFailure(previous => previous ?? 'read');
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [active, path, version, revision, pending]);

  async function save(key: string, commit: () => Promise<T>) {
    if (pending || !data) return;
    setPending(key);
    setFailure(undefined);
    try {
      setData(await commit());
    } catch {
      setFailure('write');
    } finally {
      setPending('');
    }
  }
  return { data, pending, save, loading, error, retry: () => { setFailure(undefined); refresh(); } };
}

export function WorkNotice({ error, retry }: { error: string; retry?: () => void }) {
  const t = useUiText();
  return <div className="work-notice" role="alert">
    <AlertCircle size={16} aria-hidden /><span>{error}</span>
    {retry && <RoppoButton variant="outline" onClick={retry}>{t('重试')}</RoppoButton>}
  </div>;
}

export function WorkEmpty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="work-empty">
    <Icon size={30} strokeWidth={1.5} aria-hidden />
    <h3>{title}</h3>
    {children && <p>{children}</p>}
  </div>;
}

export function WorkSetting({ label, description, checked, disabled, onChange }: {
  label: string; description: string; checked: boolean; disabled: boolean; onChange: () => void;
}) {
  return <label className="work-setting">
    <span><strong>{label}</strong><span>{description}</span></span>
    <RoppoSwitch ariaLabel={label} checked={checked} disabled={disabled} onChange={onChange} />
  </label>;
}

export function useModalFocus() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}

export function WorkConfirm({ title, children, action, cancelLabel, onCancel, onConfirm }: {
  cancelLabel?: string; title: string; children: ReactNode; action: string; onCancel: () => void; onConfirm: () => void;
}) {
  const ref = useModalFocus();
  const id = useId();
  const reduced = useReducedMotionConfig();
  const t = useUiText();
  return <dialog ref={ref} className="work-confirm" aria-modal="true" aria-labelledby={id} aria-describedby={id + '-description'}
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <motion.div initial={reduced ? false : { opacity: .6, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={ROPPO_SPRING_GLIDE}>
      <h3 id={id}>{title}</h3>
      <p id={id + '-description'}>{children}</p>
      <div className="work-confirm-actions">
        <RoppoButton variant="outline" onClick={onCancel}>{cancelLabel ?? t('取消')}</RoppoButton>
        <RoppoButton variant="danger" onClick={onConfirm}>{action}</RoppoButton>
      </div>
    </motion.div>
  </dialog>;
}

type WorkListProps<T> = {
  title: string;
  items: T[];
  openItem?: { id: string };
  getId: (item: T) => string;
  getTitle: (item: T) => string;
  getMeta: (item: T) => ReactNode;
  getSearch: (item: T) => string;
  resource: Pick<ReturnType<typeof useWorkResource>, 'loading' | 'error' | 'retry' | 'pending' | 'data'>;
  paused?: string;
  openSettings: () => void;
  empty: ReactNode;
  children: (item: T) => ReactNode;
};

export function WorkList<T>({ title, items, openItem, getId, getTitle, getMeta, getSearch, resource, paused, openSettings, empty, children }: WorkListProps<T>) {
  const t = useUiText();
  const reduced = useReducedMotionConfig();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [reading, setReading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const id = useId();
  const { data, error, loading, retry } = resource;
  const term = query.trim().toLocaleLowerCase();
  const matches = term ? items.filter(item => getSearch(item).toLocaleLowerCase().includes(term)) : items;
  const current = matches.find(item => getId(item) === selected) ?? matches[0];
  const readingDetail = !!current && reading && getId(current) === selected;
  const hasSearch = items.length > 5 || !!query;

  useLayoutEffect(() => {
    if (!openItem) return;
    setQuery('');
    setSelected(openItem.id);
    setReading(true);
    const frame = requestAnimationFrame(() => {
      const entry = list.current?.querySelector<HTMLButtonElement>('[aria-current=true]');
      entry?.scrollIntoView({ block: 'nearest' });
      if (back.current?.offsetWidth) back.current.querySelector('button')?.focus({ preventScroll: true });
      else entry?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [openItem]);

  useLayoutEffect(() => {
    if (reading && !readingDetail) setReading(false);
    if (!readingDetail || !back.current?.offsetWidth) return;
    const frame = requestAnimationFrame(() => back.current?.querySelector('button')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [reading, readingDetail]);

  function returnToList() {
    setReading(false);
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-current=true]')?.focus({ preventScroll: true }));
  }

  return <div className="work-stack">
    {error && <WorkNotice error={error} retry={retry} />}
    {paused && <div className="work-paused">
      <button type="button" onClick={openSettings}>{paused}<ChevronRight size={14} aria-hidden /></button>
    </div>}
    {!data ? (loading && <div className="work-loading" role="status">
      <LoaderCircle className="work-spin" size={18} aria-hidden />{t('正在加载…')}
    </div>) : !items.length ? (
      <section className="work-zero clean-scroll">{empty}</section>
    ) : <div className="work-columns" data-detail={readingDetail}>
      <aside className="work-list" aria-label={title}>
        <div className="work-list-head">
          <h3>{title} <span>{matches.length}</span></h3>
        </div>
        {hasSearch && <div className="work-search">
          <RoppoInput prefixIcon={<Search size={15} />} value={query} clearLabel={t('清空输入')} placeholder={t('搜索内容')}
            inputProps={{ 'aria-label': t('搜索内容') }} onChange={value => {
              setQuery(value);
              setReading(false);
              if (list.current) list.current.scrollTop = 0;
            }} />
        </div>}
        <motion.div ref={list} layoutScroll className="work-entries clean-scroll">
          {matches.map(item => {
            const key = getId(item);
            const active = key === getId(current);
            return <button key={key} type="button" className="work-entry" aria-current={active}
              onClick={() => { setSelected(key); setReading(true); }}>
              {active && <motion.span className="work-selection" aria-hidden
                layoutId={reduced ? undefined : id} transition={ROPPO_SPRING_GLIDE} />}
              <span className="work-entry-text">
                <span className="work-entry-title">{getTitle(item)}</span>
                <span className="work-meta">{getMeta(item)}</span>
              </span>
              <ChevronRight className="work-next" size={16} aria-hidden />
            </button>;
          })}
          {!matches.length && <div className="work-list-empty">{t('没有匹配的内容')}</div>}
        </motion.div>
      </aside>
      <section className="work-reader">
        {current ? <>
          <div ref={back} className="work-back">
            <RoppoButton variant="ghost" icon={<ChevronLeft size={16} />} onClick={returnToList}>{title}</RoppoButton>
          </div>
          <motion.div className="work-record" key={getId(current)}
            initial={reduced ? false : { opacity: .52, x: 8 }} animate={{ opacity: 1, x: 0 }}
            transition={{ duration: .19, ease: [0.2, 0.8, 0.2, 1] }}>
            {children(current)}
          </motion.div>
        </> : <WorkEmpty icon={Search} title={t('没有匹配的内容')}>{t('换个关键词试试。')}</WorkEmpty>}
      </section>
    </div>}
  </div>;
}

export function WorkDetail({ title, meta, children, actions }: {
  title: string; meta: ReactNode; children: ReactNode; actions?: ReactNode;
}) {
  return <>
    <article className="work-article clean-scroll" tabIndex={0}>
      <h2>{title}</h2>
      <div className="work-meta" aria-live="polite">{meta}</div>
      {children}
    </article>
    {actions && <footer className="work-actions">{actions}</footer>}
  </>;
}

export function WorkField({ label, children }: { label: string; children: ReactNode }) {
  return children ? <div className="work-field"><h3>{label}</h3><div>{children}</div></div> : null;
}
