import type { Presentation } from '../src/roppo-preview.ts'
import { shareable } from '../src/roppo-learning.ts'
import { stableDigest } from '../src/sources.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { backupState, restoreState } from '../src/backup.ts'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'

const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const dispose of cleanup.splice(0))await dispose()})

function fixture(perform:(request:ModelRequest)=>Promise<string>,experiencePreview?:Presentation){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-goals-')))
  const cwd=join(root,'project')
  mkdirSync(cwd)
  const config=configSchema.parse({stateDir:join(root,'state'),port:0,...(experiencePreview&&{roppoMemory:{experiencePreview}}),execution:{router:{mode:'assessment'},workers:[]},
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
    snapshot:()=>backupState(config,join(root,'backup')),
    revoke:(text:string)=>{
      // Exercise a memory retraction without advancing Direct execution receipts.
      const id='user:'+randomUUID()
      h.store.put('chat-message',id,{id,text,role:'user',conversationId:bot,sequence:100,createdAt:Date.now()})
      h.store.atomic(()=>h.chat.roppos.memory.observe(h.chat.roppo(owner,bot),{id},text))
    },
    restart:async(restore=false)=>{
      await h.close()
      if(restore)await restoreState(config,join(root,'backup'))
      h=new Runtime(config,{model})
    }}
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
  const other=f.h.chat.revision(f.other,f.owner)
  const before=f.h.chat.revision(f.bot,f.owner)
  await review(f)
  expect(f.h.chat.revision(f.bot,f.owner)).toBeGreaterThan(before)
  expect(f.h.chat.revision(f.other,f.owner)).toBe(other)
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
  let release!:()=>void
  const latch=new Promise<void>(r=>{release=r})
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){await latch;return JSON.stringify({lessons:[lesson]})}
    await tool(r,{action:'reflect'});return 'ok'
  })
  f.send(request);await f.settle()
  const work=review(f)
  f.h.memory.retractRoppo(f.owner,[{book:f.bot,all:true,keys:[]}])
  release()
  await work
  expect(episodes(f)).toEqual([])
})
it('shows the experience library only when accessible and keeps both disabled preferences recoverable',()=>{
  const f=fixture(async()=> 'ok')
  const api=f.h.chat.roppos.memory.experience
  const assistant=f.h.chat.roppo(f.owner,f.bot)
  expect(api.libraryAvailable({...assistant,roppoProfile:undefined})).toBe(false)
  for(const action of ['learning','applying']){
    const {version}=api.view(f.owner,f.bot)!
    const before=f.h.chat.revision(f.bot,f.owner)
    api.control(f.owner,f.bot,{action,enabled:false,version})
    expect(f.h.chat.revision(f.bot,f.owner)).toBeGreaterThan(before)
  }
  expect(api.libraryAvailable(assistant)).toBe(true)
  expect(api.view(f.owner,f.bot)).toMatchObject({learning:false,applying:false,items:[]})
  const initial={enabled:true,writeMode:'adaptive' as const,interestThreshold:2,maxCallsPerDay:3,workLog:true}
  for(const blocked of [{enabled:false},{workLog:false},{writeMode:'explicit_only' as const}]){
    f.h.config.roppoMemory={...initial,...blocked}
    expect(f.h.chat.view(f.bot,f.owner).experienceRevision).toBeNull()
    expect(api.view(f.owner,f.bot)).toBeUndefined()
  }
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


it('runs two fresh tool-free trials, never leaks the proposed answer, rechecks grants and charges the shared budget',async()=>{
  const calls:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return JSON.stringify({lessons:[lesson]})
    if(p.question){
      calls.push([!!r.threadId,r.tools?.length,p])
      return p.hypothesis?'CHECK':'SKIP'
    }
    if(p.message===request)await tool(r,{action:'reflect'})
    else{
      const cmd={action:'compare',question:'Manifest absent. CHECK or SKIP?',id:p.privateExperience[0].id,expected:'CHECK',check:'exact'}
      expect(await tool(r,cmd)).toMatchObject({different:true,verdict:'with',without:'SKIP',withHint:'CHECK'})
      expect(await tool(r,cmd)).toMatchObject({alreadyTested:true})
      await expect(tool(r,{...cmd,question:'Another case'})).rejects.toThrow()
    }
    return 'done'
  })
  f.h.config.roppoMemory={enabled:true,writeMode:'adaptive',interestThreshold:2,maxCallsPerDay:3,workLog:true}
  f.send(request);await f.settle();await review(f)
  f.send('compare an exception');await f.settle()
  expect(calls).toHaveLength(2)
  expect(calls.every(([thread,tools,p])=>!thread&&tools===0&&!('expected' in p))).toBe(true)
  expect(calls.filter(x=>!!x[2].hypothesis)).toHaveLength(1)
  expect(episodes(f).flatMap(e=>e.trials??[])).toHaveLength(1)
  expect(JSON.stringify(episodes(f))).not.toContain('Manifest absent')
})
it('does not confuse a changed answer with objective evidence',async()=>{
  const {compare}=await import('../src/roppo-trials.ts')
  const solve=async(s:string)=>JSON.parse(s).hypothesis?'other':'old'
  expect((await compare('task',{},undefined,solve)).verdict).toBe('untested')
  expect((await compare('task',{},'old',solve)).verdict).toBe('untested')
  expect((await compare('task',{},'old',solve,{check:'exact'})).verdict).toBe('without')
  await expect(compare('task',{},'old',async()=>'' )).rejects.toThrow()
})

const program={action:'create',when:'Input is a sequence of signed quantities',method:'Add magnitudes',exception:'Skip if signs carry meaning',
  program:'return value.reduce((s,x)=>s+Math.abs(x),0)',input:'[-2,3]',expected:'5'}
