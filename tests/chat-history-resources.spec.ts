import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import {Runtime} from '../src/runtime.ts'
import {resourcePage} from '../src/execution-limits.ts'
import {configSchema} from '../src/config.ts'
import type {ModelRequest} from '../src/model.ts'
import type {ToolResult} from '../src/chat-permissions.ts'

const hosts:Runtime[]=[],roots:string[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true})})

function fixture(model:(r:ModelRequest)=>Promise<unknown>){
 const root=mkdtempSync(join(tmpdir(),'roppo-chat-context-')),project=join(root,'project')
 mkdirSync(project);roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled',autoRecover:false},execution:{
  router:{mode:'host'},management:{enabled:true},workers:[{id:'builder',backend:'codex'},{id:'reader',backend:'codex'}]},
  sources:[{id:'local',kind:'local',cwd:project,sandbox:'workspace-write',allowedActors:['operator']}]})
 const h=new Runtime(config,{model:{async run(r){
  const threadId=r.threadId??randomUUID(),turnId=randomUUID()
  r.onThread?.(threadId);r.onTurn?.(turnId)
  return {threadId,turnId,text:JSON.stringify(await model(r))}
 }}});hosts.push(h)
 h.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'local',name:'Team',
  managers:[JSON.stringify(['local','operator'])],sourceIds:['local'],workerIds:['reader','builder'],backendIds:['codex']}})
 const owner='local-operator',chat=h.chat.create(owner)
 const send=(text:string,attachments?:string[],chatId=chat.id)=>h.chat.send(chatId,owner,{text,attachments,clientMessageId:randomUUID()}).runId
 const assign=async(id:string,workerId:string,chatId=chat.id)=>{
  const discussion='local:chat:'+chatId,trigger=h.store.triggers.get(id)!,scoped=h.scopes.context(trigger,discussion)
  return (await h.manager.call({action:'assign',id:workerId,text:'Read the record',requestId:randomUUID(),revision:h.settings.current().revision},
    {trigger,discussion,scoped,manifest:scoped&&h.memory.build(scoped,{},'codex').manifest}) as {ticketId:string}).ticketId
 }
 return {h,chat,owner,project,root,send,assign}
}
const settled={state:'waiting',summary:'Recorded',reply:'',question:null,handbacks:[]}
async function until(h:Runtime,condition:()=>boolean){
 for(let i=0;i<350;i++){await h.tick();if(condition())return;await new Promise(ok=>setTimeout(ok,5))}
 throw Error('The delegated turn did not finish')
}
function data(result:ToolResult){if(!result.success)throw Error(JSON.stringify(result));return JSON.parse(result.contentItems[0]!.text!)}

