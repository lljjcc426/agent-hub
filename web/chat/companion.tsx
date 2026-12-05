import {useEffect,useId,useLayoutEffect,useRef,useState,type RefObject} from 'react'
import {FileText,X} from 'lucide-react'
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

export function ChatCompanion({status:current,onOpen,L,actor,event,onFinish,visible,panelOpen,offer,openFile}:{
 actor:Speaker; event?:Handoff; onFinish:(id:string)=>void
 status:CompanionStatus; onOpen:()=>void; L:Localize; visible:boolean; panelOpen?:boolean
 offer?:CompanionOffer;openFile:(file:ChatDelivery)=>void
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
 const offerButton=useRef<HTMLButtonElement>(null)
 const pocketId=useId()
 const single=offer?.kind==='files'&&offer.files.length===1?offer.files[0]:undefined
 const opensPocket=!!offer&&!single
 const offerLabel=offer?.kind==='question'?L('Answer a question','回答问题'):single?.name??
   (offer?.kind==='files'?L('Open '+offer.files.length+' files','查看 '+offer.files.length+' 份文件'):undefined)
 const actionLabel=offer?.kind==='question'?L('Answer: ','回答问题 · ')+offer.title:
   single?L('Open ','打开 ')+single.name:offerLabel
 const activity=L('Team overview','团队概览')
 const resting=offerLabel??(actor.kind==='worker'?actor.label:'')
 const caption=event?name(event.from)+L(' hands off to ',' 交给 ')+name(event.to):resting
 const capsule = useRef<HTMLDivElement>(null)
 const measure = useRef<HTMLSpanElement>(null)
 useLayoutEffect(() => {
   if (!visible) return
   const shell = capsule.current!
   const label = measure.current!
   const resize = () => {
     const width = Math.ceil(label.getBoundingClientRect().width)
     shell.style.setProperty('--resting-caption', width + 'px')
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
 return <><div ref={capsule} className="chat-float chat-float-center"
   data-offer={offer?.kind} data-expanded={event ? true : undefined}>
  <button ref={button} type="button" className="chat-companion" data-handoff={event?.id}
   onClick={onOpen} data-phase={status.phase} aria-expanded={panelOpen} aria-controls="session-panel"
   title={activity} aria-label={activity}>
   <CompanionScene actor={actor} phase={phase} paused={hidden} event={event} onFinish={onFinish}/>
   {offer&&<span className="companion-paper" aria-hidden="true">{offer.kind==='question'?'?':<i/>}</span>}
   <span className="companion-copy" data-offer-caption={offer&&!event||undefined}>
     <span className="companion-label" role="status" aria-live="polite" aria-atomic="true">{caption}</span>
   </span>
   <span aria-hidden="true" className="companion-ruler"><span ref={measure}>{resting}</span></span>
  </button>
  {offer&&!event&&<button ref={offerButton} type="button" className="companion-offer-action"
    popoverTarget={opensPocket?pocketId:undefined} onClick={single?()=>openFile(single):undefined}
    aria-haspopup="dialog" title={actionLabel} aria-label={actionLabel}>{offerLabel}</button>}
 </div>
 {offer&&opensPocket&&<CompanionPocket key={offer.kind==='question'?offer.card.id:current.runId} id={pocketId}
   offer={offer} button={offerButton} openFile={openFile} L={L}/>}</>;
}
