import {useLayoutEffect,useRef,useState,type PointerEvent} from 'react'
import {useReactFlow} from '@xyflow/react'
import {Bold,Italic,Strikethrough,Link,List,Ellipsis,GripHorizontal,Palette,Scaling} from 'lucide-react'
import {GlassIconButton} from '../lumina/LuminaPrimitives.tsx'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import type {Labels} from './FlowCanvas.tsx'

type Note = NonNullable<NonNullable<FlowDocument['meta']>['notes']>[string]
const colors = ['blue','cyan','green','yellow','pink','purple'] as const
const sizes = ['small','medium','large'] as const

// Rebuild pasted/imported markup using only the formatting the editor supports.
function formattedNote(html:string) {
  const template=document.createElement('template')
  template.innerHTML=html
  function copy(source:Node,parent:Node) {
    for(const child of source.childNodes) {
      if(child.nodeType===Node.TEXT_NODE){parent.appendChild(child.cloneNode());continue}
      if(!(child instanceof Element))continue
      const tag=child.tagName.toLowerCase()
      if(!['b','strong','i','em','strike','s','del','div','p','br','ul','li','a'].includes(tag)){copy(child,parent);continue}
      const el=document.createElement(tag)
      if(tag==='a' && /^https?:\/\//i.test(child.getAttribute('href')??'')) el.setAttribute('href',child.getAttribute('href')!)
      parent.appendChild(el);copy(child,el)
    }
  }
  const fragment=document.createDocumentFragment()
  copy(template.content,fragment)
  return fragment
}

export function CanvasNote({note,patch,remove,duplicate,editing,L}:{note:Note;patch:(p:Partial<Note>)=>void;remove:()=>void;duplicate:()=>void;editing:boolean;L:Labels}) {
  const body=useRef<HTMLDivElement>(null),range=useRef<Range|null>(null)
  const [active,setActive]=useState(false),[menu,setMenu]=useState(''),[url,setUrl]=useState(''),[status,setStatus]=useState('')
  const {getZoom}=useReactFlow()
  useLayoutEffect(()=>{
    if(note.html) body.current!.replaceChildren(formattedNote(note.html))
    else body.current!.textContent=note.text
  },[])
  function save(){patch({text:body.current!.innerText,html:body.current!.innerHTML})}
  function command(name:string,value?:string){body.current!.focus();document.execCommand(name,false,value);save()}
  async function copy(){
    try {await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([body.current!.innerHTML],{type:'text/html'}),'text/plain':new Blob([body.current!.innerText],{type:'text/plain'})})]);setStatus(L('Copied','已拷贝'))}
    catch{setStatus(L('Clipboard unavailable','剪贴板不可用'))}
    setMenu('')
  }
  function drag(e:PointerEvent<HTMLElement>,resize:boolean){
    const el=e.currentTarget, x=e.clientX,y=e.clientY,zoom=getZoom()
    el.setPointerCapture(e.pointerId)
    const move=(evt:globalThis.PointerEvent)=>{const dx=(evt.clientX-x)/zoom,dy=(evt.clientY-y)/zoom
      patch(resize?{width:Math.max(170,(note.width??224)+dx),height:Math.max(92,(note.height??112)+dy)}:{x:note.x+dx,y:note.y+dy})}
    el.addEventListener('pointermove',move)
    el.addEventListener('lostpointercapture',()=>el.removeEventListener('pointermove',move),{once:true})
  }
  const toggle=(name:string)=>setMenu(menu===name?'':name)
  return <aside tabIndex={0} className="wf-sticky nopan nodrag" data-color={note.color??'blue'} data-size={note.size??'small'}
    style={{left:note.x,top:note.y,width:note.width??224,height:note.height??112,pointerEvents:editing?'auto':'none',zIndex:active?5:1}}
    onFocus={()=>setActive(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)){setMenu('');setActive(false)}}}
    onKeyDown={e=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='d'){e.preventDefault();duplicate()}
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='c'&&!getSelection()?.toString()&&e.target===body.current){e.preventDefault();void copy()}
      if(e.key==='Backspace'||e.key==='Delete')e.stopPropagation()
    }}>
    <header onPointerDown={e=>drag(e,false)}><GripHorizontal size={15}/></header>
    {active&&editing&&<div className="wf-note-tools lg-glass">
      {([[Palette,L('Color','便签颜色'),'color'],[Bold,L('Bold','加粗'),'bold'],[Italic,L('Italic','斜体'),'italic'],[Strikethrough,L('Strike','删除线'),'strikeThrough'],[List,L('List','项目列表'),'insertUnorderedList'],[Link,L('Link','链接'),'link'],[Ellipsis,L('More','更多'),'more']] as const).map(([Icon,label,key])=><GlassIconButton size="sm" key={key} label={label} title={label} onMouseDown={e=>e.preventDefault()} onClick={()=>{
        if(key==='link'){const sel=getSelection();range.current=sel?.rangeCount&&body.current!.contains(sel.anchorNode)?sel.getRangeAt(0).cloneRange():null;setUrl('')}
        if(['link','color','more'].includes(key))toggle(key);else command(key)
      }}><Icon size={14}/></GlassIconButton>)}
      <button type="button" className="lg-pill-btn" aria-label={L('Font size','字号')} onMouseDown={e=>e.preventDefault()} onClick={()=>toggle('size')}>Aa</button>
      {menu&&<div className="wf-note-menu lg-glass" onMouseDown={e=>{if(e.target instanceof HTMLButtonElement)e.preventDefault()}}>
        {menu==='color'&&colors.map((color,i)=><button key={color} data-color={color} aria-label={L(color,['蓝色','青色','绿色','黄色','粉色','紫色'][i]!)} onClick={()=>{patch({color});setMenu('')}}/>)}
        {menu==='size'&&sizes.map((size,i)=><button key={size} onClick={()=>{patch({size});setMenu('')}}>{L(size,['小','中','大'][i]!)}</button>)}
        {menu==='more'&&<><button onClick={copy}>{L('Copy','拷贝')}</button><button onClick={()=>{duplicate();setMenu('')}}>{L('Duplicate','复制便签')}</button><button aria-pressed={note.showAuthor!==false} onClick={()=>{patch({showAuthor:note.showAuthor===false});setMenu('')}}>{L('Show author','显示作者')}</button><button onClick={remove}>{L('Delete','删除注释')}</button></>}
        {menu==='link'&&<form onSubmit={e=>{e.preventDefault();if(!/^https?:\/\//i.test(url))return
          body.current!.focus();const sel=getSelection()!;if(range.current){sel.removeAllRanges();sel.addRange(range.current)}
          if(sel.isCollapsed){const a=document.createElement('a');a.href=url;a.textContent=url;command('insertHTML',a.outerHTML)}else command('createLink',url)
          setMenu('')
        }}><input required type="url" autoFocus placeholder="https://" value={url} onChange={e=>setUrl(e.target.value)}/><button>{L('Insert','插入')}</button></form>}
      </div>}
    </div>}
    <div ref={body} className="wf-note-body nowheel" role="textbox" aria-label={L('Note text','注释正文')} contentEditable={editing} suppressContentEditableWarning onInput={save}
      onPaste={e=>{e.preventDefault();command('insertText',e.clipboardData.getData('text/plain'))}} onDrop={e=>e.preventDefault()}/>
    {note.showAuthor!==false&&<small>{note.author??'Roppo'}</small>}{active&&status&&<small role="status">{status}</small>}
    <button className="wf-note-resize" aria-label={L('Resize note','调整注释尺寸')} onPointerDown={e=>drag(e,true)}><Scaling size={12}/></button>
  </aside>
}
