import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync, renameSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture as communicationFixture } from './fixtures/communication-apps.ts'
import { seedGithubGrant } from './fixtures/github-oauth.ts'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'

const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const dispose of cleanup.splice(0))await dispose()})

function fixture(perform:(request:ModelRequest)=>Promise<string>){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-goals-')))
  const cwd=join(root,'project')
  mkdirSync(cwd)
  const config=configSchema.parse({stateDir:join(root,'state'),port:0,execution:{router:{mode:'assessment'},workers:[]},
    work:{sandboxDriver:'disabled',network:false},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  const model={async run(r:ModelRequest){
    const threadId=r.threadId??randomUUID()
    r.onThread?.(threadId)
    return {threadId,turnId:randomUUID(),text:await perform(r)}
  }}
  let h=new Runtime(config,{model})
  cleanup.push(async()=>{await h.close();rmSync(root,{recursive:true,force:true})})
  const owner='owner'
  const bot=h.chat.createNamedRoppo(owner,{name:'Research',systemPrompt:''}).id
  const other=h.chat.createNamedRoppo(owner,{name:'Research',systemPrompt:''}).id
  const room=h.chat.roppos.create(owner,{clientMessageId:randomUUID(),name:'Lab',members:[bot,other]}).id
  const send=(text:string,id=bot)=>h.chat.send(id,owner,{text,clientMessageId:randomUUID()}).runId
  const list=()=>h.chat.personalGoals.list(owner,bot)
  const messages=()=>h.chat.roppos.view(owner,room).messages
  const jobs=()=>h.store.db.prepare("SELECT state,error FROM jobs WHERE kind='direct'").all()
  async function settle(allowFailure=false){
    const until=Date.now()+8000
    do{
      await h.tick()
      await new Promise(r=>setTimeout(r,10))
      if(jobs().every(j=>!['running','pending','background'].includes(String(j.state)))&&
        !list().some(g=>g.state==='scheduled'&&Date.parse(g.wakeAt!)<=Date.now())){
        if(!allowFailure)expect(jobs().filter(j=>j.state!=='done')).toEqual([])
        return
      }
    }while(Date.now()<until)
    throw Error(JSON.stringify(jobs()))
  }
  const post=(text:string,options:object={})=>{
    const input={text,clientMessageId:randomUUID(),mentions:[bot],...options}
    const sent=h.chat.roppos.post(owner,room,input)
    expect(h.chat.roppos.post(owner,room,input)).toEqual(sent)
    return sent
  }
  return {get h(){return h},owner,bot,other,room,send,list,messages,post,settle,jobs,cwd,
    restart:async()=>{await h.close();h=new Runtime(config,{model})}}
}
async function tool(r:ModelRequest,args:object,name='roppo_goal'){
  const result=await r.onTool!(name,args,randomUUID())
  if(!result.success)throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}
const groupRequest='Review both batches. Post just the count.'
const take={action:'take_goal',publicScope:'Post just the count.'}
const create={action:'create',objective:'Track the releases',state:'waiting',progress:'Need an input'}
const update=(g:{goalId:string;revision:number},changes:object={})=>({
  action:'update',goalId:g.goalId,revision:g.revision,state:'waiting',progress:'Waiting',...changes,
})

it('carries the same commitment across group, private edits and two restarts, with paired delivery receipts',async()=>{
  let id='',file=''
  const f=fixture(async r=>{
    const {message,roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){
      expect(p).toBeUndefined()
      if(message==='status'){
        expect(d.commitments).toEqual([{goalId:id,request:groupRequest}])
        expect(r.input).not.toContain('private-token')
        await expect(tool(r,{action:'list'})).rejects.toThrow()
        return 'Waiting for the next batch'
      }
      const result=await tool(r,take,'roppo_manage')
      id=result.goalId
      expect(await tool(r,take,'roppo_manage')).toEqual(result)
      return 'OK'
    }
    const g=p.goals[0]
    expect(g.goalId).toBe(id)
    if(p.wake){
      expect(p.current.inputs[0].attachments[0].id).toBe(file)
      expect((await tool(r,{id:file},'direct_attachment')).text).toBe('alpha,1')
      await tool(r,update(g,{progress:'checked first input'}))
      return 'Ready'
    }
    if(message==='private-token'){
      expect(g.progress).toBe('checked first input')
      await tool(r,update(g,{progress:message}))
      return 'Noted'
    }
    expect((await tool(r,{action:'inspect',goalId:id})).inputs[1].text).toBe('private-token')
    await expect(tool(r,update(g,{state:'completed'}))).rejects.toThrow(/missing/)
    const complete=update(g,{state:'completed',progress:'Verified',publicText:'2'})
    expect(await tool(r,complete)).toEqual(await tool(r,complete))
    return 'private-token: alpha, beta'
  })
  file=randomUUID()
  await f.h.chat.roppos.uploads.upload(f.room,f.owner,file,{name:'batch.csv',mimeType:'text/csv'},(async function*(){yield Buffer.from('alpha,1')})())
  f.post(groupRequest,{attachments:[file]})
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  await f.restart()
  f.send('private-token')
  await f.settle()
  f.post('status')
  await f.settle()
  await f.restart()
  f.send('final batch')
  await f.settle()
  expect(f.list()).toHaveLength(1)
  const g=f.list()[0]!
  expect(g).toMatchObject({state:'completed',goalId:id})
  expect(f.messages().filter(m=>m.text==='2')).toHaveLength(1)
  expect(f.messages().at(-1)?.id).toBe(g.receipt?.publicMessageId)
  expect(JSON.stringify(f.messages())).not.toContain('private-token')
  expect(f.h.store.get('chat-message',g.receipt!.privateMessageId)).toMatchObject({text:'private-token: alpha, beta'})
})

it('allows independent same-title goals and denies cross-owner, same-name bot and stale edits',async()=>{
  const f=fixture(async r=>{
    const {message}=JSON.parse(r.input)
    if(message==='other'){
      expect(JSON.parse(r.input).personalGoals).toBeUndefined()
      await expect(tool(r,{action:'inspect',goalId:f.list()[0]!.goalId})).rejects.toThrow()
    }else await tool(r,{...create,progress:message})
    return 'OK'
  })
  f.send('one')
  await f.settle()
  f.send('two')
  await f.settle()
  expect(f.list()).toHaveLength(2)
  f.send('other',f.other)
  await f.settle()
  const g=f.list()[0]!
  const control=(id:string)=>f.h.chat.personalGoals.control(f.owner,id,g.goalId,{action:'cancel',revision:g.revision})
  expect(()=>f.h.chat.personalGoals.list('foreign',f.bot)).toThrow()
  await expect(control(f.other)).rejects.toThrow()
  await control(f.bot)
  await expect(control(f.bot)).rejects.toThrow()
  expect(f.list().map(v=>v.state).sort()).toEqual(['cancelled','waiting'])
})

it('admits exactly one due wake across restart, without polling for an unscheduled wait',async()=>{
  const time=Date.now()+60000
  let wakes=0
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p)await tool(r,{...create,state:'scheduled',wakeAt:new Date(time).toISOString()})
    else{
      wakes++
      expect(p.wake.goalId).toBe(p.goals[0].goalId)
      await tool(r,update(p.goals[0]))
    }
    return 'OK'
  })
  f.send('check later')
  await f.settle()
  f.h.chat.personalGoals.tick(time-1)
  expect(f.jobs()).toHaveLength(1)
  await f.restart()
  f.h.chat.personalGoals.tick(time)
  f.h.chat.personalGoals.tick(time+1000)
  expect(f.jobs()).toHaveLength(2)
  await f.restart()
  await f.settle()
  f.h.chat.personalGoals.tick(time+1_000_000)
  expect(wakes).toBe(1)
  expect(f.jobs()).toHaveLength(2)
})

