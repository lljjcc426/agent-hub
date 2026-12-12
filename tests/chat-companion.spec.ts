import {describe,expect,it} from 'vitest';
import {activeCallDuration,companionOffer,companionStatus,pendingWaitLabel} from '../web/shared/companion-state.ts';
import type {ChatSessions} from '../src/chat.ts';
type Snapshot=ReturnType<ChatSessions['view']>;
const L=(_en:string,zh:string)=>zh;
const base=()=>({run:{id:'current',state:'running',createdAt:1},workers:[],calls:[],browsers:[]} as unknown as Snapshot);
const options={connected:true};
const call=(changes:Record<string,unknown>={})=>({id:'model',kind:'router',name:'router',conversationId:'chat',runId:'current',startedAt:10,state:'running',...changes}) as Snapshot['calls'][number];

describe('objects offered by the Chat companion',()=>{
 const view=():Snapshot=>({...base(),conversation:{id:'chat'} as Snapshot['conversation'],messages:[],pendingCards:[],deliveries:[]})
 const file=(id:string,runId='current',conversationId='chat')=>({id,runId,conversationId,name:id+'.md'} as Snapshot['deliveries'][number])
 const choice=(runId:string,defaultOption?:string)=>({id:'when',kind:'choice',runId,decision:{question:'When?',defaultOption}} as Snapshot['pendingCards'][number])
 it('can open an actual question even when its source has scrolled out of the transcript page',()=>{
   const s=view()
   s.pendingCards=[choice('earlier'),choice('current','3pm')]
   expect(companionOffer(s)).toBeUndefined()
   const pending=choice('current')
   s.pendingCards.push(pending)
   expect(companionOffer(s)).toMatchObject({kind:'question',card:pending,title:'When?'})
   s.pendingCards=[];expect(companionOffer(s)).toBeUndefined()
 })
 it('follows only the exact resumed Worker ticket',()=>{
   const s=view()
   s.pendingCards=[{id:'time',kind:'question',question:{question:'Start time?',runId:'old',ticketId:'ticket'}}] as Snapshot['pendingCards']
   expect(companionOffer(s)).toBeUndefined()
   s.run!.questionTicketIds=['ticket']
   expect(companionOffer(s)).toMatchObject({kind:'question',title:'Start time?'})
   s.run!.state='cancelled';expect(companionOffer(s)).toBeUndefined()
 })
 it('distinguishes native questions from approvals and file reviews',()=>{
   const s=view();s.run!.state='completed';s.deliveries=[file('published')]
   s.pendingCards=[{id:'permission',kind:'approval',request:{method:'item/commandExecution/requestApproval',runId:'current'}},
     {id:'review',kind:'file',runId:'current'}] as Snapshot['pendingCards']
   expect(companionOffer(s)).toBeUndefined()
   s.pendingCards.push({id:'input',kind:'approval',request:{method:'item/tool/requestUserInput',runId:'current',questions:[{question:'Which layout?'}]}} as Snapshot['pendingCards'][number])
   expect(companionOffer(s)).toMatchObject({kind:'question',title:'Which layout?'})
 })
 it('offers every published file of the completed run in this conversation, and drops stale offers',()=>{
   const s=view(),one=file('one'),two=file('two')
   s.deliveries=[one,file('older','old'),file('elsewhere','current','another'),two]
   expect(companionOffer(s)).toBeUndefined()
   s.run!.state='completed';expect(companionOffer(s)).toEqual({kind:'files',files:[one,two]})
   s.reply={id:'followup',runId:'old',state:'running'};expect(companionOffer(s)).toBeUndefined();s.reply=null
   s.run!.id='next';expect(companionOffer(s)).toBeUndefined()
   s.run!.id='current';s.conversation.archived=true;expect(companionOffer(s)).toBeUndefined()
 })
})

