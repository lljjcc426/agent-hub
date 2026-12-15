import {builtins} from './prompts.ts'
import { z } from 'zod'
import { configSchema, type Config } from './config.ts'
import type { Store } from './store.ts'
import {validateBackendSelection} from './backend-config.ts'
import {normalizeWorkerCount} from './worker-pool.ts'
import {sourceDeployment,type ToolConnection} from './connector-config.ts'
import {stableDigest} from './sources.ts'
import {syncOfficeGroupActivations} from './office-groups.ts'

const editableSchema = configSchema.pick({directTurnTimeoutMs:true,decision:true,backends:true,execution:true,models:true,model:true,effort:true,concurrency:true,acceptMode:true,rules:true,prompts:true,sources:true,watchdog:true,work:true,delivery:true})
// Zod 4 optional/default fields materialize defaults even when omitted. A patch
// must only touch supplied keys; test undefined before entering the full schema.
type EditableShape = typeof editableSchema.shape
const patchShape = Object.fromEntries(Object.entries(editableSchema.shape).map(([key,schema])=>[key,z.union([z.undefined(),schema]).optional()])) as {
  [K in keyof EditableShape]: z.ZodOptional<z.ZodUnion<[z.ZodUndefined,EditableShape[K]]>>
}
export const patchSchema = z.object(patchShape).strict()
export interface SettingsVersion { revision:number; at:string; config:Config }
export class SettingsError extends Error {
 constructor(readonly code:'settings_conflict'|'restart_required'|'device_credential_required'|'device_keychain'|'device_onepassword',message:string,readonly status=400){super(message)}
}
export interface McpConnectionEdit {id:string; connection:ToolConnection|null; direct:boolean}
interface SavedMcpConnection {id:string; baseline:string; connection:ToolConnection|null}
const mcpOverrideKind='settings-mcp-connection'
const mcpFingerprint=(connection:ToolConnection|null|undefined)=>stableDigest(connection??null)