it('prevents a queued wake after pause or cancellation, and can resume a paused target',async()=>{
  const f=fixture(async r=>{
    if(JSON.parse(r.input).personalGoals)throw Error('cancelled wake ran')
    await tool(r,create)
    return 'OK'
  })
  f.send('later')
  await f.settle()
  async function control(action:'pause'|'resume'|'cancel'){
    const g=f.list()[0]!
    return f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action,revision:g.revision})
  }
  await control('pause')
  f.h.chat.personalGoals.tick(Date.now()+1e6)
  expect(f.jobs()).toHaveLength(1)
  await control('resume')
  f.h.chat.personalGoals.tick(Date.now()+100)
  expect(f.jobs()).toHaveLength(2)
  await control('cancel')
  await f.restart()
  await f.settle(true)
  expect(f.jobs().map(j=>j.state).sort()).toEqual(['cancelled','done'])
  expect(f.list()[0]?.state).toBe('cancelled')
  await expect(control('resume')).rejects.toThrow()
})

it('does not grant a peer, broadcast or multi-recipient message authority over a personal goal',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d}=JSON.parse(r.input)
    if(!d){
      await tool(r,{action:'send_private',recipientId:f.other,text:'request'},'roppo_manage')
      return 'ok'
    }
    await expect(tool(r,take,'roppo_manage')).rejects.toThrow()
    return 'Denied'
  })
  f.post(groupRequest,{everyone:true})
  await f.settle()
  f.post(groupRequest,{mentions:[f.other,f.bot]})
  await f.settle()
  f.send('send peer message')
  await f.settle()
  expect(f.list()).toEqual([])
  expect(f.h.chat.personalGoals.list(f.owner,f.other)).toEqual([])
  expect(f.jobs()).toHaveLength(6)
})

it('rejects invented release scopes and keeps explicitly private deliveries private',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){
      await expect(tool(r,{...take,publicScope:'not from owner'},'roppo_manage')).rejects.toThrow()
      await expect(tool(r,take,'roppo_manage')).rejects.toThrow()
      await tool(r,{action:'take_goal'},'roppo_manage')
      return 'private only'
    }
    const g=p.goals[0]
    await expect(tool(r,update(g,{state:'completed',publicText:'public rejection'}))).rejects.toThrow()
    await tool(r,update(g,{state:'completed',progress:'done'}))
    return 'sensitive'
  })
  f.post(groupRequest,{privateReply:true})
  await f.settle()
  expect(f.messages()).toHaveLength(1)
  expect(f.list()[0]).toMatchObject({state:'completed',receipt:{privateMessageId:expect.any(String)}})
  expect(f.list()[0]?.receipt?.publicMessageId).toBeUndefined()
})

