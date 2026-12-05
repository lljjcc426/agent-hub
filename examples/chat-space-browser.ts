/** Isolated acceptance fixture: real HTTP, SQLite and Router/Worker tool flow; deterministic model. */
import {desktopChatFixture} from './chat-fixture-model.ts'
import {mkdirSync,writeFileSync,readFileSync,realpathSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {Runtime} from '../src/runtime.ts'
import {toolTrace} from '../src/tool-trace.ts'
import {configSchema} from '../src/config.ts'
mkdirSync(process.env.CHAT_BROWSER_DIR!,{recursive:true})
const root=realpathSync(process.env.CHAT_BROWSER_DIR!)
const presentation=process.env.CHAT_PRESENTATION_FIXTURE==='1'
const cacheFixture=process.env.CHAT_DOCUMENT_CACHE_FIXTURE==='1'
const workspace=presentation?join(root,'workspace'):root
const documents=['工作台甲.docx','工作台乙.docx'].map(name=>({name,attachmentId:crypto.randomUUID()}))
const officeCliPath=cacheFixture?join(root,'office-preview-fixture'):undefined
if(officeCliPath){
 // The tests use deterministic HTML as the export from OfficeCLI, through the real preview endpoint.
 writeFileSync(officeCliPath,'#!/bin/sh\ntest "$1" = view && test "$4" = -o && /bin/cp "$2" "$5"\n',{mode:0o700})
}
if(presentation){
 mkdirSync(workspace,{recursive:true})
 writeFileSync(join(workspace,'checklist.md'),'# Release checklist\nVerify navigation and tool receipts.\n')
}
const releaseReviewInstructions='报告必须分为结论、证据和待确认。'
const releaseReviewReply='结论：已核对。\n\n证据：发布清单。\n\n待确认：复核时间。'
const config=configSchema.parse({stateDir:join(root,'state'),port:0,...(presentation?{model:'fixture-direct'}:{}),officeCliPath,work:{sandboxDriver:'disabled'},prompts:{skills:{'release-review':releaseReviewInstructions}},execution:{router:{mode:'host'},management:{enabled:true},workers:[{id:'developer',label:'开发 Worker',backend:'codex'},{id:'reviewer',label:'复核 Worker',backend:'codex'}]},sources:[{id:'local',kind:'local',cwd:workspace,workspace:{mode:'source'},allowedActors:['alice']}]})
const h=new Runtime(config,{model:desktopChatFixture({async catalog(){return {data:[{model:'fixture-direct',supportedReasoningEfforts:['low','medium','high'].map(reasoningEffort=>({reasoningEffort}))}]}},async run(r){const threadId=r.threadId??crypto.randomUUID();r.onThread?.(threadId);r.onTurn?.(crypto.randomUUID());let result;
 if(presentation && r.role==='router' && JSON.parse(r.input).trigger?.text==='模拟连接中断')throw Error('Fixture model disconnected')
 if(r.directTurn && r.instructions.includes(releaseReviewInstructions))return {threadId,turnId:crypto.randomUUID(),text:releaseReviewReply}
 if(presentation && r.tools?.some(tool=>tool.name==='direct_list')){
   const input=JSON.parse(r.input)
   if(input.message==='记录科研协作验收'){
     const todo=await r.onTool!('chat_plan_update',{expectedVersion:0,title:'复核论文',upsert:[
       {id:'paper',title:'检查文献',state:'running',owner:'main',note:'核对原始引用',refs:['refs.bib']},
     ]},crypto.randomUUID())
     if(!todo.success)throw Error('Fixture could not update the shared Todo')
     return {threadId,turnId:crypto.randomUUID(),text:'已记录文献复核。'}
   }
   if(cacheFixture && ['打开文档缓存检查','更新文档缓存检查'].includes(input.message)){
     const updating=input.message==='更新文档缓存检查', turn=r.activity!.triggerId!
     const startedAt=Date.now()-20000
     for(const [index,document] of (updating?documents.slice(1):documents).entries()){
       const heading=document.name+(updating?' 第二版':' 第一版')
       const html='<h1>'+heading+'</h1>'+Array.from({length:180},(_,i)=>'<p>第 '+(i+1)+' 段阅读内容</p>').join('')
       const revision=createHash('sha256').update(html).digest('hex')
       const delivery=h.chat.officePreviewVersion(turn,document.name,Buffer.from(html))
       const preview={...document,revision,key:revision,startedAt:startedAt-index,edits:[],deliveryId:delivery.id}
       h.chat.setWordPreview(turn,{...preview,phase:'applying'})
       h.chat.setWordPreview(turn,{...preview,phase:'applied'})
     }
     return {threadId,turnId:crypto.randomUUID(),text:updating?'第二份文档已更新。':'两份文档已就绪。'}
   }
   if(input.message==='验证过程与正文' || input.completed || r.role==='subagent'){
     async function waitFor(name:string){
       const end=Date.now()+45000
       while(!existsSync(join(root,name))){
         if(r.signal?.aborted || Date.now()>end)throw Error('Browser did not release '+name)
         await new Promise(resolve=>setTimeout(resolve,40))
       }
     }
     let text:string
     if(r.role==='subagent'){await waitFor('release-children');text='内部调查结果'}
     else if(input.completed){text='后台核查已完成。'}
     else{
       await waitFor('release-thinking')
       r.onOutput?.({id:'before',type:'end',phase:'commentary',text:'先检查项目目录。'})
       const list=await r.onTool!('direct_list',{},crypto.randomUUID())
       if(!list.success)throw Error('Could not list files')
       r.onOutput?.({id:'after',type:'end',phase:'commentary',text:'目录已确认，接着交叉核查。'})
       // Inject the same trace a scoped web connector publishes, without external network traffic.
       const trace=toolTrace('web_search',{domains:['docs.docker.com','docs.gitlab.com']})
       const web=h.activity.begin('tool','web_search',r.activity,undefined,{trace})
       try{await waitFor('release-search')}finally{h.activity.finish(web,'completed')}
       const command=h.activity.begin('tool','workspace_shell',r.activity,undefined,{trace:{kind:'command',label:'git status --short'}})
       h.activity.finish(command,'completed',undefined,{kind:'shell',jobId:crypto.randomUUID()})
       const tasks=['青禾','星野'].map(title=>({title,task:title+'核查项目',files:[]}))
       const children=await r.onTool!('direct_delegate',{background:true,tasks},crypto.randomUUID())
       if(!children.success)throw Error('Could not create assistants')
       text=['# 完整核查报告',...Array.from({length:5},(_,i)=>'| 项目 | 核查结果 |\n| --- | --- |\n| 项目 '+(i+1)+' | 通过 |')].join('\n\n')
     }
     r.onOutput?.({id:'answer',type:'end',phase:'answer',text})
     return {threadId,turnId:crypto.randomUUID(),text}
   }
   const verifyGrowth=JSON.parse(r.input).message?.startsWith('检查用量增长 ')
   if(verifyGrowth){
     const suffix=JSON.parse(r.input).message.split(' ').at(-1)
     writeFileSync(join(root,'waiting-'+suffix),String(r.options?.effort))
     const deadline=Date.now()+12000
     while(!existsSync(join(root,'report-'+suffix))){
       if(Date.now()>=deadline)throw Error('Browser did not request the new usage reading')
       await new Promise(resolve=>setTimeout(resolve,40))
     }
   }
   r.onUsage?.({id:'context',inputTokens:verifyGrowth?4608:3072,cachedInputTokens:verifyGrowth?2048:1024,contextWindowTokens:8192})
   const listed=await r.onTool!('direct_list',{},crypto.randomUUID())
   if(!listed.success)throw Error('Fixture could not list the project')
   const read=await r.onTool!('direct_read',{path:'checklist.md'},crypto.randomUUID())
   const matches=await r.onTool!('direct_search',{query:'receipts'},crypto.randomUUID())
   if(!read.success||!matches.success)throw Error('Fixture could not read or search the checklist')
   return {threadId,turnId:crypto.randomUUID(),text:'普通模式已列出目录。'}
 }
 if(r.role==='worker'){
   const reviewer=r.activity?.workerId==='reviewer'
   r.onModel?.(reviewer?'fixture-review':'fixture-developer')
   r.onUsage?.(reviewer?{id:'review',inputTokens:6400}:{id:'implementation',inputTokens:r.input.includes('第二项')?64000:87040,contextWindowTokens:128000})
   if(!reviewer&&process.env.CHAT_CREW_WAIT==='1'){
     const deadline=Date.now()+30000
     while(!existsSync(join(root,'complete-worker'))){
       if(Date.now()>deadline)throw Error('No live usage acknowledgement from browser')
       await new Promise(resolve=>setTimeout(resolve,50))
     }
   }
   if(reviewer){
     const plan=await r.onTool!('chat_plan_update',{title:'复核文件执行计划',steps:[{id:'check',title:'检查文件内容',state:'completed'}]},crypto.randomUUID())
     if(!plan.success)throw Error(JSON.stringify(plan))
     writeFileSync(join(r.cwd,'review.md'),'# 复核记录\n检查完成。')
   }
   result={...(reviewer?{files:['review.md']}:{}),state:'ready',summary:'已确认摘要按 Unicode 码点截断。',reply:'摘要截断已修改，A😀B 在限制三个字时保持完整。回归验证通过。',question:null,askedBy:null,handbacks:[]}}
 else if(JSON.parse(r.input).selectedSkill?.instructions===releaseReviewInstructions)result={reply:releaseReviewReply}
 else if(JSON.parse(r.input).trigger?.text==='你好')result={reply:'你好！'}
 else if(JSON.parse(r.input).kind==='user_message'){
   const reviewer=JSON.parse(r.input).trigger?.text?.includes('复核文件')
   if(reviewer){
     const plan=await r.onTool!('chat_plan_update',{title:'发布复核总计划',steps:[{id:'delegate',title:'安排复核',state:'completed'}]},crypto.randomUUID())
     if(!plan.success)throw Error(JSON.stringify(plan))
   }
   await r.onTool!('chat_status_update',{phase:'reviewing',label:'检查摘要截断'},crypto.randomUUID())
   if(process.env.CHAT_BROWSER_WAIT_FOR_HANDOFF==='1'){
     const until=Date.now()+30000
     while(!existsSync(join(root,'allow-handoff'))){
       if(Date.now()>=until)throw Error('Browser did not observe the introduction before handoff')
       await new Promise(resolve=>setTimeout(resolve,50))
     }
   }
   const tool=await r.onTool!('worker_manage',{action:'assign',revision:0,requestId:crypto.randomUUID(),id:reviewer?'reviewer':'developer',text:reviewer?'请交付复核文件。':JSON.parse(r.input).trigger?.text?.includes('第二项')?'第二项：检查目录结构。':'请修复摘要遇到 emoji 被截断的问题，并运行回归验证。'},crypto.randomUUID());if(!tool.success)throw Error(JSON.stringify(tool));result={reply:reviewer?'复核工作已安排。':'我会请开发 Worker 修复摘要截断，完成验证后给你结果。'}}
 else result={reply:'开发 Worker 已完成修复和回归验证，请验收。'};
 return {threadId,turnId:crypto.randomUUID(),text:JSON.stringify(result)}},async purge(){return {local:'verified',provider:'not_managed'}}},'我先核对摘要的截断规则，再请开发同事验证。')})
const {serve}=await import('../src/server.ts'),host=await serve(h,{clientHome:join(root,'client-home')}),authorization='Bearer '+readFileSync(host.tokenPath,'utf8').trim()
const setup=await fetch(host.url+'/account/setup',{method:'POST',headers:{authorization,'content-type':'application/json',origin:host.url},body:JSON.stringify({username:'chat-review',displayName:'对话验证',password:'isolated chat browser password',remember:false})});if(setup.status!==201)throw Error('setup failed')
const cookie=setup.headers.get('set-cookie')!.split(';')[0]!
const identity=await (await fetch(host.url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
const owner=identity.user.id
const chat=h.chat.space(owner,true,presentation?'team':undefined).conversation!
const direct=presentation?h.chat.create(owner,{cwd:workspace,sourceId:'local'},'direct'):undefined
if(direct){
 const run=h.chat.send(chat.id,owner,{text:'你好',clientMessageId:crypto.randomUUID()})
 h.chat.controlPendingWork(chat.id,owner,run.runId,'pause')
 h.chat.send(direct.id,owner,{text:'请列出目录',clientMessageId:crypto.randomUUID()})
 h.start()
}
writeFileSync(join(root,'fixture.json'),JSON.stringify({url:host.url,cookie,chat:chat.id,direct:direct?.id}),{mode:0o600});console.log(host.url)
const stop=async()=>{host.server.closeAllConnections();await new Promise<void>(r=>host.server.close(()=>r()));await host.closeRuntime();process.exit(0)};process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop())
