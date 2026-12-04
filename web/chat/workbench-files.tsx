import {useEffect,useRef,useState} from 'react'
import {ChevronDown,ChevronLeft,ChevronRight,FileCode2,FileText,Folder,FolderOpen,RefreshCw,Search} from 'lucide-react'
import type {Localize} from './composer-commands.tsx'
import {FilePath} from './worker-file-diff.tsx'
import {useConversationSetting} from './use-conversation-state.ts'

export type WorkFile={path:string;text?:string;originalPath?:string;patch?:string}
export const displayFilePath=(path:string)=>path.replace(/^\/+/,'')

async function fileText(file:WorkFile,conversation:string,L:Localize,signal?:AbortSignal){
  if(file.text!==undefined)return file.text
  const query=new URLSearchParams({path:file.originalPath??file.path})
  if(file.patch)query.set('patch',file.patch)
  const response=await fetch('/api/chat/conversations/'+encodeURIComponent(conversation)+'/workbench/file?'+query,{signal})
  if(!response.ok)throw Error(L('File unavailable in this workspace','工作区中没有这个文件'))
  const data=await response.json() as {text?:string;truncated?:boolean;binary?:boolean}
  if(data.binary)return L('Binary file · no text preview','二进制文件，无法预览文本')
  if(data.text===undefined)throw Error(L('Could not read this file','未能读取此文件'))
  return data.text+(data.truncated?'\n'+L('Showing the first 512 KiB','仅显示前 512 KiB'):'')
}
const join=(a:string,b:string)=>[a,b].filter(Boolean).join('/')

function entries(files:WorkFile[],dir:string){
  const children=new Map<string,boolean>()
  for(const {path} of files){
    if(dir&&!path.startsWith(dir+'/'))continue
    const relative=dir?path.slice(dir.length+1):path
    const [name,...tail]=relative.split('/')
    if(name)children.set(name,tail.length>0)
  }
  return [...children].sort(([a,ad],[b,bd])=>Number(bd)-Number(ad)||a.localeCompare(b))
}

export function FileManager({files,path,patch,conversation,select,reload,reloadToken,L}:{reloadToken:number;files:WorkFile[];path?:string;patch?:string;conversation:string;select:(p?:string)=>void;reload:()=>void;L:Localize}){
  const [query,setQuery]=useConversationSetting(conversation || null,'file-query',() => '')
  const [collapsed,setCollapsed]=useConversationSetting<string[]>(conversation || null,'file-folders',() => [])
  const folded=new Set(collapsed), previousPath=useRef(path)
  const file=files.find(f=>f.path===path)
  const requested=file?.originalPath??file?.path,receipt=patch??file?.patch,inline=file?.text
  const [reading,setReading]=useState<{path:string;receipt?:string;text:string}>()
  useEffect(()=>{
    if(!requested||inline!==undefined)return
    const ctrl=new AbortController()
    const put=(text:string)=>{if(!ctrl.signal.aborted)setReading({path:requested,receipt,text})}
    void fileText({path:requested,patch:receipt},conversation,L,ctrl.signal).then(put).catch(error=>put(String(error.message)))
    return ()=>ctrl.abort()
  },[requested,receipt,inline,conversation,L,reloadToken])
  const text=inline??(reading&&reading.path===requested&&reading.receipt===receipt?reading.text:undefined)
  useEffect(()=>{
    if(path && path!==previousPath.current){setQuery('');setCollapsed(previous=>previous.filter(p=>!path.startsWith(p+'/')))}
    previousPath.current=path
  },[path,setQuery,setCollapsed])
  function tree(dir='',depth=0):React.ReactNode{
    const result=query?files.filter(f=>f.path.toLowerCase().includes(query.toLowerCase())).map(f=>[f.path,false] as const):entries(files,dir)
    return result.map(([name,folder])=>{
      const item=join(dir,name),collapsed=folded.has(item)
      return <div key={item}><button type="button" className="bench-tree-row" style={{paddingInlineStart:9+depth*13}} data-current={item===path||undefined}
        aria-expanded={folder?!collapsed:undefined} title={item} onClick={()=>folder?setCollapsed(prev=>collapsed?prev.filter(path=>path!==item):[...prev,item]):select(item)}>
        {folder?(collapsed?<ChevronRight size={13}/>:<ChevronDown size={13}/>):<span className="bench-tree-indent"/>}
        {folder?(collapsed?<Folder size={15}/>:<FolderOpen size={15}/>):<FileCode2 size={14}/>}<span>{name}</span></button>
        {folder&&!collapsed&&tree(item,depth+1)}</div>
    })
  }
  return <div className="bench-files" data-reading={!!file}>
    <div className="bench-file-list"><div className="bench-searchline"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={L('Filter files','筛选文件')} aria-label={L('Filter files','筛选文件')}/><button title={L('Refresh files','刷新文件')} aria-label={L('Refresh files','刷新文件')} onClick={reload}><RefreshCw size={14}/></button></div>
      <div className="bench-tree" aria-label={L('Project files','项目文件')}>{tree()}{!files.some(f=>f.path.toLowerCase().includes(query.toLowerCase()))&&<p className="bench-hint">{L('No matching files','没有匹配的文件')}</p>}</div>
    </div>
    <div className="bench-reader">{file?<><header><button className="bench-back-files" onClick={()=>select(undefined)} aria-label={L('Back to files','返回文件列表')}><ChevronLeft size={16}/></button><FileText size={15}/><FilePath path={file.path}/></header>
      <div className="bench-source" tabIndex={0}>{text===undefined?<p className="bench-hint" role="status">{L('Reading file…','正在读取文件…')}</p>:text.replace(/\n$/,'').split('\n').map((text,i)=><div key={i}><span>{i+1}</span><code>{text||' '}</code></div>)}</div></>:
      <div className="bench-reader-idle"><FolderOpen size={25}/><span>{path?L('File unavailable in this workspace','工作区中没有这个文件'):L('Choose a file','选择文件查看内容')}</span></div>}</div>
  </div>
}