it('revokes room data after removal even if the same Roppo rejoins before the wake',async()=>{
  const f=fixture(async r=>{
    await tool(r,take,'roppo_manage')
    return 'ok'
  })
  f.post(groupRequest)
  // Settle the original room turn, before the next scheduler admission.
  await f.h.tick()
  await viWait(()=>f.list().length===1)
  const rooms=f.h.chat.roppos
  rooms.updateMembers(f.owner,f.room,{previous:[f.bot,f.other],members:[f.other]})
  rooms.updateMembers(f.owner,f.room,{previous:[f.other],members:[f.other,f.bot]})
  await f.settle()
  expect(f.list()).toEqual([])
  expect(f.jobs()).toHaveLength(1)
})

async function viWait(check:()=>boolean){
  const end=Date.now()+5000
  while(!check()&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,8))
  expect(check()).toBe(true)
}

it('does not publish a stale result when a correction arrives after staging and before commit',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,personalGoals:p,message}=JSON.parse(r.input)
    if(d){await tool(r,take,'roppo_manage');return 'ok'}
    if(message==='correction'){
      await tool(r,update(p.goals[0],{progress:'private correction'}))
      return 'ack'
    }
    await tool(r,update(p.goals[0],{state:'completed',publicText:'stale count'}))
    f.send('correction')
    return 'stale private answer'
  })
  f.post(groupRequest)
  await f.settle(true)
  expect(f.list()[0]).toMatchObject({state:'waiting',progress:'private correction'})
  expect(f.messages().some(m=>m.text==='stale count')).toBe(false)
  expect(f.h.chat.view(f.bot,f.owner).messages.some(m=>m.text==='stale private answer')).toBe(false)
})

it('rolls back private and public goal delivery together on storage failure',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){await tool(r,take,'roppo_manage');return 'ok'}
    await tool(r,update(p.goals[0],{state:'completed',publicText:'exact count'}))
    return 'private report'
  })
  f.h.store.db.exec(`CREATE TRIGGER reject_goal AFTER UPDATE ON records WHEN new.kind='roppo-goal' AND json_extract(new.body,'$.state')='completed'
    BEGIN SELECT RAISE(ABORT,'commit interrupted'); END`)
  f.post(groupRequest)
  await f.settle(true)
  expect(f.messages().filter(m=>m.text==='exact count')).toHaveLength(0)
  expect(f.h.chat.view(f.bot,f.owner).messages.some(m=>m.text==='private report')).toBe(false)
  expect(f.list()[0]?.receipt).toBeUndefined()
  f.h.store.db.exec('DROP TRIGGER reject_goal')
  f.send('retry')
  await f.settle(true)
  expect(f.messages().filter(m=>m.text==='exact count')).toHaveLength(1)
  expect(f.list()[0]?.state).toBe('completed')
})

it.each([false,true])('joins a private goal from a group request without exposing the private title or creating a second commitment (room requested wait %s)',async wait=>{
  let original=''
  const f=fixture(async r=>{
    const {message,roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){
      expect(r.input).not.toContain('Private alias')
      expect(d.commitments).toBeUndefined()
      await tool(r,wait?{...take,waitForInput:'Missing a batch here'}:take,'roppo_manage')
    }else if(message==='private'){
      original=(await tool(r,{...create,objective:'Private alias'})).goalId
    }else{
      const g=p.goals.find((item:any)=>item.goalId===original)
      await expect(tool(r,{action:'send_group',roomId:f.room,text:'leak'},'roppo_manage')).rejects.toThrow()
      await expect(tool(r,update(g))).rejects.toThrow()
      await tool(r,update(g,{linkIncoming:true,state:'completed',progress:'done',publicText:'5'}))
    }
    return 'OK'
  })
  f.send('private')
  await f.settle()
  f.post(groupRequest)
  await f.settle()
  expect(f.list()).toMatchObject([{goalId:original,objective:'Private alias',state:'completed'}])
  expect(f.messages().map(m=>m.text)).toEqual([groupRequest,'OK','5'])
})