it('reads the previous task from a new private Chat Worker and Router through their normal tools',async()=>{
 let source='',first='',attachment='',second='',reader='',ticketMessage='',toolRef='',observed:any,problem:unknown,runCount=0
 const jobId=randomUUID(),log='line 1\n'+('kept output\n'.repeat(4500))+'last line'
 const f=fixture(async r=>{
  if(r.role!=='worker')return {reply:''}
  if(r.activity?.workerId==='builder'){
   runCount++
   await r.onTool!('connector_tool_search',{},'first-catalogue')
   return {...settled,state:'blocked',summary:'Push rejected with HTTP 403',reply:'The remote refused the push.',question:'Allow the GitHub connection to push?',askedBy:first}
  }
  try{
   const read=async(resource:string,options={})=>data(await r.onTool!('resource_read',{resource,...options},randomUUID()))
   const indexed=await read('chat-operations/'+source)
   const permission=indexed.items.find((v:any)=>v.tool==='github_git'&&v.state==='failed')
   const saved=indexed.items.find((v:any)=>v.kind==='result'&&v.tool==='connector_tool_search')
   expect(permission,JSON.stringify(indexed)).toBeDefined()
   expect(saved).toBeDefined()
   const job=indexed.items.find((v:any)=>v.kind==='job')
   const head=await read(job.resource)
   const tail=await read(job.resource,{offset:head.nextOffset,cursor:head.cursor})
   expect(head.text+tail.text).toBe(log)
   expect(tail.nextOffset).toBeNull()
   toolRef=saved.resource
   const history=await read('chat-history')
   ticketMessage=history.items.find((v:any)=>v.preview==='Original private instructions').resource
   const message=JSON.parse((await read(ticketMessage)).text)
   const file=await read('chat-file/README.md',{limit:8})
   observed={permission:JSON.parse((await read(permission.resource)).text),otherTool:JSON.parse((await read(saved.resource)).text),
    message,upload:(await read(message.attachments[0].resource)).text,directory:(await read('chat-directory')).text,
    project:file.text+(await read('chat-file/README.md',{offset:file.nextOffset,cursor:file.cursor})).text}
  }catch(e){problem=e}
  return settled
 })
 const {h,chat,owner,project}=f
 writeFileSync(join(project,'README.md'),'project 确认内容')
 attachment=randomUUID()
 await h.chat.uploads.upload(chat.id,owner,attachment,{name:'note.txt',mimeType:'text/plain'},(async function*(){yield Buffer.from('original upload')})())
 first=f.send('Original private instructions',[attachment]);source=await f.assign(first,'builder')
 await until(h,()=>!!h.store.get<any>('run',source)?.turnId&&h.store.get<any>('run',source)?.phase==='idle')
 const task=h.store.tickets.get(source)!
 expect(task.assignments.at(-1)?.report?.summary).toBe('Push rejected with HTTP 403')
 expect(task.attention?.triggerId).toBe(task.origin.triggerId)
 // Shape of the already-persisted 4337 push receipt. No GitHub write is sent by this test.
 h.store.put('work',jobId,{id:jobId,ticketId:source,assignmentId:task.assignments.at(-1)!.id,kind:'shell',
  command:'run tests',createdAt:Date.now(),endedAt:Date.now(),state:'completed',exitCode:0})
 h.store.put('work-request',[source,task.assignments.at(-1)!.id,'root','run-tests'].join(':'),jobId)
 writeFileSync(join(h.work.directory,jobId+'.output'),log)
 const workbench=h.chat.workbenchJobs(chat.id,owner,{page:0,offset:0})
 expect(workbench.jobs.map(job=>job.id)).toEqual([jobId])
 expect(workbench.selected).toMatchObject({id:jobId,command:'run tests',exitCode:0,output:log.slice(0,resourcePage.defaultCharacters)})
 expect(()=>h.chat.workbenchJobs(h.chat.create(owner).id,owner,{jobId,page:0,offset:0})).toThrow('unavailable')
 const permission='permission:'+randomUUID()
 h.store.put('chat-permission',permission,{id:permission,actor:{ticketId:source,conversationId:chat.id,triggerId:first,runId:first,workerId:'builder',mode:'full'},
  tool:'github_git',args:{},facts:{target:'pythc/agent-hub',action:'push',branch:'fix/example'},phase:'complete',approved:true,automatic:true,createdAt:Date.now(),
  receipt:{success:false,contentItems:[{type:'inputText',text:'{"httpStatus":403,"status":"access_denied"}'}]}})
 second=f.send('Read the earlier result');reader=await f.assign(second,'reader')
 await until(h,()=>Boolean(observed||problem))
 expect(problem).toBeUndefined()
 expect(observed.permission).toMatchObject({state:'failed',action:'push',target:'pythc/agent-hub',result:{success:false}})
 expect(observed.permission.result.contentItems[0].text).toContain('403')
 expect(observed.otherTool.success).toBe(true)
 expect(observed.message.text).toBe('Original private instructions');expect(observed.upload).toBe('original upload')
 expect(observed.directory).toContain('chat-file/README.md');expect(observed.project).toBe('project 确认内容')
 expect(runCount).toBe(1)
 const router={routerTriggerId:second},read=(resource:string)=>h.resources.read({resource},router)
 expect((await read('catalog')).resources).toContain('chat-operations/<ticket-id>')
 expect((await read('chat-operation/'+permission)).text).toContain('403')
 expect((await read(toolRef)).text).toContain('success')
 const other=f.send('Other conversation',undefined,h.chat.create(owner).id)
 for(const resource of [ticketMessage,toolRef,'chat-job/'+jobId,'chat-operation/'+permission,'chat-operations/'+source,'asset/'+attachment]){
  await expect(h.resources.read({resource},{routerTriggerId:other})).rejects.toThrow()
 }
 const ownerId=h.store.get<any>('run',reader).assignmentId
 await expect(h.resources.read({resource:ticketMessage},{ticketId:reader,assignmentId:'stale'})).rejects.toThrow()
 await expect(h.resources.read({resource:ticketMessage},{ticketId:reader,assignmentId:ownerId,agentId:'nested'})).rejects.toThrow()
 symlinkSync(join(f.root,'state'),join(project,'outside'))
 await expect(read('chat-directory/outside')).rejects.toThrow()
 await expect(read('chat-file/../state/state.sqlite')).rejects.toThrow()
 expect(h.permissions.get(permission)?.phase).toBe('complete')
 const taskReader={ticketId:reader,assignmentId:ownerId},resource='asset/'+attachment
 const uploadPage=await h.resources.read({resource,limit:4},taskReader)
 h.store.db.prepare("DELETE FROM records WHERE kind='asset' AND id=?").run(attachment)
 await expect(h.resources.read({resource,offset:uploadPage.nextOffset,cursor:uploadPage.cursor},taskReader)).rejects.toThrow()
})

