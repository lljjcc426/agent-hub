import {useEffect,useState,type RefObject} from 'react'
import {useAui,useAuiState,type AttachmentAdapter,type CompleteAttachment,type PendingAttachment} from '@assistant-ui/react'
import {Download,FileText,LoaderCircle,X} from 'lucide-react'
import type {ChatAttachment} from '../../src/chat-attachments.ts'
import {ImagePreviewButton,type DeliveryFile} from '../ui/delivery-files.tsx'

type Localize=(en:string,zh:string)=>string
export function attachmentParts(file:ChatAttachment):CompleteAttachment {
  return {id:file.id,name:file.name,type:file.previewUrl?'image':'document',contentType:file.mimeType,status:{type:'complete'},content:[{type:'file',filename:file.name,mimeType:file.mimeType,data:file.url},...(file.previewUrl?[{type:'image' as const,image:file.previewUrl}]:[])]}
}
export function attachmentError(code:string,L:Localize){
  if(code==='attachment_too_large')return L('File exceeds 100 MiB.','文件不能超过 100 MiB。')
  if(code==='attachment_limit')return L('Send or remove existing files first (32 max).','最多 32 个文件，请先发送或移除已有文件。')
  if(code==='attachment_missing')return L('File unavailable. Upload it again.','文件已失效，请重新上传。')
  return L('Upload failed. Remove the file and try again.','上传失败，请移除文件后重试。')
}
async function request(url:string,init?:RequestInit){
  const response=await fetch(url,{credentials:'same-origin',...init}),body=await response.json()
  if(!response.ok)throw Error(body.code??'request_failed')
  return body
}
export function createAttachmentAdapter(conversation:()=>Promise<string>,maxBytes:number,L:Localize):AttachmentAdapter {
  const active=new Map<string,AbortController>()
  return {
    accept:'*',
    async *add({file}){
      const id=crypto.randomUUID(),base={id,type:'document',name:file.name,contentType:file.type,file},controller=new AbortController()
      active.set(id,controller)
      yield {...base,status:{type:'running',reason:'uploading',progress:0}}
      try{
        if(file.size>maxBytes)throw Error('attachment_too_large')
        const target=await conversation()
        const result:ChatAttachment=await request('/api/chat/conversations/'+target+'/attachments/'+id+'?name='+encodeURIComponent(file.name),{method:'POST',headers:{'content-type':file.type||'application/octet-stream'},body:file,signal:controller.signal})
        yield {...attachmentParts(result),file,status:{type:'requires-action',reason:'composer-send'}}
      }catch(error){
        if(!controller.signal.aborted)yield {...base,status:{type:'incomplete',reason:'error',message:attachmentError(error instanceof Error?error.message:'',L)}}
      }finally{active.delete(id)}
    },
    async send(attachment:PendingAttachment){
      if(attachment.status.type!=='requires-action')throw Error(attachment.status.type==='incomplete'?attachment.status.message:L('File is still uploading.','文件仍在上传。'))
      return {...attachment,status:{type:'complete'}} as CompleteAttachment
    },
    async remove(attachment){
      active.get(attachment.id)?.abort()
      const part=attachment.content?.find(c=>c.type==='file')
      const target=await conversation(),url=part?.type==='file'?String(part.data):'/api/chat/conversations/'+target+'/attachments/'+attachment.id
      try{await request(url,{method:'DELETE'})}catch(error){if(!(error instanceof Error&&error.message==='attachment_missing'))throw error}
    },
  }
}
export function useFilePaste(shell:RefObject<HTMLDivElement|null>,enabled:boolean,addAttachment:(file:File)=>Promise<unknown>){
  useEffect(()=>{
    if(!enabled)return
    const paste=(event:ClipboardEvent)=>{
      const {target,clipboardData}=event
      if(event.defaultPrevented||!clipboardData||!(target instanceof Element))return
      if(target===document.body){
        if(document.querySelector('dialog[open], [role="dialog"]:popover-open'))return
      }else if(!shell.current?.contains(target))return
      const editor=target.closest('input, textarea, [contenteditable], [role="textbox"]')
      if(editor&&!editor.matches('.composer-input'))return
      if(target.closest('dialog, [role="dialog"]'))return
      const files=Array.from(clipboardData.files)
      if(!files.length)for(const item of clipboardData.items){
        if(item.kind==='file'){
          const file=item.getAsFile()
          if(file)files.push(file)
        }
      }
      if(!files.length)return
      event.preventDefault()
      // The composer shows the draft card and any upload error for each accepted file.
      void Promise.allSettled(files.map(file=>addAttachment(file)))
    }
    document.addEventListener('paste',paste)
    return ()=>document.removeEventListener('paste',paste)
  },[addAttachment,enabled,shell])
}
type MessageAttachment = Pick<ChatAttachment,'id'|'name'> & Partial<Pick<ChatAttachment,'bytes'|'url'|'previewUrl'>>

