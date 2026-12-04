import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, FileCode2, FileText, Folder, GitBranch, GitFork, MessageSquare, RotateCcw, Search, Terminal } from 'lucide-react'
import type { ChatSessions } from '../../../src/chat.ts'
import type { ChatCheckpoint } from '../../../src/chat-checkpoints.ts'
import type { Localize } from '../composer-commands.tsx'
import { toolLabel } from '../tool-trace.tsx'
import './agent-checkpoints.css'

type Page = ReturnType<ChatSessions['checkpoints']>
type Branch = Page['branches'][number]
type Origin = ReturnType<ChatSessions['checkpointOrigin']>
type Mode = 'direct' | 'team'
const threadHref = (id:string) => '/chat#conversation/'+encodeURIComponent(id)
type Node = { id: string; parent?: string; point?: ChatCheckpoint; branch?: Branch }
const rowHeight = 42
const FileMarkdown = lazy(() => import('../file-markdown.tsx'))

function title(point: ChatCheckpoint, L: Localize) {
  return point.tool ? toolLabel(point.tool, L) : point.label || point.text
}

function PointIcon({point}: {point?: ChatCheckpoint}) {
  if (!point || point.kind === 'handoff') return <GitFork/>
  if (point.kind === 'edit') return <FileCode2/>
  if (point.kind === 'delivery' || point.tool?.name === 'direct_list') return <Folder/>
  if (point.tool?.name === 'direct_delegate') return <GitFork/>
  if (point.tool?.trace?.kind === 'search') return <Search/>
  if (point.tool?.trace?.kind === 'read') return <FileText/>
  return point.tool ? <Terminal/> : <MessageSquare/>
}

// Keep previously loaded history only where the two server pages overlap.
function refreshWindow(previous:Page|undefined,latest:Page):Page {
  if (!previous || !latest.before) return latest
  const overlap=previous.records.findIndex(point=>point.id===latest.before)
  if (overlap<1) return latest
  const prefix=previous.records.slice(0,overlap)
  const retained=new Set(prefix.map(point=>point.id))
  return {records:[...prefix,...latest.records], before:previous.before,
    branches:[...previous.branches.filter(branch=>retained.has(branch.parent)),...latest.branches]}
}

// Lumina AgentCheckpoints: lay out the parent/child rail and accent the current ancestor chain.
function CheckpointRail({nodes, head}: {nodes: Node[]; head: string | undefined}) {
  const lanes = new Map<string,{x:number; y:number}>()
  const children = new Map<string,number>()
  const active = new Set<string>()
  for (let next = head, i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.id === next) { active.add(node.id); next = node.parent }
  }
  let maxLane = 0
  const paths = nodes.map((node,i) => {
    const parent = node.parent && lanes.get(node.parent)
    // The conversation occupies the main rail, each fork leaves it at the selected record.
    let lane = 0
    if (node.branch && node.parent) {
      lane = Math.min((children.get(node.parent) ?? 0) + 1, 3)
      children.set(node.parent,lane)
    }
    maxLane = Math.max(lane,maxLane)
    const x = 8 + lane * 9, y = i * rowHeight + rowHeight / 2
    lanes.set(node.id,{x,y})
    if (!parent) return null
    const d = x === parent.x ? `M ${x} ${parent.y} V ${y}` :
      `M ${parent.x} ${parent.y} C ${parent.x} ${parent.y+12}, ${x} ${parent.y+10}, ${x} ${parent.y+21} V ${y}`
    return <path key={node.id} d={d} pathLength={1} className={active.has(node.id)?'ack-edge active':'ack-edge'}/>
  })
  return <svg className="ack-rail" width={18 + maxLane*9} height={nodes.length*rowHeight} aria-hidden="true">
    {paths}
    {nodes.map(node=>{
      const {x,y}=lanes.get(node.id)!
      return <circle key={node.id} cx={x} cy={y} r={node.id===head?4.4:3.3}
        className={active.has(node.id)?'ack-dot active':'ack-dot'}/>
    })}
  </svg>
}

function PointDetails({point,L}: {point:ChatCheckpoint;L:Localize}) {
  const receipt=point.tool?.receipt
  return <div className="ack-detail-copy">
    {point.kind === 'assistant'
      ? <Suspense fallback={<p>{point.text}</p>}><FileMarkdown text={point.text}/></Suspense>
      : <p>{point.tool ? toolLabel(point.tool,L) : point.text}</p>}
    {!!point.files?.length && <small>{point.files.join(' · ')}</small>}
    {receipt && receipt.kind!=='shell' && <small>{receipt.kind==='bytes' ? L(`Read ${receipt.count} bytes`,`读取了 ${receipt.count} 字节`) :
      receipt.kind==='matches' ? L(`${receipt.count} matches`,`${receipt.count} 个匹配位置`) :
      L(`${receipt.count} file paths`,`${receipt.count} 个文件路径`)}</small>}
  </div>
}