it('can leave an unrelated private goal intact and park a separate room request after one private review',async()=>{
  let original=''
  const f=fixture(async r=>{
    const {message,roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){
      expect(d.commitments).toBeUndefined()
      expect(r.input).not.toContain(create.objective)
      await tool(r,{...take,waitForInput:'Need two batches'},'roppo_manage')
    }else if(message==='private'){
      original=(await tool(r,create)).goalId
    }else{
      expect(p.wake.reason).toBe('handoff')
      expect(p.current.goalId).not.toBe(original)
      expect(p.current.inputs[0].text).toBe(groupRequest)
      await tool(r,update(p.current,{progress:'Need two batches'}))
    }
    return 'OK'
  })
  f.send('private')
  await f.settle()
  f.post(groupRequest)
  await f.settle()
  const records=f.list()
  expect(records).toHaveLength(2)
  expect(records.find(g=>g.goalId===original)).toMatchObject({objective:create.objective,state:'waiting',revision:1})
  expect(records.find(g=>g.goalId!==original)).toMatchObject({objective:groupRequest,state:'waiting',progress:'Need two batches'})
  await f.restart()
  f.h.chat.personalGoals.tick(Date.now()+86400000)
  expect(f.jobs()).toHaveLength(3)
  expect(f.list()).toEqual(records)
})

it('discards a failed staged goal and accepts a later retry without an extra timer',async()=>{
  const f=fixture(async r=>{
    await tool(r,create)
    if(JSON.parse(r.input).message==='fail')throw Error('inference failed')
    return 'ready'
  })
  f.send('fail')
  await f.settle(true)
  expect(f.h.store.list('roppo-goal-draft')).toEqual([])
  expect(f.list()).toEqual([])
  f.send('retry')
  await f.settle(true)
  expect(f.list()).toHaveLength(1)
})

it('prevents publication after the owner withdraws permission in private',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,personalGoals:p,message}=JSON.parse(r.input)
    if(d)await tool(r,take,'roppo_manage')
    else if(p.wake)await tool(r,update(p.current))
    else if(message==='private now')await tool(r,update(p.goals[0],{privateOnly:true,objective:'Private report'}))
    else{
      expect(p.goals[0].publicScope).toBeUndefined()
      expect(p.goals[0].objective).toBe('Private report')
      expect((await tool(r,{action:'inspect',goalId:p.goals[0].goalId})).inputs[0].text).toBe(groupRequest)
      await expect(tool(r,update(p.goals[0],{state:'completed',publicText:'x'}))).rejects.toThrow()
      await tool(r,update(p.goals[0],{state:'completed'}))
    }
    return 'OK'
  })
  f.post(groupRequest)
  await f.settle()
  f.send('private now')
  await f.settle()
  f.send('finish')
  await f.settle()
  expect(f.messages().map(m=>m.text)).toEqual([groupRequest,'OK'])
  expect(f.list()[0]?.state).toBe('completed')
})

it('keeps a paused group commitment idle when a new post tries to restart it',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,message,personalGoals:p}=JSON.parse(r.input)
    if(!d)await tool(r,update(p.current))
    else if(message===groupRequest)await tool(r,take,'roppo_manage')
    else await expect(tool(r,{action:'take_goal',goalId:d.commitments[0].goalId},'roppo_manage')).rejects.toThrow(/paused/)
    return 'OK'
  })
  f.post(groupRequest)
  await f.settle()
  const g=f.list()[0]!
  const rev=f.h.chat.revision(f.bot,f.owner)
  await f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action:'pause',revision:g.revision})
  expect(f.h.chat.revision(f.bot,f.owner)).toBeGreaterThan(rev)
  f.post('continue')
  await f.settle()
  expect(f.list()[0]?.state).toBe('paused')
  expect(f.jobs()).toHaveLength(3)
})

it('fences scheduled work after a permission change, without calling the model again',async()=>{
  const when=Date.now()+60000
  const f=fixture(async r=>{
    await tool(r,{...create,state:'scheduled',wakeAt:new Date(when).toISOString()})
    return 'OK'
  })
  f.send('schedule')
  await f.settle()
  f.h.chat.setApprovalMode(f.owner,'full')
  f.h.chat.personalGoals.tick(when)
  expect(f.list()[0]?.state).toBe('paused')
  expect(f.jobs()).toHaveLength(1)
})

it('parks work already done in the room until human input, without redoing it privately',async()=>{
  const f=fixture(async r=>{
    const {roppoDelivery:d,personalGoals:p}=JSON.parse(r.input)
    if(d){
      const receipt=await tool(r,{...take,waitForInput:'alpha done; need beta',text:'untrusted invented instructions'},'roppo_manage')
      expect(receipt.continuation).toBe('waiting')
      return 'alpha done'
    }
    expect(p.wake).toBeUndefined()
    expect(p.goals[0].objective).toBe(groupRequest)
    expect(p.goals[0].progress).toBe('alpha done; need beta')
    await tool(r,update(p.goals[0],{state:'completed',publicText:'2'}))
    return 'both done'
  })
  f.post(groupRequest)
  await f.settle()
  await f.restart()
  f.h.chat.personalGoals.tick(Date.now()+86400000)
  expect(f.jobs()).toHaveLength(1)
  f.send('beta')
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  expect(f.messages().map(m=>m.text)).toEqual([groupRequest,'alpha done','2'])
})