it('keeps a blocked report and drops a question addressed to an unrelated Chat',async()=>{
 let unrelated=''
 const f=fixture(async r=>r.role==='worker'?{...settled,state:'blocked',summary:'The provider declined the write.',reply:'Failed',
  question:'Wrong destination?',askedBy:unrelated}:{reply:''})
 unrelated=f.send('Other private message',undefined,f.h.chat.create(f.owner).id)
 const source=await f.assign(f.send('Try to publish'),'builder')
 await until(f.h,()=>f.h.store.get<any>('run',source)?.phase==='idle')
 const task=f.h.store.tickets.get(source)!
 expect(task.assignments.at(-1)?.report?.summary).toBe('The provider declined the write.')
 expect(task.attention).toBeUndefined()
})

it('pages the original uploaded and delivered bytes, and rechecks the message after deletion',async()=>{
 const f=fixture(async()=>({reply:''})),{h,chat,owner}=f
 const id=randomUUID(),bytes=Buffer.from([0,1,0,254,255,0])
 await h.chat.uploads.upload(chat.id,owner,id,{name:'capture.bin',mimeType:'application/octet-stream'},(async function*(){yield bytes})())
 const run=f.send('Review the file',[id]),principal={routerTriggerId:run}
 const read=(resource:string,page={})=>h.resources.read({resource,...page},principal)
 const message='user:'+run
 const attachment=JSON.parse((await read('chat-history/'+message)).text).attachments[0].resource
 const first=await read(attachment,{limit:3}),second=await read(attachment,{offset:first.nextOffset,cursor:first.cursor})
 expect(first.encoding).toBe('base64');expect(second.nextOffset).toBeNull()
 expect(Buffer.concat([Buffer.from(first.text,'base64'),Buffer.from(second.text,'base64')])).toEqual(bytes)
 h.chat.deliverText(run,{name:'receipt.txt',content:'已收到。'})
 const list=await read('chat-history')
 const delivered=list.items.find((item:any)=>item.preview==='receipt.txt')
 const detail=JSON.parse((await read(delivered.resource)).text)
 expect((await read(detail.deliveries[0].resource)).text).toBe('已收到。')
 const fence='test-removed-message'
 h.store.put('history-plan',fence,{id:fence,records:[['chat-message',message]]})
 await expect(read(attachment,{offset:first.nextOffset,cursor:first.cursor})).rejects.toThrow()
 await expect(read('chat-history/'+message)).rejects.toThrow()
 expect((await read('chat-history')).items.some((item:any)=>item.resource==='chat-history/'+message)).toBe(false)
})

it('keeps list pages stable when new messages arrive, and requires a fresh cursor when a file changes',async()=>{
 const f=fixture(async()=>({reply:''})),{h,project}=f,run=f.send('First record'),principal={routerTriggerId:run}
 const read=(resource:string,page={})=>h.resources.read({resource,...page},principal)
 h.chat.deliverText(run,{name:'second.txt',content:'two'})
 const first=await read('chat-history',{pageSize:1})
 expect(first.nextOffset).toBe(1)
 h.chat.deliverText(run,{name:'third.txt',content:'three'})
 const second=await read('chat-history',{offset:first.nextOffset,cursor:first.cursor})
 expect(second.items.map((i:any)=>i.preview)).toContain('First record')
 expect(second.items.map((i:any)=>i.preview)).not.toContain('third.txt')
 expect((await read('chat-history')).items.map((i:any)=>i.preview)).toContain('third.txt')
 const other=f.send('Other',undefined,h.chat.create(f.owner).id)
 await expect(h.resources.read({resource:'chat-history',cursor:first.cursor},{routerTriggerId:other})).rejects.toThrow()
 writeFileSync(join(project,'file.txt'),'first version')
 const file=await read('chat-file/file.txt',{limit:4})
 writeFileSync(join(project,'file.txt'),'replacement')
 await expect(read('chat-file/file.txt',{offset:file.nextOffset,cursor:file.cursor})).rejects.toThrow()
 expect((await read('chat-file/file.txt')).text).toBe('replacement')
})