export class Settings {
  constructor(private readonly store:Store, readonly config:Config) {
    normalizeWorkerCount(config)
    const changedMcp=new Set<string>()
    for(const record of store.list<SavedMcpConnection>(mcpOverrideKind)){
      const fingerprint=mcpFingerprint(config.toolConnections[record.id])
      // Retain UI-owned connections and edits to the same deployment. A
      // changed startup definition keeps the operator's new startup policy.
      if(fingerprint!==record.baseline&&fingerprint!==mcpFingerprint(record.connection)){
        changedMcp.add(record.id)
        continue
      }
      if(record.connection)config.toolConnections[record.id]=record.connection
      else delete config.toolConnections[record.id]
    }
    const saved=store.get<SettingsVersion>('settings','current')
    if(saved){
      const dynamic=Object.fromEntries(Object.keys(patchSchema.shape).filter(k=>k!=='sources'&&(k!=='backends'||store.get('settings-backends','managed'))&&k in saved.config).map(k=>[k,(saved.config as any)[k]]))
      const direct=saved.config.execution.direct
      if(direct?.toolConnections&&changedMcp.size){
        const initial=config.execution.direct?.toolConnections??[]
        const grants=direct.toolConnections.filter(id=>!changedMcp.has(id))
        grants.push(...initial.filter(id=>changedMcp.has(id)))
        dynamic.execution={...saved.config.execution,direct:{...direct,toolConnections:grants}}
      }
      if(dynamic.backends){
        const backends={...saved.config.backends}
        for(const [id,previous] of Object.entries(backends))if(previous.kind==='plugin'&&config.backends[id]?.kind!=='plugin')throw Error('Execution plugin backend cannot be silently removed or replaced')
        for(const [id,deployment] of Object.entries(config.backends))if(deployment.kind==='plugin'){
          const previous=saved.config.backends[id]
          // Code, credentials and filesystem grants come from reviewed startup
          // configuration. Only live display/model defaults survive restarts.
          backends[id]={...deployment,...(previous?.kind==='plugin'?{label:previous.label,model:previous.model,defaults:previous.defaults}:{})}
        }
        dynamic.backends=backends
      }
      const sources=config.sources.map(source=>{
        const previous=saved.config.sources.find(s=>s.id===source.id)
        if(!previous)return source
        const keys=['allowedActors','allowedBots','enabled','admission','listenScopes','pollSeconds','memberSync']
        if(previous.kind===source.kind && (source.kind==='wechat'||source.kind==='qq'))keys.push('replyModel')
        // A changed deployment cannot inherit an operator's previous allow.
        // Keep explicit revocations fail-closed until the new source is reviewed.
        const resourceAccess=JSON.stringify(sourceDeployment(source))===JSON.stringify(sourceDeployment(previous))
          ? previous.resourceAccess??source.resourceAccess
          : {...source.resourceAccess,...(previous.resourceAccess?.history===false?{history:false}:{}),...(previous.resourceAccess?.files===false?{files:false}:{})}
        return {...source,...Object.fromEntries(keys.filter(k=>k in previous).map(k=>[k,(previous as any)[k]])),...(resourceAccess===undefined?{}:{resourceAccess})}
      })
      Object.assign(config,configSchema.parse({...config,...dynamic,sources}));validateBackendSelection(config);normalizeWorkerCount(config)
      syncOfficeGroupActivations(store,config.sources,saved.config.sources)
      store.put('settings','current',{...saved,config})
    }
    else {
      syncOfficeGroupActivations(store,config.sources,[])
      store.put('settings','current',{revision:0,at:new Date().toISOString(),config})
    }
  }
  current():SettingsVersion{return this.store.get<SettingsVersion>('settings','current')!}
  save(expected:number,patch:unknown,mcp?:McpConnectionEdit):SettingsVersion{
    const update=patchSchema.parse(patch)
    if(update.execution&&this.config.execution.teamTargets!==undefined&&!Object.hasOwn((patch as any).execution,'teamTargets'))update.execution.teamTargets=this.config.execution.teamTargets
    const next=this.store.atomic(()=>{
      const previous=this.current()
      if(previous.revision!==expected)throw new SettingsError('settings_conflict','Settings conflict. Read current revision before saving.',409)
      // Legacy settings editors may omit the split controls; omission does
      // not revoke a prior local restriction.
      if(update.sources)update.sources=update.sources.map(source=>{
        const previous=this.config.sources.find(s=>s.id===source.id)?.resourceAccess
        return previous?{...source,resourceAccess:{...previous,...source.resourceAccess}}:source
      })
      const nextConfig={...this.config,...update}
      if(mcp){
        const connections={...this.config.toolConnections}
        const baseline=this.store.get<SavedMcpConnection>(mcpOverrideKind,mcp.id)
        const fingerprint=mcpFingerprint(connections[mcp.id])
        const previousBaseline=baseline&&fingerprint===mcpFingerprint(baseline.connection)?baseline.baseline:fingerprint
        if(mcp.connection)connections[mcp.id]=mcp.connection
        else delete connections[mcp.id]
        const direct=nextConfig.execution.direct
        const granted=(direct?.toolConnections??[]).filter(id=>id!==mcp.id)
        if(mcp.direct)granted.push(mcp.id)
        nextConfig.toolConnections=connections
        if(direct?.toolConnections||mcp.direct)nextConfig.execution={...nextConfig.execution,direct:{...direct,toolConnections:granted}}
        this.store.put(mcpOverrideKind,mcp.id,{id:mcp.id,baseline:previousBaseline,connection:mcp.connection} satisfies SavedMcpConnection)
      }
      const config=configSchema.parse(nextConfig)
      validateBackendSelection(config)
      normalizeWorkerCount(config)
      const pluginDeployment=(backends:Config['backends'])=>Object.fromEntries(Object.entries(backends).filter(([,b])=>b.kind==='plugin').map(([id,b])=>{const {label,model,defaults,...deployment}=b;return [id,deployment]}))
      if(update.backends&&JSON.stringify(pluginDeployment(config.backends))!==JSON.stringify(pluginDeployment(this.config.backends)))throw new SettingsError('restart_required','Execution backend deployment changes require a controlled restart')
      for(const [key,override] of Object.entries(config.prompts.overrides))if(override.text===builtins[key as keyof typeof builtins])delete config.prompts.overrides[key]
      if(new Set(config.sources.map(s=>s.id)).size!==config.sources.length)throw Error('Duplicate source id')
      const deployment=sourceDeployment
      if(update.sources && JSON.stringify(update.sources.map(deployment))!==JSON.stringify(this.config.sources.map(deployment)))throw new SettingsError('restart_required','Source deployment changes require a controlled restart')
      const next={revision:expected+1,at:new Date().toISOString(),config}
      if(update.sources)syncOfficeGroupActivations(this.store,config.sources,previous.config.sources)
      this.store.put('settings-history',String(previous.revision),previous)
      this.store.put('settings','current',next)
      if(update.backends)this.store.put('settings-backends','managed',true)
      return next
    })
    Object.assign(this.config,next.config)
    return next
  }
  history():SettingsVersion[]{return [...this.store.list<SettingsVersion>('settings-history'),this.current()]}
}
