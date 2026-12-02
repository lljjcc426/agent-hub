import {heldDirectLabel} from '../../src/chat-status.ts';
import type {ChatSessions} from '../../src/chat.ts';

type Snapshot=ReturnType<ChatSessions['view']>;
export type CompanionPhase='idle'|'thinking'|'working'|'reviewing'|'waiting'|'completed'|'failed'|'stopped'|'offline';
export interface CompanionStatus {phase:CompanionPhase;label:string;runId?:string}
type Localize=(en:string,zh:string)=>string;

// Calls arrive in start order. Count overlapping model/tool time once and omit idle gaps.
export function activeCallDuration(calls:Pick<Snapshot['calls'][number],'startedAt'|'endedAt'|'state'>[],now?:number){
  let elapsed=0,coveredUntil=0
  for(const call of calls){
    const end=call.endedAt??(now!==undefined&&call.state==='running'?now:call.startedAt)
    elapsed+=Math.max(0,end-Math.max(coveredUntil,call.startedAt))
    coveredUntil=Math.max(coveredUntil,end)
  }
  return elapsed
}

function currentRequests(snapshot:Snapshot,participant?:string){
 const run=snapshot.run
 if(!run)return []
 // A follow-up can own the goal while its open request still belongs to the
 // original Worker assignment. Match that exact ticket across turns.
 const resumedTasks=new Set([...(run.questionTicketIds??[]),...(snapshot.plans??[]).filter(plan=>plan.runId===run.id).flatMap(plan=>plan.ticketIds)])
 return (snapshot.pendingCards??[]).filter(card=>{
   if(card.kind==='approval')return (card.request.runId===run.id||resumedTasks.has(card.request.ticketId)) && (!participant||participant===card.request.workerId)
   if(card.kind==='question')return (card.question.runId===run.id||resumedTasks.has(card.question.ticketId)) && (!participant||participant===card.question.workerId)
   const origin=card.runId??snapshot.messages.find(m=>m.id===card.id)?.runId
   return !participant && origin===run.id && (card.kind!=='choice'||!card.decision.defaultOption)
 })
}

export function pendingWaitLabel(snapshot:Snapshot,L:Localize,participant?:string){
 if(!participant&&snapshot.conversation?.executionMode==='direct'&&snapshot.run?.state==='blocked'){
   const label=heldDirectLabel(snapshot.run.recovery,L)
   if(label)return label
 }
 const items=currentRequests(snapshot,participant)
 if(items.some(c=>c.kind==='approval'&&c.request.method!=='item/tool/requestUserInput'))return L('Awaiting your approval','等待你的审批')
 if(items.some(c=>c.kind==='file'))return L('Awaiting file review','等待你审阅文件')
 if(items.length)return L('Awaiting your answer','等待你的回答')
}

export type CompanionOffer =
 | {kind:'question';card:Snapshot['pendingCards'][number];title:string}
 | {kind:'files';files:Snapshot['deliveries']}

export function companionOffer(snapshot:Snapshot):CompanionOffer|undefined {
 const run=snapshot.run
 if(!run||snapshot.conversation.archived||run.state==='cancelled'||run.state==='cancel_requested')return
 const requests=currentRequests(snapshot)
 for(const card of requests){
   if(card.kind==='choice')return {kind:'question',card,title:card.decision.question}
   if(card.kind==='question')return {kind:'question',card,title:card.question.question}
   if(card.kind==='approval'&&card.request.method==='item/tool/requestUserInput'&&'questions' in card.request){
     const title=card.request.questions[0]?.question
     if(title)return {kind:'question',card,title}
   }
 }
 if(requests.length||run.state!=='completed'||snapshot.reply)return
 if(snapshot.workers.some(worker=>worker.tasks.some(task=>['queued','running','waiting','blocked'].includes(task.state))))return
 const files=snapshot.deliveries.filter(file=>file.conversationId===snapshot.conversation.id&&file.runId===run.id)
 if(files.length)return {kind:'files',files}
}