export type CheckpointPanelProps = {
  load:(before?:string,signal?:AbortSignal)=>Promise<Page>
  fork:(point:string,operation:string)=>Promise<void>
  open:(id:string,mode:Mode)=>void
  revision:unknown
  lang:string
}

export function AgentCheckpoints({load,fork,open,revision,L,lang,active=true}: CheckpointPanelProps & {
  L:Localize
  active?:boolean
}) {
  const [page,setPage]=useState<Page>()
  const [selected,setSelected]=useState<string>()
  const [error,setError]=useState<'latest'|'earlier'>(),[forkError,setForkError]=useState(false)
  const [busy,setBusy]=useState(false),[paging,setPaging]=useState(false),[retry,setRetry]=useState(0)
  const operation=useRef<{point:string;id:string}|null>(null), olderRequest=useRef<AbortController|null>(null)
  const pending=useRef(false), timeline=useRef<HTMLDivElement>(null), followHead=useRef(true)
  useEffect(()=>{
    if (!active) return
    const ctrl=new AbortController()
    load(undefined,ctrl.signal).then(next=>{
      if(!ctrl.signal.aborted){setPage(previous=>refreshWindow(previous,next));setError(previous=>previous==='latest'?undefined:previous)}
    }).catch(()=>{if(!ctrl.signal.aborted)setError('latest')})
    return ()=>ctrl.abort()
  },[active,load,revision,retry])
  useEffect(()=>()=>olderRequest.current?.abort(),[])
  const records=page?.records??[]
  const branches=new Map<string,Branch[]>()
  for (const branch of page?.branches??[]) {
    const siblings=branches.get(branch.parent)
    if(siblings)siblings.push(branch)
    else branches.set(branch.parent,[branch])
  }
  const head=records.at(-1)?.id
  const nodes:Node[]=[]
  for(const [i,point] of records.entries()){
    nodes.push({id:point.id,parent:records[i-1]?.id,point})
    for(const branch of branches.get(point.id)??[]) nodes.push({id:branch.id,parent:point.id,branch})
  }
  const current=selected ? records.find(p=>p.id===selected) : records.at(-1)
  const clock=useMemo(()=>new Intl.DateTimeFormat(lang,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),[lang])
  const date=useMemo(()=>new Intl.DateTimeFormat(lang,{dateStyle:'medium',timeStyle:'short'}),[lang])
  useLayoutEffect(()=>{
    if(active && !selected && followHead.current && timeline.current) timeline.current.scrollTop=timeline.current.scrollHeight
  },[active,head,selected])
  const branchClock=useMemo(()=>new Intl.DateTimeFormat(lang,{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}),[lang])
  const before=page?.before
  async function older(){
    if (!before || olderRequest.current) return
    const ctrl=new AbortController();olderRequest.current=ctrl;setPaging(true)
    try {
      const olderPage=await load(before,ctrl.signal)
      if (!ctrl.signal.aborted) {
        setPage(current=>current?.before===before
          ? {before:olderPage.before, records:[...olderPage.records,...current.records], branches:[...olderPage.branches,...current.branches]}
          : current)
        setError(undefined)
      }
    }
    catch {if(!ctrl.signal.aborted)setError('earlier')}
    finally {olderRequest.current=null;if(!ctrl.signal.aborted)setPaging(false)}
  }
  async function continueFrom(point:ChatCheckpoint){
    if(pending.current)return
    pending.current=true;setBusy(true);setForkError(false)
    if(operation.current?.point!==point.id) operation.current={point:point.id,id:crypto.randomUUID()}
    try { await fork(point.id,operation.current.id) }
    catch { setForkError(true) }
    finally {pending.current=false;setBusy(false)}
  }
  return <section className="agent-checkpoints" aria-label={L('Checkpoint timeline','检查点时间线')}>
    {error&&<p className="ack-notice" role="alert">{L('Could not read checkpoints.','暂时无法读取检查点。')}
      <button type="button" onClick={()=>error==='earlier'?void older():setRetry(n=>n+1)}>{L('Retry','重试')}</button></p>}
    {!page&&!error&&<p className="ack-notice" role="status">{L('Loading checkpoints…','正在读取检查点…')}</p>}
    {page&&!records.length&&<div className="bench-reader-idle"><GitFork size={25} aria-hidden="true"/>
      <span>{L('Checkpoints appear after the first message.', '发送消息后即可查看检查点。')}</span></div>}
    {records.length>0&&<>
      {before&&<button type="button" className="ack-earlier" disabled={paging} onClick={()=>void older()}>{L('Earlier checkpoints','更早的检查点')}</button>}
      <div ref={timeline} className="ack-body" onScroll={e=>{
        const el=e.currentTarget
        followHead.current=el.scrollHeight-el.clientHeight-el.scrollTop<rowHeight
      }}><CheckpointRail nodes={nodes} head={head}/>
        <ol className="ack-list">{nodes.map(({id,point,branch})=><li key={id}>
          {branch ? <a className="ack-row ack-branch" href={threadHref(branch.id)}
            title={branch.title+' · '+date.format(branch.at)}
            onClick={event=>{
              if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
              event.preventDefault();open(branch.id,branch.mode)
            }}>
            <span className="ack-icon"><GitFork/></span><span className="ack-title">{branch.title}</span>
            <time dateTime={new Date(branch.at).toISOString()}>{branchClock.format(branch.at)}</time><ArrowUpRight size={13}/>
          </a> : point && <button type="button" className="ack-row" aria-current={id===head?'step':undefined}
            aria-pressed={current?.id===id} disabled={busy} title={title(point,L)}
            onClick={()=>{setSelected(id);setForkError(false)}}>
            <span className="ack-icon"><PointIcon point={point}/></span>
            <span className="ack-title">{title(point,L)}</span>
            <time dateTime={new Date(point.at).toISOString()}>{clock.format(point.at)}</time>
          </button>}
        </li>)}</ol>
      </div>
      {current&&<div className="ack-detail">
        <header><strong>{current.speaker || {
          user:L('Your message','你的消息'),assistant:L('Reply','回复'),tool:L('Tool call','工具调用'),
          edit:L('File changes','文件改动'),delivery:L('Delivered files','交付文件'),handoff:L('Handoff','任务交接'),
        }[current.kind]}</strong><time dateTime={new Date(current.at).toISOString()}>{date.format(current.at)}</time></header>
        <PointDetails point={current} L={L}/>
        <button type="button" className="ack-continue" title={L('Open a new thread from this checkpoint','从此检查点创建新线程')} disabled={busy} onClick={()=>void continueFrom(current)}>
          <RotateCcw size={14}/>{L('Continue from here','从这里继续')}</button>
        {forkError&&<p role="alert">{L('Could not open the branch. Try again.','未能打开分支，请重试。')}</p>}
      </div>}
    </>}
  </section>
}

