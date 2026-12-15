import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync,unlinkSync,openSync,closeSync,fsyncSync,lstatSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import {configSchema,type Config,type SourceConfig} from './config.ts'
import {backendsSchema} from './backend-config.ts'
import {sourceDeployment} from './connector-config.ts'
import {pairedOfficeBot} from './office-groups.ts'
import {MAX_DB_SCHEMA} from './store.ts'

const overlaySchema=z.object({format:z.literal(1),backends:backendsSchema,sources:z.array(configSchema.shape.sources.element)}).strict()
const secretsSchema=z.record(z.string().regex(/^(?:ROPPO|AGENTHUB)_SETUP_[A-Z0-9_]+$/),z.string().min(1).max(16000))
export type ManagedConnections=z.infer<typeof overlaySchema>
const same=(a:unknown,b:unknown):boolean=>JSON.stringify(normalize(a))===JSON.stringify(normalize(b))
function normalize(value:any):any{return Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,normalize(value[k])])):value}
const deployment=sourceDeployment
const sourceSchema=configSchema.shape.sources.element
const officeBotStorage=z.object({
 format:z.literal(1),kind:z.enum(['dingtalk','wecom','wechat','qq']),wecom:sourceSchema.shape.wecom,replyModel:sourceSchema.shape.replyModel,
 tokenEnv:sourceSchema.shape.tokenEnv,replyUrl:sourceSchema.shape.replyUrl,options:sourceSchema.shape.options,capabilities:sourceSchema.shape.capabilities,
}).strict()
const inactiveCapabilities={events:false,replies:false,resources:false}