it('creates, tests and forks private tools, retains old versions and validates ancestry after restarts',async()=>{
  let a='',b=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    const method=(x:object)=>tool(r,x,'roppo_method')
    if(p.message==='build'){
      await expect(method({...program,expected:'8'})).rejects.toThrow()
      a=(await method(program)).id
      expect((await method(program)).id).toEqual(a)
      expect((await method({action:'run',id:a,input:'[-2,-4]'})).output).toBe(6)
    }else if(p.message==='fork'){
      expect(p.optionalMethods[0].id).toBe(a)
      b=(await method({action:'fork',id:a,method:'Preserve sign',program:'return value.reduce((s,x)=>s+x,0)',input:'[-2,3]',expected:'1'})).id
      expect((await method({action:'inspect',id:b})).parent).toBe(a)
    }else if(p.message==='again'){
      expect((await method({action:'run',id:a,input:'[-2,-4]'})).output).toBe(6)
      expect((await method({action:'run',id:b,input:'[-2,-4]'})).output).toBe(-6)
    }else{
      expect((await method({action:'list'})).total).toBe(0)
      await expect(method({action:'run',id:a,input:'[]'})).rejects.toThrow()
    }
    return 'ok'
  })
  const id=f.send('build');await f.settle();await f.restart()
  f.send('fork');await f.settle()
  f.send('again');await f.settle()
  const view=f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!
  expect(view.items.find(x=>x.id===a)).toMatchObject({offered:2,executions:2})
  expect(view.items.find(x=>x.id===b)).toMatchObject({offered:1,executions:1,inspected:1})
  f.send('different',f.other);await f.settle()
  f.h.store.db.prepare("DELETE FROM records WHERE kind='chat-message' AND id=?").run('user:'+id)
  f.send('invalid source');await f.settle()
})
it('exposes only JSON data inside the program runtime and refuses a failed self-test',async()=>{
  const {operate}=await import('../src/roppo-methods.ts')
  const signal=new AbortController().signal
  const check=(code:string,expected:string)=>operate([],{...program,program:code,expected},'run',signal)
  expect((await check('return [typeof process,typeof fetch,typeof require]', '["undefined","undefined","undefined"]')).add?.testHash).toBeTruthy()
  await expect(check('throw Error("bad sample")','1')).rejects.toThrow()
  await expect(check('return 1','2')).rejects.toThrow()
  await expect(check('return await tools.notProvided({})','1')).rejects.toThrow()
})

it('discards a staged method after a failed foreground turn',async()=>{
  const f=fixture(async r=>{
    await tool(r,program,'roppo_method')
    throw Error('transport interruption after the tool')
  })
  f.send('make a reusable method');await f.settle(true)
  expect(episodes(f)).toEqual([])
  expect(f.h.store.list('roppo-study')).toEqual([])
})

it('lets the agent abandon a contradicted suggestion while the owner can restore, lock and pause it',async()=>{
  const seen:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      if(p.current.request===request)return JSON.stringify({lessons:[lesson]})
      return JSON.stringify({lessons:[],defer:p.offered.map((x:any)=>x.id)})
    }
    if(p.message===request||p.message.startsWith('correction'))await tool(r,{action:'reflect'})
    seen.push(p.privateExperience)
    return 'ok'
  })
  const api=()=>f.h.chat.roppos.memory.experience
  const view=()=>api().view(f.owner,f.bot)!
  const change=(action:string,id?:string,enabled?:boolean)=>api().control(f.owner,f.bot,{action,id,enabled,version:view().version})
  f.send(request);await f.settle();await review(f)
  const item=view().items[0]!
  expect(item.paused).toBe(false)
  expect(()=>api().view('someone else',f.bot)).toThrow()
  f.send('correction: a newer order superseded this practice');await f.settle();await review(f)
  expect(view().items[0]?.paused).toBe(true)
  change('restore',item.id)
  await f.restart()
  f.send('correction: scope changed');await f.settle();await review(f)
  expect(view().items[0]).toMatchObject({paused:false,locked:true})
  const old=view().version
  change('pause',item.id)
  expect(()=>api().control(f.owner,f.bot,{action:'clear',version:old})).toThrow()
  f.send('different request');await f.settle()
  expect(seen.at(-1)).toBeUndefined()
  change('restore',item.id)
  change('learning',undefined,false)
  const before=episodes(f).length
  f.send('can you check');await f.settle()
  expect(seen.at(-1)?.length).toBe(1)
  expect(episodes(f)).toHaveLength(before)
  change('applying',undefined,false)
  f.send('same');await f.settle()
  expect(seen.at(-1)).toBeUndefined()
  change('clear')
  await f.restart()
  expect(view()).toMatchObject({items:[],learning:false,applying:false})
  expect(f.h.store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(29)
})
it('does not republish a version or run paused code by id',async()=>{
  let id=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.message==='create')id=(await tool(r,program,'roppo_method')).id
    else{
      expect(p.optionalMethods).toEqual([])
      await expect(tool(r,{action:'run',id,input:'[3]'},'roppo_method')).rejects.toThrow()
    }
    return 'ok'
  })
  f.send('create');await f.settle()
  const svc=f.h.chat.roppos.memory.experience
  svc.control(f.owner,f.bot,{action:'pause',id,version:svc.view(f.owner,f.bot)!.version})
  await f.restart()
  f.send('try previous tool');await f.settle()
})

it('preserves independent work but forgets a source and its forks even on ledger replay',async()=>{
  let first=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.message==='Quartz')first=(await tool(r,program,'roppo_method')).id
    if(p.message==='variant')await tool(r,{action:'fork',id:first,method:'Another implementation'},'roppo_method')
    if(p.message==='Sparrow')await tool(r,{...program,method:'Independent sample'},'roppo_method')
    return 'ok'
  })
  const items=()=>f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items
  for(const text of ['Quartz','variant','Sparrow','forget nonexistent']){f.send(text);await f.settle()}
  expect(items()).toHaveLength(3)
  await f.snapshot()
  f.revoke('forget Quartz')
  expect(items().map(x=>x.method)).toEqual(['Independent sample'])
  await f.restart(true)
  expect(items().map(x=>x.method)).toEqual(['Independent sample'])
  expect(episodes(f)).toHaveLength(1)
})
it('reapplies an owner clear after restoring an earlier schema 29 database',async()=>{
  const f=fixture(async r=>{await tool(r,program,'roppo_method');return 'done'})
  f.send('create a procedure');await f.settle()
  const service=()=>f.h.chat.roppos.memory.experience
  const view=()=>service().view(f.owner,f.bot)!
  expect(view().items).toHaveLength(1)
  await f.snapshot()
  service().control(f.owner,f.bot,{action:'applying',enabled:false,version:view().version})
  service().control(f.owner,f.bot,{action:'clear',version:view().version})
  await f.restart(true)
  expect(view()).toMatchObject({items:[],applying:false})
  expect(episodes(f)).toEqual([])
})

