import {mkdtempSync,rmSync,appendFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it,expect} from 'vitest'
import {configSchema} from '../src/config.ts'
import {Store} from '../src/store.ts'
import {backupState,verifyBackup,restoreState} from '../src/backup.ts'
const roots:string[]=[]
afterEach(()=>{for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true})})
it('refuses a schema downgrade that would erase Webhook execution and receipt semantics',async()=>{
 const root=mkdtempSync(join(tmpdir(),'webhook-downgrade-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const store=new Store(join(config.stateDir,'state.sqlite'));store.db.exec('PRAGMA user_version=7');store.close()
 await backupState(config,join(root,'backup'))
 const current=new Store(join(config.stateDir,'state.sqlite'));current.db.exec('PRAGMA user_version=8');current.close()
 await expect(restoreState(config,join(root,'backup'))).rejects.toThrow('Downgrade cannot preserve Webhook')
})

it('keeps experience revocations on schema 29 and refuses restoring pre-experience state',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-experience-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite')
 const old=new Store(file)
 old.requireRoppoMemorySchema();old.close()
 const before=join(root,'before')
 await backupState(config,before)
 expect(verifyBackup(before).schema).toBe(28)
 const current=new Store(file)
 try{
  expect(()=>current.atomic(()=>{current.requireExperienceSchema();throw Error('rollback')})).toThrow('rollback')
  expect(current.db.prepare('PRAGMA user_version').get()?.user_version).toBe(28)
  current.requireExperienceSchema();current.requireRoppoMemorySchema()
  expect(current.db.prepare('PRAGMA user_version').get()?.user_version).toBe(29)
 }finally{current.close()}
 await expect(restoreState(config,before)).rejects.toThrow('Older backup cannot preserve the experience')
 const restored=new Store(file)
 try{expect(restored.db.prepare('PRAGMA user_version').get()?.user_version).toBe(29)}finally{restored.close()}
})
it('keeps a paused skill routine from being reactivated by an old backup',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-routine-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite'),store=new Store(file)
 const value={id:'routine',skill:{id:'skill',version:1},active:true,revision:1}
 store.requireWorkflowSchema();store.put('router-schedule','routine',value);store.close()
 await backupState(config,join(root,'backup'))
 expect(verifyBackup(join(root,'backup')).schema).toBe(12)
 const live=new Store(file);live.put('router-schedule','routine',{...value,active:false,revision:2});live.close()
 await expect(restoreState(config,join(root,'backup'))).rejects.toThrow('skill schedule or run advanced')
 const reread=new Store(file)
 try{expect(reread.get('router-schedule','routine')).toMatchObject({active:false,revision:2})}finally{reread.close()}
})
it('backs up WAL state, verifies integrity and refuses restoring under a live host',async()=>{
 const root=mkdtempSync(join(tmpdir(),'agent-backup-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const store=new Store(join(config.stateDir,'state.sqlite'));store.put('sample','a',{value:1})
 try{
  await backupState(config,join(root,'backup'))
  expect(verifyBackup(join(root,'backup')).schema).toBe(6)
  writeFileSync(join(config.stateDir,'host.lock'),String(process.pid))
  await expect(restoreState(config,join(root,'backup'))).rejects.toThrow('Stop the host')
  appendFileSync(join(root,'backup','state.sqlite'),'tampered')
  expect(()=>verifyBackup(join(root,'backup'))).toThrow('checksum')
 }finally{store.close()}
})
it('retains a pending review and prevents a restore from repeating a committed continuation',async()=>{
 const root=mkdtempSync(join(tmpdir(),'review-restore-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}),file=join(config.stateDir,'state.sqlite')
 const backup=join(root,'backup'),current=join(root,'current'),id='chat-result-review:event'
 const review={id,ticketId:'task',assignmentId:'assignee',summary:'Partial result'}
 let store=new Store(file)
 const previous=store.db.prepare('PRAGMA user_version').get()!.user_version
 expect(()=>store.atomic(()=>{store.requireChatResultReviewSchema();throw Error('interrupted')})).toThrow('interrupted')
 expect(store.db.prepare('PRAGMA user_version').get()!.user_version).toBe(previous)
 store.atomic(()=>{store.requireChatResultReviewSchema();store.put('chat-result-review',id,review)})
 store.close();await backupState(config,backup)
 store=new Store(file)
 store.atomic(()=>{
  store.put('chat-result-review',id,{...review,decision:'continue',nextStep:'Read the original file'})
  store.put('router-read',id,{discussion:'chat'})
 })
 store.close()
 await expect(restoreState(config,backup)).rejects.toThrow('Reviewed Chat work')
 await backupState(config,current)
 expect((await restoreState(config,current)).restored).toBe(true)
 store=new Store(file)
 try{expect(store.get('chat-result-review',id)).toMatchObject({decision:'continue'})}finally{store.close()}
})

it('restores matching interjection receipts and refuses to replace newer corrections or stops',async()=>{
 const root=mkdtempSync(join(tmpdir(),'interjection-restore-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
 const file=join(config.stateDir,'state.sqlite'),prior=join(root,'prior'),updated=join(root,'updated'),current=join(root,'current')
 let store=new Store(file)
 const schema=store.db.prepare('PRAGMA user_version').get()!.user_version
 expect(()=>store.atomic(()=>{store.requireChatInterjectionSchema();throw Error('interrupted')})).toThrow('interrupted')
 expect(store.db.prepare('PRAGMA user_version').get()!.user_version).toBe(schema)
 store.put('chat-run','main',{id:'main'});store.close();await backupState(config,prior)
 store=new Store(file);store.atomic(()=>{
  store.requireChatInterjectionSchema();store.put('chat-run','input',{id:'input',interjection:{state:'update',parentId:'main'}})
 });store.close()
 await expect(restoreState(config,prior)).rejects.toThrow('Chat instructions advanced')
 await backupState(config,updated)
 store=new Store(file);store.put('chat-run','main',{id:'main',cancelRequested:true});store.close()
 await expect(restoreState(config,updated)).rejects.toThrow('Chat instructions advanced')
 await backupState(config,current);expect((await restoreState(config,current)).restored).toBe(true)
})

it('restores offline state and retains a backup of the previous database',async()=>{
 const root=mkdtempSync(join(tmpdir(),'agent-restore-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const first=new Store(join(config.stateDir,'state.sqlite'));first.put('sample','a',{value:1});first.close()
 await backupState(config,join(root,'backup'))
 const second=new Store(join(config.stateDir,'state.sqlite'));second.put('sample','a',{value:2});second.close()
 const result=await restoreState(config,join(root,'backup'))
 expect(verifyBackup(result.previous).schema).toBe(6)
 const restored=new Store(join(config.stateDir,'state.sqlite'))
 try{expect(restored.get('sample','a')).toEqual({value:1})}finally{restored.close()}
})
it.each(['tool-receipt','browser-receipt','merge-attempt','backend-plugin-tool','workflow-action'])('refuses to erase new %s external-effect evidence on restore',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'restore-effects-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
 const store=new Store(join(config.stateDir,'state.sqlite'));store.close()
 await backupState(config,join(root,'backup'))
 const live=new Store(join(config.stateDir,'state.sqlite')),receipt={id:'write',state:'complete',phase:'merged',result:{saved:true}}
 live.put(kind,'write',receipt);live.close()
 await expect(restoreState(config,join(root,'backup'))).rejects.toThrow('External tool or merge effects advanced')
 const unchanged=new Store(join(config.stateDir,'state.sqlite'))
 try{expect(unchanged.get(kind,'write')).toEqual(receipt)}finally{unchanged.close()}
 expect(existsSync(join(config.stateDir,'host.lock'))).toBe(false)
})
it.each(['tool-receipt','browser-receipt','merge-attempt','backend-plugin-tool','workflow-action'])('preserves advanced %s evidence but permits an unchanged receipt',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'restore-effects-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
 const store=new Store(join(config.stateDir,'state.sqlite')),before={id:'write',state:'running',phase:'submitting'}
 store.put(kind,'write',before);store.close();await backupState(config,join(root,'backup'))
 const live=new Store(join(config.stateDir,'state.sqlite')),after={...before,state:'uncertain',phase:'uncertain'}
 live.put(kind,'write',after);live.close()
 await expect(restoreState(config,join(root,'backup'))).rejects.toThrow('External tool or merge effects advanced')
 await backupState(config,join(root,'current-backup'))
 expect((await restoreState(config,join(root,'current-backup'))).restored).toBe(true)
 const restored=new Store(join(config.stateDir,'state.sqlite'))
 try{expect(restored.get(kind,'write')).toEqual(after)}finally{restored.close()}
})

it('preserves goal replacement barriers and refuses restoring an earlier version chain',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-goal-contract-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite'),initial=new Store(file);initial.close()
 const legacy=join(root,'legacy');await backupState(config,legacy)
 const current=new Store(file);current.requireGoalReplacementSchema();current.put('router-goal','old',{id:'old',state:'cancelled',supersededBy:'new'});current.put('router-goal','new',{id:'new',state:'active',supersedes:'old'});current.close()
 await expect(restoreState(config,legacy)).rejects.toThrow('Downgrade cannot preserve goal contract replacement')
 const bound=join(root,'bound');await backupState(config,bound);expect(verifyBackup(bound).schema).toBe(17)
 await restoreState(config,bound)
 const later=new Store(file);later.put('router-goal','new',{id:'new',state:'cancelled',supersedes:'old',supersededBy:'latest'});later.put('router-goal','latest',{id:'latest',supersedes:'new'});later.close()
 await expect(restoreState(config,bound)).rejects.toThrow('Goal contract replacement advanced')
 const reread=new Store(file);try{expect(reread.get('router-goal','new')).toMatchObject({supersededBy:'latest'})}finally{reread.close()}
})

it('refuses to roll back asynchronous Worker event deduplication receipts',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-worker-inbox-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite'),initial=new Store(file);initial.close()
 const legacy=join(root,'legacy');await backupState(config,legacy)
 const current=new Store(file);current.requireAsyncWorkerSchema();current.put('async-worker-attempt','attempt',{ticketId:'ticket',id:'attempt'});current.close()
 await expect(restoreState(config,legacy)).rejects.toThrow('Downgrade cannot preserve async Worker')
 const captured=join(root,'captured');await backupState(config,captured);expect(verifyBackup(captured).schema).toBe(18)
 await restoreState(config,captured)
 const changed=new Store(file);changed.put('async-worker-event','event',{ticketId:'ticket',attemptId:'attempt',disposition:'applied'});changed.close()
 await expect(restoreState(config,captured)).rejects.toThrow('Async Worker event receipts advanced')
 const reread=new Store(file);try{expect(reread.get('async-worker-event','event')).toMatchObject({disposition:'applied'})}finally{reread.close()}
})

it('upgrades on the first inquiry and rejects a restore that would send an already delivered answer again',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-worker-inquiry-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite'),initial=new Store(file)
 initial.requireAsyncWorkerSchema();initial.close()
 const opened=new Store(file);opened.close()
 const legacy=join(root,'legacy');await backupState(config,legacy)
 expect(verifyBackup(legacy).schema).toBe(18)
 const current=new Store(file),ask={id:'inquiry',ticketId:'task',triggerId:'question',discussion:'chat'}
 current.atomic(()=>{current.requireWorkerInquirySchema();current.put('worker-inquiry',ask.id,ask)});current.close()
 await expect(restoreState(config,legacy)).rejects.toThrow('Worker inquiries advanced')
 const pending=join(root,'pending');await backupState(config,pending)
 expect(verifyBackup(pending).schema).toBe(19)
 expect((await restoreState(config,pending)).restored).toBe(true)
 const delivered=new Store(file);delivered.put('worker-inquiry',ask.id,{...ask,delivered:true});delivered.close()
 await expect(restoreState(config,pending)).rejects.toThrow('Worker inquiries advanced')
 const kept=new Store(file);try{expect(kept.get('worker-inquiry',ask.id)).toMatchObject({delivered:true})}finally{kept.close()}
})

it('fences effect receipt downgrade, advancement and resurrection without blocking unchanged restore',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-workflow-effects-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const file=join(config.stateDir,'state.sqlite'),legacy=new Store(file);legacy.requireCodeProjectSchema();legacy.close()
 const old=join(root,'legacy');await backupState(config,old)
 const current=new Store(file);current.requireWorkflowCommitmentsSchema();current.put('workflow-action','write',{id:'write',state:'uncertain',effectReceipt:{schema:1,state:'unknown'}});current.close()
 await expect(restoreState(config,old)).rejects.toThrow('Downgrade cannot preserve effect receipt')
 const captured=join(root,'captured');await backupState(config,captured);expect(verifyBackup(captured).schema).toBe(24)
 await restoreState(config,captured)
 const observed=new Store(file);observed.put('workflow-action','write',{id:'write',state:'observed',effectReceipt:{schema:1,state:'observed'}});observed.close()
 await expect(restoreState(config,captured)).rejects.toThrow('Workflow effect receipts advanced')
 const removed=new Store(file);removed.db.prepare("DELETE FROM records WHERE kind='workflow-action' AND id='write'").run();removed.close()
 await expect(restoreState(config,captured)).rejects.toThrow('Workflow effect receipts advanced')
 const reread=new Store(file);try{expect(reread.get('workflow-action','write')).toBeUndefined()}finally{reread.close()}
})

it.each([7,9,21,23])('retains the prior webhook protocol when reminders or effect receipts upgrade schema %s',async version=>{
 const root=mkdtempSync(join(tmpdir(),'reminder-format-'));roots.push(root)
 const file=join(root,'state.sqlite'),store=new Store(file)
 try{
  store.db.exec('PRAGMA user_version='+version)
  store.requireWorkflowCommitmentsSchema()
  expect(store.db.prepare('PRAGMA user_version').get()!.user_version).toBe(24)
  expect(store.get('webhook-protocol','current')).toEqual({version:version>=9?2:1})
  store.requireWorkflowCommitmentsSchema()
  expect(store.get('webhook-protocol','current')).toEqual({version:version>=9?2:1})
 }finally{store.close()}
})
it('preserves a cancelled reminder and its run when restoring a snapshot with the same schema',async()=>{
 const root=mkdtempSync(join(tmpdir(),'restore-commitment-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const path=join(config.stateDir,'state.sqlite'),captured=join(root,'backup'),store=new Store(path)
 const plan={id:'weekly',reminder:true,active:true,revision:1}
 store.requireWorkflowCommitmentsSchema();store.put('router-schedule',plan.id,plan);store.close()
 await backupState(config,captured);await restoreState(config,captured)
 const changed=new Store(path)
 changed.put('router-schedule',plan.id,{...plan,active:false,cancelledAt:123,revision:2});changed.close()
 await expect(restoreState(config,captured)).rejects.toThrow('Reminder schedule or delivery advanced')
 const delivered=new Store(path)
 delivered.put('router-schedule',plan.id,plan);delivered.put('router-schedule-run','run',{spec:plan,state:'completed',delivery:'sent'});delivered.close()
 await expect(restoreState(config,captured)).rejects.toThrow('Reminder schedule or delivery advanced')
})
