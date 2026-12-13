import {apiModelCatalog,catalogModelImages,catalogModelWindow,subscriptionModelMetadata,type CatalogEndpoint} from './model-catalog.ts'
import {discoverDisplayWindow,type DisplayWindow} from './context-window.ts'
import {stableDigest} from '../sources.ts'
import {nativeToolFor} from '../cli-native-tools.ts'
import {boundedBackendOptions} from '../backend-admission.ts'
import {ProcessBackend,pluginIdentity} from './plugin-process.ts'
import {backendPackages} from './plugin-package.ts'
import type {Config} from '../config.ts'
import {validateBackendSelection,type BackendDefinition,type AgentOptions,type ApiDefinition,isApiBackend} from '../backend-config.ts'
import {apiOptions,connectionDefaults} from '../agent-options.ts'
import {appendAgentPrompt} from '../managed-instructions.ts'
import {SubscriptionAccounts} from './subscription.ts'
import {CodexModel,nativeContextProfile} from '../../plugins/backend-codex/model.ts'
import type {BackendDescription,Model,ModelRequest,ModelResult} from '../model.ts'
import type {ImageSupport} from './image-input.ts'
import {ApiModel,type ThreadStore} from './api.ts'
interface Binding {
 id:string;kind:string;endpoint?:string;identity?:string
 harnessMode?:'model-api'|'native-codex';harness?:string;harnessIdentity?:string;harnessDigest?:string;harnessModel?:string;harnessAccount?:string
}
function catalogIdentity(d:CatalogEndpoint,subject?:string){
 const env=[d.apiKeyEnv,...Object.values(d.headerEnv??{})].map(ref=>ref&&process.env[ref])
 return stableDigest([d.kind,d.baseUrl,d.headers,d.headerEnv,d.apiKeyEnv,env,subject])
}
/** New work follows role settings; existing conversations stay bound to their original backend. */
export class BackendRegistry implements Model {
 private readonly writers=new Set<string>()
 private catalogCache=new Map<string,{key:string;expires:number;rows:Promise<unknown[]>}>()
 private cachedCatalog(id:string,d:CatalogEndpoint,{subject,credential,specialized}:{
  subject?:string;credential?:()=>Promise<string>;specialized?:boolean
 }){
  const key=catalogIdentity(d,subject)
  const slot=specialized?'window:'+id:id
  let entry=this.catalogCache.get(slot)
  if(!entry||entry.key!==key||entry.expires<=Date.now()){
   const previous=entry?.key===key?entry.rows:undefined
   // Dedicated display lookups can tolerate a slower link without holding up inference.
   const load=(token?:string)=>apiModelCatalog(d,token,specialized?6000:3000)
   const next={key,expires:Date.now()+120_000,rows:credential?credential().then(load):load()}
   next.rows=next.rows.catch(()=>{
    next.expires=Date.now()+10_000
    return previous??[]
   })
   entry=next;this.catalogCache.set(slot,next)
  }
  return entry.rows
 }
 private async modelMetadata(
  id:string,d:ApiDefinition,model:string,subject?:string,credential?:()=>Promise<string>,
 ):Promise<{window?:{context:number;output?:number};images?:ImageSupport}>{
  const compaction=d.compaction||undefined
  const explicit=compaction?.models
  const configured=explicit&&Object.hasOwn(explicit,model)?explicit[model]:undefined
  const discover=compaction&&(compaction.discover??!explicit)
  const load=()=>this.cachedCatalog(id,d,{subject,credential})
  // Defer a catalog lookup until an image is actually needed. Some providers
  // publish no modalities at all. In that case the API can still accept images.
  if(!d.subscription&&(configured||!discover))
   return {window:configured,images:async()=>catalogModelImages(await load(),model)}
  const rows=await load()
  const subscription=d.subscription?subscriptionModelMetadata(rows,model):undefined
  const window=configured??(discover?catalogModelWindow(rows,model,{allowContextOnly:true}):undefined)
    ??(subscription?.context!==undefined?{context:subscription.context}:undefined)
  return {window,images:subscription?subscription.images:catalogModelImages(rows,model)}
 }
 constructor(private config:Config,private store:ThreadStore){validateBackendSelection(config)}
 selected(role:'router'|'worker'|'subagent'='worker'){return (role==='router'?this.config.execution.router?.backend:undefined)??this.config.execution.roles[role]??this.config.execution.backend}
 supportsChatOpening(threadId?:string,backendId?:string){
  const id=threadId?this.forThread(threadId):backendId??this.selected('router')
  return isApiBackend(this.definition(id))
 }
 definition(id:string):BackendDefinition{
  const d=this.config.backends[id]??(id==='codex'?{kind:'codex' as const}:undefined)
  if(!d)throw Error('Backend '+id+' is no longer configured; existing threads cannot migrate implicitly')
  return d
 }
 private binding(id:string):Binding{const d=this.definition(id);if(d.kind==='plugin'){const pkg=backendPackages(this.config).get(d.plugin);if(!pkg)throw Error('Unknown execution backend plugin');return {id,kind:d.kind,identity:pluginIdentity(d,pkg)}}return {id,kind:d.kind,identity:JSON.stringify(d.kind==='codex'?{command:d.command??this.config.codex,args:d.args??[],env:d.env??{}}:{account:d.subscription?.account,owner:d.subscription?.owner,apiKeyEnv:d.apiKeyEnv,headerEnv:d.headerEnv??{}}),...(d.kind!=='codex'?{endpoint:d.baseUrl.replace(/\/+$/,'')}:{})}}
 private forThread(threadId:string,deleting=false):string{
  if(!deleting&&this.store.get('context-session-fence',threadId))throw Error('Context permissions changed; this history is quarantined')
  if(!deleting&&(this.store.get('backend-deleted',threadId)||this.store.get('backend-delete-pending',threadId)))throw Error('Backend history deletion fence is active; explicit fresh context required')
  const saved=this.store.get<Binding>('backend-binding',threadId)
  if(saved?.harness&&saved.harness!=='builtin:roppo')throw Error('The bound execution engine has been retired; start a new conversation')
  if(saved){const current=this.binding(saved.id);if(saved.kind!==current.kind||saved.endpoint!==current.endpoint||saved.identity!==undefined&&saved.identity!==current.identity)throw Error('Thread backend identity or endpoint changed; explicit migration is required');return saved.id}
  if(threadId.startsWith('api:')||threadId.startsWith('plugin:'))throw Error('Thread has no backend binding')
  return 'codex' // Pre-registry native Codex conversations retain their original executor.
 }
  private harnessSubscription(
    id: string,
    subscription: NonNullable<ApiDefinition['subscription']>,
    principal: ModelRequest['principal'],
    previous?: Binding,
  ) {
    const accounts = new SubscriptionAccounts(this.config.stateDir)
    const subject = () => accounts.signedInSubject(subscription.account)
    const account = subject()
    if (!account || (previous && previous.harnessAccount !== account))
      throw Error('Subscription account changed or signed out; a new session is required')
    const assertAuthorized = () => {
      const current = this.definition(id)
      const selected = isApiBackend(current) ? current.subscription : undefined
      if (
        !selected?.backgroundAuthorized ||
        selected.account !== subscription.account ||
        selected.owner.source !== principal?.source ||
        selected.owner.actor !== principal?.actor ||
        subject() !== account
      ) {
        throw Error('Subscription authorization changed')
      }
    }
    return {
      account,
      assertAuthorized,
      credential: async () => {
        assertAuthorized()
        const token = await accounts.credential(subscription.account)
        assertAuthorized()
        return token
      },
    }
  }
 async displayWindow(id:string,model:string,principal:NonNullable<ModelRequest['principal']>,threadId?:string):Promise<DisplayWindow|undefined>{
  try{
   const definition=this.definition(id)
   if(!isApiBackend(definition))return
   if(threadId && (this.forThread(threadId)!==id || this.store.get<{model:string}>('backend-thread',threadId)?.model!==model))return
   const source=this.config.sources.find(item=>item.id===principal.source)
   if(source?.kind!=='local'||!source.enabled||!source.allowedActors.includes(principal.actor))return
   if(!definition.subscription){
    // Share the regular catalog with image/compaction discovery. A specialized
    // window catalog must never replace that list or limit generation.
    const key=catalogIdentity(definition)
    const result=await discoverDisplayWindow(definition,model,target=>
     this.cachedCatalog(id,target,{specialized:target!==definition}))
    const current=this.definition(id)
    if(isApiBackend(current)&&!current.subscription&&catalogIdentity(current)===key)return result
    return
   }
   const binding=threadId?this.store.get<Binding>('backend-binding',threadId):undefined
   if(!binding?.harnessAccount)return
   const auth=this.harnessSubscription(id,definition.subscription,principal,binding)
   auth.assertAuthorized()
   const {window}=await this.modelMetadata(id,definition,model,auth.account,auth.credential)
   auth.assertAuthorized()
   if(window)return {capacity:window.context,capacitySource:'catalog'}
  }catch{return undefined}
 }
 private model(id:string,options:AgentOptions={},credential?:()=>Promise<string>,defaultTimeoutMs=this.config.turnTimeoutMs,images?:ImageSupport):Model{
  const d=this.definition(id)
  if(d.kind==='plugin'){const pkg=backendPackages(this.config).get(d.plugin);if(!pkg)throw Error('Unknown execution backend plugin');return new ProcessBackend(id,d,pkg,this.config,this.store)}
  const turnTimeoutMs=options.timeoutMs??defaultTimeoutMs
  if(d.kind==='codex')return new CodexModel({...this.config,model:d.model??this.config.model,codex:d.command??this.config.codex,turnTimeoutMs},d.args??[],d.env)
  const definition=apiOptions(d,options)
  return new ApiModel(id,definition,this.store,turnTimeoutMs,credential??(d.subscription?()=>new SubscriptionAccounts(this.config.stateDir).credential(d.subscription!.account):undefined),images)
 }
 describe(threadId?:string,role:'router'|'worker'|'subagent'='worker'):BackendDescription{
  if(!threadId){const id=this.selected(role);return {...this.model(id).describe!(),id}}
  const id=this.forThread(threadId)
  const model=this.store.get<Binding>('backend-binding',threadId)?.harnessModel
  return {...this.model(id).describe!(),id,...(model?{model}:{})}
 }
 configured(){return [...new Set([...Object.keys(this.config.backends),this.selected('router'),this.selected('worker'),this.selected('subagent'),...(this.config.execution.workers??[]).map(w=>w.backend)])].map(id=>({...this.model(id).describe!(),id,...(this.definition(id).label?{label:this.definition(id).label}:{})}))}
  async run(r: ModelRequest, onPrepared?: (request: ModelRequest) => void): Promise<ModelResult> {
    const id = r.threadId
      ? this.forThread(r.threadId)
      : (r.backendId ?? this.selected(r.role ?? (r.ephemeral ? 'router' : 'worker')))
    if (r.forkFromThreadId && (r.threadId || this.forThread(r.forkFromThreadId) !== id))
      throw Error('Fork requires the same backend and a new child thread')
    const definition = structuredClone(this.definition(id)),
      role = r.role ?? (r.ephemeral ? 'router' : 'worker')
    definition.defaults = connectionDefaults(definition.defaults, r.directTurn)
    if (r.directTurn && definition.kind === 'plugin') throw Error('Direct Chat requires a model API or native Codex connection')
    const defaultTimeoutMs = r.directTurn
      ? this.config.directTurnTimeoutMs ?? this.config.turnTimeoutMs
      : this.config.turnTimeoutMs
    const options = boundedBackendOptions(
      id,
      definition,
      r.options ?? (role === 'router' ? this.config.execution.router : undefined),
      defaultTimeoutMs || Infinity,
    )
    const profile =
      role === 'worker'
        ? this.config.execution.workers?.find((w) => w.id === r.activity?.workerId)
        : role === 'router'
          ? this.config.execution.router
          : undefined
    const profileBackend = profile?.backend ?? this.selected(role)
    const {
      allowNativeTools,
      coordinationTurn,
      nativeTool: ignored,
      harnessWorkspace: unusedWorkspace,
      harnessProviderUrl: unusedProvider,
      harnessModelWindow: unusedWindow,
      harnessPrivateFiles: unusedFiles,
      opencodeNativeTools: unusedOpenCode,
      ...activation
    } = r
    const interactive =
      r.managed === true &&
      !r.ephemeral &&
      role === 'worker' &&
      allowNativeTools === true &&
      r.onTool &&
      r.tools?.length
    const granted =
      profileBackend === id && profile?.nativeTool === nativeToolFor(definition)
        ? profile?.nativeTool
        : undefined
    r =
      interactive && granted
        ? {
            ...activation,
            nativeTool: granted,
            instructions:
              r.instructions + '\nThe operator grants the native CLI ' + granted + ' tool for this task.',
          }
        : activation
    if (definition.kind !== 'codex' && definition.kind !== 'plugin' && definition.subscription) {
      const sub = definition.subscription
      if (
        !sub.backgroundAuthorized ||
        !r.principal ||
        r.principal.source !== sub.owner.source ||
        r.principal.actor !== sub.owner.actor
      )
        throw Error('Subscription requires its owner and authorized background activity')
    }
    const previous = r.threadId ? this.store.get<Binding>('backend-binding', r.threadId) : undefined
    if (r.threadId && this.writers.has(r.threadId)) throw Error('Backend thread already has an active writer')
    const binding = this.binding(id)
    let locked = r.threadId
    const legacyContext =
      definition.kind === 'codex' &&
      r.managed &&
      !!r.threadId &&
      this.store.get<{ version: number }>('native-context', r.threadId)?.version !== nativeContextProfile
    const compact = legacyContext && !r.skipContextCompaction
    let nativeThread = r.threadId
    if (locked) this.writers.add(locked)
    try {
      r.onBackend?.(id)
      const authorization =
        isApiBackend(definition) && definition.subscription
          ? this.harnessSubscription(id, definition.subscription, r.principal, previous)
          : undefined
      if (isApiBackend(definition) || (r.directTurn && definition.kind === 'codex')) {
        binding.harness = 'builtin:roppo'
        binding.harnessMode = definition.kind === 'codex' ? 'native-codex' : 'model-api'
        if (authorization) binding.harnessAccount = authorization.account
      }
      const selectedModel = r.model ?? (!r.threadId && !r.useConnectionDefault ? profile?.model : undefined)
      const modelName = !isApiBackend(definition) ? undefined : r.threadId
        ? this.store.get<{model:string}>('backend-thread', r.threadId)?.model
        : selectedModel ?? definition.model
      const {window,images} =
        isApiBackend(definition) && modelName
          ? await this.modelMetadata(
              id,
              definition,
              modelName,
              authorization?.account,
              authorization?.credential,
            )
          : {}
      const effective =
        window?.output !== undefined && isApiBackend(definition)
          ? {
              ...options,
              maxOutputTokens: Math.min(apiOptions(definition, options).maxOutputTokens, window.output),
            }
          : options
      const report = r.onConfiguration
      if (window && report)
        r = {
          ...r,
          onConfiguration: (value) =>
            report(value.sent.model !== modelName ? value : {
              ...value,
              requested: options,
              sent: { ...value.sent, contextWindowTokens: window.context },
            }),
        }
      const executor = this.model(id, effective, authorization?.credential, defaultTimeoutMs, images)
      const instructions = appendAgentPrompt(r.instructions, options.prompt, options.persona)
      const directPrompt = definition.kind === 'codex' && r.managed && r.directTurn ? stableDigest(instructions) : undefined
      const previousPrompt = r.threadId ? this.store.get<{directPrompt?: string}>('native-context', r.threadId)?.directPrompt : undefined
      const prepared: ModelRequest = {
        ...r,
        options,
        compactBeforeTurn: !!compact,
        refreshDirectInstructions: !!r.threadId && !!directPrompt && previousPrompt !== directPrompt,
        onActive: r.onActive
          ? (control) => r.onActive!({ ...control, supportsSteering: executor.describe?.()?.steering })
          : undefined,
        onContextReady: () => {
          if (definition.kind === 'codex' && r.managed && nativeThread && (!legacyContext || compact))
            this.store.put('native-context', nativeThread, {
              version: nativeContextProfile,
              at: Date.now(),
              compacted: !!compact,
              ...(directPrompt && { directPrompt }),
            })
          r.onContextReady?.()
        },
        instructions,
        model: selectedModel,
        onThread: (threadId) => {
          nativeThread = threadId
          if (!locked) {
            locked = threadId
            this.writers.add(threadId)
          }
          this.store.put('backend-binding', threadId, binding)
          r.onThread?.(threadId)
        },
      }
      onPrepared?.(prepared)
      if (r.directTurn && definition.kind === 'codex') {
        const {runCodexDirect} = await import('./codex-direct.ts')
        return await runCodexDirect(executor, prepared, id)
      }
      return await executor.run(prepared)
    } finally {
      if (locked) this.writers.delete(locked)
    }
  }
 async probe(id:string){const model=this.model(id);if(!(model instanceof ProcessBackend))throw Error('Probe requires an execution backend package');return model.probe()}
 async history(threadId:string,cwd:string){return this.model(this.forThread(threadId)).history!(threadId,cwd)}
 async purge(threadId:string,cwd:string){
  if(this.writers.has(threadId))throw Error('Thread writer must stop before deletion')
  const id=this.forThread(threadId,true)
  const model=this.model(id)
  if(!model.purge)throw Error('Backend cannot verify local history deletion')
  const result=await model.purge(threadId,cwd)
  this.store.put('backend-deleted',threadId,{threadId,at:Date.now()})
  return result
 }
 async expose(threadId:string,cwd:string){const model=this.model(this.forThread(threadId));if(!model.describe?.().nativeTakeover)throw Error('This backend has no native desktop chat; inspect its history in the Roppo resource panel');await model.expose!(threadId,cwd)}
 async catalog(provider?:string){
  // Preserve the pre-registry models/<native-provider> resource in Codex setups.
  const legacy=provider&&provider!=='codex'&&!this.config.backends[provider]&&this.definition(this.selected()).kind==='codex'
  const id=legacy?this.selected():provider??this.selected(),catalog=await this.model(id).catalog?.(legacy?provider:this.definition(id).kind==='codex'?undefined:id)
  return {...catalog,backendId:id,roles:{router:this.selected('router'),worker:this.selected('worker'),subagent:this.selected('subagent')},backends:this.configured()}
 }
}