describe('Chat companion reflects current execution',()=>{
 it('keeps the exact resumed ticket question on the current goal without borrowing unrelated pending requests',()=>{
  const s=base();s.run!.state='waiting'
  s.plans=[{runId:'current',ticketIds:['resumed']},{runId:'old',ticketIds:['unrelated']}] as Snapshot['plans']
  const question=(ticketId:string)=>({kind:'question',question:{runId:'old',ticketId,workerId:'builder'}} as Snapshot['pendingCards'][number])
  s.pendingCards=[question('unrelated')];expect(pendingWaitLabel(s,L)).toBeUndefined()
  s.pendingCards.push(question('resumed'));expect(pendingWaitLabel(s,L)).toBe('等待你的回答')
  expect(pendingWaitLabel(s,L,'builder')).toBe('等待你的回答')
  expect(pendingWaitLabel(s,L,'reviewer')).toBeUndefined()
 })
 it('measures execution time without counting a pause or overlapping tools twice',()=>{
  const before=call({startedAt:1000,endedAt:3000,state:'interrupted'})
  const resumed=call({startedAt:103000,state:'running'})
  const nestedTool=call({kind:'tool',startedAt:104000,endedAt:106000,state:'completed'})
  expect(activeCallDuration([before,resumed,nestedTool],108000)).toBe(7000)
  expect(activeCallDuration([before,{...resumed,state:'completed',endedAt:109000},nestedTool])).toBe(8000)
 })
 it('uses public model status only from the active run',()=>{
  const s=base();s.calls=[call({runId:'old',status:{phase:'reviewing',label:'旧任务',updatedAt:100}})];
  expect(companionStatus(s,L,options).label).toBe('正在思考');
  s.calls.push(call({status:{phase:'working',label:'正在修改输入栏',updatedAt:101}}));
  expect(companionStatus(s,L,options)).toMatchObject({phase:'working',label:'正在修改输入栏'});
 });
 it.each(['waiting','completed','cancelled','cancel_requested','failed'] as const)('lets lifecycle %s override a model label',state=>{
  const s=base();s.run!.state=state;s.calls=[call({status:{phase:'working',label:'正在工作',updatedAt:100}})];
  expect(companionStatus(s,L,options).phase).toBe(({waiting:'waiting',completed:'completed',cancelled:'stopped',cancel_requested:'stopped',failed:'waiting'})[state]);
 });
 it('shows a live approval before the last progress label',()=>{
  const s=base()
  s.calls=[call({status:{phase:'working',label:'正在准备文件',updatedAt:100}})]
  s.pendingCards=[{kind:'approval',request:{runId:'current',workerId:'build',method:'command'}}] as Snapshot['pendingCards']
  expect(companionStatus(s,L,options).label).toBe('等待你的审批')
 })
 it('distinguishes a reply from a file published for this turn',()=>{
  const s=base();s.run!.state='completed'
  s.deliveries=[{runId:'previous'}] as Snapshot['deliveries']
  expect(companionStatus(s,L,options).label).toBe('已回复')
  s.deliveries.push({runId:'current'} as Snapshot['deliveries'][number])
  expect(companionStatus(s,L,options).label).toBe('文件可下载')
 })
 it('shows a goal hold without attributing it to the user',()=>{
  const s=base();s.run!.state='blocked'
  s.workers=[{id:'builder',tasks:[{id:'held',state:'blocked',blockedReason:'Missing evidence'}]}] as unknown as Snapshot['workers']
  expect(companionStatus(s,L,options).label).toBe('进度已保留')
  expect(companionStatus(s,L,{...options,participantId:'builder'}).label).toBe('进度已保留')
 })
 it('ignores completed activity and chooses a newer running operation',()=>{
  const s=base();s.calls=[call({status:{phase:'thinking',label:'正在思考',updatedAt:20}}),call({id:'tool',kind:'tool',name:'pr_review_respond',startedAt:30})];
  expect(companionStatus(s,L,options).phase).toBe('reviewing');
  s.calls=[call({state:'completed',status:{phase:'reviewing',label:'过时信息',updatedAt:100}})];
  expect(companionStatus(s,L,options).label).toBe('正在思考');
 });
 it('stops the working pose during browser handoff and reconnect',()=>{
  const s=base();s.browsers=[{runId:'current',control:'paused',ended:false}] as Snapshot['browsers'];
  expect(companionStatus(s,L,options).phase).toBe('waiting');
  expect(companionStatus(s,L,{connected:false}).phase).toBe('offline');
 });
 it('does not show another Worker activity in a selected Worker view',()=>{
  const s=base();s.workers=[{id:'a',tasks:[]},{id:'b',tasks:[]}] as unknown as Snapshot['workers'];
  s.calls=[call({workerId:'b',kind:'worker',status:{phase:'reviewing',label:'B 的任务',updatedAt:100}})];
  expect(companionStatus(s,L,{...options,participantId:'a'}).phase).toBe('idle');
  expect(companionStatus(s,L,{...options,participantId:'historic-router'}).label).toBe('历史协作记录');
 });
 it('keeps pending sends distinct from a previously completed run',()=>{
  const s=base();s.run!.state='completed';
  expect(companionStatus(s,L,{...options,sending:true}).phase).toBe('thinking');
  expect(companionStatus(null,L,options).phase).toBe('idle');
 });
 it('keeps background work visible after a newer conversation turn completes',()=>{
  const s=base();s.run!.state='completed';
  s.workers=[{id:'a',tasks:[{id:'background',state:'running'}]}] as unknown as Snapshot['workers'];
  s.calls=[call({kind:'worker',workerId:'a',ticketId:'background',runId:'earlier',status:{phase:'working',label:'正在修复摘要',updatedAt:100}})];
  expect(companionStatus(s,L,options)).toMatchObject({phase:'working',label:'正在修复摘要'});
  s.browsers=[{ticketId:'background',runId:'earlier',control:'paused',ended:false}] as Snapshot['browsers'];
  expect(companionStatus(s,L,options).phase).toBe('waiting');
 });
 it('shows an older Worker result waking the Router after the latest message was answered',()=>{
  const s=base();s.run!.state='completed';s.reply={id:'result',runId:'earlier',state:'running'};
  s.calls=[call({runId:'earlier',status:{phase:'reviewing',label:'正在复核修复',updatedAt:100}})];
  expect(companionStatus(s,L,options)).toMatchObject({phase:'reviewing',label:'正在复核修复'});
 });
 it('keeps a background task needing input visible after a later question is answered',()=>{
  const s=base();s.run!.state='completed';
  s.workers=[{id:'a',tasks:[{id:'background',state:'waiting'}]}] as unknown as Snapshot['workers'];
  expect(companionStatus(s,L,options).phase).toBe('waiting');
  expect(companionStatus(s,L,{...options,participantId:'a'}).phase).toBe('waiting');
  s.reply={id:'followup',runId:'current',state:'running'};
  expect(companionStatus(s,L,options).phase).toBe('thinking');
 });
});
