import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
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
async function tool(r:ModelRequest,args:object,name='roppo_experience'){
  const result=await r.onTool!(name,args,randomUUID())
  if(!result.success)throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}

const request='Check records against the batch manifest'
const lesson={when:'same lab and released batch',method:'Compare with signed manifest',exception:'A later signed order may replace it',quote:'batch manifest'}
const review=(f:ReturnType<typeof fixture>)=>f.h.chat.roppos.memory.experience.tick(Date.now()+150000)
const episodes=(f:ReturnType<typeof fixture>)=>f.h.store.list<any>('roppo-episode')
it('keeps private suggestions across restart and short reset, distinguishes exposure from use, isolates bots and rooms',async()=>{
  const seen:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return JSON.stringify({lessons:[lesson]})
    if(p.message===request)await tool(r,{action:'reflect'})
    else if(p.message==='other task'){
      expect(p.privateExperience[0].evidence).toEqual({from:'past_request',excerpt:request})
      const id=p.privateExperience[0].id
      const evidence=await tool(r,{action:'inspect',id})
      expect(evidence.evidence.request).toBe(request)
      await tool(r,{action:'reject',id})
    }
    seen.push(p)
    return 'ok'
  })
  f.send(request);await f.settle()
  expect(episodes(f)).toHaveLength(1)
  await f.restart()
  await review(f)
  expect(episodes(f)[0].lessons).toEqual([lesson])
  f.send('reset this conversation');await f.settle()
  f.send('other task');await f.settle()
  expect(episodes(f).find(e=>e.choices.length)?.choices[0].choice).toBe('reject')
  f.send('check a new task',f.other);await f.settle()
  expect(seen.at(-1).privateExperience).toBeUndefined()
  f.post('what is new');await f.settle()
  expect(seen.at(-1).roppoDelivery).toBeDefined()
  expect(JSON.stringify(seen.at(-1))).not.toContain(lesson.method)
  f.send('forget everything');await f.settle()
  expect(episodes(f)).toEqual([])
})
it('fails closed on ungrounded suggestions, retries only up to budget and never retries a write',async()=>{
  let count=0
  const f=fixture(async r=>{
    if(JSON.parse(r.input).current){count++;return JSON.stringify({lessons:[{...lesson,quote:'not supplied'}]})}
    await tool(r,{action:'reflect'});return 'ok'
  })
  f.send(request);await f.settle()
  for(let i=0;i<5;i++)await review(f)
  expect(count).toBe(3)
  expect(episodes(f)[0].lessons).toBeUndefined()
  expect(f.jobs()).toHaveLength(1)
})
it('does not resurrect an erased case on late completion',async()=>{
  const latch=Promise.withResolvers<void>()
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){await latch.promise;return JSON.stringify({lessons:[lesson]})}
    await tool(r,{action:'reflect'});return 'ok'
  })
  f.send(request);await f.settle()
  const work=review(f)
  f.h.memory.retractRoppo(f.owner,[{book:f.bot,all:true,keys:[]}])
  latch.resolve()
  await work
  expect(episodes(f)).toEqual([])
})
it('suppresses restricted requests, explicitly disabled learning and invalidated sources',async()=>{
  const offered:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return JSON.stringify({lessons:[lesson]})
    if(p.message===request)await tool(r,{action:'reflect'})
    offered.push([p.privateExperience,!!r.tools?.some(t=>t.name==='roppo_experience')])
    return 'ok'
  })
  const id=f.send(request);await f.settle();await review(f)
  const m=f.h.store.get<any>('chat-message','user:'+id)!
  f.h.store.put('chat-message',m.id,{...m,text:'changed'})
  f.send('new material');await f.settle()
  expect(offered.at(-1)).toEqual([undefined,true])
  f.send('do not save this report');await f.settle()
  expect(offered.at(-1)).toEqual([undefined,false])
  f.send('disable automatic learning');await f.settle()
  f.send('new task again');await f.settle()
  expect(offered.at(-1)).toEqual([undefined,false])
})


it('records private quiet observations without an extra reply and rejects cancelled sources',async()=>{
  const observations:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      observations.push(p.current)
      return JSON.stringify({lessons:p.current.kind==='observation'?[lesson]:[]})
    }
    const goal=p.personalGoals?.current
    await tool(r,goal?{action:'update',goalId:goal.goalId,revision:goal.revision,state:'waiting',progress:'waiting on batch manifest'}:
      {action:'create',objective:'Verify',state:'waiting',progress:'pending',watches:[{path:f.cwd,include:'*.csv'}]},'roppo_goal')
    return 'watching'
  })
  f.send(request+' in '+f.cwd);await f.settle()
  const n=f.h.chat.view(f.bot,f.owner).messages.length
  const fs=await import('node:fs')
  fs.writeFileSync(join(f.cwd,'data.csv'),'alpha')
  const at=Date.now()+15000
  await f.h.chat.personalGoals.observe(at)
  await f.h.chat.personalGoals.observe(at+2000)
  f.h.chat.personalGoals.tick(at+2001)
  await f.settle()
  expect(f.h.chat.view(f.bot,f.owner).messages.length).toBe(n)
  await review(f);await review(f)
  expect(observations.at(-1)).toMatchObject({kind:'observation',reported:'waiting on batch manifest'})
  const g=f.list()[0]!
  await f.h.chat.personalGoals.control(f.owner,f.bot,g.goalId,{action:'cancel',revision:g.revision})
  expect(f.h.chat.roppos.memory.experience.begin(f.h.chat.roppo(f.owner,f.bot),f.h.store.get<any>('chat-run',episodes(f)[0].runId)!)).toBeUndefined()
})