// Keep the overlay readable on rollback. Older releases see a webhook with
// no credentials, endpoints or capabilities, while common settings survive.
function encodeSource(source:SourceConfig):SourceConfig{
 if(source.kind!=='dingtalk'&&!pairedOfficeBot(source))return source
 const {kind,wecom,tokenEnv,replyUrl,options,capabilities,replyModel,...common}=source
 return {...common,kind:'webhook',capabilities:inactiveCapabilities,options:{
  managedOfficeBot:{format:1,kind,wecom,tokenEnv,replyUrl,options,capabilities,replyModel},
 }}
}
function decodeSource(source:SourceConfig):SourceConfig{
 if(source.kind!=='webhook'||source.tokenEnv||source.replyUrl||Object.values(source.capabilities).some(Boolean)||!Object.hasOwn(source.options,'managedOfficeBot'))return source
 const {format:_,...bot}=officeBotStorage.parse(source.options.managedOfficeBot)
 return sourceSchema.parse({...source,...bot})
}
function parseOverlay(text:string):ManagedConnections{
 const overlay=overlaySchema.parse(JSON.parse(text))
 return {...overlay,sources:overlay.sources.map(decodeSource)}
}
export const managedFiles=(state:string)=>({directory:join(state,'setup'),connections:join(state,'setup','connections.json'),secrets:join(state,'setup','credentials.json'),journal:join(state,'setup','transaction.json')})
export function atomicPrivateFile(path:string,text:string|Uint8Array,mode=0o600){
 mkdirSync(dirname(path),{recursive:true,mode:0o700})
 const temporary=path+'.'+randomUUID()+'.tmp',fd=openSync(temporary,'wx',mode)
 try{writeFileSync(fd,text);fsyncSync(fd)}finally{closeSync(fd)}
 try{renameSync(temporary,path)}catch(error){try{unlinkSync(temporary)}catch{}throw error}
}
function read(path:string){if(!existsSync(path))return undefined;if(lstatSync(path).isSymbolicLink())throw Error('Managed configuration must not be a symbolic link');return readFileSync(path,'utf8')}
function restore(path:string,previous:string|undefined){if(previous===undefined){if(existsSync(path))unlinkSync(path)}else atomicPrivateFile(path,previous)}
export function managedConnections(state:string):ManagedConnections{
 const text=read(managedFiles(state).connections);return text?parseOverlay(text):{format:1,backends:{},sources:[]}
}
export function managedSecrets(state:string){const text=read(managedFiles(state).secrets);return text?secretsSchema.parse(JSON.parse(text)):{} }
interface Journal {id:string;connections?:string;secrets?:string;restore?:boolean;github?:boolean}
/** Decide crash recovery from the atomic DB commit marker, not a second file phase. */
export function recoverManagedFiles(state:string){
 const files=managedFiles(state),text=read(files.journal);if(!text)return
 const journal=JSON.parse(text) as Journal;let committed=false
 const file=join(state,'state.sqlite')
 if(existsSync(file)){
  const db=new DatabaseSync(file,{readOnly:true})
  try{
   if(Number(db.prepare('PRAGMA user_version').get()!.user_version)>MAX_DB_SCHEMA)throw Error('Database is newer than this program')
   const table=db.prepare("SELECT name FROM sqlite_master WHERE name='records'").get()
   committed=!!table&&!!db.prepare('SELECT id FROM records WHERE kind=? AND id=?').get(journal.restore?'restore-commit':journal.github?'github-connection-change':'onboarding-deployment',journal.id)
  }finally{db.close()}
 }
 if(!committed){restore(files.connections,journal.connections);restore(files.secrets,journal.secrets)}
 unlinkSync(files.journal)
}
export function loadManagedConfig(config:Config){
 recoverManagedFiles(config.stateDir)
 const overlay=managedConnections(config.stateDir),next=configSchema.parse(config)
 next.sources=next.sources.map(decodeSource)
 // Settings.save makes the persisted backend inventory authoritative. A managed
 // file may still contain its previous revision after a live edit or deletion.
 let revisioned=false
 const database=join(config.stateDir,'state.sqlite')
 if(Object.keys(overlay.backends).length&&existsSync(database)){
  const db=new DatabaseSync(database,{readOnly:true})
  try{revisioned=!!db.prepare("SELECT id FROM records WHERE kind='settings-backends' AND id='managed'").get()}finally{db.close()}
 }
 for(const [id,backend] of Object.entries(overlay.backends)){
  if(next.backends[id]&&!same(next.backends[id],backend)&&(!revisioned||backend.kind==='plugin'||next.backends[id]!.kind==='plugin'))throw Error('Managed connection conflicts with startup backend: '+id)
  next.backends[id]=backend
 }
 for(const source of overlay.sources){
  const existing=next.sources.find(s=>s.id===source.id)
  if(existing&&!same(deployment(existing),deployment(source)))throw Error('Managed workspace conflicts with startup source: '+source.id)
  if(!existing)next.sources.push(source)
 }
 for(const [key,value] of Object.entries(managedSecrets(config.stateDir)))if(!/^(?:ROPPO|AGENTHUB)_SETUP_GITHUB_ACCESS_/.test(key))process.env[key]=value
 Object.assign(config,next)
}
/** Files are reversible until the matching settings revision is committed. */
export function prepareManagedFiles(state:string,id:string,next:{connections?:string;secrets?:string;restore?:boolean;github?:boolean}){
 const files=managedFiles(state)
 if(existsSync(files.journal))throw Error('A configuration change needs recovery before another can start')
 const journal:Journal={id,connections:read(files.connections),secrets:read(files.secrets),restore:next.restore,github:next.github}
 atomicPrivateFile(files.journal,JSON.stringify(journal))
 try{restore(files.secrets,next.secrets);restore(files.connections,next.connections)}
 catch(error){restore(files.connections,journal.connections);restore(files.secrets,journal.secrets);unlinkSync(files.journal);throw error}
 return {
  finish(){if(existsSync(files.journal))unlinkSync(files.journal)},
  rollback(){restore(files.connections,journal.connections);restore(files.secrets,journal.secrets);if(existsSync(files.journal))unlinkSync(files.journal)},
 }
}
export function prepareManagedConfig(state:string,id:string,connections:ManagedConnections,secrets:Record<string,string>,github=false){
 const overlay=overlaySchema.parse(connections)
 return prepareManagedFiles(state,id,{connections:JSON.stringify({...overlay,sources:overlay.sources.map(encodeSource)}),secrets:JSON.stringify(secretsSchema.parse(secrets)),github})
}
export function validateManagedSnapshot(config:Config,connections?:string,secrets?:string){
 const overlay=connections?parseOverlay(connections):{backends:{},sources:[]},keys=secrets?secretsSchema.parse(JSON.parse(secrets)):{}
 for(const [id,backend]of Object.entries(overlay.backends)){
  if(!same(config.backends[id],backend))throw Error('Backup configuration and managed connections differ')
  if('apiKeyEnv'in backend&&backend.apiKeyEnv&&/^(?:ROPPO|AGENTHUB)_SETUP_/.test(backend.apiKeyEnv)&&!keys[backend.apiKeyEnv])throw Error('Backup is missing managed credentials')
 }
 for(const source of overlay.sources){const saved=config.sources.find(s=>s.id===source.id);if(!saved||!same(deployment(decodeSource(saved)),deployment(source)))throw Error('Backup configuration and managed workspaces differ')}
 return overlay
}
