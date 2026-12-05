import { useId } from 'react'
import { BookOpen, ChevronDown, Search } from 'lucide-react'
import type { WebActivity, WebTraceSource } from '../../../src/tool-trace.ts'
import type { Localize } from '../composer-commands.tsx'
import { SiteMark } from '../process-marks.tsx'

const visibleSources = 7

function SourceLink({ host, url }: WebTraceSource) {
  return <a className="process-source" href={url} target="_blank" rel="noreferrer" title={host}>
    <span className="process-source-mark" aria-hidden="true"><SiteMark host={host}/></span>
    <span>{host}</span>
  </a>
}

export function WebActivityStep({ activity, actor, open, toggle, L }: {
  activity: WebActivity; actor?: string; open: boolean; toggle: () => void; L: Localize
}) {
  const id = useId()
  const searching = activity.kind === 'search'
  const count = activity.sources.length
  const hidden = count - visibleSources
  const label = searching
    ? L(`Search results · ${count} ${count === 1 ? 'site' : 'sites'}`, `搜索结果 · ${count} 个网站`)
    : L('Read web pages', '读取网页')
  const Icon = searching ? Search : BookOpen
  const detail = [actor, searching ? L(`${activity.queryCount} ${activity.queryCount === 1 ? 'query' : 'queries'}`, `${activity.queryCount} 组查询`) : null]
    .filter(Boolean).join(' · ')
  const canExpand = searching ? hidden > 0 : count > 0
  const summary = <><Icon size={15} aria-hidden="true"/>
    <span className="process-web-label">{label}{detail && <small>{detail}</small>}</span></>
  return <div className="process-web" data-operation={activity.kind}>
    {canExpand
      ? <button className="process-line" type="button" onClick={toggle} aria-expanded={open} aria-controls={id}>
          {summary}<ChevronDown className="process-chevron" size={13} aria-hidden="true"/>
        </button>
      : <div className="process-line">{summary}</div>}
    {searching && count > 0 && <div id={id} className="process-source-list">
      {activity.sources.slice(0, open ? undefined : visibleSources).map(source => <SourceLink key={source.host} {...source}/>)}
      {hidden > 0 && <button className="process-source process-source-more" type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {open ? L('Show fewer', '收起网站') : L(`${hidden} more`, `还有 ${hidden} 个`)}
      </button>}
    </div>}
    {!searching && count > 0 && <div id={id} className="process-fold" data-open={open} inert={!open} aria-hidden={!open}><div>
      <div className="process-source-list">
        {activity.sources.map(source => <SourceLink key={source.host} {...source}/>)}
      </div>
    </div></div>}
  </div>
}