it('coalesces concurrent reviews and drops an in-flight result on an owner policy change',async()=>{
  let release!:()=>void,calls=0
  const latch=new Promise<void>(resolve=>{release=resolve})
  const f=fixture(async r=>{
    if(JSON.parse(r.input).current){calls++;await latch;return JSON.stringify({lessons:[lesson]})}
    await tool(r,{action:'reflect'});return 'ok'
  })
  f.send(request);await f.settle()
  const api=f.h.chat.roppos.memory.experience
  const original=api.view(f.owner,f.bot)!
  const work=review(f)
  expect(review(f)).toBeUndefined()
  api.control(f.owner,f.bot,{action:'learning',enabled:false,version:original.version})
  release();await work
  await f.restart();await review(f)
  expect(calls).toBe(1)
  expect(f.h.chat.roppos.memory.experience.view(f.owner,f.bot)).toMatchObject({learning:false,items:[]})
  expect(episodes(f).some(e=>e.next)).toBe(false)
})
it('can keep learning privately with suggestions and existing tools switched off',async()=>{
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      expect(p.offered).toEqual([])
      return JSON.stringify({lessons:[lesson]})
    }
    if(p.message==='setup'){await tool(r,program,'roppo_method');return 'ok'}
    expect(p.optionalMethods).toBeUndefined()
    expect(p.privateExperience).toBeUndefined()
    expect(r.tools?.some(t=>t.name==='roppo_method')).toBe(false)
    await tool(r,{action:'reflect'})
    await expect(tool(r,{action:'list'})).rejects.toThrow()
    return 'ok'
  })
  f.send('setup');await f.settle()
  const api=f.h.chat.roppos.memory.experience
  api.control(f.owner,f.bot,{action:'applying',enabled:false,version:api.view(f.owner,f.bot)!.version})
  f.send(request);await f.settle();await review(f)
  expect(api.view(f.owner,f.bot)?.items).toHaveLength(2)
})

// Same private method and receipt policy. Only change whether the test answer prints the generated identifier.
for (const showId of [true,false]) {
  it('stores both committed versions '+(showId?'with the generated id in the response':'with the id omitted'), async()=>{
    let runId='',parent='',child=''
    const f=fixture(async r=>{
      const use=(args:object)=>tool(r,args,'roppo_method')
      const when='Finished rehearsals',exception='Exclude cancellations'
      parent=(await use({action:'create',when,method:'Sum durations',exception})).id
      // Deterministically find an ordinary 24-hex version id with a long digit run.
      let method='',original=''
      for(let n=0;n<10000;n++){
        method='Round each entry first, variant '+n
        const candidate=stableDigest([runId,{when,method,exception,parent}]).slice(0,24)
        if(/\d{11}/.test(candidate)){original=candidate;break}
      }
      if(!original)throw Error('Could not construct a numeric identifier fixture')
      child=(await use({action:'fork',id:parent,method})).id
      return 'Two versions saved.'+(showId?' Branch '+child:'')
    })
    runId=f.send('Make two private rehearsal methods.')
    await f.settle()
    const view=f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!
    expect(view.items.map(x=>x.id).sort()).toEqual([parent,child].sort())
    if(showId)expect(shareable(child)).toBe(true)
    const receipt=()=>f.h.chat.view(f.bot,f.owner).messages.at(-1)?.methodReceipt
    expect(receipt()).toEqual({status:'saved',count:2})
    await f.restart()
    expect(receipt()).toEqual({status:'saved',count:2})
  })
}

it('still discards a method if the reply contains an unrelated long number',async()=>{
  const f=fixture(async r=>{
    await tool(r,{action:'create',when:'Rehearsal',method:'Sum minutes',exception:'Skip cancellations'},'roppo_method')
    return 'Attendance reference 123456789012'
  })
  f.send('Make a rehearsal method.');await f.settle()
  expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)?.methodReceipt).toEqual({status:'not_saved'})
  expect(f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items).toHaveLength(0)
})

for(const action of ['learning','clear'] as const){
  it('reports a withdrawn save when '+action+' changes mid-turn, without reviving its draft',async()=>{
    const f=fixture(async r=>{
      expect(await tool(r,program,'roppo_method')).toMatchObject({status:'staged'})
      const api=f.h.chat.roppos.memory.experience
      api.control(f.owner,f.bot,{action,enabled:false,version:api.view(f.owner,f.bot)!.version})
      return 'Saved.'
    })
    f.send('save a method');await f.settle(true)
    expect(f.jobs()).toMatchObject([{state:'failed',error:'Memory changed. Retry this turn.'}])
    expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)).toMatchObject({methodReceipt:{status:'not_saved'}})
    expect(f.h.chat.view(f.bot,f.owner).messages.some(m=>m.text==='Saved.')).toBe(false)
    expect(episodes(f)).toHaveLength(0)
    await f.restart()
    expect(f.h.chat.roppos.memory.experience.view(f.owner,f.bot)?.items).toHaveLength(0)
  })
}

it('does not report a save for a normal reply or self-reflection',async()=>{
  const f=fixture(async r=>{await tool(r,{action:'reflect'});return 'Done'})
  f.send('think about this');await f.settle()
  expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)?.methodReceipt).toBeUndefined()
})

it('rolls a successful-looking final reply back if inserting the episode fails',async()=>{
  const f=fixture(async r=>{await tool(r,program,'roppo_method');return 'Saved.'})
  f.h.store.db.exec("CREATE TRIGGER fail_episode BEFORE INSERT ON records WHEN new.kind='roppo-episode' BEGIN SELECT RAISE(ABORT,'write interrupted');END")
  f.send('test transactional receipt');await f.settle(true)
  expect(f.jobs()[0]?.state).toBe('failed')
  expect(f.h.chat.view(f.bot,f.owner).messages.at(-1)).toMatchObject({methodReceipt:{status:'not_saved'}})
  expect(f.h.chat.view(f.bot,f.owner).messages.some(m=>m.text==='Saved.')).toBe(false)
  expect(episodes(f)).toHaveLength(0)
})

