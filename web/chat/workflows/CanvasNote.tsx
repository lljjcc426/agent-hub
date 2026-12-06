import {useLayoutEffect,useEffect,useRef,useState,type PointerEvent} from 'react'
import {useReactFlow} from '@xyflow/react'
import {Bold,Italic,Strikethrough,Link,List,Ellipsis,GripHorizontal,Check} from 'lucide-react'
import type {FlowDocument} from '../../../src/flow-contract.ts'
import {GlassTooltip} from '../lumina/LuminaPrimitives.tsx'
import type {Labels} from './FlowCanvas.tsx'

type Note = NonNullable<NonNullable<FlowDocument['meta']>['notes']>[string]
const colors = ['blue','cyan','green','yellow','pink','purple'] as const
const currentFormats = () => ['bold','italic','strikeThrough','insertUnorderedList'].filter(key=>document.queryCommandState(key))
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

export function CanvasNote({note,patch,remove,duplicate,editing,focusOnMount,L}:{note:Note;focusOnMount:boolean;patch:(p:Partial<Note>)=>void;remove:()=>void;duplicate:()=>void;editing:boolean;L:Labels}) {
  const body=useRef<HTMLDivElement>(null),range=useRef<Range|null>(null)
  const [active,setActive]=useState(false),[menu,setMenu]=useState(''),[url,setUrl]=useState(''),[status,setStatus]=useState('')
  const [empty,setEmpty]=useState(true)
  const [formats,setFormats]=useState<string[]>([])
  useEffect(()=>{
    if(!active)return
    const refresh=()=>setFormats(currentFormats())
    refresh()
    document.addEventListener('selectionchange',refresh)
    return ()=>document.removeEventListener('selectionchange',refresh)
  },[active])
  const {getZoom}=useReactFlow()
  useLayoutEffect(()=>{
    if(note.html) body.current!.replaceChildren(formattedNote(note.html))
    else body.current!.textContent=note.text
    setEmpty(!body.current!.textContent.trim())
    if(focusOnMount)body.current!.focus()
  },[])
  function save(){
    const editor=body.current!
    setEmpty(!editor.textContent.trim())
    patch({text:editor.innerText,html:editor.innerHTML})
  }
  function command(name:string,value?:string){
    body.current!.focus()
    document.execCommand(name,false,value)
    setFormats(currentFormats())
    save()
  }
  async function copy(){
    try {await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([body.current!.innerHTML],{type:'text/html'}),'text/plain':new Blob([body.current!.innerText],{type:'text/plain'})})]);setStatus(L('Copied','已拷贝'))}
    catch{setStatus(L('Clipboard unavailable','剪贴板不可用'))}
    setMenu('')
  }
  function drag(e:PointerEvent<HTMLElement>,resize:boolean){
    const el=e.currentTarget, x=e.clientX,y=e.clientY,zoom=getZoom()
    el.setPointerCapture(e.pointerId)
    const move=(evt:globalThis.PointerEvent)=>{const dx=(evt.clientX-x)/zoom,dy=(evt.clientY-y)/zoom
      patch(resize?{width:Math.max(170,(note.width??224)+dx),height:Math.max(72,(note.height??84)+dy)}:{x:note.x+dx,y:note.y+dy})}
    el.addEventListener('pointermove',move)
    el.addEventListener('lostpointercapture',()=>el.removeEventListener('pointermove',move),{once:true})
  }
  const toggle=(name:string)=>setMenu(menu===name?'':name)
  return <aside tabIndex={0} className="wf-sticky nopan nodrag" data-color={note.color??'blue'} data-size={note.size??'small'}
    style={{left:note.x,top:note.y,width:note.width??224,height:note.height??84,pointerEvents:editing?'auto':'none',zIndex:active?5:1}}
    onFocus={()=>setActive(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)){setMenu('');setActive(false)}}}
    onKeyDown={e=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='d'){e.preventDefault();duplicate()}
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='c'&&!getSelection()?.toString()&&e.target===body.current){e.preventDefault();void copy()}
      if(e.key==='Backspace'||e.key==='Delete'){e.stopPropagation();if(e.target===e.currentTarget){e.preventDefault();remove()}}
      if(e.key==='Escape'){e.stopPropagation();if(menu)setMenu('');else (e.target as HTMLElement).blur()}
    }}>
    <header onPointerDown={e=>{e.currentTarget.parentElement?.focus();drag(e,false)}}><GripHorizontal size={15}/></header>
    {active&&editing&&<div className="wf-note-tools lg-glass">
      <button type="button" aria-label={L('Color','颜色')} onMouseDown={e=>e.preventDefault()} onClick={()=>toggle('color')}><i className="wf-note-swatch" data-color={note.color??'blue'}/></button>
      <span className="wf-note-divider" aria-hidden="true"/>
      <div className="wf-note-size">
        <button type="button" aria-label={L('Font size','字号')} aria-expanded={menu==='size'} onMouseDown={e=>e.preventDefault()} onClick={()=>toggle('size')}>
          Aa {L(note.size??'small',({small:'小',medium:'中',large:'大'})[note.size??'small'])}
        </button>
        {menu==='size'&&<div className="wf-note-menu" data-menu="size">
          {sizes.map((size,i)=><button key={size} data-size={size} aria-pressed={(note.size??'small')===size}
            onMouseDown={e=>e.preventDefault()} onClick={()=>{patch({size});setMenu('')}}>
            {L(size,['小','中','大'][i]!)}{(note.size??'small')===size&&<Check size={14}/>}
          </button>)}
        </div>}
      </div>
      <span className="wf-note-divider" aria-hidden="true"/>
      {([[Bold,L('Bold','加粗'),'bold'],[Italic,L('Italic','斜体'),'italic'],[Strikethrough,L('Strike','删除线'),'strikeThrough'],[Link,L('Link','链接'),'link'],[List,L('List','列表'),'insertUnorderedList']] as const).map(([Icon,label,key])=><GlassTooltip key={key} text={label}>
        <button type="button" aria-label={label} data-command={key} aria-pressed={key==='link'?undefined:formats.includes(key)} onMouseDown={e=>e.preventDefault()} onClick={()=>{
          if(key==='link'){
            const sel=getSelection()
            range.current=sel?.rangeCount&&body.current!.contains(sel.anchorNode)?sel.getRangeAt(0).cloneRange():null
            setUrl('')
            toggle('link')
          }else{
            setMenu('')
            command(key)
          }
        }}><Icon size={16}/></button>
      </GlassTooltip>)}
      <span className="wf-note-divider" aria-hidden="true"/>
      <button type="button" aria-label={L('More','更多')} aria-expanded={menu==='more'} onMouseDown={e=>e.preventDefault()} onClick={()=>toggle('more')}><Ellipsis size={16}/></button>
      {menu&&menu!=='size'&&<div className="wf-note-menu" data-menu={menu} onMouseDown={e=>{if((e.target as Element).closest('button'))e.preventDefault()}}>
        {menu==='color'&&colors.map((color,i)=><button key={color} aria-label={L(color,['蓝色','青色','绿色','黄色','粉色','紫色'][i]!)} onClick={()=>{patch({color});setMenu('')}}><i className="wf-note-swatch" data-color={color}/></button>)}
        {menu==='more'&&<><button onClick={copy}>{L('Copy','拷贝')}</button><button onClick={()=>{duplicate();setMenu('')}}>{L('Duplicate','复制')}</button><hr/><button onClick={()=>{patch({showAuthor:note.showAuthor===false});setMenu('')}}>{L('Show author','显示作者')}{note.showAuthor!==false&&<Check size={13}/>}</button><hr/><button className="wf-note-delete" onClick={remove}>{L('Delete','删除')}</button></>}
        {menu==='link'&&<form onSubmit={e=>{e.preventDefault();if(!/^https?:\/\//i.test(url))return
          body.current!.focus();const sel=getSelection()!;if(range.current){sel.removeAllRanges();sel.addRange(range.current)}
          if(sel.isCollapsed){const a=document.createElement('a');a.href=url;a.textContent=url;command('insertHTML',a.outerHTML)}else command('createLink',url)
          setMenu('')
        }}><input required type="url" autoFocus placeholder="https://" value={url} onChange={e=>setUrl(e.target.value)}/><button>{L('Insert','插入')}</button></form>}
      </div>}
    </div>}
    <div className="wf-note-editor">
      <div ref={body} className="wf-note-body nowheel" role="textbox" aria-label={L('Note text','注释正文')} contentEditable={editing} suppressContentEditableWarning onInput={save}
      onPaste={e=>{e.preventDefault();command('insertText',e.clipboardData.getData('text/plain'))}} onDrop={e=>e.preventDefault()}/>
      {empty&&<span className="wf-note-placeholder" aria-hidden="true">{L('Add note…','输入注释…')}</span>}
    </div>
    {note.showAuthor!==false&&<small>{note.author??'Roppo'}</small>}{active&&status&&<small role="status">{status}</small>}
    <button className="wf-note-resize" aria-label={L('Resize note','调整注释尺寸')} onPointerDown={e=>drag(e,true)}></button>
  </aside>
}
