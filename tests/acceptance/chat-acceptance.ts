/** Isolated chat acceptance host. `native` uses the signed-in Codex CLI; default uses a model fixture. */
import {desktopChatFixture} from '../fixtures/chat-fixture-model.ts'
import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Runtime} from '../../src/runtime.ts'
import {configSchema} from '../../src/config.ts'
import {serve} from '../../src/server.ts'
import type {ModelRequest} from '../../src/model.ts'
const mode=process.argv[2],schedule=mode==='schedule-native'||mode==='schedule-fixture'
const exchange=mode==='exchange'
const native=mode==='native'||mode==='schedule-native',workflow=mode==='workflow'||exchange
const root=resolve(process.argv[3]??('.local/chat-'+(native?'native':'fixture')+'-20261107'))
mkdirSync(join(root,'workspace'),{recursive:true})
const config=configSchema.parse({stateDir:join(root,'state'),port:Number(process.env.ROPPO_CHAT_PORT??0),work:{sandboxDriver:'disabled',network:false},turnTimeoutMs:180000,
  execution:{router:{mode:'host',model:'gpt-6.1-terra',effort:'medium'},management:{enabled:true,maxWorkers:4},workers:[{id:'research',label:'Research',backend:'codex',model:'gpt-6.1-sol',effort:'high'},{id:'planning',label:'Planning',backend:'codex',model:'gpt-6.1-sol',effort:'high'},{id:'review',label:'Review',backend:'codex',model:'gpt-6.1-sol',effort:'high'},{id:'worker-4',label:'Worker 4',backend:'codex',model:'gpt-6.1-sol',effort:'high'}]},
  sources:[{id:'local',kind:'local',cwd:join(root,'workspace'),allowedActors:['operator'],workspace:{mode:'source'}}]})
