import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, GitCommitHorizontal, List, SlidersHorizontal, X } from 'lucide-react'
import CommitTrailPanel, { type GetCommitHistory } from './commit-trail-panel.tsx'
import type { Localize } from './composer-commands.tsx'

export type DirectSidebarTab = 'tools' | 'threads'

export function DirectSidebar({active, tab, setTab, close, focusOnOpen, tools, threads, links, L}: {
  active: boolean
  tab: DirectSidebarTab
  setTab: (tab: DirectSidebarTab) => void
  close: () => void
  focusOnOpen: boolean
  tools: ReactNode
  threads: ReactNode
  links: ReactNode
  L: Localize
}) {
  const prefix = useId()
  const closeButton = useRef<HTMLButtonElement>(null)
  const wasActive=useRef(false)
  useLayoutEffect(() => {
    const opened=active&&!wasActive.current
    wasActive.current=active
    if (opened && focusOnOpen) closeButton.current?.focus({preventScroll:true})
  }, [active,focusOnOpen])
  return <>
    <div className="direct-sidebar-head">
      <div className="team-tabs" role="tablist" aria-label={L('Session views','会话视图')} data-tab={tab}>
        {([
          {id:'tools',label:L('Tools','工具'),Icon:SlidersHorizontal},
          {id:'threads',label:L('Threads','线程'),Icon:List},
        ] as const).map(({id,label,Icon}) => <button type="button" key={id}
          id={prefix+id} role="tab" aria-controls={prefix+'content'} aria-selected={tab===id} tabIndex={tab===id?0:-1}
          onClick={()=>setTab(id)} onKeyDown={event=>{
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
            event.preventDefault()
            const next=event.key==='Home'?'tools':event.key==='End'?'threads':id==='tools'?'threads':'tools'
            setTab(next)
            document.getElementById(prefix+next)?.focus()
          }}><Icon size={15} aria-hidden="true"/>{label}</button>)}
      </div>
      <button ref={closeButton} type="button" className="icon-button" aria-label={L('Close panel','收起面板')} onClick={close}><X size={18}/></button>
    </div>
    <div id={prefix+'content'} className="direct-sidebar-content" role="tabpanel" aria-labelledby={prefix+tab}>
      {tab==='tools' ? tools : threads}
    </div>
    <div className="direct-sidebar-links">{links}</div>
  </>
}

export function CommitTrailCard({load, active, expanded, onToggle, L, locale}: {
  load: GetCommitHistory
  active: boolean
  expanded: boolean
  onToggle: () => void
  L: Localize
  locale: string
}) {
  const content=useId()
  const title= L('Commit trail','提交轨迹')
  return <div className="lg-glass direct-commit-card">
    <button type="button" className="direct-commit-heading" aria-expanded={expanded} aria-controls={content} onClick={onToggle}>
      <GitCommitHorizontal size={16} aria-hidden="true"/><strong>{title}</strong>
      <ChevronDown size={14} className={'trace-chevron' + (expanded?' is-open':'')} aria-hidden="true"/>
    </button>
    <div id={content} className="ah-fold" data-open={expanded} inert={!expanded} aria-hidden={!expanded}>
      <div>{expanded&&<CommitTrailPanel load={load} active={active} L={L} locale={locale}/>}</div>
    </div>
  </div>
}