it('compares the exact staged programs on one quoted example, keeps the evidence after restart, and never stores the inputs in the trial',async()=>{
  const example='{"input":[-32,14],"expected":-18}'
  let old='',next=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    if(p.message==='old'){
      old=(await tool(r,{...program,scope:'Lake'},'roppo_method')).id
    }else if(p.message==='restore'){
      const inspected=await tool(r,{action:'inspect',id:next},'roppo_method')
      expect(inspected.trials).toMatchObject([{basis:'user_example',verdict:'with',against:{id:old}}])
      const revived=await tool(r,{action:'fork',id:old,revises:next,scope:'Lake',effectiveFrom:'week five'},'roppo_method')
      expect(revived.parent).toBe(old)
    }else{
      await expect(tool(r,{action:'fork',id:old,revises:old},'roppo_method')).rejects.toThrow()
      next=(await tool(r,{action:'fork',id:old,scope:'Lake',effectiveFrom:'week three',revises:old,
        method:'Keep signs',program:'return value.reduce((s,x)=>s+x,0)',input:'[-2,3]',expected:'1'},'roppo_method')).id
      const test={action:'compare',id:next,againstId:old,example}
      await expect(tool(r,{...test,example:'{"input":[0],"expected":0}'})).rejects.toThrow()
      await expect(tool(r,{...test,againstId:next})).rejects.toThrow()
      await expect(tool(r,{...test,againstId:'missing'})).rejects.toThrow()
      expect(await tool(r,test)).toMatchObject({id:next,kind:'method',against:{kind:'method',id:old},
        without:'46',withHint:'-18',verdict:'with',basis:'user_example'})
      expect(await tool(r,test)).toMatchObject({alreadyTested:true})
      expect(await tool(r,{action:'compare',id:old,againstId:next,input:'[]',expected:'0'}))
        .toMatchObject({without:'0',withHint:'0',verdict:'both',basis:'self_test'})
    }
    return 'done'
  })
  f.send('old');await f.settle()
  f.send('New rule for Lake. '+example);await f.settle()
  await f.restart()
  const trials=episodes(f).flatMap(r=>r.trials??[])
  expect(trials).toHaveLength(2)
  expect(trials[0]).toMatchObject({id:next,kind:'method',inputHash:stableDigest([-32,14]),against:{id:old,kind:'method'}})
  expect(JSON.stringify(trials)).not.toContain('-32')
  const view=()=>f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items
  expect(view().find(v=>v.id===next)).toMatchObject({scope:'Lake',revises:old,effectiveFrom:'week three',
    trials:['with'],latestTrial:{basis:'user_example',mode:'program',against:{id:old}}})
  expect(view().find(v=>v.id===old)).toMatchObject({trials:['both'],paused:false})
  f.send('restore');await f.settle()
  expect(view()[0]).toMatchObject({parent:old,revises:next,scope:'Lake',effectiveFrom:'week five'})
  f.revoke('forget week three')
  expect(view().map(i=>i.id)).toEqual([old])
})

it('keeps free text ungraded, checks structured answers and distinguishes absence from zero',async()=>{
  const {compare,programCase}=await import('../src/roppo-trials.ts')
  const solve=async(input:string)=>JSON.parse(input).hypothesis?'验收单缺失，无法汇总。':'缺少验收单，不能给出合计。'
  expect(await compare('test',{},'缺少验收单，不能给出合计。',solve)).toMatchObject({different:true,verdict:'untested',basis:'unrated'})
  const json=async(input:string)=>JSON.parse(input).hypothesis?'{"total":null,"ready":false}':'{"ready":false,"total":0}'
  expect(await compare('test',{},'{"ready":false,"total":null}',json,{check:'json'})).toMatchObject({verdict:'with'})
  const pair=await compare('test',{},undefined,solve,{check:'review',review:async()=> 'UNKNOWN'})
  expect(pair).toMatchObject({verdict:'untested',basis:'model_review'})
  expect(()=>programCase({input:'[1e500]'},'')).toThrow()
  expect(()=>programCase({input:'["123456789012"]'},'')).toThrow()
})

it('blinds version trials, reviewer and raw-case baseline, keeping both versions available for other contexts',async()=>{
  const observations:any[]=[],reviews:any[]=[]
  let original='',revision=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    if(p.answers){
      reviews.push(p)
      expect(r.tools).toEqual([])
      return p.answers[0]==='WAIT'?'FIRST':'SECOND'
    }
    if(p.question){
      observations.push(p)
      return p.hypothesis?.method==='Check manifest'?'WAIT':'ZERO'
    }
    if(p.message==='Consider the old private case'){
      original=(await tool(r,{action:'create',when:'Lake',method:'Check status',exception:'closed'},'roppo_method')).id
    }else{
      revision=(await tool(r,{action:'fork',id:original,method:'Check manifest'},'roppo_method')).id
      const question='No manifest. WAIT or ZERO?'
      const trial={action:'compare',question,id:revision,againstId:original,check:'review',expected:'hidden-key'}
      expect(await tool(r,trial)).toMatchObject({verdict:'with',basis:'model_review',withHint:'WAIT',without:'ZERO'})
      expect(await tool(r,{...trial,againstId:'case',check:'exact',expected:'WAIT'})).toMatchObject({verdict:'with',basis:'self_test'})
      await tool(r,{action:'reject',id:original})
    }
    return 'ok'
  })
  f.send('Consider the old private case');await f.settle()
  f.send('Require a signed manifest for this order.');await f.settle()
  expect(observations).toHaveLength(4)
  expect(observations[0].hypothesis.method).toBe('Check status')
  expect(observations[1].hypothesis.method).toBe('Check manifest')
  expect(observations[2].hypothesis).toEqual({originalCase:'Require a signed manifest for this order.'})
  expect(reviews).toHaveLength(2)
  expect(reviews[0].answers).toEqual([...reviews[1].answers].reverse())
  expect(JSON.stringify([observations,reviews])).not.toContain('hidden-key')
  expect(JSON.stringify(reviews)).not.toContain('Check status')
  expect(f.h.chat.roppos.memory.experience.view(f.owner,f.bot)?.items.find(i=>i.id===original)).toMatchObject({choices:['reject'],paused:false})
})

it('will not borrow the method grant through experience or compare paused or foreign versions',async()=>{
  let id=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.message==='make')id=(await tool(r,program,'roppo_method')).id
    else{
      await expect(tool(r,{action:'compare',question:'test',id})).rejects.toThrow()
      await expect(tool(r,{action:'use',id})).rejects.toThrow()
    }
    return 'done'
  })
  f.send('make');await f.settle()
  f.send('different assistant',f.other);await f.settle()
  const api=f.h.chat.roppos.memory.experience
  const before=f.h.config.execution.direct
  f.h.config.execution.direct={...before,tools:['roppo_experience']}
  f.send('no method grant');await f.settle()
  f.h.config.execution.direct=before
  api.control(f.owner,f.bot,{action:'pause',id,version:api.view(f.owner,f.bot)!.version})
  f.send('paused');await f.settle()
  expect(episodes(f).flatMap(r=>r.trials??[])).toEqual([])
})