export function CheckpointOrigin({load,open,L}: {load:(signal:AbortSignal)=>Promise<Origin>;open:(id:string,mode:Mode)=>void;L:Localize}){
  const [origin,setOrigin]=useState<Origin>(),[failed,setFailed]=useState(false),[retry,setRetry]=useState(0)
  const [expanded,setExpanded]=useState(false)
  useEffect(()=>{
    const ctrl=new AbortController()
    load(ctrl.signal).then(value=>{if(!ctrl.signal.aborted){setOrigin(value);setFailed(false)}}).catch(()=>{if(!ctrl.signal.aborted)setFailed(true)})
    return ()=>ctrl.abort()
  },[load,retry])
  if(failed)return <div className="ack-origin">{L('Cannot read the original checkpoint.','暂时无法读取来源检查点。')} <button onClick={()=>setRetry(n=>n+1)}>{L('Retry','重试')}</button></div>
  if(!origin)return null
  return <div className="ack-origin"><details onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><GitBranch size={15}/><span>{L('Conversation before this checkpoint','检查点之前的对话')}</span><small>{origin.records.length}</small><ChevronDown size={14}/></summary>
    {expanded&&<ol>{origin.records.map(point=><li key={point.id}><PointIcon point={point}/>
      {point.kind==='assistant'
        ? <Suspense fallback={<span>{point.label}</span>}><FileMarkdown text={point.text}/></Suspense>
        : <span>{title(point,L)}</span>}
    </li>)}</ol>}
    {origin.truncated&&<p>{L('The latest 100 records through this checkpoint are included. Open the original thread for earlier messages.','已带入截至此检查点的最近 100 条记录。更早的内容可在原线程查看。')}</p>}
    {!origin.sourceDeleted&&<button type="button" onClick={()=>open(origin.conversation,origin.mode)}>{L('Open original thread','打开原线程')} <ArrowUpRight size={13}/></button>}
  </details></div>
}