async function scan(f:ReturnType<typeof fixture>,offset=0){
  const now=Date.now()+offset+15000
  await f.h.chat.personalGoals.observe(now)
  await f.h.chat.personalGoals.observe(now+2000)
  f.h.chat.personalGoals.tick(now+2001)
}
const watching=(path:string)=>({...create,watches:[{path,include:'*.csv'}]})
it('coalesces overlapping file saves, skips identical content across restarts and stays silent before delivery',async()=>{
  let wakes=0
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p){
      const draft=await tool(r,watching(f.cwd))
      expect((await tool(r,{action:'inspect',goalId:draft.goalId})).watches).toEqual(watching(f.cwd).watches)
      expect((await tool(r,{action:'list'}))[0].goalId).toBe(draft.goalId)
      expect(f.list()).toEqual([])
      return 'observing'
    }
    expect(p.wake.reason).toBe('observation')
    expect(p.current.change.changed).toEqual([join(f.cwd,'in.csv')])
    r.onOutput?.({id:'probe',type:'commit',phase:'answer',text:'partial'})
    expect((await tool(r,{path:join(f.cwd,'in.csv')},'direct_read')).text).toContain('stable')
    await tool(r,update(p.current,{state:++wakes===1?'waiting':'completed',progress:'checked'}))
    return wakes===1?'intermediate':'finished'
  })
  f.send('observe '+f.cwd)
  await f.settle()
  expect(f.list()[0]?.watches).toEqual(watching(f.cwd).watches)
  const msgs=()=>f.h.chat.view(f.bot,f.owner).messages.map(m=>m.text)
  const first=msgs()
  writeFileSync(join(f.cwd,'tmp.txt'),'ignore')
  await f.restart()
  await scan(f)
  await f.settle()
  expect(f.jobs()).toHaveLength(1)
  const path=join(f.cwd,'in.csv')
  writeFileSync(path,'writing')
  await f.h.chat.personalGoals.observe(Date.now()+30000)
  writeFileSync(path,'stable')
  await f.h.chat.personalGoals.observe(Date.now()+32000)
  expect(f.list()[0]?.state).toBe('waiting')
  await f.h.chat.personalGoals.observe(Date.now()+34000)
  await f.restart()
  f.h.chat.personalGoals.tick(Date.now()+35000)
  await f.settle()
  expect(wakes).toBe(1)
  expect(msgs()).toEqual(first)
  renameSync(path,path+'.old')
  writeFileSync(path,'stable')
  await scan(f)
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  writeFileSync(path,'stable again')
  await scan(f,50000)
  await f.settle()
  expect(msgs()).toEqual([...first,'finished'])
  expect(f.list()[0]?.state).toBe('completed')
  expect(f.list()[0]?.watches).toBeUndefined()
  writeFileSync(path,'more')
  await scan(f,100000)
  await f.settle()
  expect(f.jobs()).toHaveLength(3)
})
it('retains a deadline on an intermediate observation and permits a deliberate private alert',async()=>{
  const when=new Date(Date.now()+3600000).toISOString()
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p)await tool(r,{...watching(f.cwd),state:'scheduled',wakeAt:when})
    else await tool(r,update(p.current,{notify:true}))
    return p?'useful alert':'ready'
  })
  f.send('observe '+f.cwd)
  await f.settle()
  writeFileSync(join(f.cwd,'partial.csv'),'partial')
  await scan(f)
  await f.settle()
  expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)?.text).toBe('useful alert')
  expect(f.list()[0]).toMatchObject({state:'scheduled',wakeAt:when})
})
it('treats a missing directory as unavailable, catches up after recovery and respects a paused watch',async()=>{
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    await tool(r,p?update(p.current,{progress:'changed'}):watching(path))
    return 'ok'
  })
  const path=join(f.cwd,'inbox')
  mkdirSync(path)
  f.send('observe '+path)
  await f.settle()
  renameSync(path,path+'.offline')
  await scan(f)
  expect(f.list()[0]?.unavailableSince).toBeTruthy()
  expect(f.jobs()).toHaveLength(1)
  renameSync(path+'.offline',path)
  await scan(f,30000)
  expect(f.list()[0]?.unavailableSince).toBeUndefined()
  const g=f.list()[0]!
  await f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action:'pause',revision:g.revision})
  writeFileSync(join(path,'blocked.csv'),'next')
  await scan(f,60000)
  await f.settle()
  expect(f.jobs()).toHaveLength(1)
})
it('rejects a sibling path, links and private state when configuring an observation',async()=>{
  const f=fixture(async r=>{
    for(const path of [f.cwd,join(f.cwd,'link'),f.h.config.stateDir])
      await expect(tool(r,watching(path))).rejects.toThrow()
    return 'ok'
  })
  symlinkSync(f.cwd,join(f.cwd,'link'))
  f.send('observe '+f.cwd+'-other or '+join(f.cwd,'link')+' or '+f.h.config.stateDir)
  await f.settle()
  expect(f.list()).toEqual([])
})
it('rechecks observed data before completion and never posts the obsolete result',async()=>{
  let wakes=0
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p)await tool(r,watching(f.cwd))
    else{
      await tool(r,update(p.current,{state:'completed'}))
      if(!wakes++)writeFileSync(join(f.cwd,'next.csv'),'corrected')
    }
    return p?wakes===1?'obsolete':'corrected':'ready'
  })
  f.send('observe '+f.cwd)
  await f.settle()
  writeFileSync(join(f.cwd,'next.csv'),'1')
  await scan(f)
  await f.settle()
  expect(f.list()[0]?.state).toBe('waiting')
  await scan(f,40000)
  await f.settle()
  const messages=f.h.chat.view(f.bot,f.owner).messages.map(m=>m.text)
  expect(messages).not.toContain('obsolete')
  expect(messages.at(-1)).toBe('corrected')
})