it('abstains on inconsistent or incomplete blind reviews even when one side matches a proposed answer',async()=>{
  const {compare}=await import('../src/roppo-trials.ts')
  const solver=async(input:string)=>JSON.parse(input).hypothesis?'Wait until approved':'Approval pending'
  for(const review of [
    async()=> 'FIRST',
    async([first]:string[])=>{if(first==='Approval pending')throw Error('unavailable');return 'FIRST'},
    async()=> 'I prefer the first',
  ]){
    const result=await compare('test',{},'Wait until approved',solver,{check:'review',review})
    expect(result).toMatchObject({verdict:'untested',basis:'model_review',different:true})
  }
  expect(await compare('test',{},undefined,solver,{check:'review',review:async()=> 'BOTH'}))
    .toMatchObject({verdict:'both'})
})

it('revalidates both targets before blind review and drops the result on a grant change',async()=>{
  let id='',second='',reviews=0
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.answers){reviews++;return 'BOTH'}
    if(p.question){
      if(p.hypothesis.method==='Base'){
        const api=f.h.chat.roppos.memory.experience
        api.control(f.owner,f.bot,{action:'pause',id,version:api.view(f.owner,f.bot)!.version})
      }
      return 'wait'
    }
    if(p.message==='prepare'){
      id=(await tool(r,{action:'create',when:'Bridge',method:'Base',exception:'later rule'},'roppo_method')).id
      second=(await tool(r,{action:'fork',id,method:'Variant'},'roppo_method')).id
    }else{
      await expect(tool(r,{action:'compare',id:second,againstId:id,question:'test',check:'review'})).rejects.toThrow()
    }
    return 'ok'
  })
  f.send('prepare');await f.settle()
  f.send('compare with a mid-flight change');await f.settle(true)
  expect(f.jobs().at(-1)?.state).toBe('failed')
  expect(reviews).toBe(0)
  expect(episodes(f).flatMap(r=>r.trials??[])).toEqual([])
})

const card={purpose:'Warehouse paperwork',checkQuestion:'Which document governs this delivery?'}
it.each(['catalog','question'] as const)('keeps %s previews distinct from inspection, choice and learning',async mode=>{
  const reviews:any[]=[]
  let id=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      reviews.push(p)
      return JSON.stringify(reviews.length===1?{lessons:[{...lesson,...card}]}:{lessons:[],defer:[id]})
    }
    if(p.message===request)await tool(r,{action:'reflect'})
    if(p.message==='browse'||p.message==='read'){
      id=p.privateExperience[0].id
      const expected=mode==='catalog'?{id,purpose:card.purpose}:{id,checkQuestion:card.checkQuestion}
      expect(p.privateExperience).toEqual([expected])
      expect((await tool(r,{action:'list'})).items).toEqual([expected])
      expect(r.instructions).toContain('optional index')
      if(p.message==='read'){
        const opened=await tool(r,{action:'inspect',id})
        expect(opened.evidence.request).toBe(request)
        expect(opened.hypothesis.method).toBe(lesson.method)
        await tool(r,{action:'use',id})
      }
      await tool(r,{action:'reflect'})
    }
    return 'ok'
  },mode)
  const item=()=>f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items[0]
  f.send(request);await f.settle();await review(f)
  await f.restart()
  f.send('browse');await f.settle();await review(f)
  expect(reviews[1].offered).toEqual([])
  expect(reviews[1].before).toBeUndefined()
  expect(item()).toMatchObject({offered:1,inspected:0,choices:[],paused:false})
  f.send('read');await f.settle();await review(f)
  expect(reviews[2].offered).toMatchObject([{id,method:lesson.method,choice:'use'}])
  expect(item()).toMatchObject({offered:2,inspected:1,choices:['use']})
})
it('uses only index fields even for executable methods and scoped corrections, and opens exact versions',async()=>{
  let id='',fork=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    const method=(x:object)=>tool(r,x,'roppo_method')
    if(p.message==='publish'){
      id=(await method({...program,...card})).id
    }else if(p.message==='change'){
      expect(p.optionalMethods).toEqual([{id,checkQuestion:card.checkQuestion,executable:true}])
      fork=(await method({action:'fork',id,method:'A new rule',revises:id,scope:'local confidential label',effectiveFrom:'after approval'})).id
    }else if(p.message==='lookup'){
      const list=await method({action:'list'})
      expect(list.items[0]).toEqual({id:fork,parent:id,revises:id,program:true})
      expect(p.optionalMethods[0]).toEqual({id:fork,revises:id,executable:true})
      for(const text of [program.when,program.method,program.program,'after approval','A new rule','local confidential label']){
        expect(JSON.stringify([list,p.optionalMethods])).not.toContain(text)
      }
      expect((await method({action:'inspect',id:fork})).method).toBe('A new rule')
      expect((await method({action:'run',id,input:'[-2,3]'})).output).toBe(5)
    }else if(p.message==='blocked'){
      expect(p.optionalMethods.map((x:any)=>x.id)).not.toContain(id)
      await expect(method({action:'inspect',id})).rejects.toThrow()
    }else if(p.message==='another'){
      expect(p.optionalMethods).toEqual([])
      await expect(method({action:'inspect',id})).rejects.toThrow()
    }
    return 'done'
  },'question')
  f.send('publish');await f.settle()
  await f.restart()
  f.send('change');await f.settle()
  f.send('lookup');await f.settle()
  const svc=f.h.chat.roppos.memory.experience
  const view=()=>svc.view(f.owner,f.bot)!
  expect(view().items.find(x=>x.id===id)).toMatchObject({inspected:0,executions:1})
  expect(view().items.find(x=>x.id===fork)).toMatchObject({inspected:1,executions:0})
  svc.control(f.owner,f.bot,{action:'pause',id,version:view().version})
  f.send('blocked');await f.settle()
  f.send('another',f.other);await f.settle()
})
it('never reconstructs preview text from legacy method bodies or a copied answer',async()=>{
  const {preview}=await import('../src/roppo-preview.ts')
  const e={...lesson,id:'abc'}
  expect(preview(e,'question')).toEqual({id:e.id})
  expect(preview({...e,purpose:e.when,checkQuestion:'Is '+e.method+' valid?'},'question')).toEqual({id:e.id})
  expect(preview({...e,purpose:'Warehouse',checkQuestion:'Bearer abcdefghijklmnop'},'question')).toEqual({id:e.id,purpose:'Warehouse'})
  const {operate}=await import('../src/roppo-methods.ts')
  const signal=new AbortController().signal
  const build={action:'create',when:'lab work',method:'Measure the sample',exception:'no sample'}
  const legacy=await operate([],build,'run',signal)
  expect((await operate([],build,'run',signal,'catalog')).add).toEqual(legacy.add)
  expect((await operate([legacy.add!],{action:'list'},'next',signal,'question')).response)
    .toEqual({items:[{id:legacy.add!.id,program:false}],total:1})
  await expect(operate([],{...build,purpose:'secret=abcdefghijklmnop'},'run',signal,'question')).rejects.toThrow()
})
it('removes preview-only matches after forget and backup replay, keeping other methods',async()=>{
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    if(p.message==='first'||p.message==='second')await tool(r,{...program,...card,checkQuestion:p.message==='first'?'Does Quasar apply?':'New document?'},'roppo_method')
    return 'done'
  },'question')
  f.send('first');await f.settle();f.send('second');await f.settle()
  const current=()=>f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items
  expect(current()).toHaveLength(2)
  await f.snapshot()
  f.revoke('forget Quasar')
  expect(current()).toHaveLength(1)
  await f.restart(true)
  expect(current()).toHaveLength(1)
  expect(JSON.stringify(episodes(f))).not.toContain('Quasar')
})

