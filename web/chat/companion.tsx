import {useEffect,useId,useLayoutEffect,useRef,useState,type RefObject} from 'react'
import {ComposerPrimitive,useAuiState} from '@assistant-ui/react'
import {FileText,PanelRight,X} from 'lucide-react'
import type {ChatDelivery} from '../../src/chat-deliveries.ts'
import type {CompanionOffer,CompanionStatus} from './companion-state.ts'
import {PendingWorkflowCard} from './workflow-cards.tsx'
import {teamName} from './agent-avatar.tsx'
import {CompanionScene} from './companion-scene.tsx'
import type {Handoff,Speaker} from './use-handoff.ts'
import './companion-offer.css'
export {RoppoCharacter} from './roppo-character.tsx'

type Localize=(en:string,zh:string)=>string

function CompanionPocket({id,offer,button,openFile,L}:{
 id:string;offer:CompanionOffer;button:RefObject<HTMLButtonElement|null>;openFile:(file:ChatDelivery)=>void;L:Localize
}){
 const pocket=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{
   const node=pocket.current!
   // A server update may resolve or replace the question while its form has focus.
   return ()=>{if(node.contains(document.activeElement))button.current?.focus({preventScroll:true})}
 },[button])
 const close=()=>{pocket.current?.hidePopover();button.current?.focus({preventScroll:true})}
 return <div ref={pocket} id={id} popover="auto" role="dialog" tabIndex={-1}
   className="roppo-ui companion-pocket" aria-label={offer.kind==='question'?offer.title:L('Delivered files','交付文件')}
   onToggle={e=>{if(e.newState==='open')pocket.current?.focus({preventScroll:true})}}
   onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();close()}}}>
   <button type="button" className="icon-button companion-pocket-close" aria-label={L('Close','关闭')} onClick={close}><X size={15}/></button>
   {offer.kind==='question'?<PendingWorkflowCard card={offer.card}/>:<>
     <h3>{L('Delivered files','交付文件')}</h3>
     <ul>{offer.files.map(file=><li key={file.id}><button type="button" onClick={()=>{close();openFile(file)}}>
       <FileText size={17} aria-hidden="true"/>{file.name}</button></li>)}</ul>
   </>}
 </div>
}

