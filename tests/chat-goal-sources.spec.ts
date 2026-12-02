import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'
import {planHistory} from '../src/history-cleanup.ts'
import {stableDigest} from '../src/sources.ts'
import {goalUpdateSources} from '../src/chat-tool-turn.ts'
import type {ChatRun} from '../src/chat.ts'
import type {RouterGoal} from '../src/router-goals.ts'
import {GOAL_UPDATE_SOURCES_DB_SCHEMA,Store} from '../src/store.ts'
import {backupState,restoreState,verifyBackup} from '../src/backup.ts'

const roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function config(){
 const root=mkdtempSync(join(tmpdir(),'chat-goal-sources-'));roots.push(root)
 return configSchema.parse({stateDir:join(root,'state'),port:0,work:{sandboxDriver:'disabled'},execution:{router:{mode:'host'},management:{enabled:true},workers:[{id:'one',backend:'codex'}]},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
}
function fixture(){
 const h=new Runtime(config());hosts.push(h)
 h.scopes.command({action:'scope.put',operationId:'test',expectedRevision:0,scope:{id:'external',tenantId:'ext',name:'External',managers:[JSON.stringify(['local','operator'])],workerIds:['one'],backendIds:['codex'],sourceIds:['local']}})
 const created=h.chat.create('local-operator'),c=h.store.get<import('../src/chat.ts').ChatConversation>('chat-conversation',created.id)!,send=(text:string)=>h.chat.send(c.id,c.owner,{clientMessageId:randomUUID(),text}).runId
 const parent=send('Fix the chronological ordering.'),child=send('Also filter by room in the same delivery.')
 const ctx=h.scopes.context(h.store.triggers.get(parent)!,c.discussion)!
 const run=h.store.get<ChatRun>('chat-run',child)!,grant=h.routerIngress.authority(child,c.discussion)
 const ref={triggerId:child,triggerHash:stableDigest(h.store.triggers.get(child)),mandateHash:stableDigest(grant)}
 const start={action:'start',expectedRevision:0,operationId:'test',objective:'Fix ordering and filtering',authorizationQuote:'chronological ordering',criteria:[{id:'result',description:'Ordering and filtering work'}]}
 const claim=(state:'applied'|'update'|'queued'|'answered',parentId=parent)=>h.store.put('chat-run',child,{...run,interjection:{state,parentId}})
 return {h,c,ctx,parent,child,ref,start,claim,send}
}

it('only upgrades when an authorized update is attached to the new Goal, and rolls back a failed creation',()=>{
 const {h,ctx,child,ref,start,claim}=fixture()
 const version=()=>Number(h.store.db.prepare('PRAGMA user_version').get()!.user_version)
 const prior=version()
 expect(prior).toBeLessThan(GOAL_UPDATE_SOURCES_DB_SCHEMA)
 // This counterexample is a human in the same Chat with an explicit, independent admission.
 expect(()=>h.goals.command(start,ctx,undefined,undefined,[ref])).toThrow('authorizing Chat update')
 claim('update')
 h.store.db.exec("CREATE TEMP TRIGGER reject_goal BEFORE INSERT ON records WHEN NEW.kind='router-goal' BEGIN SELECT RAISE(ABORT,'interrupted goal insert'); END")
 expect(()=>h.goals.command(start,ctx,undefined,undefined,[ref])).toThrow('interrupted goal insert')
 expect(version()).toBe(prior)
 expect(h.store.list('router-goal')).toHaveLength(0)
 h.store.db.exec('DROP TRIGGER reject_goal')
 const g:RouterGoal=h.goals.command(start,ctx,undefined,undefined,[ref])
 expect(version()).toBe(GOAL_UPDATE_SOURCES_DB_SCHEMA)
 expect(g.contract!.authorizingUpdates).toEqual([ref])
 expect(goalUpdateSources(h,g,[ref])).toEqual([{triggerId:child,text:'Also filter by room in the same delivery.',authorizationScope:'Also filter by room in the same delivery.'}])
 claim('applied')
 expect(h.goals.authorizationUpdates(g).authorizingUpdates).toHaveLength(1)
 // A webhook or reminder activated later cannot lower the database compatibility barrier.
 h.store.requireWorkflowCommitmentsSchema()
 expect(version()).toBe(GOAL_UPDATE_SOURCES_DB_SCHEMA)
})

it('resolves the original update after a new human trigger resumes the goal',()=>{
 const {h,c,ctx,ref,start,claim,send,parent}=fixture()
 claim('applied')
 const g:RouterGoal=h.goals.command(start,ctx,undefined,undefined,[ref])
 const paused=h.goals.command({action:'pause',id:g.id,operationId:'pause',expectedRevision:g.revision},ctx)
 const next=send('Resume the combined bookclub task.'),current=h.scopes.context(h.store.triggers.get(next)!,c.discussion)!
 const resumed:RouterGoal=h.goals.command({action:'resume',id:g.id,operationId:'resume',expectedRevision:paused.revision},current)
 expect(resumed.triggerId).toBe(next)
 expect(resumed.contract!.triggerId).toBe(parent)
 expect(h.goals.authorizationUpdates(resumed).authorizingUpdates).toMatchObject([{triggerId:ref.triggerId}])
})

it('leaves unselected explicit messages and legacy Goal contracts alone',()=>{
 const {h,ctx,start,claim,ref}=fixture()
 claim('applied')
 const version=h.store.db.prepare('PRAGMA user_version').get()!.user_version
 const g:RouterGoal=h.goals.command(start,ctx)
 expect(g.contract).not.toHaveProperty('authorizingUpdates')
 expect(h.goals.authorizationUpdates(g)).toEqual({})
 expect(()=>h.goals.command(start,ctx,undefined,undefined,[ref])).toThrow('different Chat instructions')
 expect(h.goals.command(start,ctx).id).toBe(g.id)
 expect(h.store.db.prepare('PRAGMA user_version').get()!.user_version).toBe(version)
})

it.each(['queued','answered','different parent','altered grant','edited text','other actor','other scope','missing route','revoked'] as const)(
 'refuses a source outside the consumed activation or its original grant (%s)',condition=>{
 const {h,ctx,c,child,ref,start,claim}=fixture()
 claim('applied')
 const g:RouterGoal=h.goals.command(start,ctx,undefined,undefined,[ref])
 if(condition==='queued'||condition==='answered')claim(condition)
 if(condition==='different parent')claim('applied',child)
 if(condition==='altered grant')g.contract!.authorizingUpdates![0]!.mandateHash='bad'
 if(condition==='edited text'){
  const message=h.store.get<object>('chat-message','user:'+child)!
  h.store.put('chat-message','user:'+child,{...message,text:'A new instruction.'})
 }
 if(condition==='other actor')g.actor='someone else'
 if(condition==='other scope')g.scopeId='another scope'
 if(condition==='missing route')h.store.db.prepare("DELETE FROM records WHERE kind='router-route' AND id=?").run(child)
 if(condition==='revoked')h.store.put('router-cancelled',child,{id:child})
 expect(()=>h.goals.authorizationUpdates(g)).toThrow('authorizing Chat')
 expect(h.goals.visibleGoal(g).contract).toBeUndefined()
 if(condition==='missing route')expect(h.store.get('router-route',child)).toBeUndefined()
 expect(h.chat.view(c.id,c.owner).messages.filter(m=>m.role==='user')).toHaveLength(2)
})

it('includes the Goal and derived manifests in cleanup of just the authorizing human update',()=>{
 const {h,c,ctx,child,ref,start,claim}=fixture()
 claim('applied')
 const g:RouterGoal=h.goals.command(start,ctx,undefined,undefined,[ref])
 const packet=h.memory.build(ctx,{goalId:g.id},'goal-verifier')
 h.goals.bindAuthorizingUpdates(g,ctx,packet.manifest)
 const source=h.memory.ingest(h.scopes.context(h.store.triggers.get(child)!,c.discussion)!)
 const cleanup=planHistory(h.store,h.config.stateDir,ctx.route.scopeId,'erase-one-goal-source',Date.now(),source.id)
 expect(cleanup.records).toContainEqual(['router-goal',g.id])
 expect(cleanup.roots).toContain(packet.manifest.id)
 h.memory.command(ctx,{action:'source.delete',operationId:'erase-update',expectedRevision:source.version,id:source.id},true)
 expect(h.goals.visibleGoal(g).contract).toBeUndefined()
 expect(h.continuity.validContext(packet.manifest.id)).toBe(false)
})

it('rejects restoring different Goal source references and restores a matching backup',async()=>{
 const conf=config(),root=roots.at(-1)!,file=join(conf.stateDir,'state.sqlite')
 const prior=join(root,'prior'),first=join(root,'first'),granted=join(root,'granted'),current=join(root,'current')
 let store=new Store(file)
 store.close();await backupState(conf,prior)
 expect(verifyBackup(prior).schema).toBeLessThan(GOAL_UPDATE_SOURCES_DB_SCHEMA)
 store=new Store(file)
 const contract=(id:string)=>({id:'goal',contract:{authorizingUpdates:[{triggerId:id,triggerHash:id,mandateHash:id}]}})
 store.atomic(()=>{store.requireGoalUpdateSourcesSchema();store.put('router-goal','goal',contract('one'))})
 store.close()
 await expect(restoreState(conf,prior)).rejects.toThrow('Goal authorizing Chat updates advanced')
 await backupState(conf,first)
 store=new Store(file);store.put('router-goal','goal',contract('two'));store.close()
 await expect(restoreState(conf,first)).rejects.toThrow('Goal authorizing Chat updates advanced')
 await backupState(conf,granted)
 store=new Store(file);store.put('router-cancelled','two',{id:'two'});store.close()
 await expect(restoreState(conf,granted)).rejects.toThrow('Goal authorizing Chat updates advanced')
 await backupState(conf,current)
 expect(verifyBackup(current).schema).toBe(GOAL_UPDATE_SOURCES_DB_SCHEMA)
 expect((await restoreState(conf,current)).restored).toBe(true)
 store=new Store(file)
 try{expect(store.get('router-goal','goal')).toEqual(contract('two'))}finally{store.close()}
})