it('does not expose compact cards in rooms or on a replayed pending review after switching to full',async()=>{
  const seen:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){seen.push(p);return JSON.stringify({lessons:p.current.request===request?[{...lesson,...card}]:[]})}
    if(p.roppoDelivery){
      expect(p.privateExperience).toBeUndefined()
      expect(p.optionalMethods).toBeUndefined()
      expect(r.tools?.some(t=>t.name==='roppo_experience'||t.name==='roppo_method')).toBe(false)
    }else{
      if(p.message!==request)expect(p.privateExperience[0]).toEqual({id:expect.any(String),checkQuestion:card.checkQuestion})
      await tool(r,{action:'reflect'})
    }
    return 'ok'
  },'question')
  f.send(request);await f.settle();await review(f)
  f.post('ask about warehouse');await f.settle()
  f.send('another delivery');await f.settle()
  const row=episodes(f).find(x=>x.next)
  expect(row.offered).toEqual([])
  expect(row.listed).toHaveLength(1)
  expect(row.previous).toBeUndefined()
  f.h.config.roppoMemory!.experiencePreview='full'
  await f.restart();await review(f)
  expect(seen.at(-1).current.request).toBe('another delivery')
  expect(seen.at(-1).offered).toEqual([])
  expect(JSON.stringify(seen.at(-1))).not.toContain(lesson.method)
})
it('preserves ordinary correction context under delayed disclosure, and keeps older pages reachable',async()=>{
  const seen:any[]=[]
  let oldest=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){seen.push(p);return '{"lessons":[]}'}
    if(p.message==='first task'||p.message==='clarification')await tool(r,{action:'reflect'})
    if(p.message==='publish many'){
      for(let i=0;i<11;i++){
        const m=await tool(r,{action:'create',when:'lab work',method:'revision '+i,exception:'recheck',purpose:'lab '+i},'roppo_method')
        if(!i)oldest=m.id
      }
    }
    if(p.message==='find earlier'){
      expect(p.optionalMethods).toHaveLength(3)
      expect(p.optionalMethods.some((m:any)=>m.id===oldest)).toBe(false)
      const page=await tool(r,{action:'list',offset:10},'roppo_method')
      expect(page.items).toEqual([{id:oldest,purpose:'lab 0',program:false}])
      expect((await tool(r,{action:'inspect',id:oldest},'roppo_method')).method).toBe('revision 0')
    }
    return 'done'
  },'catalog')
  f.send('first task');await f.settle();await review(f)
  f.send('clarification');await f.settle();await review(f)
  expect(seen.at(-1).before.request).toBe('first task')
  f.send('publish many');await f.settle()
  f.send('find earlier');await f.settle()
  expect(f.h.chat.roppos.memory.experience.view(f.owner,f.bot)!.items.find(i=>i.id===oldest))
    .toMatchObject({offered:1,inspected:1,choices:[]})
})