it('uses an agent-authored projection for file changes, with no host or network access, and lets the agent retarget',async()=>{
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    const watches=[{path,select:'return JSON.parse(value).price'}]
    if(!p){
      await expect(tool(r,{action:'preview',watches:[{path,select:'return process.cwd()'}]})).rejects.toThrow()
      await expect(tool(r,{action:'preview',watches:[{path,select:'return fetch(value)'}]})).rejects.toThrow()
      expect(await tool(r,{action:'preview',watches})).toMatchObject({registered:false,entries:1})
      await tool(r,{...create,watches})
    }else await tool(r,update(p.current,{watches:[{path,select:'return JSON.parse(value).stock',intervalSeconds:5}]}))
    return 'ready'
  })
  const path=join(f.cwd,'item.json')
  const save=(price:number,stock:number)=>writeFileSync(path,JSON.stringify({price,stock}))
  save(22,1)
  f.send('watch '+path)
  await f.settle()
  save(22,3)
  await scan(f)
  await f.settle()
  expect(f.jobs()).toHaveLength(1)
  save(20,4)
  await scan(f,30000)
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  save(18,4)
  await scan(f,60000)
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  save(18,0)
  await scan(f,90000)
  await f.settle()
  expect(f.jobs()).toHaveLength(3)
})

it('polls a granted app read only, detects a changed PR head and fences replacement credentials',async()=>{
  const read={connection:'app:github',tool:'pull_get',arguments:{number:42},select:'return value.head.sha',intervalSeconds:5}
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p){
      await expect(tool(r,{...create,watches:[{...read,tool:'comment_create'}]})).rejects.toThrow()
      await expect(tool(r,{...create,watches:[{...read,arguments:{number:'no'}}]})).rejects.toThrow()
      await tool(r,{...create,watches:[read]})
    }else{
      expect(p.current.change.changed).toEqual(['app:github/pull_get#1'])
      await tool(r,update(p.current,{progress:'examined new head'}))
    }
    return 'ok'
  })
  f.h.config.work.network=true
  seedGithubGrant(f.h,'repo-reader','fixture-token')
  f.h.connectedApps.save(f.owner,'github','fixture/project',0)
  let hash='a',title='old'
  const requests=vi.spyOn(f.h.github,'boundRepositoryRead').mockImplementation(async(_a,_b,repo,route)=>{
    expect(repo).toBe('fixture/project')
    expect(route).toBe('/pulls/42')
    return {number:42,title,head:{sha:hash.repeat(40)},base:{sha:'0'.repeat(40)}}
  })
  f.send('watch PR #42')
  await f.settle()
  title='changed'
  await scan(f)
  await f.settle()
  expect(f.jobs()).toHaveLength(1)
  hash='b'
  await scan(f,30000)
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  expect(f.list()[0]?.progress).toBe('examined new head')
  const n=requests.mock.calls.length
  f.h.connectedApps.remove(f.owner,read.connection,1)
  f.h.connectedApps.save(f.owner,'github','fixture/project',2)
  await scan(f,60000)
  await f.settle()
  expect(requests).toHaveBeenCalledTimes(n)
  expect(f.list()[0]?.state).toBe('paused')
  expect(f.jobs()).toHaveLength(2)
})

it('drops an in-flight PR result, ignores late events for an old commit and does not speed up unrelated app reads',async()=>{
  let head='a',oldChecks='failing',n=0
  const f=fixture(async r=>{
    const current=JSON.parse(r.input).personalGoals?.current
    const read={connection:'app:github',tool:'pull_get',arguments:{number:42},select:'return value.head.sha',intervalSeconds:30}
    if(!current){
      await tool(r,{...create,watches:[{path:f.cwd,include:'*.csv',intervalSeconds:2},read]})
      return 'tracking'
    }
    const seen=head
    await tool(r,update(current,{state:'completed',progress:'verified '+seen}))
    if(head==='b')head='c'
    return 'result for '+seen
  })
  f.h.config.work.network=true
  seedGithubGrant(f.h,'repo-reader','fixture-token')
  f.h.connectedApps.save(f.owner,'github','fixture/project',0)
  vi.spyOn(f.h.github,'boundRepositoryRead').mockImplementation(async()=>{
    n++
    return {number:42,title:oldChecks,head:{sha:head.repeat(40)},base:{sha:'0'.repeat(40)}}
  })
  f.send('follow PR and '+f.cwd)
  await f.settle()
  await scan(f)
  const initial=n
  await scan(f,3000)
  expect(n).toBe(initial)
  oldChecks='late success on old commit'
  await scan(f,40000)
  expect(f.jobs()).toHaveLength(1)
  head='b'
  await scan(f,80000)
  await f.settle()
  expect(f.list()[0]?.state).toBe('waiting')
  await scan(f,120000)
  await f.settle()
  expect(f.list()[0]?.state).toBe('completed')
  const texts=f.h.chat.view(f.bot,f.owner).messages.map(m=>m.text)
  expect(texts).not.toContain('result for b')
  expect(texts.at(-1)).toBe('result for c')
})