function fileSize(bytes: number) {
  if(bytes<1024)return bytes+' B'
  if(bytes<1048576)return Math.ceil(bytes/1024)+' KB'
  return (bytes/1048576).toFixed(1)+' MB'
}

export function MessageAttachments({files,L,onPreview,pending=false}:{
  files:readonly MessageAttachment[];L:Localize;onPreview:(file:DeliveryFile)=>void;pending?:boolean
}){
  if(!files.length)return null
  return <div className="message-attachments">{files.map(file=>{
    if(file.previewUrl&&file.url){
      const preview:DeliveryFile={name:file.name,size:file.bytes??0,preview:'image',href:file.url,previewHref:file.previewUrl}
      return <ImagePreviewButton key={file.id} file={preview} onOpen={()=>onPreview(preview)} L={L}/>
    }
    const content=<>
      <FileText size={16} aria-hidden="true"/>
      <span className="attachment-info">
        <strong>{file.name}</strong>
        {file.bytes!==undefined&&<span>{fileSize(file.bytes)}</span>}
      </span>
    </>
    if(pending||!file.url)return <span key={file.id} className="chat-attachment" title={file.name}>{content}</span>
    return <a key={file.id} className="chat-attachment" href={file.url} download={file.name} title={L('Download ','下载 ')+file.name}>
      {content}<Download size={14} aria-hidden="true"/>
    </a>
  })}</div>
}

export function OutgoingAttachments({files,L,onPreview}:{
  files:readonly CompleteAttachment[];L:Localize;onPreview:(file:DeliveryFile)=>void
}){
  return <MessageAttachments pending L={L} onPreview={onPreview} files={files.map(file=>{
    const image=file.content.find(part=>part.type==='image')
    const source=file.content.find(part=>part.type==='file')
    return {id:file.id,name:file.name,bytes:file.file?.size,previewUrl:image?.image,url:source?.data}
  })}/>
}
export function DraftAttachment({L}:{L:Localize}){
  const aui=useAui(),attachment=useAuiState(s=>s.attachment),[removing,setRemoving]=useState(false),[error,setError]=useState('')
  const image=attachment.content?.find(c=>c.type==='image'),uploading=attachment.status.type==='running',failed=attachment.status.type==='incomplete'
  async function remove(){
    setRemoving(true);setError('')
    try{
      // Restored drafts are complete runtime attachments; their persisted upload still needs removal.
      if(attachment.status.type==='complete'){
        const part=attachment.content?.find(c=>c.type==='file')
        if(part?.type==='file')await request(String(part.data),{method:'DELETE'})
      }
      await aui.attachment().remove()
    }catch{setError(L('Could not remove. Try again.','移除失败，请重试。'))}finally{setRemoving(false)}
  }
  const status=error||(attachment.status.type==='incomplete'?attachment.status.message:
    uploading?L('Uploading…','上传中…'):undefined)
  const thumbnail=image?.type==='image'&&!error&&!failed
  const removeButton=<button type="button" className="icon-button" disabled={removing} onClick={()=>void remove()}
    aria-label={L('Remove ','移除 ')+attachment.name}>{removing?<LoaderCircle size={14} className="spin"/>:<X size={14}/>}</button>
  return <div className={'chat-attachment draft-attachment'+(thumbnail?' draft-attachment-thumbnail':'')} data-failed={failed||!!error}>
    {thumbnail?<img src={image.image} alt={attachment.name}/>:<>
      {uploading?<LoaderCircle size={16} className="spin"/>:<FileText size={16} aria-hidden="true"/>}
      <span className="attachment-info">
        <strong title={attachment.name}>{attachment.name}</strong>
        {status&&<span role="status" title={status}>{status}</span>}
      </span>
    </>}
    {removeButton}
  </div>
}