const model={
 async catalog(){return {data:['gpt-6.1-terra','gpt-6.1-sol'].map(model=>({
  model,supportedReasoningEfforts:['low','medium','high','xhigh'].map(reasoningEffort=>({reasoningEffort})),
  defaultReasoningEffort:'medium',
 }))}},
 async run(r:ModelRequest){
  const threadId=r.threadId??randomUUID(),turnId=randomUUID();r.onThread?.(threadId);r.onTurn?.(turnId)
  if(mode==='workspace'){
    const text=r.input.includes('launch checklist')
      ? '## Launch checklist\n\n1. Verify the install in a clean checkout.\n2. Test sign-in and the first conversation.\n3. Back up the workspace and rehearse rollback.\n\n**Before release** confirm the restored conversation opens after a restart.'
      : 'Still here.'
    return {threadId,turnId,text}
  }
  const wait=(ms=2800)=>new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,ms);function done(){r.signal?.removeEventListener('abort',stop);resolve()}function stop(){clearTimeout(timer);reject(Error('Fixture cancelled'))}r.signal?.addEventListener('abort',stop,{once:true});if(r.signal?.aborted)stop()})
  const reply=async(text:string)=>{const raw=JSON.stringify({reply:text});r.onOutput?.({id:turnId,type:'start',phase:'answer'});for(let i=0;i<raw.length;i+=9){r.onOutput?.({id:turnId,type:'delta',phase:'answer',text:raw.slice(i,i+9)});await wait(120)}return {threadId,turnId,text:raw}}
  const assignFile=async(text:string)=>{
    const assigned=await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:turnId+'-file',text},'assign-file')
    if(!assigned.success)throw Error('Could not assign the file task')
    return {threadId,turnId,text:JSON.stringify({reply:''})}
  }
  const deliverFile=async(args:{name:string;content:string;requireApproval?:boolean;pendingNotice?:string},summary:string,callId='file')=>{
    const delivered=await r.onTool!('chat_deliver_file',args,callId)
    if(!delivered.success)throw Error('File delivery failed')
    return {threadId,turnId,text:JSON.stringify({state:'ready',summary,reply:args.requireApproval?'':summary,question:null,askedBy:null,handbacks:[]})}
  }
  if(schedule){
    const input=JSON.parse(r.input)
    if(r.role==='worker')return deliverFile({name:'release-digest.md',content:'# Release digest\n\nThe scheduled delivery ran.'},'The scheduled release digest is ready.')
    if(input.kind==='worker_result')return reply('The scheduled release digest is ready.')
    if(input.kind==='user_message'){
      const context=runtime.scopes.context(input.trigger,'local:'+input.trigger.threads[0].id)!
      const result=await r.onTool!('router_manage',{action:'schedule.put',scopeId:context.route.scopeId,operationId:'create-'+turnId,expectedRevision:0,
        schedule:{id:'release-digest',name:'Release digest',prompt:'Deliver the release digest file and report in Chat.',triggerId:input.trigger.id,
          timing:{kind:'daily',time:'09:00',timezone:'Europe/Paris',startAt:new Date().toISOString()},mode:'standalone',notification:'always'}},'schedule')
      if(!result.success)throw Error('Could not create the schedule')
      return reply('Scheduled the release digest.')
    }
    if(input.schedule)return assignFile('Prepare the scheduled release digest')
  }
  if(workflow){
    if(r.role==='worker'){
      const time=exchange&&r.input.match(/将活动通知定稿为 (\d{2}:\d{2})/)
      if(time)return deliverFile({name:'活动通知.md',content:'# 活动通知\n\n活动于 '+time[1]+' 开始，请提前十分钟到场。\n'},'活动通知.md 已定稿。')
      if(exchange&&r.input.includes('交付签到表和座位表')){
        await deliverFile({name:'签到表.md',content:'# 签到表\n姓名'},'签到表完成。','attendance-file')
        return deliverFile({name:'座位表.md',content:'# 座位表\n第一排'},'两份表格已定稿。')
      }
      if(r.input.includes('Check the approved report')){
        r.onUsage?.({id:'measured',inputTokens:512,contextWindowTokens:4096})
        return {threadId,turnId,text:JSON.stringify({state:'ready',summary:'Approved report evidence',reply:'Approved report evidence',question:null,askedBy:null,handbacks:[]})}
      }
      if(r.input.includes('Write the checklist as a list'))return deliverFile({name:'checklist.md',content:'- Review the release'},'Checklist drafted.')
      if(r.input.includes('Draft the release notes for explicit review'))
        return deliverFile({name:'release-notes.md',content:'# Release notes\n\nLayout verified by Research.',requireApproval:true,pendingNotice:'Sending the release notes needs your approval.'},'Release notes drafted.')
      const answered=JSON.parse(r.input).inputs?.some((i:{text?:string})=>i.text?.includes('native_question_answer'))
      if(!answered){
        const approval=await r.onHumanRequest!({id:'command',method:'item/commandExecution/requestApproval',params:{command:'pwd',reason:'Inspect the working directory with your approval.'}})
        if((approval as {decision:string}).decision!=='accept')return {threadId,turnId,text:JSON.stringify({state:'waiting',summary:'Awaiting the command decision',reply:'',question:null,askedBy:null,handbacks:[]})}
      }
      const answers=await r.onHumanRequest!({id:'style',method:'item/tool/requestUserInput',params:{questions:[{id:'style',question:'Which layout?',options:[{label:'List'},{label:'Table'}]}]}}) as {answers:Record<string,{answers:string[]}>}
      if(!answers.answers.style)return {threadId,turnId,text:JSON.stringify({state:'waiting',summary:'Awaiting layout',reply:'',question:null,askedBy:null,handbacks:[]})}
      const summary='Verified layout: '+answers.answers.style!.answers[0]
      return {threadId,turnId,text:JSON.stringify({state:'ready',summary,reply:summary,question:null,askedBy:null,handbacks:[]})}
    }
    const data=JSON.parse(r.input),text=data.trigger?.text
    if(data.kind==='chat_planning'){
      if(r.onTool||r.tools?.length)throw Error('The planning fixture received execution tools')
      const options=(a:string,b:string)=>[{label:a},{label:b}]
      const value=data.stage==='question'?(data.userInputs.length===1
        ?{question:'Who will read the report?',options:options('Leadership','Team')}
        :{question:'What format should the report use?',options:options('Table','Memo')})
        :{title:data.userInputs.at(-1).text==='Use a shorter version'?'Short report':'Detailed report',
          objective:'Verify the report against the evidence.',steps:['Check the source','Write the report'],deliverable:'A report with evidence for each claim.'}
      return {threadId,turnId,text:JSON.stringify(value)}
    }
    if(data.approvedPlan){
      if(!data.approvedPlan.proposal.includes('Short report'))throw Error('Unexpected proposal revision')
      await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:turnId,text:'Check the approved report'},'approved-report')
      return reply('Approved work started.')
    }
    r.onUsage?.({id:'preflight',inputTokens:3000})
    r.onUsage?.({id:'latest',inputTokens:137,contextWindowTokens:8192})
    if(data.fileReviewReceipt)return {threadId,turnId,text:JSON.stringify({reply:''})}
    if(data.kind!=='user_message'){
      if(exchange)return reply('文件已定稿。')
      return reply(r.input.includes('Checklist drafted.')?'Checklist ready.':'The Worker verified the layout.')
    }
    const notice=exchange&&data.trigger?.meta?.attachments?.find((file:{name:string})=>file.name==='活动通知草稿.md')
    if(notice){
      const read=await r.onTool!('router_read',{resource:notice.id},'read-notice')
      if(!read.success)throw Error('Could not read the notice draft')
      const draft=String(JSON.parse(read.contentItems[0]!.text!).text)
      const times=[...new Set(draft.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g))]
      if(times.length!==2)throw Error('The notice fixture expects two different times')
      const asked=await r.onTool!('chat_request_decision',{question:'通知里写了 '+times.join(' 和 ')+'，活动几点开始？',
        options:times.map(label=>({label}))},'confirm-time')
      if(!asked.success)throw Error('Could not ask for the start time')
      return {threadId,turnId,text:JSON.stringify({reply:''})}
    }
    if(exchange&&/^\d{2}:\d{2}$/.test(text))return assignFile('将活动通知定稿为 '+text)
    if(exchange&&text==='交付签到表和座位表')return assignFile(text)
    if(text==='Draft a checklist; pick the layout.'){
      await r.onTool!('chat_request_decision',{question:'Checklist layout?',options:[{label:'List'},{label:'Table'}],defaultOption:'List'},'layout')
      return assignFile('Write the checklist as a list')
    }
    if(text==='Table')return reply('Switched to table.')
    if(text==='English'){
      await r.onTool!('chat_plan_update',{title:'Release guide',steps:[{id:'format',title:'Choose language',state:'completed'},{id:'review',title:'Delegate review',state:'running'}]},'continue')
      await r.onTool!('worker_manage',{action:'assign',id:'research',revision:0,requestId:turnId,text:'Verify the layout'},'assign')
      await r.onTool!('chat_plan_update',{title:'Release guide',steps:[{id:'format',title:'Choose language',state:'completed'},{id:'review',title:'Delegate review',state:'completed'}]},'delegate')
      return reply('Research is reviewing the guide.')
    }
    if(text==='Keep going')return reply('Still here.')
    if(text==='Verify the message receipt'){
      while(!existsSync(join(root,'allow-send-feedback-reply')))await wait(75)
      return reply('The first reply is ready.')
    }
    if(text==='Let me review the release notes before delivery.'){
      return assignFile('Draft the release notes for explicit review')
    }
    await r.onTool!('chat_plan_update',{title:'Release guide',steps:[{id:'format',title:'Choose language',state:'running'},{id:'review',title:'Delegate review',state:'pending'}]},'start')
    await r.onTool!('worker_manage',{action:'list'},'list')
    await r.onTool!('chat_request_decision',{question:'Which language?',pendingNotice:'Before I draft the guide, please answer the language question.',options:[{label:'English'},{label:'Chinese'}]},'decision')
    return {threadId,turnId,text:JSON.stringify({reply:''})}
  }
  await wait()
  if(r.role==='worker'){await r.onTool?.('task_progress_update',{summary:'Checked the launch scope and milestones.'},turnId+'-progress');return {threadId,turnId,text:JSON.stringify({state:'ready',summary:'Review complete',reply:'Checked the launch scope and milestones.',question:null,askedBy:null,handbacks:[]})}}
  const data=JSON.parse(r.input)
  if(data.kind==='user_message'){
    const result=await r.onTool!('worker_manage',{action:'list'},'list')
    const revision=JSON.parse(result.contentItems[0]!.text!).revision
    for(const [index,id] of ['research','planning','review'].entries())await r.onTool!('worker_manage',{action:'assign',id,revision,requestId:turnId+'-'+id,text:['Research the market for Roppo','Draft the release plan','Review the onboarding scope'][index]},id)
    return reply('I’ll split the research and launch planning across the team, then bring the results together.')
  }
  return reply('The team has returned its findings.\n\n## Recommended next steps\n\n1. Start with individual users.\n2. Make the first Router conversation easy to begin.\n3. Keep Worker progress visible and results easy to review.')
}}
const runtime=new Runtime(config,native?{}:{model:desktopChatFixture(model,exchange?'我先核对这次要用的资料。':'I’ll check the requested task and its inputs.')}),host=await serve(runtime)
if(schedule&&!runtime.scopes.enabled())runtime.scopes.command({action:'scope.put',operationId:'acceptance-scope',expectedRevision:0,
  scope:{id:'local',tenantId:'local',name:'Acceptance',managers:[JSON.stringify(['local','operator'])],sourceIds:['local'],workerIds:['research'],backendIds:['codex']}})