it('lets the agent revise its focus, honors private feedback across restarts and expires a remit without another turn',async()=>{
  const end=Date.now()+3600000,standingUntil=new Date(end).toISOString()
  const feedback='Only keep progress privately'
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p){
      await expect(tool(r,{...create,standingUntil,state:'scheduled',wakeAt:standingUntil})).rejects.toThrow()
      await tool(r,{...watching(f.cwd),standingUntil,focus:'independent sources'})
    }else if(p.current){
      const current=p.current
      await expect(tool(r,update(current,{standingUntil:new Date(end+100000).toISOString()}))).rejects.toThrow()
      await expect(tool(r,update(current,{feedback:'false attribution'}))).rejects.toThrow()
      await expect(tool(r,update(current,{alerts:'auto'}))).rejects.toThrow()
      await tool(r,update(current,{focus:'another question',notify:true,progress:current.feedback?'second finding':'first finding'}))
      return current.feedback?'hidden':'first finding'
    }else{
      await expect(tool(r,update(p.goals[0],{feedback:'unspoken feedback'}))).rejects.toThrow()
      await tool(r,update(p.goals[0],{feedback,alerts:'silent'}))
    }
    return 'ready'
  })
  f.send('review '+f.cwd+' until '+standingUntil)
  await f.settle()
  writeFileSync(join(f.cwd,'data.csv'),'first')
  await scan(f)
  await f.settle()
  const first=f.h.chat.view(f.bot,f.owner).messages.at(-1)!
  expect(first.text).toBe('first finding')
  expect(f.list()[0]).toMatchObject({focus:'another question',standingUntil,state:'waiting',reviews:[{privateMessageId:first.id,changes:1}]})
  f.send(feedback)
  await f.settle()
  await f.restart()
  const count=f.h.chat.view(f.bot,f.owner).messages.length
  writeFileSync(join(f.cwd,'data.csv'),'second')
  await scan(f)
  await f.settle()
  expect(f.h.chat.view(f.bot,f.owner).messages).toHaveLength(count)
  expect(f.list()[0]).toMatchObject({feedback,progress:'second finding',alerts:'silent'})
  expect(f.list()[0]?.reviews?.[1]?.privateMessageId).toBeUndefined()
  f.h.chat.personalGoals.tick(end+1)
  await f.settle()
  expect(f.list()[0]?.state).toBe('expired')
  expect(f.list()[0]?.watches).toBeUndefined()
  expect(f.list()[0]?.receipt).toBeUndefined()
  expect(f.jobs()).toHaveLength(4)
})
it('expires paused responsibilities before a restart, with no draft or visible message even on manual resume',async()=>{
  const end=Date.now()+60000
  const f=fixture(async r=>{
    await tool(r,{...watching(f.cwd),standingUntil:new Date(end).toISOString()})
    return 'ready'
  })
  f.send('observe '+f.cwd)
  await f.settle()
  const g=f.list()[0]!
  await f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action:'pause',revision:g.revision})
  await f.restart()
  f.h.chat.personalGoals.tick(end)
  const closed=f.list()[0]!
  expect(closed.state).toBe('expired')
  await expect(f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action:'resume',revision:closed.revision})).rejects.toThrow()
  expect(f.jobs()).toHaveLength(1)
})

it('acknowledges a committed change on a bare tool opener and preserves literal code examples',async()=>{
  const example='Example: `<atem:function_calls>`'
  const f=fixture(async r=>{
    const p=JSON.parse(r.input).personalGoals
    if(!p)await tool(r,{...create,alerts:'silent'})
    else await tool(r,update(p.goals[0],{alerts:'auto'}))
    return p?example:'<atem:function_calls>'
  })
  f.send('Only update the goal silently')
  await f.settle()
  const msgs=()=>f.h.chat.view(f.bot,f.owner).messages
  expect(msgs().at(-1)?.text).toMatch(/silently|只记录进度/)
  f.send('Resume alerts and show a code example')
  await f.settle()
  expect(msgs().at(-1)?.text).toBe(example)
})