export function ChatCompanion({status:current,onOpen,L,actor,event,onFinish,visible,panelOpen,offer,openFile,dropDisabled}:{
 actor:Speaker; event?:Handoff; onFinish:(id:string)=>void
 status:CompanionStatus; onOpen:()=>void; L:Localize; visible:boolean; panelOpen?:boolean
 offer?:CompanionOffer;openFile:(file:ChatDelivery)=>void;dropDisabled:boolean
}){
 const [displayed,setDisplayed]=useState(current);
 const changedAt=useRef(0);
 const critical=!['thinking','working','reviewing'].includes(current.phase);
 const status=current.runId!==displayed.runId||critical?current:displayed;
 useEffect(()=>{
   const publish=()=>{changedAt.current=Date.now();setDisplayed(current)};
   if(current.runId!==displayed.runId||critical||!changedAt.current){publish();return}
   const timer=setTimeout(publish,Math.max(0,1400-(Date.now()-changedAt.current)));
   return ()=>clearTimeout(timer);
 },[current.phase,current.label,current.runId]);
 const [hidden,setHidden]=useState(()=>document.hidden);
 const [celebrate,setCelebrate]=useState(false);
 const previous=useRef(status);
 useEffect(()=>{
   const update=()=>setHidden(document.hidden);
   document.addEventListener('visibilitychange',update);
   return ()=>document.removeEventListener('visibilitychange',update);
 },[]);
 useEffect(()=>{
   const wasActive=['thinking','working','reviewing','waiting'].includes(previous.current.phase);
   const justCompleted=status.phase==='completed'&&previous.current.runId===status.runId&&wasActive;
   previous.current=status;
   setCelebrate(justCompleted);
   if(justCompleted){const timer=setTimeout(()=>setCelebrate(false),2400);return ()=>clearTimeout(timer)}
 },[status.phase,status.runId]);
 const phase=status.phase==='completed'&&!celebrate?'idle':status.phase;
 const name=(s:Speaker)=>s.kind==='router'?teamName(s.label):s.label
 const button=useRef<HTMLButtonElement>(null)
 const pocketId=useId()
 const [dropped,setDropped]=useState<File[]>([])
 const attachments=useAuiState(s=>s.composer.attachments)
 const threadDisabled=useAuiState(s=>s.thread.isDisabled)
 const received=dropped.map(file=>attachments.find(a=>'file' in a&&a.file===file)?.status.type)
 const receipt=received.some(s=>s==='incomplete')?'failed':
   received.length&&received.every(s=>s==='requires-action'||s==='complete')?'received':
   received.some(s=>s==='running')?'uploading':undefined
 useEffect(()=>{
   if(receipt!=='received'&&receipt!=='failed')return
   const timer=setTimeout(()=>setDropped([]),2600)
   return ()=>clearTimeout(timer)
 },[receipt,dropped])
 const single=offer?.kind==='files'&&offer.files.length===1?offer.files[0]:undefined
 const opensPocket=!!offer&&!single
 const offerLabel=offer?.kind==='question'?L('Answer a question','回答问题'):single?.name??
   (offer?.kind==='files'?L('Open '+offer.files.length+' files','查看 '+offer.files.length+' 份文件'):undefined)
 const actionLabel=offer?.kind==='question'?L('Answer: ','回答问题 · ')+offer.title:
   single?L('Open ','打开 ')+single.name:offerLabel
 const activity=L('View current activity','查看当前任务进展')
 const resting=receipt==='received'?L('Added to your draft','已放入草稿'):
   receipt==='failed'?L('Check the upload','请查看上传结果'):
   receipt==='uploading'?L('Taking the file','正在接文件'):offerLabel??status.label
 const caption=event&&!receipt?name(event.from)+L(' hands off to ',' 交给 ')+name(event.to):resting
 const dropLabel=L('Drop to attach','松手放入草稿')
 const capsule = useRef<HTMLDivElement>(null)
 const measure = useRef<HTMLSpanElement>(null)
 useEffect(()=>{
   const shell=capsule.current
   if(!shell||!visible||dropDisabled||threadDisabled)return
   const reset=()=>{delete shell.dataset.fileNearby}
   const look=(e:DragEvent)=>{
     if(!e.dataTransfer?.types.includes('Files'))return
     shell.dataset.fileNearby='true'
     const box=shell.getBoundingClientRect()
     const x=Math.max(-1,Math.min(1,(e.clientX-box.left-box.width/2)/80))
     const y=Math.max(-1,Math.min(1,(e.clientY-box.top-25)/80))
     shell.style.setProperty('--file-gaze-x',x*2+'px')
     shell.style.setProperty('--file-gaze-y',y*1.5+'px')
   }
   const leave=(e:DragEvent)=>{if(!e.relatedTarget)reset()}
   document.addEventListener('dragenter',look)
   document.addEventListener('dragover',look)
   document.addEventListener('dragleave',leave)
   document.addEventListener('drop',reset,true)
   document.addEventListener('dragend',reset,true)
   window.addEventListener('blur',reset)
   return ()=>{
     reset()
     document.removeEventListener('dragenter',look)
     document.removeEventListener('dragover',look)
     document.removeEventListener('dragleave',leave)
     document.removeEventListener('drop',reset,true)
     document.removeEventListener('dragend',reset,true)
     window.removeEventListener('blur',reset)
   }
 },[visible,dropDisabled,threadDisabled])
 useLayoutEffect(() => {
   if (!visible) return
   const shell = capsule.current!
   const label = measure.current!
   const resize = () => {
     const width = Math.ceil(label.getBoundingClientRect().width)
     if (width > 0) shell.style.setProperty('--resting-caption', width + 'px')
   }
   // Settle the width before the incoming Chat is painted.
   shell.style.transitionProperty = 'none'
   resize()
   shell.getBoundingClientRect()
   shell.style.removeProperty('transition-property')
   const observer = new ResizeObserver(resize)
   observer.observe(label)
   return () => observer.disconnect()
 }, [visible])
 return <><ComposerPrimitive.AttachmentDropzone ref={capsule} className="chat-float chat-float-center"
   disabled={dropDisabled} data-offer={offer?.kind} data-receipt={receipt} data-expanded={event ? true : undefined}
   onDropCapture={e=>{
     if(dropDisabled||threadDisabled||!e.dataTransfer.files.length)return
     const box=e.currentTarget.getBoundingClientRect()
     e.currentTarget.style.setProperty('--catch-x',Math.max(-28,Math.min(28,e.clientX-box.left-box.width/2-12))+'px')
     e.currentTarget.style.setProperty('--catch-y',Math.max(-24,Math.min(24,e.clientY-box.top-28))+'px')
     setDropped(Array.from(e.dataTransfer.files))
   }}>
  <button ref={button} type="button" className="chat-companion" data-handoff={event?.id}
   popoverTarget={opensPocket?pocketId:undefined}
   onClick={single?()=>openFile(single):offer?undefined:onOpen}
   data-phase={status.phase} aria-expanded={offer?undefined:panelOpen} aria-controls={opensPocket?pocketId:offer?undefined:'session-panel'}
   aria-haspopup={offer?'dialog':undefined} title={(actionLabel??activity)+(dropDisabled?'':' · '+L('Drop files here to attach','可把文件拖给我'))} aria-label={actionLabel??activity}>
   <CompanionScene actor={actor} phase={phase} paused={hidden} event={event} onFinish={onFinish}/>
   {receipt==='uploading'||receipt==='received'?<span className="companion-paper companion-incoming" aria-hidden="true"><i/></span>:
     offer&&<span className="companion-paper" aria-hidden="true">{offer.kind==='question'?'?':<i/>}</span>}
   <span className="companion-copy"><span className="companion-label" role="status" aria-live="polite" aria-atomic="true">{caption}</span>
     <span className="companion-invite" aria-hidden="true">{L('Hand me the file','把文件递给我')}</span>
     <span className="companion-drop-label" aria-hidden="true">{dropLabel}</span></span>
   <span aria-hidden="true" className="companion-ruler"><span ref={measure}>{resting}</span></span>
  </button>
  {offer&&<button type="button" className="companion-activity" onClick={onOpen} aria-expanded={panelOpen} aria-controls="session-panel"
    title={activity} aria-label={activity}><PanelRight size={13} aria-hidden="true"/></button>}
 </ComposerPrimitive.AttachmentDropzone>
 {offer&&opensPocket&&<CompanionPocket key={offer.kind==='question'?offer.card.id:current.runId} id={pocketId}
   offer={offer} button={button} openFile={openFile} L={L}/>}</>;
}