runtime.start()
const token=readFileSync(join(config.stateDir,'access-token'),'utf8').trim()
const username='chat-preview',password='Roppo-preview-2026!'
const status=await fetch(host.url+'/account/status').then(r=>r.json()) as {configured:boolean}
const response=await fetch(host.url+(status.configured?'/account/login':'/account/setup'),{method:'POST',headers:{authorization:'Bearer '+token,origin:host.url,'content-type':'application/json'},body:JSON.stringify(status.configured?{username,password,remember:true}:{username,displayName:'Alex',password,remember:true})})
if(!response.ok)throw Error('Synthetic acceptance account setup failed: '+response.status)
const cookie=response.headers.get('set-cookie')!.split(';')[0]!
writeFileSync(join(root,'browser.json'),JSON.stringify({base:host.url,url:host.url+'/chat',username,password,cookie,native,workspaceFixture:mode==='workspace'}),{mode:0o600})
console.log(JSON.stringify({url:host.url+'/chat',mode:native?'native Codex':workflow?'workflow fixture':'model fixture',info:join(root,'browser.json')}))
async function close(){host.server.closeAllConnections();await new Promise<void>(r=>host.server.close(()=>r()));await host.closeRuntime()}
process.once('SIGTERM',()=>void close());process.once('SIGINT',()=>void close())