export function companionStatus(snapshot:Snapshot|null, L:Localize, options:{participantId?:string;connected:boolean;sending?:boolean;loading?:boolean}):CompanionStatus{
 const result=(phase:CompanionPhase,label:string):CompanionStatus=>({phase,label,runId:snapshot?.run?.id});
 if(!options.connected)return result('offline',L('Reconnecting','正在重新连接'));
 if(options.loading)return result('idle',L('Loading conversation','正在加载会话'));
 if(options.sending)return result('thinking',L('Receiving your message','正在接收消息'));
 const run=snapshot?.run;
 if(!snapshot||!run)return result('idle',L('Ready when you are','随时待命'));
 const participant=options.participantId;
 const worker=participant?snapshot.workers.find(w=>w.id===participant):undefined;
 if(participant&&!worker)return result('idle',L('Conversation history','历史协作记录'));
 if(!participant&&run.state==='paused')return result('stopped',L('Paused before execution','已在执行前暂停'))
 const pending=pendingWaitLabel(snapshot,L,participant)
 if(pending&&run.state!=='cancelled'&&run.state!=='cancel_requested')return result('waiting',pending)
 const tasks=snapshot.workers.filter(w=>!participant||w.id===participant).flatMap(w=>w.tasks);
 const activeTasks=new Set(tasks.filter(t=>t.state==='running'||t.state==='queued').map(t=>t.id));
 const waiting=tasks.some(t=>t.state==='waiting');
 const blocked=tasks.some(t=>t.state==='blocked');
 const busy=snapshot.workers.filter(w=>(!participant||w.id===participant)&&w.tasks.some(t=>t.state==='running'));
 const active=activeTasks.size>0||waiting||blocked||!participant&&!!snapshot.reply;
 const calls=snapshot.calls.filter(c=>(c.runId===run.id||!!c.ticketId&&activeTasks.has(c.ticketId)||!participant&&c.runId===snapshot.reply?.runId)&&(!participant||c.workerId===participant)&&c.name!=='superagent_status');
 if(participant&&!worker?.tasks.length&&!calls.length)return result('idle',L('Ready when you are','随时待命'));
 if(worker&&!active&&!calls.some(c=>c.state==='running')){
   const last=calls.findLast(c=>c.kind==='worker')
   if(last?.state==='failed')return result('waiting',L('Progress saved','进度已保留'))
   if(last&&tasks.find(t=>t.id===last.ticketId)?.state==='cancelled')return result('stopped',L('Task stopped','任务已停止'))
   if(last?.state==='interrupted')return result('waiting',L('Progress saved','进度已保留'))
   if(last?.state==='completed')return result('completed',snapshot.deliveries?.some(file=>file.runId===run.id&&file.ticketId===last.ticketId)?L('File ready to download','文件可下载'):L('Worker finished replying','成员已回复'))
   return result('idle',L('Ready when you are','随时待命'))
 }
 if(!active&&!worker){
   if(run.state==='cancel_requested')return result('stopped',L('Stopping this task','正在停止任务'));
   if(run.state==='cancelled')return result('stopped',L('Task stopped','任务已停止'));
   if(run.state==='failed')return result('waiting',L('Progress saved','进度已保留'));
   if(run.state==='blocked')return result('waiting',L('Progress saved','进度已保留'));
   if(run.state==='waiting')return result('waiting',L('Waiting for a task update','等待任务更新'));
   if(run.state==='completed')return result('completed',snapshot.deliveries?.some(file=>file.runId===run.id)?L('File ready to download','文件可下载'):L('Replied','已回复'));
 }
 if(snapshot.browsers.some(b=>(b.runId===run.id||!!b.ticketId&&activeTasks.has(b.ticketId))&&!b.ended&&b.control==='paused'&&(!participant||b.workerId===participant)))
   return result('waiting',L('Waiting for your help','等你操作浏览器'));
 if(worker&&!activeTasks.size&&tasks.filter(t=>t.state==='waiting').sort((a,b)=>b.updatedAt-a.updatedAt)[0]?.failed)return result('waiting',L('Progress saved','进度已保留'));
 if((waiting||blocked)&&!activeTasks.size&&(participant||!snapshot.reply))return result('waiting',
   (blocked?L('Progress saved','进度已保留'):L('Waiting for a task update','等待任务更新')));
 if(worker){
   if(worker.tasks.some(t=>t.state==='waiting')&&!worker.tasks.some(t=>t.state==='running'))return result('waiting',L('Waiting for a task update','等待任务更新'));
   if(worker.tasks.length&&!worker.tasks.some(t=>t.state==='running'||t.state==='queued'))return result('idle',L('Ready when you are','随时待命'));
 }
 const live=calls.filter(c=>c.state==='running');
 const reported=live.filter(c=>c.status).sort((a,b)=>b.status!.updatedAt-a.status!.updatedAt)[0]?.status;
 const tool=live.filter(c=>c.kind==='tool').at(-1);
 // A new observable operation supersedes an earlier model label.
 if(reported&&(!tool||reported.updatedAt>=tool.startedAt))return result(reported.phase,reported.label);
 if(tool){
   const action=tool.action??tool.name;
   if(/review|verify|test|check/.test(action))return result('reviewing',L('Checking the results','正在检查结果'));
   if(action.startsWith('browser:')||action==='superagent_browser')return result('working',L('Working in the browser','正在操作浏览器'));
   if(action==='superagent_read'||action==='router_read')return result('reviewing',L('Reading the materials','正在查阅资料'));
   if(action==='assign'||action==='superagent_spawn')return result('working',L('Coordinating the team','正在协调团队'));
   return result('working',L('Working on your task','正在处理任务'));
 }
 if(reported)return result(reported.phase,reported.label);
 if(tasks.some(t=>t.reviewing))return result('reviewing',L('Reviewing the delivery','正在验收交付'))
 if(busy.length>1)return result('working',L(busy.length+' agents are working',busy.length+' 位成员正在处理'));
 if(busy.length)return result('working',L('Working on your task','正在处理任务'));
 return result('thinking',run.state==='queued'?L('Preparing to start','正在准备任务'):L('Thinking through the task','正在思考'));
}