it('discovers authorized read tools on another app, wakes on a Slack message and hides interactive searches and writes',async()=>{
  const f=fixture(async r=>{
    const current=JSON.parse(r.input).personalGoals?.current
    const options=await tool(r,{action:'sources'})
    expect(options.apps[0].connection).toBe('app:slack')
    expect(options.apps[0].reads).toContain('channel_history')
    expect(options.apps[0].reads).not.toContain('message_post')
    expect(options.apps[0].reads).not.toContain('workspace_search')
    const probe={connection:'app:slack',tool:'channel_history',arguments:{channel:'C001'},intervalSeconds:5,
      select:'return value.items.map(x=>x.text)'}
    if(current)await tool(r,update(current,{state:'completed',progress:'new conversation'}))
    else await tool(r,{...create,watches:[probe]})
    return current?'updated':'ready'
  })
  f.h.config.work.network=true
  const app=communicationFixture('slack')
  await app.login(true,{searchAccess:'public'},f.owner)
  vi.spyOn(f.h.communicationAccounts,'bind').mockImplementation(app.accounts.bind.bind(app.accounts))
  f.h.connectedApps.save(f.owner,'slack','',0)
  f.send('Follow changes in the discussion')
  await f.settle()
  app.setSubject('updated')
  await scan(f)
  await f.settle()
  expect(f.list()[0]?.state).toBe('completed')
  expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)?.text).toBe('updated')
  expect(app.writes()).toBe(0)
})
it('disables changes per assistant across restarts, preserves timers and rejects stale controls and new probes',async()=>{
  const when=new Date(Date.now()+3600000).toISOString()
  const f=fixture(async r=>{
    if(!JSON.parse(r.input).personalGoals)await tool(r,{...watching(f.cwd),state:'scheduled',wakeAt:when})
    else{
      expect(await tool(r,{action:'sources'})).toEqual({enabled:false})
      await expect(tool(r,{action:'preview',watches:[{path:f.cwd}]})).rejects.toThrow()
      await expect(tool(r,watching(f.cwd))).rejects.toThrow()
    }
    return 'ok'
  })
  f.send('watch '+f.cwd)
  await f.settle()
  const api=f.h.chat.personalGoals
  expect(()=>api.options('other',f.bot)).toThrow()
  await api.configure(f.owner,f.bot,{version:0,enabled:false})
  await expect(api.configure(f.owner,f.bot,{version:0,enabled:true})).rejects.toThrow()
  await f.restart()
  const active=f.h.chat.personalGoals
  expect(active.options(f.owner,f.other).enabled).toBe(true)
  expect(active.options(f.owner,f.bot).enabled).toBe(false)
  expect(f.list()[0]).toMatchObject({state:'scheduled',wakeAt:when})
  writeFileSync(join(f.cwd,'seen.csv'),'data')
  await scan(f)
  await f.settle()
  expect(f.jobs()).toHaveLength(1)
  f.send('watch '+f.cwd)
  await f.settle()
  await active.configure(f.owner,f.bot,{version:1,enabled:true})
  expect(f.list()[0]?.watches).toBeUndefined()
  expect(f.list()).toHaveLength(1)
})
it('samples overlapping files and projections as one change and preserves both fields',async()=>{
  const f=fixture(async r=>{
    const current=JSON.parse(r.input).personalGoals?.current
    const watch={path:f.cwd,include:'*.csv',select:'return value.split(",")[0]'}
    if(!current)await tool(r,{...create,watches:[watch,watch,{path,select:'return value.split(",")[1]'}]})
    else{
      expect(current.change.total).toBe(1)
      await tool(r,update(current))
    }
    return 'ok'
  })
  const path=join(f.cwd,'item.csv')
  writeFileSync(path,'a,b,0')
  f.send('watch '+f.cwd)
  await f.settle()
  for(const [i,data] of ['a,b,1','a,d,1','c,d,1'].entries()){
    writeFileSync(path,data)
    await scan(f,i*30000)
    await f.settle()
    expect(f.jobs()).toHaveLength(i+1)
  }
})

it('does not wake on its own verified output and still sees a later human edit to the same file',async()=>{
  const f=fixture(async r=>{
    const current=JSON.parse(r.input).personalGoals?.current
    if(!current){
      const spec=r.tools?.find(t=>t.name==='roppo_goal')
      expect(spec?.inputSchema.properties).toMatchObject({watches:{type:'array'}})
      await tool(r,watching(f.cwd))
    }else{
      if(current.change.changed.includes(join(f.cwd,'input.csv'))){
        await tool(r,{path,revision:'new',edits:[{oldText:'',newText:'private draft'}]},'file_patch')
        await tool(r,update(current,{progress:'draft ready'}))
      }else{
        expect(current.change.changed).toEqual([path])
        await tool(r,update(current,{progress:'edited by another author'}))
      }
    }
    return 'ok'
  })
  const path=join(f.cwd,'output.csv')
  f.h.chat.setApprovalMode(f.owner,'full')
  f.send('watch '+f.cwd+' and create a draft')
  await f.settle()
  writeFileSync(join(f.cwd,'input.csv'),'source')
  await scan(f)
  await f.settle()
  expect(f.list()[0]?.progress).toBe('draft ready')
  await f.restart()
  await scan(f,30000)
  await f.settle()
  expect(f.jobs()).toHaveLength(2)
  writeFileSync(path,'human edit')
  await scan(f,60000)
  await f.settle()
  expect(f.jobs()).toHaveLength(3)
  expect(f.list()[0]?.progress).toBe('edited by another author')
})
