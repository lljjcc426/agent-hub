import {backupProjectFiles,verifyProjectFiles,restoreProjectFiles} from './project-archive.ts'
import {captureDelegationIdentity,verifyDelegationIdentity,prepareDelegationRestore} from './delegation/backup.ts'
import {captureMarketPackages,verifyMarketPackages,restoreMarketPackages} from './plugin-market-backup.ts'
import {exportHistoryIndex,verifyHistoryIndex,type HistoryReader} from './history-backup.ts'
import {DatabaseSync,backup} from 'node:sqlite'
import {mkdirSync,writeFileSync,readFileSync,existsSync,copyFileSync,unlinkSync,chmodSync,openSync,closeSync,renameSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {readRevocations} from './router-memory.ts'
import {configSchema,type Config} from './config.ts'
import {managedFiles,recoverManagedFiles,prepareManagedFiles,validateManagedSnapshot,atomicPrivateFile} from './managed-config.ts'
import {TEAM_RECOVERY_DB_SCHEMA,ROPPO_EXPERIENCE_DB_SCHEMA,DIRECT_CHAT_DB_SCHEMA,ROPPO_CHAT_DB_SCHEMA,MAX_DB_SCHEMA,GOAL_UPDATE_SOURCES_DB_SCHEMA,WORKFLOW_COMMITMENTS_DB_SCHEMA,WEBHOOK_REHEARSAL_DB_SCHEMA,GOAL_REPLACEMENT_DB_SCHEMA,ASYNC_WORKER_DB_SCHEMA,WORKER_INQUIRY_DB_SCHEMA,CHAT_RESULT_REVIEW_DB_SCHEMA,CHAT_INTERJECTION_DB_SCHEMA} from './store.ts'
const hash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex')
const digest=(text:string)=>createHash('sha256').update(text).digest('hex')
function captureManaged(state:string){const files=managedFiles(state);if(existsSync(files.journal))throw Error('Setup is changing; retry backup after configuration recovery');return {connections:existsSync(files.connections)?readFileSync(files.connections,'utf8'):undefined,secrets:existsSync(files.secrets)?readFileSync(files.secrets,'utf8'):undefined}}
function checkManaged(db:DatabaseSync,files:{connections?:string;secrets?:string},fallback?:Config){
 const current=db.prepare("SELECT body FROM records WHERE kind='settings' AND id='current'").get(),config=current?JSON.parse(String(current.body)).config:fallback
 if(!config){if(files.connections||files.secrets)throw Error('Managed backup has no matching configuration');return fallback}
 const parsed=configSchema.parse(config),overlay=validateManagedSnapshot(parsed,files.connections,files.secrets)
 for(const row of db.prepare("SELECT body FROM records WHERE kind='onboarding-deployment'").all()){
  const source=JSON.parse(String(row.body)).receipt?.sourceId
  if(source&&!overlay.sources.some(s=>s.id===source))throw Error('Backup is missing a managed workspace')
 }
 return parsed
}
function backupManaged(directory:string,manifest:any){
 const result:{connections?:string;secrets?:string}={}
 if(manifest.managed&&Object.keys(manifest.managed).some(k=>!['connections','secrets'].includes(k)))throw Error('Unsupported managed backup file')
 for(const name of ['connections','secrets'] as const)if(manifest.managed?.[name]){
  const file=join(directory,'setup',name==='connections'?'connections.json':'credentials.json')
  if(!existsSync(file)||hash(file)!==manifest.managed[name])throw Error('Managed backup checksum mismatch')
  result[name]=readFileSync(file,'utf8')
 }
 return result
}
/** SQLite's backup API snapshots WAL and committed records without copying live database files. */
export async function backupState(config:Config,destination:string,options:{historyReader?:HistoryReader}={}){
 const directory=resolve(destination)
 if(existsSync(directory))throw Error('Backup destination already exists')
 mkdirSync(directory,{recursive:true,mode:0o700})
 const managed=captureManaged(config.stateDir)
 const db=new DatabaseSync(join(config.stateDir,'state.sqlite'),{readOnly:true})
 const target=join(directory,'state.sqlite')
 let schema:number
 try{await backup(db,target)}finally{db.close()}
 chmodSync(target,0o600)
 const after=captureManaged(config.stateDir);if(JSON.stringify(managed)!==JSON.stringify(after))throw Error('Setup changed during backup; retry backup')
 const snapshot=new DatabaseSync(target,{readOnly:true});let projectFiles:Record<string,string>|undefined,effective:Config|undefined,delegationIdentity:string|undefined,history:Awaited<ReturnType<typeof exportHistoryIndex>>
 try{schema=Number(snapshot.prepare('PRAGMA user_version').get()!.user_version);effective=checkManaged(snapshot,managed,config);captureMarketPackages(snapshot,config.stateDir,directory);projectFiles=backupProjectFiles(snapshot,config.stateDir,directory);delegationIdentity=captureDelegationIdentity(snapshot,config.stateDir,directory);history=await exportHistoryIndex(snapshot,directory,options.historyReader)}finally{snapshot.close()}
 const hashes:Record<string,string>={}
 for(const name of ['connections','secrets'] as const)if(managed[name]!==undefined){atomicPrivateFile(join(directory,'setup',name==='connections'?'connections.json':'credentials.json'),managed[name]!);hashes[name]=digest(managed[name]!)}
 const ledger=readRevocations(config.stateDir);if(ledger.length)atomicPrivateFile(join(directory,'memory-revocations.jsonl'),ledger.map(r=>JSON.stringify(r)).join('\n')+'\n')
 const manifest={format:1,history,...(projectFiles?{projectFiles}:{}),...(delegationIdentity?{delegationIdentity}:{}),application:'0.11.0',...(ledger.length?{revocations:hash(join(directory,'memory-revocations.jsonl'))}:{}),schema,at:new Date().toISOString(),sha256:hash(target),...(Object.keys(hashes).length?{managed:hashes}:{})}
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600})
 writeFileSync(join(directory,'config.json'),JSON.stringify(effective??config,null,2)+'\n',{mode:0o600})
 return {directory,...manifest}
}
export function verifyBackup(directory:string){
 const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'))
 if(manifest.format!==1||!Number.isInteger(manifest.schema)||manifest.schema<1||manifest.schema>MAX_DB_SCHEMA)throw Error('Unsupported backup format or schema')
 const path=join(directory,'state.sqlite')
 if(hash(path)!==manifest.sha256)throw Error('Backup checksum mismatch')
 const db=new DatabaseSync(path,{readOnly:true})
 try{
  if(Number(db.prepare('PRAGMA user_version').get()!.user_version)!==manifest.schema||db.prepare('PRAGMA integrity_check').get()!.integrity_check!=='ok')throw Error('Backup failed SQLite verification')
  checkManaged(db,backupManaged(directory,manifest));verifyMarketPackages(db,directory);verifyDelegationIdentity(db,directory,manifest.delegationIdentity)
  verifyProjectFiles(db,directory,manifest.projectFiles)
  if(manifest.history)verifyHistoryIndex(directory,manifest.history)
  const head=db.prepare("SELECT body FROM records WHERE kind='memory-revocation-head' AND id='current'").get()
  if(manifest.revocations&&hash(join(directory,'memory-revocations.jsonl'))!==manifest.revocations)throw Error('Revocation ledger checksum mismatch')
  const ledger=readRevocations(directory),required=head&&JSON.parse(String(head.body))
  if(required&&!ledger.some(r=>r.seq===required.seq&&r.hash===required.hash))throw Error('Backup is missing its revocation ledger')
 }finally{db.close()}
 return manifest
}
/** Offline-only restore. Existing state is retained as a verified backup before replacement. */
export async function restoreState(config:Config,directory:string){
 const lock=join(config.stateDir,'host.lock')
 mkdirSync(config.stateDir,{recursive:true,mode:0o700})
 if(existsSync(lock)){
  const pid=Number(readFileSync(lock,'utf8'))
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid host lock; inspect before restoring')
  try{process.kill(pid,0);throw Error('Stop the host and supervisor before restoring')}
  catch(error:any){if(error.code!=='ESRCH')throw error}
  unlinkSync(lock)
 }
 const descriptor=openSync(lock,'wx',0o600)
 writeFileSync(descriptor,String(process.pid));closeSync(descriptor)
 const temporary=join(config.stateDir,'restore-'+process.pid+'.sqlite')
 try{
  const verified=verifyBackup(directory)
  const packageDB=new DatabaseSync(join(directory,'state.sqlite'),{readOnly:true})
  try{restoreMarketPackages(packageDB,directory,config.stateDir)}finally{packageDB.close()}
  recoverManagedFiles(config.stateDir)
  const currentPath=join(config.stateDir,'state.sqlite')
  const ledger=readRevocations(config.stateDir),incoming=readRevocations(directory)
  if(ledger.some((r,i)=>incoming[i]&&incoming[i]!.hash!==r.hash))throw Error('Revocation histories conflict; offline reconciliation required')
  if(existsSync(currentPath)){
   const live=new DatabaseSync(currentPath,{readOnly:true}),old=new DatabaseSync(join(directory,'state.sqlite'),{readOnly:true})
   try{
    const liveSchema=Number(live.prepare('PRAGMA user_version').get()!.user_version)
    if(liveSchema>=TEAM_RECOVERY_DB_SCHEMA&&verified.schema<TEAM_RECOVERY_DB_SCHEMA)
      throw Error('Older backup cannot preserve team approvals, effect receipts and delivery versions')
    if(liveSchema>=ROPPO_EXPERIENCE_DB_SCHEMA&&verified.schema<ROPPO_EXPERIENCE_DB_SCHEMA)
      throw Error('Older backup cannot preserve the experience controls and private method versions')
    if(liveSchema>=ROPPO_CHAT_DB_SCHEMA){
     const roppoState=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE kind LIKE 'chat-roppo-%' ORDER BY kind,id").all()
     if(verified.schema<ROPPO_CHAT_DB_SCHEMA||JSON.stringify(roppoState(live))!==JSON.stringify(roppoState(old)))
      throw Error('Roppo rooms, delivery receipts or model sessions advanced after backup; reconcile before restore')
    }
    if(liveSchema>=DIRECT_CHAT_DB_SCHEMA){
     if(verified.schema<DIRECT_CHAT_DB_SCHEMA)throw Error('Downgrade cannot preserve direct Chat sessions and grants')
     const directState=(db:DatabaseSync)=>db.prepare(`WITH directRuns AS
       (SELECT id FROM records WHERE kind='chat-run' AND json_extract(body,'$.executionMode')='direct')
       SELECT kind,id,body FROM records WHERE
       (kind='chat-conversation' AND json_extract(body,'$.executionMode')='direct') OR
       (kind='chat-run' AND id IN directRuns) OR (kind='chat-delivery' AND json_extract(body,'$.runId') IN directRuns) OR
       (kind='chat-permission' AND json_extract(body,'$.actor.runId') IN directRuns) OR
       (kind='work' AND json_extract(body,'$.assignmentId') IN directRuns)
       UNION ALL SELECT 'direct-job',id,state FROM jobs WHERE kind='direct' ORDER BY 1,2`).all()
     if(JSON.stringify(directState(live))!==JSON.stringify(directState(old)))throw Error('Direct Chat sessions, grants or execution receipts advanced after backup; reconcile before restore')
    }
    // A restored host must still recognize every delivered shell call, including
    // aliases received while its original command was pending or in progress.
    const shellCalls=(db:DatabaseSync)=>db.prepare(`SELECT c.id,c.body,json_extract(p.body,'$.phase') AS phase,
      json_extract(p.body,'$.jobId') AS jobId,json_extract(j.body,'$.state') AS state,json_extract(j.body,'$.exitCode') AS exitCode
      FROM records c LEFT JOIN records p ON p.kind='chat-permission' AND p.id=json_extract(c.body,'$.id')
      LEFT JOIN records j ON j.kind='work' AND j.id=json_extract(p.body,'$.jobId')
      WHERE c.kind='chat-shell-call' ORDER BY c.id`).all()
    const liveCalls=shellCalls(live)
    if(liveCalls.length){
     const saved=new Map(shellCalls(old).map(row=>[row.id,JSON.stringify(row)]))
     if(liveCalls.some(row=>saved.get(row.id)!==JSON.stringify(row)))throw Error('Shell invocation receipts advanced after backup; reconcile before restore')
    }
    const hasEffectReceipt=(db:DatabaseSync)=>!!db.prepare("SELECT 1 AS found FROM records WHERE kind='workflow-action' AND json_type(body,'$.effectReceipt')='object' LIMIT 1").get()
    if(liveSchema>=GOAL_UPDATE_SOURCES_DB_SCHEMA){
     const updates=(db:DatabaseSync)=>db.prepare(`WITH goals AS (
       SELECT id,body FROM records WHERE kind='router-goal' AND json_type(body,'$.contract.authorizingUpdates')='array'
      ), inputs AS (
       SELECT id,-1 AS position,json_extract(body,'$.contract.triggerId') AS input,NULL AS ref FROM goals
       UNION ALL SELECT g.id,u.key,json_extract(u.value,'$.triggerId'),u.value FROM goals g,json_each(g.body,'$.contract.authorizingUpdates') u
      )
      SELECT i.*,a.body AS admission,t.body AS original,x.body AS cancellation,
       json_extract(m.body,'$.text') AS text,json_extract(r.body,'$.cancelled') AS stopped,
       json_extract(c.body,'$.archived') AS archived,coalesce(json_extract(s.body,'$.permissionEpoch'),0) AS permissionEpoch
      FROM inputs i LEFT JOIN records a ON a.kind='router-admission' AND a.id=i.input
       LEFT JOIN records t ON t.kind='trigger' AND t.id=i.input
       LEFT JOIN records x ON x.kind='router-cancelled' AND x.id=i.input
       LEFT JOIN records m ON m.kind='chat-message' AND m.id='user:'||i.input
       LEFT JOIN records r ON r.kind='chat-run' AND r.id=i.input
       LEFT JOIN records c ON c.kind='chat-conversation' AND c.id=json_extract(r.body,'$.conversationId')
       LEFT JOIN records s ON s.kind='settings' AND s.id='chat-space:'||json_extract(c.body,'$.owner')
      ORDER BY i.id,i.position`).all()
     if(verified.schema<GOAL_UPDATE_SOURCES_DB_SCHEMA||JSON.stringify(updates(live))!==JSON.stringify(updates(old)))throw Error('Goal authorizing Chat updates advanced after backup; reconcile before restore')
    }
    if(liveSchema>=WORKFLOW_COMMITMENTS_DB_SCHEMA&&verified.schema<WORKFLOW_COMMITMENTS_DB_SCHEMA){
     if(hasEffectReceipt(live))throw Error('Downgrade cannot preserve effect receipt semantics')
     throw Error('Downgrade cannot preserve workflow and reminder state')
    }
    if(liveSchema>=CHAT_INTERJECTION_DB_SCHEMA){
     const inputs=(db:DatabaseSync)=>db.prepare(`SELECT i.id,json_extract(i.body,'$.interjection') AS receipt,
       json_extract(i.body,'$.cancelRequested') AS inputStop,json_extract(p.body,'$.cancelRequested') AS taskStop,
       json_extract(p.body,'$.cancelled') AS stopped FROM records i LEFT JOIN records p ON p.kind='chat-run'
       AND p.id=json_extract(i.body,'$.interjection.parentId')
       WHERE i.kind='chat-run' AND json_type(i.body,'$.interjection')='object' ORDER BY i.id`).all()
     if(verified.schema<CHAT_INTERJECTION_DB_SCHEMA||JSON.stringify(inputs(live))!==JSON.stringify(inputs(old)))throw Error('Chat instructions advanced after backup; reconcile before restore')
    }
    if(liveSchema>=CHAT_RESULT_REVIEW_DB_SCHEMA){
     const reviews=(db:DatabaseSync)=>db.prepare(`SELECT kind,id,body FROM records WHERE kind='chat-result-review'
       OR (kind='worker-assignment' AND json_extract(body,'$.reviewResult')=1)
       OR (kind='router-read' AND id GLOB 'chat-result-review:*')
       OR (kind='asset' AND json_extract(body,'$.kind')='chat-artifact-input') ORDER BY kind,id`).all()
     if(verified.schema<CHAT_RESULT_REVIEW_DB_SCHEMA||JSON.stringify(reviews(live))!==JSON.stringify(reviews(old)))throw Error('Reviewed Chat work or its file inputs advanced after backup; reconcile before restore')
    }
    if(liveSchema>=WORKER_INQUIRY_DB_SCHEMA){
     const inquiries=(db:DatabaseSync)=>db.prepare("SELECT id,body FROM records WHERE kind='worker-inquiry' ORDER BY id").all()
     if(verified.schema<WORKER_INQUIRY_DB_SCHEMA||JSON.stringify(inquiries(live))!==JSON.stringify(inquiries(old)))throw Error('Worker inquiries advanced after backup; reconcile before restore')
    }
    if(liveSchema>=ASYNC_WORKER_DB_SCHEMA&&verified.schema<ASYNC_WORKER_DB_SCHEMA)throw Error('Downgrade cannot preserve async Worker event receipts')
    if(liveSchema>=GOAL_REPLACEMENT_DB_SCHEMA&&verified.schema<GOAL_REPLACEMENT_DB_SCHEMA)throw Error('Downgrade cannot preserve goal contract replacement')
    const replacements=(db:DatabaseSync)=>db.prepare("SELECT id,json_extract(body,'$.supersedes') AS previous,json_extract(body,'$.supersededBy') AS next FROM records WHERE kind='router-goal' AND (json_extract(body,'$.supersedes') IS NOT NULL OR json_extract(body,'$.supersededBy') IS NOT NULL) ORDER BY id").all()
    if(liveSchema>=GOAL_REPLACEMENT_DB_SCHEMA&&JSON.stringify(replacements(live))!==JSON.stringify(replacements(old)))throw Error('Goal contract replacement advanced after backup; reconcile before restore')
    if(liveSchema>=WEBHOOK_REHEARSAL_DB_SCHEMA&&verified.schema<WEBHOOK_REHEARSAL_DB_SCHEMA)throw Error('Downgrade cannot preserve Webhook rehearsal requirements')
    if(liveSchema>=13&&verified.schema<13)throw Error('Downgrade cannot preserve code project reviews and commits')
    if(liveSchema>=9&&verified.schema<9)throw Error('Downgrade cannot preserve Webhook continuation and key protocols')
    if(liveSchema>=8&&verified.schema<8)throw Error('Downgrade cannot preserve Webhook authorization and delivery ledgers; reconcile before restore')
    if(liveSchema>=6&&verified.schema<6)throw Error('Online downgrade cannot represent Router scopes; use forward repair or a reviewed offline rollback')
    // Receipt ACKs, revocations, accepted results and callback attempts are
    // durable external history even before a Worker ticket exists. Restoring an
    // older ledger could lose an ACK or revive a grant/side effect.
    // Reconciliation statistics are reconstructable telemetry, not authorization
    // or acknowledged external history. All other Webhook records stay protected.
    const webhookRecords=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE kind GLOB 'webhook-*' AND kind!='webhook-reconciliation' ORDER BY kind,id").all()
    const currentWebhookRecords=webhookRecords(live)
    if((liveSchema>=WEBHOOK_REHEARSAL_DB_SCHEMA||currentWebhookRecords.length)&&JSON.stringify(currentWebhookRecords)!==JSON.stringify(webhookRecords(old)))throw Error('Webhook authorization advanced after backup; reconcile before restore')
    for(const table of ['webhook_inbox','webhook_events','webhook_deliveries','webhook_attempts']){
     const rows=(db:DatabaseSync)=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)?db.prepare('SELECT * FROM '+table+' ORDER BY '+(table==='webhook_attempts'?'delivery_id,attempt':'id')).all():[]
     const current=rows(live)
     if(current.length&&JSON.stringify(current)!==JSON.stringify(rows(old)))throw Error('Webhook receipts or callback effects advanced after backup; reconcile before restore')
    }
    // Preserve the more specific external Webhook history diagnostic when both ledgers advanced.
    const workerEvents=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE kind GLOB 'async-worker-*' ORDER BY kind,id").all()
    if(liveSchema>=ASYNC_WORKER_DB_SCHEMA&&JSON.stringify(workerEvents(live))!==JSON.stringify(workerEvents(old)))throw Error('Async Worker event receipts advanced after backup; reconcile before restore')
    const workflowEffects=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE kind='workflow-action' ORDER BY id").all()
    if((hasEffectReceipt(live)||hasEffectReceipt(old))&&JSON.stringify(workflowEffects(live))!==JSON.stringify(workflowEffects(old)))throw Error('Workflow effect receipts advanced after backup; reconcile before restore')
    const reminders=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE (kind='router-schedule' AND json_extract(body,'$.reminder')=1) OR (kind='router-schedule-run' AND json_extract(body,'$.spec.reminder')=1) ORDER BY kind,id").all()
    if(liveSchema>=WORKFLOW_COMMITMENTS_DB_SCHEMA&&JSON.stringify(reminders(live))!==JSON.stringify(reminders(old)))throw Error('Reminder schedule or delivery advanced after backup; reconcile before restore')
    const skillsSchedules=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE (kind='router-schedule' AND json_extract(body,'$.skill.id') IS NOT NULL) OR (kind='router-schedule-run' AND json_extract(body,'$.spec.skill.id') IS NOT NULL) ORDER BY kind,id").all()
    if(JSON.stringify(skillsSchedules(live))!==JSON.stringify(skillsSchedules(old)))throw Error('Saved skill schedule or run advanced after backup; reconcile before restore')
    const head=live.prepare("SELECT body FROM records WHERE kind='memory-revocation-head' AND id='current'").get(),required=head&&JSON.parse(String(head.body))
    if(required&&!ledger.some(r=>r.seq===required.seq&&r.hash===required.hash))throw Error('Latest revocation ledger is missing')
    for(const row of live.prepare("SELECT kind,id,body FROM records WHERE kind IN ('ticket','run','model-session','task-ownership','entry-binding') OR kind LIKE 'delegation-%' OR kind IN ('project-base','project-commit','project-review','project-review-input') OR (kind='router-goal' AND json_extract(body,'$.project.base') IS NOT NULL) OR (kind='router-goal' AND EXISTS(SELECT 1 FROM json_each(records.body,'$.nodes') WHERE json_extract(value,'$.teamTargetId') IS NOT NULL))").all()){
     const previous=old.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(String(row.kind),String(row.id))
     if(!previous||previous.body!==row.body)throw Error('Task, native thread or ownership advanced after backup; reconcile before restore')
    }
    // Repository publication, review resolution and merge authority can advance
    // without changing a ticket/run. Compare both directions: missing live rows
    // must not resurrect a removed receipt or a previously granted authority.
    // This is deliberately a closed family, not a blanket ban on state rollback.
    const repositoryEffects=(db:DatabaseSync)=>db.prepare("SELECT kind,id,body FROM records WHERE kind IN ('pr-delivery','review-action','merge-attempt','merge-grant') ORDER BY kind,id").all()
    if(JSON.stringify(repositoryEffects(live))!==JSON.stringify(repositoryEffects(old)))throw Error('External tool or merge effects advanced after backup; reconcile before restore')
    // External calls can finish without changing the task. Their intent/result
    // receipts are the replay fence, including running and uncertain outcomes.
    for(const row of live.prepare("SELECT kind,id,body FROM records WHERE kind IN ('tool-receipt','browser-receipt','merge-attempt','backend-plugin-tool','workflow-action')").all()){
     const previous=old.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(String(row.kind),String(row.id))
     if(!previous||previous.body!==row.body)throw Error('External tool or merge effects advanced after backup; reconcile before restore')
    }
    for(const row of live.prepare("SELECT id,body,status FROM outbox WHERE status IN ('sent','sending','uncertain')").all()){
     const previous=old.prepare('SELECT body,status FROM outbox WHERE id=?').get(String(row.id))
     if(!previous||previous.body!==row.body||previous.status!==row.status)throw Error('External effects advanced after backup; reconcile before restore')
    }
   }finally{live.close();old.close()}
  }
  if(incoming.length>ledger.length)atomicPrivateFile(join(config.stateDir,'memory-revocations.jsonl'),incoming.map(r=>JSON.stringify(r)).join('\n')+'\n')
  const previous=join(config.stateDir,'backups','before-restore-'+Date.now())
  if(existsSync(join(config.stateDir,'state.sqlite')))await backupState(config,previous)
  const target=join(config.stateDir,'state.sqlite')
  if(existsSync(target)){
   const current=new DatabaseSync(target)
   try{const row=current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();if(Number(row?.busy??0)!==0)throw Error('Close database readers before restoring')}finally{current.close()}
  }
  copyFileSync(join(directory,'state.sqlite'),temporary);chmodSync(temporary,0o600)
  const id='restore-'+randomUUID(),db=new DatabaseSync(temporary)
  try{db.exec('PRAGMA journal_mode=DELETE');db.prepare('INSERT INTO records VALUES(?,?,?)').run('restore-commit',id,'{}')}finally{db.close()}
  const files=prepareManagedFiles(config.stateDir,id,{...backupManaged(directory,verified),restore:true})
  let replaced=false
  try{
   for(const suffix of ['-wal','-shm'])if(existsSync(target+suffix))unlinkSync(target+suffix)
   const archive=new DatabaseSync(temporary,{readOnly:true})
   try{restoreProjectFiles(archive,directory,config.stateDir,verified.projectFiles)}finally{archive.close()}
   prepareDelegationRestore(config.stateDir,directory,verified.delegationIdentity)
   renameSync(temporary,target);replaced=true;files.finish()
  }catch(error){if(!replaced)files.rollback();throw error}
  return {restored:true,previous,manifest:verified}
 }finally{
  if(existsSync(temporary))unlinkSync(temporary)
  unlinkSync(lock)
 }
}
