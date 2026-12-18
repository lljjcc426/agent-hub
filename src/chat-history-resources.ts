import {containsAppAccess} from './connected-apps/visibility.ts'
import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat,open,type FileHandle} from 'node:fs/promises'
import {maxInlineImageBytes} from './execution-limits.ts'
import {imagePreviewMime} from './chat-images.ts'
import {textPage} from './context-budget.ts'
import type {ChatMessage,ChatRun} from './chat.ts'
import type {ChatReadContext} from './chat-retained-artifacts.ts'
import {operationResult,type PermissionAction,type ToolResult} from './chat-permissions.ts'
import {workbenchDirectory} from './chat-workbench-files.ts'
import type {ContextManifest} from './router-memory.ts'
import type {Runtime} from './runtime.ts'
import type {Principal} from './resources.ts'
import {stableDigest} from './sources.ts'
import {ToolResourceUnavailable} from './tool-dispatch.ts'
import type {TaskContinuation} from './task-context.ts'
import type {WorkItem} from './work.ts'
import type {Delegation} from './worker-manager.ts'

type Input={resource:string;offset:number;limit:number;pageSize:number;cursor?:string}
type Access=ChatReadContext&{after:number;pending:Set<string>}
type Receipt={connectorAccess?:{connection:string}[];id:string;activity?:string;ticketId?:string;assignmentId?:string;contextId?:string;at:number;tool?:string;result:ToolResult}
type CallOrigin={conversationId:string;runId:string;ticketId?:string}
type ToolCall=CallOrigin&{id:string;name:string;kind:string;state:string;startedAt:number;endedAt?:number;action?:string;target?:string}
type ReceiptMetadata=Omit<Receipt,'result'>
type Reader={principal:Principal;manifest?:ContextManifest}
const unavailable=()=>new ToolResourceUnavailable('Record unavailable or outside this private Chat.')
const families=new Set(['chat-history','chat-attachment','chat-operations','chat-operation','chat-call','chat-job','chat-directory','chat-file'])
export const privateChatResources=['chat-history','chat-history/<message-id>','chat-attachment/<message-id>/<file-id>','chat-operations','chat-operations/<ticket-id>','chat-operation/<id>','chat-call/<id>','chat-job/<id>','chat-directory','chat-directory/<path>','chat-file/<path>']

