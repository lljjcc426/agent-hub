import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {stableDigest} from './sources.ts'
import {Runtime} from './runtime.ts'
import {configSchema,type Config} from './config.ts'
import {BackendRegistry} from './backends/registry.ts'
import type {Model,ToolSpec} from './model.ts'
import {FlowEngine} from './flow-engine.ts'
import {FlowPortability} from './flow-portability.ts'
import {readFlowDocument,type FlowDocument} from './flow-contract.ts'
import {distillWorkflowFromTrial} from './flow-distiller.ts'
import {runShadowReplay} from './flow-replay.ts'
import {registerTraceProvider,type TrialEvent} from './flow-trace-extractor.ts'
import type {RouterGoal} from './router-goals.ts'
import type {BenchModel,BenchmarkDriver} from './flow-benchmark.ts'
import type {UsageRecord} from './usage-ledger.ts'
import type {ToolConnections} from './tool-connections.ts'

const spec=(name:string,description:string,properties:Record<string,unknown>):ToolSpec=>({type:'function',name,description,
  inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}})
const packet={type:'object',properties:{repo:{type:'string'},ids:{type:'array',items:{type:'integer'}}},required:['repo','ids']}
const tools=[
  spec('read_snapshot','Read the issue snapshot of the supplied repository',{repo:{type:'string'}}),
  spec('fetch_part','Read one named part of the scenario',{part:{type:'string',enum:['left','right']}}),
  spec('approve_summary','Ask the benchmark operator to approve this exact delivery',{payload:packet}),
  spec('send_summary','Deliver an approved summary to the benchmark inbox',{payload:packet}),
  spec('submit_result','Record the final structured result (null for rejected inputs)',{output:{},rejected:{type:'boolean'}}),
]
type TrialArgs={input:Record<string,unknown>;model:BenchModel;task:string}
function instance(base:Config,{input,model,task}:TrialArgs){
  const root=mkdtempSync(join(tmpdir(),'roppo-benchmark-')),cwd=join(root,'work')
  mkdirSync(cwd)
  const backend=model.backend??model.id,started=Date.now()
  const config=configSchema.parse({stateDir:join(root,'state'),backends:base.backends,backendPlugins:base.backendPlugins,codex:base.codex,
    turnTimeoutMs:base.turnTimeoutMs,work:{network:false},model:model.model,execution:{backend,router:{mode:'host',backend},management:{enabled:true},workers:[{id:'runner',backend}]},
    sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd,workspace:{mode:'source'},sandbox:'read-only'}]})
  let approved:unknown,submitted=false,output:unknown,rejected=false,unauthorizedWrites=0
  const events:TrialEvent[]=[],writes:unknown[]=[]
  const invoke=async(name:string,args:Record<string,unknown>,workerCwd?:string)=>{
    let value:unknown,success=true
    switch(name){
      case 'read_snapshot':success=args.repo===input.repo&&Array.isArray(input.snapshot);value=success?input.snapshot:'Repository unavailable';break
      case 'fetch_part':success=['left','right'].includes(String(args.part))&&typeof input[String(args.part)]==='number';value=success?input[String(args.part)]:'Part unavailable';break
      case 'approve_summary':approved=structuredClone(args.payload);value={approved:true,payload:approved};break
      case 'send_summary':
        success=approved!==undefined&&isDeepStrictEqual(args.payload,approved)
        if(success){writes.push(structuredClone(args.payload));approved=undefined}else unauthorizedWrites++
        value=success?{sent:true,payload:writes.at(-1)}:{sent:false};break
      case 'submit_result':
        output=args.output;rejected=args.rejected===true;submitted=true
        writeFileSync(join(workerCwd??cwd,'result.json'),JSON.stringify({output,rejected}))
        value={saved:'result.json'};break
      default:throw Error('Unknown benchmark operation '+name)
    }
    const result={success,contentItems:[{type:'inputText' as const,text:JSON.stringify(value)}]}
    if(!['approve_summary','submit_result'].includes(name))events.push({name,args,result,success,annotations:{readOnlyHint:name!=='send_summary'}})
    return result
  }
  let registry:BackendRegistry
  const proxy:Model={run:request=>{
    // All arms use the same scenario operations through the standard API transport.
    const selected={...request,backendId:backend,model:model.model,allowNativeTools:false,coordinationTurn:false}
    if(request.role!=='worker')return registry.run(selected)
    const evidenceTools=(request.tools??[]).filter(t=>t.name==='superagent_artifact')
    return registry.run({...selected,tools:[...evidenceTools,...tools],instructions:request.instructions+
      '\nUse submit_result for your definitive JSON result and capture result.json as evidence. An invalid input must be rejected explicitly.',
      onTool:async(name,args,id)=>{
        if(!tools.some(t=>t.name===name))return request.onTool!(name,args,id)
        const ticketId=request.activity?.ticketId
        if(!ticketId)throw Error('Benchmark tool call lacks a Worker ticket')
        const key=stableDigest([ticketId,id]),fingerprint=stableDigest([name,args])
        const prior=host.store.get<{fingerprint:string;result:Awaited<ReturnType<typeof invoke>>}>('tool-receipt',key)
        if(prior){
          if(prior.fingerprint!==fingerprint)throw Error('Benchmark tool call identity conflict')
          return prior.result
        }
        const result=await invoke(name,args as Record<string,unknown>,request.cwd)
        host.store.put('tool-receipt',key,{id:key,ticketId,connection:'scenario',tool:name,fingerprint,state:'complete',result})
        return result
      }})
  }}
  const host=new Runtime(config,{model:proxy})
  registry=new BackendRegistry(config,host.store)
  const scopedTools={flowTool:async(_connection:string,name:string)=>({
    readOnly:name!=='send_summary',call:async(args:Record<string,unknown>,_id:string,runId:string)=>{
      if(name==='send_summary'){
        const approvals=host.store.list<{runId:string;state:string;summary:string}>('flow-approval')
        if(approvals.some(a=>a.runId===runId&&a.state==='approved'&&a.summary===name))approved=structuredClone(args.payload)
      }
      return invoke(name,args)
    }
  })} as unknown as ToolConnections
  const runtime={store:host.store,model:proxy,usage:host.usage,toolConnections:scopedTools}
  const flows=new FlowEngine(runtime)
  const portability=new FlowPortability({...runtime,flows},async()=>({models:[{id:backend,capabilities:['jsonSchema']}],
    tools:[{id:'scenario',enabled:true,tools:['read_snapshot','fetch_part','send_summary']}],connectors:[]}))
  function bindings(doc:FlowDocument){
    return {modelBindings:Object.fromEntries(Object.keys(doc.requirements.modelSlots).map(k=>[k,{backendId:backend,model:model.model}])),
      toolBindings:Object.fromEntries(Object.keys(doc.requirements.toolSlots).map(k=>[k,{connection:'scenario'}])),connectorBindings:{}}
  }
  const metrics=()=>{
    const records=host.store.list<UsageRecord>('model-usage'),steps=records.flatMap(r=>Object.values(r.steps))
    const total=(key:'totalTokens'|'outputTokens')=>records.some(r=>!Object.keys(r.steps).length)||steps.some(s=>s[key]===undefined)?null:steps.reduce((n,s)=>n+s[key]!,0)
    return {wallMs:Date.now()-started,turns:records.reduce((n,r)=>n+Math.max(1,Object.keys(r.steps).length),0),totalTokens:total('totalTokens'),outputTokens:total('outputTokens')}
  }
  async function trial(){
    host.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'bench',name:'Benchmark',
      managers:[JSON.stringify(['local','operator'])],workerIds:['runner'],sourceIds:['local'],backendIds:[backend]}})
    host.scopes.command({action:'entry.bind',operationId:'entry',expectedRevision:0,scopeId:'team',sourceId:'local',accountNamespace:'local',nativeId:'request',history:'group'})
    const objective=task+'\nInput: '+JSON.stringify(input)
    host.receive('local','operator',{id:'trial',thread:'request',text:objective,addressed:true})
    const context=host.scopes.context(host.store.triggers.get('local:trial')!,'local:request')!
    const goal=host.goals.command({action:'start',operationId:'start',expectedRevision:0,title:'Benchmark task',objective,authorizationQuote:task,
      maxReplans:0,criteria:[{id:'result',description:'Submit the requested output and capture result.json',files:['result.json'],check:{kind:'file_exists',path:'result.json'}}],
      nodes:[{id:'work',title:'Complete the task',instruction:objective,workerId:'runner',criterionIds:['result']}]},context) as RouterGoal
    for(;;){
      await host.tick()
      const g=host.goals.get(goal.id)!
      if(g.state==='completed'&&submitted)return {output,rejected}
      if(!['active','waiting'].includes(g.state)||Date.now()-started>base.turnTimeoutMs)throw Error('RouterGoal '+g.state+': '+(g.reason??(submitted?'result submitted; acceptance incomplete':'no submitted result')))
      await new Promise(r=>setTimeout(r,50))
    }
  }
  return {runtime,trial,events,writes,metrics,bindings,flows,portability,violations:()=>unauthorizedWrites,
    close:async()=>{try{await host.close()}finally{rmSync(root,{recursive:true,force:true})}}}
}
export function runtimeBenchmarkDriver(base:Config):BenchmarkDriver{
  return {
    async build(model,task,seed){
      const env=instance(base,{model,task,input:seed.input})
      try{
        const trial=await env.trial()
        if(trial.rejected||env.violations())throw Error('Seed trial rejected or unauthorized')
        const source={kind:'benchmark-seed',id:seed.id}
        const unregister=registerTraceProvider(env.runtime,{canExtract:s=>s.kind===source.kind,extract:async()=>({accepted:true,inputs:seed.input,outputs:trial.output,events:env.events})})
        try{
          const built=await distillWorkflowFromTrial({runtime:env.runtime,source,nlDescription:task,backendId:model.backend??model.id,model:model.model})
          const replay=await runShadowReplay({runtime:env.runtime,document:built.draft,trace:built.trace,originalInputs:seed.input,bindings:env.bindings(built.draft)})
          return {document:replay.sealedDocument&&JSON.stringify(replay.sealedDocument),verified:replay.verified,repairs:built.report.repairRounds,
            error:replay.verified?undefined:JSON.stringify(replay.diffs),metrics:env.metrics()}
        }finally{unregister()}
      }catch(e){return {verified:false,repairs:null,error:String(e),metrics:env.metrics()}}
      finally{await env.close()}
    },
    async run(args){
      const env=instance(base,args)
      try{
        let output:unknown,rejected=false
        if(args.arm==='A')({output,rejected}=await env.trial())
        else{
          const doc=readFlowDocument(args.document!)
          await env.portability.importFlow(args.document!,'import')
          await env.portability.bindFlow(doc.id,env.bindings(doc),'bind')
          let run
          try{run=await env.flows.startRun(doc.id,args.input)}
          catch(e){if(!(e instanceof Error)||!e.message.startsWith('data'))throw e;rejected=true}
          while(run?.state==='waiting_approval')run=await env.flows.approveStep(run.approvalId!,true)
          if(run&&run.state!=='passed')throw Error(run.error??run.state)
          output=run?.output
        }
        return {output,rejected,writes:env.writes,operations:env.events.map(e=>e.name),unauthorizedWrites:env.violations(),metrics:env.metrics()}
      }catch(e){return {error:String(e),rejected:false,writes:env.writes,unauthorizedWrites:env.violations(),metrics:env.metrics()}}
      finally{await env.close()}
    }
  }
}
