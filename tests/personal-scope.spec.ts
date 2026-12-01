import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {Runtime} from '../src/runtime.ts'
import type {Config} from '../src/config.ts'
import {preparePersonalSetup} from '../src/personal-setup.ts'
import {PersonalAccount,registeredPersonalOwner} from '../src/personal-account.ts'
import {changeMemoryWorkspace,memoryWorkspace} from '../src/memory-workspace.ts'
import {applyPersonalScopeMigration,previewPersonalScopeMigration,rollbackPersonalScopeMigration} from '../src/personal-scope-migration.ts'
import {verifyBackup} from '../src/backup.ts'

const cleanup:(()=>unknown)[]=[]
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f()})
function installation(){
 const root=mkdtempSync(join(tmpdir(),'personal-chat-scope-'))
 cleanup.push(()=>rmSync(root,{recursive:true,force:true}))
 return preparePersonalSetup(root).config
}
function live(config:Config){
 const host=new Runtime(config,{model:{async run(){return {threadId:randomUUID(),turnId:randomUUID(),text:'{"reply":"OK"}'}}}})
 cleanup.push(()=>host.close());return host
}
it('gives the first personal chat its own memory and reminder context and preserves an early learning choice',async()=>{
 const config=installation(),h=live(config),owner=randomUUID(),chat=h.chat.create(owner),disabledOwner=randomUUID()
 expect(h.chat.view(chat.id,owner).schedulingAvailable).toBe(true)
 expect(memoryWorkspace(h,owner).initialLearning).toEqual({enabled:true,editable:true,available:true,revision:0})
 await changeMemoryWorkspace(h,disabledOwner,{action:'initial-learning',enabled:false,revision:0})
 const startAt=new Date(Date.now()+3600000).toISOString(),timezone='Asia/Shanghai',name='核对预算表'
 const {runId}=h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text:`/remind ${startAt} ${timezone} ${name}`})
 const context=h.scopes.context(h.store.triggers.get(runId)!,'local:chat:'+chat.id)!
 expect(h.agentMemory.observations().map(row=>row.triggerId)).toContain(runId)
 h.proactive.command({action:'reminder.put',scopeId:context.route.scopeId,operationId:randomUUID(),expectedRevision:0,reminder:{id:'budget',name,triggerId:runId,timezone,startAt}},context)
 expect(h.chat.view(chat.id,owner).schedules[0]).toMatchObject({id:'budget',active:true})
 const other=h.chat.create(disabledOwner),second=h.chat.send(other.id,disabledOwner,{clientMessageId:randomUUID(),text:'你好'})
 expect(h.chat.view(other.id,disabledOwner).schedules).toEqual([])
 expect(h.agentMemory.observations().map(row=>row.triggerId)).not.toContain(second.runId)
 expect(h.scopes.bindings()).toHaveLength(2)
 expect(h.scopes.bindings()[0]!.scopeId).not.toEqual(h.scopes.bindings()[1]!.scopeId)
})
it('limits a private preference to its originating chat even when an independent chat has the same registered owner',async()=>{
 const h=live(installation()),owner=randomUUID()
 const send=(text:string)=>{
  const chat=h.chat.create(owner),{runId}=h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text})
  return h.scopes.context(h.store.triggers.get(runId)!,'local:chat:'+chat.id)!
 }
 const original=send('My budget reports must start with the remaining balance.')
 const note=h.memory.command(original,{action:'remember',operationId:randomUUID(),expectedRevision:0,subject:'Budget report format',
  content:'Start budget reports with the remaining balance.',kind:'preference',sourceIds:[h.memory.ingest(original).id],visibility:'private',candidate:false},true) as {id:string}
 const separate=send('What is my budget report format?')
 expect(separate.route.scopeId).toBe(original.route.scopeId);expect(separate.route.entryId).not.toBe(original.route.entryId)
 expect(h.memory.query(original,{id:note.id}).items.map(f=>f.id)).toContain(note.id)
 expect(h.memory.query(separate,{id:note.id}).items).toEqual([])
 expect(h.agentMemory.selectedPreferences(separate).items.map(f=>f.id)).not.toContain(note.id)
})
it('keeps historical local inputs unscoped even if a personal configuration is pointed at them',()=>{
 const h=live(installation())
 h.receive('local','operator',{id:'earlier',thread:'old-local-thread',text:'Existing request',addressed:true})
 const owner=randomUUID(),chat=h.chat.create(owner)
 expect(memoryWorkspace(h,owner).initialLearning.available).toBe(false)
 h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text:'New message'})
 expect(h.scopes.enabled()).toBe(false)
})
async function closedLegacy(options:{plan?:boolean;react?:boolean}={}){
 const {personalWorkspace,...config}=installation()
 const h=new Runtime(config,{model:{async run(){return {threadId:randomUUID(),turnId:randomUUID(),text:'{"reply":"OK"}'}}}})
 try{
  const account=new PersonalAccount(config.stateDir)
  await account.setup({username:'personal',displayName:'Personal',password:'temporary-test-password',remember:false},undefined!)
  const owner=registeredPersonalOwner(config.stateDir),chat=h.chat.create(owner)
  const sent=h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text:'Hello'})
  h.store.jobState('router:'+sent.runId,'done')
  if(options.plan)h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text:'/plan Outline a budget check'})
  if(options.react)h.chat.react(chat.id,owner,{messageId:'user:'+sent.runId,emoji:'👍',active:true})
  expect(h.scopes.enabled()).toBe(false)
  return {config,owner,chatId:chat.id,path:resolve(config.stateDir,'state.sqlite')}
 }finally{await h.close()}
}
it('verifies the old owner, archives a verified backup, replays apply and rolls back the unchanged database',async()=>{
 const {config,chatId,path}=await closedLegacy(),installed={...config,port:5678}
 const preview=previewPersonalScopeMigration(installed)
 expect(preview).toMatchObject({canApply:true,blockers:[]})
 const result=await applyPersonalScopeMigration(installed,preview.fingerprint)
 expect(result.phase).toBe('verified_paused');expect(verifyBackup(result.backup).schema).toBeGreaterThanOrEqual(5)
 expect(await applyPersonalScopeMigration(installed,preview.fingerprint)).toEqual(result)
 expect((await rollbackPersonalScopeMigration(installed,preview.operationId)).phase).toBe('rolled_back')
 const db=new DatabaseSync(path,{readOnly:true})
 try{
  expect(db.prepare("SELECT 1 FROM records WHERE kind='chat-conversation' AND id=?").get(chatId)).toBeDefined()
  expect(db.prepare("SELECT 1 FROM records WHERE kind='management-scope'").get()).toBeUndefined()
 }finally{db.close()}
})
it('checks tool-free planning turns against their chat and blocks a pending reaction before switching',async()=>{
 const planned=await closedLegacy({plan:true})
 expect(previewPersonalScopeMigration(planned.config)).toMatchObject({canApply:true,blockers:[]})
 const withReaction=await closedLegacy({react:true})
 const review=previewPersonalScopeMigration(withReaction.config)
 expect(review.canApply).toBe(false)
 expect(review.blockers).toContainEqual(expect.objectContaining({kind:'chat-pending-reactions'}))
})
it.each(['other-owner','unlinked-trigger','unknown-kind'] as const)('refuses personal migration for %s and preserves the live database',async reason=>{
 const {config,path,chatId}=await closedLegacy(),db=new DatabaseSync(path)
 try{
  if(reason==='other-owner')db.prepare("UPDATE records SET body=json_set(body,'$.owner',?) WHERE kind='chat-conversation' AND id=?").run(randomUUID(),chatId)
  else db.prepare('INSERT INTO records (kind,id,body) VALUES (?,?,?)').run(reason==='unlinked-trigger'?'trigger':'third-party-format','unverified','{}')
 }finally{db.close()}
 if(reason==='unknown-kind'){
  const p=previewPersonalScopeMigration(config)
  expect(p.canApply).toBe(false);await expect(applyPersonalScopeMigration(config,p.fingerprint)).rejects.toThrow('unresolved')
 }else expect(()=>previewPersonalScopeMigration(config)).toThrow('Cannot confirm registered Chat ownership')
})