/** Read the records of the originating personal Chat under the current task and entry authorities. */
export class ChatHistoryResources {
  private verifiedFiles=new Set<string>()
  constructor(private host:Runtime){}
  handles(resource:string){return families.has(resource.split('/',1)[0]!)}
  access(p:Principal):Access|undefined {
    if(p.agentId||p.triggerId||p.chatTriggerId)return
    let triggerId=p.routerTriggerId,after=0
    if(p.ticketId){
      const assignment=this.host.store.get<Delegation>('worker-assignment',p.ticketId)
      if(!p.assignmentId||assignment?.mode!=='host'||assignment.scopedBrief||assignment.sourceFromChat||
        !this.host.validWork({ticketId:p.ticketId,assignmentId:p.assignmentId}))return
      triggerId=this.host.taskAuthority(p.ticketId)?.parentTrigger
      after=this.host.store.get<TaskContinuation>('task-continuation',p.ticketId)?.at??0
    }
    if(!triggerId||!this.host.store.get('chat-run',triggerId))return
    let ctx:ChatReadContext
    try{ctx=this.host.chat.retained.context(triggerId)}catch{return}
    if(!this.host.chat.personalManagement({trigger:ctx.trigger,discussion:ctx.chat.discussion,scoped:ctx.scoped})||
      p.ticketId&&!this.host.chat.retained.taskAllowed(ctx,ctx.chat,p.ticketId))return
    return {...ctx,after,pending:this.host.chat.pendingInputs(triggerId)}
  }
  private runAllowed(c:Access,id:string){
    if(!id||c.pending.has(id))return false
    const run=this.host.store.get<ChatRun>('chat-run',id)
    if(!run||run.cancelled||run.cancelRequested||run.conversationId!==c.chat.id||this.host.memory.cleanup.blocked('chat-run',id,run))return false
    try{this.host.routerIngress.authority(id,c.chat.discussion);return true}catch{return false}
  }
  private taskAllowed(c:Access,ticketId:string|undefined,at:number){
    if(!Number.isSafeInteger(at)||at<=c.after)return false
    if(!ticketId)return true
    const prior=this.host.store.get<TaskContinuation>('task-continuation',ticketId)
    return (!prior||at>prior.at)&&this.host.chat.retained.taskAllowed(c,c.chat,ticketId)
  }
  private receiptContext(c:Access,r:ReceiptMetadata){
    if(containsAppAccess(r.connectorAccess))throw unavailable()
    const origin=r.activity&&this.host.store.get<CallOrigin>('chat-call',r.activity)
    if(!origin||origin.ticketId!==r.ticketId||origin.conversationId!==c.chat.id||!this.runAllowed(c,origin.runId)||
      !this.taskAllowed(c,r.ticketId,r.at)||this.host.memory.cleanup.blocked('chat-call',r.activity!,origin)||
      this.host.memory.cleanup.blocked('model-tool-receipt',r.id,r))throw unavailable()
    const manifest=r.contextId?this.host.store.get<ContextManifest>('context-manifest',r.contextId):undefined
    if(c.scoped&&(!manifest||manifest.scopeId!==c.scoped.route.scopeId||manifest.entryId!==c.scoped.route.entryId)||
      r.contextId&&!manifest)throw unavailable()
    if(manifest)this.host.memory.validate(manifest)
    return {manifest,runId:origin.runId}
  }
  private bind(c:Access,reader:Reader,runId:string,source?:ContextManifest){
    const ticket=reader.principal.ticketId
    const saved=ticket?this.host.store.get<{manifest:ContextManifest}>('task-context',ticket):undefined
    const target=reader.manifest??saved?.manifest
    if(!target||!c.scoped)return
    this.host.memory.bindInputs(c.scoped,target,[runId])
    if(source&&target.id!==source.id)this.host.memory.inherit(target,source)
    if(saved)this.host.store.put('task-context',ticket!,{...saved,manifest:target})
  }
  /** Older ledgers also contain model input snapshots. Only tool outputs are shared. */
  readReceipt(c:Access,p:Principal,r:Receipt,input:Input,manifest?:ContextManifest){
    if(typeof r.result?.success!=='boolean'||!Array.isArray(r.result.contentItems))throw unavailable()
    const source=this.receiptContext(c,r)
    this.bind(c,{principal:p,manifest},source.runId,source.manifest)
    return this.page(input,r.result,c.chat.id)
  }
  private messageAllowed(c:Access,m:ChatMessage){
    return m.conversationId===c.chat.id&&this.runAllowed(c,m.runId)&&this.taskAllowed(c,m.ticketId,m.createdAt)&&
      !this.host.memory.cleanup.blocked('chat-message',m.id,m)&&!m.id.startsWith('card-preview:')
  }
  private operation(c:Access,id:string,a=this.host.permissions.get(id),includeResult=true){
    if(!a||a.actor.conversationId!==c.chat.id||!this.runAllowed(c,a.actor.runId)||
      !this.taskAllowed(c,a.actor.ticketId,a.createdAt)||this.host.memory.cleanup.blocked('chat-permission',id,a))throw unavailable()
    const {target,action,branch,sha}=a.facts
    return {tool:a.tool,action,target,branch,sha,ticketId:a.actor.ticketId,at:a.createdAt,
      state:a.phase==='complete'&&a.receipt?(a.receipt.success?'succeeded':'failed'):a.phase,
      ...(includeResult&&a.receipt&&!containsAppAccess([{connection:a.facts.connection??''}])?{result:operationResult(a.receipt)}:{})}
  }
  private call(c:Access,id:string,call=this.host.store.get<ToolCall>('chat-call',id)){
    if(!call||call.kind!=='tool'||call.conversationId!==c.chat.id||!this.runAllowed(c,call.runId)||
      !this.taskAllowed(c,call.ticketId,call.startedAt)||this.host.memory.cleanup.blocked('chat-call',id,call))throw unavailable()
    return {kind:'call',tool:call.name,ticketId:call.ticketId,at:call.startedAt,endedAt:call.endedAt,
      state:call.state,action:call.action,target:call.target,resource:'chat-call/'+id}
  }
  private job(c:Access,id:string){
    const item=this.host.store.get<WorkItem>('work',id)
    // Legacy jobs carry a task ID. Require its original and current Chat authority to agree.
    const assignment=item&&this.host.store.get<Delegation>('worker-assignment',item.ticketId)
    if(!item||item.kind!=='shell'||!assignment?.parentTrigger||assignment.discussion!==c.chat.discussion||
      !this.runAllowed(c,assignment.parentTrigger)||!this.taskAllowed(c,item.ticketId,item.createdAt)||
      this.host.memory.cleanup.blocked('work',id,item))throw unavailable()
    const saved=this.host.store.get<{manifest:ContextManifest}>('task-context',item.ticketId)
    if(c.scoped&&(!saved||saved.manifest.entryId!==c.scoped.route.entryId||saved.manifest.scopeId!==c.scoped.route.scopeId))throw unavailable()
    if(saved)this.host.memory.validate(saved.manifest)
    return {item,runId:assignment.parentTrigger,manifest:saved?.manifest}
  }
  reviewCommand(triggerId:string,jobId:string,manifest?:ContextManifest){
    const principal={routerTriggerId:triggerId},c=this.access(principal)
    if(!c)return
    const {item,runId,manifest:source}=this.job(c,jobId)
    const tail=this.host.work.savedOutputTail(item,768).replace(/^[\uDC00-\uDFFF]/u,'')
    const command=textPage(item.command??'',0,240)
    this.bind(c,{principal,manifest},runId,source)
    return {resource:'chat-job/'+item.id,command:command.text,...(command.nextOffset!==null?{commandTruncated:true}:{}),
      exitCode:item.exitCode,outputTail:tail}
  }
  private page(input:Input,value:unknown,scope:string){
    const text=typeof value==='string'?value:JSON.stringify(value),cursor=stableDigest([scope,input.resource,text])
    if(input.cursor&&input.cursor!==cursor)throw Error('This record changed while reading. Open its first page again.')
    return {...textPage(text,input.offset,input.limit),resource:input.resource,cursor}
  }
  private index(c:Access,input:Input,ticket:string|undefined,messages:boolean){
    if(ticket&&!this.host.chat.retained.taskAllowed(c,c.chat,ticket))throw unavailable()
    const db=this.host.store.db
    // Keep an upper bound so calls and messages appended while paging cannot move existing rows.
    const high=input.cursor?Number(input.cursor.split('.')[0]):Number(db.prepare('SELECT max(rowid) AS n FROM records').get()?.n??0)
    const cursor=high+'.'+stableDigest([high,c.chat.id,c.after,input.resource])
    if(!Number.isSafeInteger(high)||high<0||input.cursor&&input.cursor!==cursor)throw unavailable()
    const source=messages?`SELECT rowid AS pos,kind,id FROM records WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=?`:
      `SELECT rowid AS pos,kind,id FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.conversationId')=? ${ticket?"AND json_extract(body,'$.actor.ticketId')=?":''}
       UNION ALL SELECT rowid AS pos,kind,id FROM records WHERE kind='chat-call' AND json_extract(body,'$.kind')='tool'
       AND json_extract(body,'$.conversationId')=? ${ticket?"AND json_extract(body,'$.ticketId')=?":''}
       UNION ALL SELECT r.rowid AS pos,r.kind,r.id FROM records c JOIN records r ON r.kind='model-tool-receipt' AND json_extract(r.body,'$.activity')=c.id
       WHERE c.kind='chat-call' AND json_extract(c.body,'$.conversationId')=? ${ticket?"AND json_extract(c.body,'$.ticketId')=?":''}
       AND json_type(r.body,'$.result.success') IN ('true','false') AND json_type(r.body,'$.result.contentItems')='array'
       UNION ALL SELECT j.rowid AS pos,j.kind,j.id FROM records a JOIN records j
       ON j.kind='work' AND json_extract(j.body,'$.ticketId')=a.id AND json_extract(j.body,'$.kind')='shell'
       WHERE a.kind='worker-assignment' AND json_extract(a.body,'$.discussion')=? ${ticket?'AND a.id=?':''}`
    const args=ticket?[c.chat.id,ticket]:[c.chat.id],bindings=messages?args:[...args,...args,...args,c.chat.discussion,...(ticket?[ticket]:[])]
    const rows=db.prepare(`SELECT kind,id FROM (${source}) WHERE pos<=? ORDER BY pos DESC LIMIT -1 OFFSET ?`).iterate(...bindings,high,input.offset)
    const hasCleanupRoots=this.host.store.historyFence.current().roots.size>0
    // Normally an index page loads only metadata. An active cleanup fence also checks references in the original body.
    const meta=db.prepare(`SELECT ${hasCleanupRoots?'body':"json_remove(body,'$.args','$.receipt.contentItems','$.result.contentItems')"} AS body FROM records WHERE kind=? AND id=?`)
    const items:object[]=[];let scanned=0
    for(const row of rows){
      if(items.length===Math.min(input.pageSize,40))return {resource:input.resource,items,cursor,nextOffset:input.offset+scanned}
      scanned++
      const id=String(row.id)
      if(messages){
        const m=this.host.store.get<ChatMessage>('chat-message',id)!
        if(this.messageAllowed(c,m))items.push({resource:'chat-history/'+id,role:m.role,speaker:m.speaker?.label,ticketId:m.ticketId,
          at:m.createdAt,preview:m.text.slice(0,160),attachmentCount:(m.attachments?.length??0)+(m.deliveries?.length??0)})
      }else if(row.kind==='work'){
        try{
          const {item}=this.job(c,id)
          items.push({kind:'job',tool:'workspace_shell',resource:'chat-job/'+id,ticketId:item.ticketId,at:item.createdAt,state:item.state,exitCode:item.exitCode})
        }catch{continue}
      }else if(row.kind==='chat-call'){
        try{items.push(this.call(c,id))}catch{continue}
      }else if(row.kind==='chat-permission'){
        const a=JSON.parse(String(meta.get(row.kind,id)!.body)) as PermissionAction
        try{items.push({...this.operation(c,id,a,false),kind:'operation',resource:'chat-operation/'+id})}catch{continue}
      }else{
        const r=JSON.parse(String(meta.get('model-tool-receipt',id)!.body)) as Receipt
        try{this.receiptContext(c,r)}catch{continue}
        items.push({kind:'result',resource:'model-tool-receipt/'+id,tool:r.tool,ticketId:r.ticketId,at:r.at,success:r.result.success})
      }
    }
    return {resource:input.resource,items,cursor,nextOffset:null}
  }
  async read(input:Input,p:Principal,manifest?:ContextManifest){
    const access=()=>{const c=this.access(p);if(!c)throw unavailable();return c}
    const c=access(),slash=input.resource.indexOf('/'),family=slash<0?input.resource:input.resource.slice(0,slash)
    const key=slash<0?'':input.resource.slice(slash+1)
    if(family==='chat-operations'||family==='chat-history'&&!key)return this.index(c,input,key||undefined,family==='chat-history')
    const reader={principal:p,manifest}
    if(family==='chat-job'){
      const {item,runId,manifest:source}=this.job(c,key)
      this.bind(c,reader,runId,source)
      const output=this.host.work.view(item,input.offset,input.limit)
      const cursor=stableDigest([c.chat.id,item.id,item.endedAt,item.state,output.outputCharacters])
      if(input.cursor&&input.cursor!==cursor)throw Error('Job output changed. Open its first page again.')
      return {resource:input.resource,command:item.command,state:item.state,exitCode:item.exitCode,text:output.output,
        offset:output.outputOffset,characters:output.outputCharacters,nextOffset:output.nextOffset,cursor}
    }
    if(family==='chat-call'){
      const call=this.host.store.get<ToolCall>('chat-call',key),value=this.call(c,key,call)
      this.bind(c,reader,call!.runId)
      return this.page(input,value,c.chat.id)
    }
    if(family==='chat-operation'){
      const action=this.host.permissions.get(key),value=this.operation(c,key,action)
      this.bind(c,reader,action!.actor.runId)
      return this.page(input,value,c.chat.id)
    }
    if(family==='chat-history'||family==='chat-attachment'){
      const split=key.lastIndexOf('/'),id=family==='chat-history'?key:key.slice(0,split)
      const m=this.host.store.get<ChatMessage>('chat-message',id)
      if(!m||!this.messageAllowed(c,m))throw unavailable()
      const ref=(fileId:string)=>'chat-attachment/'+m.id+'/'+fileId
      if(family==='chat-history'){
        this.bind(c,reader,m.runId)
        return this.page(input,{...m,
          attachments:m.attachments?.map(a=>({id:a.id,name:a.name,mimeType:a.mimeType,bytes:a.bytes,resource:ref(a.id)})),
          deliveries:m.deliveries?.map(d=>({id:d.id,name:d.name,mimeType:d.mime,bytes:d.size,resource:ref(d.id)}))},c.chat.id)
      }
      const fileId=key.slice(split+1),file=m.attachments?.find(a=>a.id===fileId)
      if(!(file||m.deliveries?.some(d=>d.id===fileId)))throw unavailable()
      const verify=()=>{
        const current=access(),message=this.host.store.get<ChatMessage>('chat-message',id)
        if(!message||!this.messageAllowed(current,message)||
          ![...message.attachments??[],...message.deliveries??[]].some(item=>item.id===fileId))throw unavailable()
        this.bind(current,reader,message.runId)
      }
      if(this.host.store.get<{kind?:string}>('asset',fileId)?.kind==='chat-upload'){
        const principal=p.ticketId?p:{chatTriggerId:c.trigger.id},upload=this.host.chat.uploads.authorize(fileId,principal)
        const page=await this.storedFile(input,upload.path,upload.bytes,upload.sha256,upload.previewType)
        this.host.chat.uploads.authorize(fileId,principal)
        verify();return page
      }
      if(file?.url.startsWith('/api/browser/screenshots/')){
        const capture=this.host.browser.screenshot(c.chat.owner,fileId)
        if(capture.conversationId!==c.chat.id||!this.taskAllowed(c,capture.ticketId,m.createdAt))throw unavailable()
        const page=await this.storedFile(input,capture.path,capture.bytes,capture.sha256,capture.mime)
        this.host.browser.screenshot(c.chat.owner,fileId)
        verify();return page
      }
      const retained=await this.host.chat.retainedDelivery(c.chat.id,c.chat.owner,fileId)
      const verifyDelivery=()=>{
        const row=this.host.store.get<{published?:boolean;conversationId:string}>('chat-delivery',fileId)
        if(!row?.published||row.conversationId!==c.chat.id||this.host.memory.cleanup.blocked('chat-delivery',fileId,row))throw unavailable()
        retained?.checkSource();verify()
      }
      if(retained?.file){
        const {file,item,reference}=retained
        try{
          const page=await this.bytes(input,file.handle,item.size,reference.sha256,item.mime)
          await file.verify();verifyDelivery();return page
        }finally{await file.handle.close()}
      }
      const delivery=retained??this.host.chat.delivery(c.chat.id,c.chat.owner,fileId)
      const page=await this.bytes(input,delivery.bytes,delivery.item.size,fileId,delivery.item.mime)
      verifyDelivery();return page
    }
    const root=await this.host.chat.prepareWorkbench(c.chat.id,c.chat.owner)
    if(family==='chat-directory'){
      const entries=await workbenchDirectory(root,key)
      if(this.host.chat.workbenchRoot(access().chat.id,c.chat.owner)!==root)throw unavailable()
      return this.page(input,entries,c.chat.id)
    }
    const file=await this.host.chat.workbenchFile(c.chat.id,c.chat.owner,key)
    try{
      const stat=await file.handle.stat({bigint:true})
      const version=stableDigest([root,key,String(stat.ino),String(stat.dev),String(stat.ctimeNs)])
      const page=await this.bytes(input,file.handle,file.size,version)
      await file.verify()
      if(this.host.chat.workbenchRoot(access().chat.id,c.chat.owner)!==root)throw unavailable()
      return page
    }finally{await file.handle.close()}
  }
  /** Verify stored attachment bytes once per immutable filesystem version, then read bounded ranges. */
  private async storedFile(input:Input,path:string,size:number,digest?:string,mime?:string){
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const stat=await file.stat({bigint:true})
      if(!stat.isFile()||stat.nlink!==1n||stat.size!==BigInt(size))throw unavailable()
      const version=stableDigest([path,String(stat.dev),String(stat.ino),String(stat.ctimeNs),digest])
      if(digest&&!this.verifiedFiles.has(version)){
        const hash=createHash('sha256')
        for await(const chunk of file.createReadStream({autoClose:false}))hash.update(chunk)
        if(hash.digest('hex')!==digest)throw unavailable()
        if(this.verifiedFiles.size>=128)this.verifiedFiles.delete(this.verifiedFiles.values().next().value!)
        this.verifiedFiles.add(version)
      }
      const page=await this.bytes(input,file,size,version,mime)
      const after=await lstat(path,{bigint:true})
      if(after.dev!==stat.dev||after.ino!==stat.ino||after.ctimeNs!==stat.ctimeNs)throw unavailable()
      return page
    }finally{await file.close()}
  }
  /** Byte offsets keep text and binary files pageable without reading a whole workspace file. */
  private async bytes(input:Input,source:FileHandle|Uint8Array,size:number,version:string,mime?:string){
    const cursor=stableDigest([input.resource,version,size])
    if(input.cursor&&cursor!==input.cursor)throw unavailable()
    const offset=Math.min(input.offset,size),visual=mime?.startsWith('image/')&&size<=maxInlineImageBytes&&offset===0
    const length=visual?size:Math.min(input.limit,size-offset)
    let bytes:Buffer
    if(source instanceof Uint8Array){
      if(source.byteLength!==size)throw unavailable()
      bytes=Buffer.from(source.buffer,source.byteOffset+offset,length)
    }
    else{
      bytes=Buffer.alloc(length)
      for(let n=0;n<length;){
        const read=await source.read(bytes,n,length-n,offset+n)
        if(!read.bytesRead)throw unavailable()
        n+=read.bytesRead
      }
    }
    const picture=visual&&imagePreviewMime(bytes)
    if(picture)return {kind:'image',mimeType:picture,data:bytes.toString('base64')}
    let content=bytes.toString('base64'),encoding='base64',consumed=length
    if(!bytes.includes(0)){
      try{
        const decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes,{stream:offset+length<size})
        if(decoded||!length){content=decoded;encoding='utf8';consumed=Buffer.byteLength(decoded)}
      }catch{/* Binary pages are returned losslessly. */}
    }
    return {resource:input.resource,encoding,text:content,bytes:size,offset,cursor,nextOffset:offset+consumed<size?offset+consumed:null}
  }
}