it('projects only requested lesson fields, merges reads, and never expands a fragment in review',async()=>{
  const reviews:any[]=[]
  let id=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      reviews.push(p)
      return JSON.stringify({lessons:reviews.length===1?[{...lesson,...card}]:[]})
    }
    if(p.message===request)await tool(r,{action:'reflect'})
    if(p.message==='read parts'){
      id=p.privateExperience[0].id
      expect(p.privateExperience).toEqual([{id,purpose:card.purpose}])
      expect(r.tools?.find(t=>t.name==='roppo_experience')?.description).toContain('parts')
      const read=(parts:string[])=>tool(r,{action:'inspect',id,parts})
      expect(await read(['exception'])).toEqual({id,exception:lesson.exception})
      expect(await read(['scope','exception'])).toEqual({id,when:lesson.when,exception:lesson.exception})
      expect(await read(['evidence'])).toEqual({id,evidence:{from:'past_request',excerpt:request}})
      for(const parts of [[],['program'],['scope','other']])await expect(read(parts)).rejects.toThrow()
      await expect(tool(r,{action:'reject',id,parts:['scope']})).rejects.toThrow()
      await tool(r,{action:'reflect'})
    }
    if(p.message==='other')await expect(tool(r,{action:'inspect',id,parts:['method']})).rejects.toThrow()
    if(p.message==='open'){
      expect(await tool(r,{action:'inspect',id,parts:['method']})).toEqual({id,method:lesson.method})
      expect((await tool(r,{action:'inspect',id})).hypothesis).toMatchObject(lesson)
    }
    return 'ok'
  },'sections')
  f.send(request);await f.settle();await review(f)
  f.send('read parts');await f.settle();await f.restart();await review(f)
  expect(reviews[1].offered).toEqual([])
  expect(reviews[1].before).toBeUndefined()
  const row=episodes(f).find(e=>e.fragments)
  expect(row.fragments).toEqual([{id,parts:['exception','scope','evidence']}])
  expect(row.inspected).toBeUndefined()
  expect(row.choices).toEqual([])
  f.send('other',f.other);await f.settle()
  f.send('open');await f.settle()
  expect(episodes(f).filter(e=>e.inspected?.includes(id))).toHaveLength(1)
})
it('reads the selected version scope without copying code, other fields or trials',async()=>{
  let original='',fork=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    const act=(x:object)=>tool(r,x,'roppo_method')
    if(p.message==='make'){
      original=(await act({...program,...card})).id
      fork=(await act({action:'fork',id:original,revises:original,scope:'Night shift',effectiveFrom:'Weekend',method:'Modified'})).id
    }else if(p.message==='check'){
      expect(r.tools?.find(t=>t.name==='roppo_method')?.description).toContain('parts')
      const read=(parts:string[])=>act({action:'inspect',id:fork,parts})
      expect(await read(['scope'])).toEqual({id:fork,scope:'Night shift',effectiveFrom:'Weekend',parent:original,revises:original,when:program.when})
      expect(await read(['method','exception'])).toEqual({id:fork,method:'Modified',exception:program.exception})
      await expect(read(['evidence'])).rejects.toThrow()
      await expect(act({action:'run',id:original,parts:['method'],input:'[]'})).rejects.toThrow()
      expect((await act({action:'inspect',id:original})).program).toBe(program.program)
    }else if(p.message==='paused'){
      await expect(act({action:'inspect',id:fork,parts:['method']})).rejects.toThrow()
    }
    return 'done'
  },'sections')
  f.send('make');await f.settle();await f.restart()
  f.send('check');await f.settle()
  const row=episodes(f).find(e=>e.fragments)
  expect(row.fragments).toEqual([{id:fork,parts:['scope','method','exception']}])
  expect(row.inspected).toEqual([original])
  const api=f.h.chat.roppos.memory.experience
  api.control(f.owner,f.bot,{action:'pause',version:api.view(f.owner,f.bot)!.version,id:fork})
  f.send('paused');await f.settle()
})
it('leaves legacy tool schemas closed to partial inspection',async()=>{
  const {operate}=await import('../src/roppo-methods.ts')
  for(const mode of ['full','question','catalog'] as const){
    await expect(operate([],{action:'list',parts:['method']},'r',new AbortController().signal,mode)).rejects.toThrow()
  }
})

it.each(['full','inline','evidence'] as const)('keeps %s rule bodies, evidence and reads independent of the clarification',async mode=>{
  const seen:string[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return JSON.stringify({lessons:[lesson]})
    const hint='These entries include the available rule text'
    seen.push(p.message??'')
    if(p.message===request){
      expect(r.instructions).not.toContain(hint)
      await tool(r,{action:'reflect'})
      await tool(r,program,'roppo_method')
    }else if(p.message==='known'){
      expect(r.instructions.includes(hint)).toBe(mode==='inline')
      expect(r.instructions).not.toContain('optional index')
      expect(r.instructions).not.toContain('Direct user excerpts')
      expect(p.privateExperience).toMatchObject([{when:lesson.when,method:lesson.method,exception:lesson.exception,evidence:{excerpt:request}}])
      expect(p.optionalMethods).toMatchObject([{when:program.when,method:program.method,exception:program.exception}])
      expect((await tool(r,{action:'inspect',id:p.optionalMethods[0].id},'roppo_method')).program).toBe(program.program)
    }else{
      expect(r.instructions).not.toContain(hint)
      expect(p.privateExperience).toBeUndefined()
      expect(p.optionalMethods??[]).toHaveLength(0)
    }
    return 'done'
  },mode)
  f.send(request);await f.settle();await review(f)
  f.send('known');await f.settle()
  const row=episodes(f).find(e=>e.offered.length)
  expect(row.offered).toHaveLength(1)
  expect(row.preview).toBeUndefined()
  expect(row.fragments).toBeUndefined()
  f.send('unrelated bot',f.other);await f.settle()
  f.post('group');await f.settle()
  const api=f.h.chat.roppos.memory.experience
  api.control(f.owner,f.bot,{action:'applying',enabled:false,version:api.view(f.owner,f.bot)!.version})
  f.send('paused');await f.settle()
  expect(seen).toContain('known')
})

it('bounds the chronological window at whole UTF-8 records while preserving the original three',async()=>{
  const {ruleWindow}=await import('../src/roppo-preview.ts')
  const entries=Array.from({length:16},(_,i)=>({id:String(i),when:'Monthly close',method:'Count batches',exception:'No invoice',program:'do not send'}))
  const out=ruleWindow(entries)
  expect(out.map(x=>x.id)).toEqual(entries.slice(0,12).map(x=>x.id))
  expect(JSON.stringify(out)).not.toContain('do not send')
  const long=entries.map(v=>({...v,method:'木'.repeat(430)}))
  const w=ruleWindow(long)
  expect(w).toHaveLength(3)
  expect(w[2]!.method).toBe(long[2]!.method)
  expect(Buffer.byteLength(JSON.stringify(w))).toBeLessThanOrEqual(4608)
  expect(ruleWindow(long.map(v=>({...v,exception:'长'.repeat(500)})))).toHaveLength(3)
  expect(ruleWindow([])).toEqual([])
})
it('keeps full rule semantics in a window without supplying the private evidence until inspection',async()=>{
  let id=''
  const reviews:any[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current){
      reviews.push(p)
      return JSON.stringify({lessons:p.current.request===request?[lesson]:[]})
    }
    if(p.message===request||p.message==='summary')await tool(r,{action:'reflect'})
    if(p.message==='summary'){
      expect(r.instructions).toContain('newest-first')
      expect(r.instructions).not.toContain('optional index')
      expect(r.instructions).not.toContain('Direct user excerpts')
      const x=p.privateExperience[0]
      id=x.id
      expect(x).toMatchObject({when:lesson.when,method:lesson.method,exception:lesson.exception,source:'past_request'})
      expect(x.observedAt).toBeTruthy()
      expect(x.evidence).toBeUndefined()
      expect(x.quote).toBeUndefined()
    }
    if(p.message==='source')expect((await tool(r,{action:'inspect',id})).evidence.request).toBe(request)
    if(p.roppoDelivery||p.message==='other bot'){
      expect(r.instructions).not.toContain('newest-first')
      expect(p.privateExperience).toBeUndefined()
    }
    return 'ok'
  },'window')
  f.send(request);await f.settle();await review(f)
  f.send('summary');await f.settle();await f.restart();await review(f)
  expect(reviews[1].before).toBeUndefined()
  expect(reviews[1].offered).toMatchObject([{id,method:lesson.method}])
  expect(episodes(f).find(x=>x.offered.length).inspected).toBeUndefined()
  f.send('source');await f.settle()
  f.post('public');await f.settle()
  f.send('other bot',f.other);await f.settle()
})
it.each(['window','evidence'] as const)('keeps older versions reachable outside %s with controls and pauses',async mode=>{
  const ids:string[]=[]
  let revision=''
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    const act=(x:object)=>tool(r,x,'roppo_method')
    if(p.message==='seed'){
      for(let i=0;i<12;i++)ids.push((await act({action:'create',when:'Depot '+i,method:'Print '+i,exception:'closed'})).id)
    }else if(p.message==='update'){
      revision=(await act({action:'fork',id:ids[0],revises:ids[0],scope:'Delta',effectiveFrom:'Week 2',method:'Print R'})).id
    }else if(p.message==='page'){
      expect(p.optionalMethods).toHaveLength(12)
      expect(r.instructions.includes('already been read for this turn')).toBe(mode==='evidence')
      expect(p.optionalMethods[0]).toMatchObject({id:revision,scope:'Delta',effectiveFrom:'Week 2',revises:ids[0],method:'Print R'})
      expect(p.optionalMethods.map((x:any)=>x.id)).not.toContain(ids[0])
      expect((await act({action:'list',offset:10})).items.at(-1).id).toBe(ids[0])
      expect((await act({action:'inspect',id:ids[0]})).method).toBe('Print 0')
    }else if(p.message==='pause'){
      expect(p.optionalMethods.map((x:any)=>x.id)).not.toContain(revision)
      await expect(act({action:'inspect',id:revision})).rejects.toThrow()
    }else if(p.message==='off'){
      expect(p.optionalMethods??[]).toHaveLength(0)
      expect(r.instructions).not.toContain('newest-first')
      expect(r.instructions).not.toContain('already been read for this turn')
    }
    return 'ok'
  },mode)
  f.send('seed');await f.settle();await f.restart()
  f.send('update');await f.settle()
  f.send('page');await f.settle()
  expect(episodes(f).find(e=>e.methodHints?.length===12&&e.inspected?.includes(ids[0]))).toBeDefined()
  const api=f.h.chat.roppos.memory.experience
  api.control(f.owner,f.bot,{action:'pause',version:api.view(f.owner,f.bot)!.version,id:revision})
  f.send('pause');await f.settle()
  api.control(f.owner,f.bot,{action:'applying',enabled:false,version:api.view(f.owner,f.bot)!.version})
  f.send('off');await f.settle()
})

it('keeps original user words beside a mistaken interpretation beyond the first three entries',async()=>{
  const observed:string[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return JSON.stringify({lessons:[{...lesson,method:'Always count returns '+p.current.request.slice(-1)}]})
    if(p.message?.startsWith(request))await tool(r,{action:'reflect'})
    else if(p.message==='audit'){
      expect(p.privateExperience).toHaveLength(4)
      expect(r.instructions).toContain('Direct user excerpts')
      const older=p.privateExperience[3]
      expect(older).toMatchObject({method:'Always count returns 0',evidence:{from:'past_request',excerpt:request+'. Exclude returns 0'}})
      observed.push(older.id)
    }else{
      expect(p.privateExperience).toBeUndefined()
      expect(r.instructions).not.toContain('Direct user excerpts')
    }
    return 'ok'
  },'evidence')
  for(let i=0;i<4;i++){
    f.send(request+'. Exclude returns '+i)
    await f.settle()
    await review(f)
  }
  await f.restart()
  f.send('audit');await f.settle()
  expect(observed).toHaveLength(1)
  expect(episodes(f).find(e=>e.offered.length===4)?.offered).toContain(observed[0])
  f.post('group');await f.settle()
  f.send('different bot',f.other);await f.settle()
  const api=f.h.chat.roppos.memory.experience
  api.control(f.owner,f.bot,{action:'applying',enabled:false,version:api.view(f.owner,f.bot)!.version})
  f.send('off');await f.settle()
})

it('accounts for brackets and separators exactly at the evidence window boundary',async()=>{
  const {boundedWindow}=await import('../src/roppo-preview.ts')
  const rows=['a','b','c','d'].map(id=>({id,excerpt:'记录🙂'}))
  rows[3]!.excerpt+='x'.repeat(4608-Buffer.byteLength(JSON.stringify(rows)))
  expect(boundedWindow(rows)).toEqual(rows)
  rows[3]!.excerpt+='x'
  expect(boundedWindow(rows)).toEqual(rows.slice(0,3))
  rows[0]!.excerpt='文'.repeat(3000)
  expect(boundedWindow(rows)).toEqual(rows.slice(0,3))
})

it('states when reflection is unavailable without revealing private controls or limiting other turns',async()=>{
  const status='No experience review can be requested here'
  const seen:string[]=[]
  const f=fixture(async r=>{
    const p=JSON.parse(r.input)
    if(p.current)return '{"lessons":[]}'
    const enabled=r.tools?.some(t=>t.name==='roppo_experience')
    if(p.roppoDelivery){
      seen.push('room')
      expect(r.instructions).not.toContain(status)
      expect(enabled).toBe(false)
    }else if(p.message.includes('保密稿')){
      seen.push('private')
      expect(enabled).toBe(false)
      expect(p.privateExperience).toBeUndefined()
      expect(r.instructions).toContain(status)
    }else{
      seen.push('open')
      expect(r.instructions).not.toContain(status)
      expect(enabled).toBe(true)
      expect(await tool(r,{action:'reflect'})).toEqual({status:'requested_after_commit'})
    }
    return 'ok'
  },'evidence')
  f.send('翻译材料若为保密稿只标 X，请请求复盘');await f.settle()
  expect(episodes(f)).toHaveLength(0)
  f.send('翻译材料若为校对稿只标 X，请请求复盘');await f.settle()
  expect(episodes(f).some(r=>r.reflect)).toBe(true)
  f.post('讨论一般稿件');await f.settle()
  expect(seen).toContain('room')
  expect(seen.filter(v=>v!=='room')).toEqual(['private','open'])
})
