import {randomUUID} from 'node:crypto'
import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import {stableDigest} from './sources.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {computeFlowExecutionDigest,readFlowDocument,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import {referenceValue,evaluateFlowAssertions} from './flow-assertions.ts'
import {runFlowCodeNode} from './code-mode.ts'
import {executeFlowLlmNode} from './flow-llm-adapter.ts'
import type {Runtime} from './runtime.ts'
import type {WorkOwner} from './work.ts'
import type {ToolSpec} from './model.ts'

type Host=Pick<Runtime,'store'> & Partial<Pick<Runtime,'model'|'activity'|'usage'|'toolConnections'>>
type RunMode='live'|'fixture'|'debug_step'|'shadow'
type RunState='running'|'waiting_approval'|'paused'|'failed'|'passed'|'cancelled'|'uncertain'
export interface FlowBindings {
  state:'active'|'unbound'; digest:string;scopeId?:string
  modelBindings:Record<string,{backendId:string;model?:string}>
  toolBindings:Record<string,{connection:string}>
}
interface Options {mode?:RunMode;owner?:WorkOwner;sampleId?:string;stopAfterNodeId?:string}
export interface FlowRun {
  runId:string;flowId:string;doc:FlowDocument;inputs:unknown;options:Options;state:RunState
  started:number;ended?:number;toolCalls:number;approvalId?:string;output?:unknown;error?:string
}
interface Step {runId:string;nodeId:string;state:string;output?:unknown;inputs?:unknown}
interface Approval {id:string;runId:string;state:'waiting'|'approved'|'declined';summary:string}
class Pause extends Error {constructor(readonly state:RunState,readonly approvalId?:string){super(state)}}
function check(schema:FlowDocument['inputs'],value:unknown){
  const dialect=schema.$schema==='https://json-schema.org/draft/2020-12/schema'?Ajv2020:Ajv
  const ajv=new dialect({allErrors:true}), validate=ajv.compile(schema)
  if(!validate(value))throw Error(ajv.errorsText(validate.errors))
}
function bind(value:unknown,context:Record<string,unknown>):unknown{
  if(!value||typeof value!=='object')return value
  if(Array.isArray(value))return value.map(v=>bind(v,context))
  if('$ref' in value && typeof value.$ref==='string'){
    const found=referenceValue(context,value.$ref)
    if(found===undefined)throw Error('Missing reference '+value.$ref)
    return found
  }
  return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,bind(v,context)]))
}
export class FlowEngine {
  private active=new Map<string,Promise<FlowRun>>()
  constructor(private host:Host){
    for(const run of host.store.list<FlowRun>('flow-run')){
      if(run.state!=='running')continue
      const uncertain=host.store.list<{runId:string;state:string}>('flow-command').some(c=>c.runId===run.runId&&c.state==='unknown')
      this.saveRun({...run,state:uncertain?'uncertain':'paused'})
    }
  }
  private saveRun(run:FlowRun){this.host.store.put('flow-run',run.runId,run);return run}
  getRun(id:string){const run=this.host.store.get<FlowRun>('flow-run',id);if(!run)throw Error('Unknown flow run');return run}
  getFlow(id:string){const doc=this.host.store.get<FlowDocument>('flow-definition',id);if(!doc)throw Error('Unknown flow');return doc}
  listFlows(){return this.host.store.list<FlowDocument>('flow-definition')}
  activeFlows(scopeId:string){return this.listFlows().filter(doc=>{
    const binding=this.host.store.get<FlowBindings>('flow-binding',doc.id)
    return binding?.state==='active'&&binding.scopeId===scopeId&&binding.digest===computeFlowExecutionDigest(doc)
  })}
  runsFor(id:string){return this.host.store.list<FlowRun>('flow-run').filter(r=>r.flowId===id)}
  async saveFlow(document:FlowDocument){
    const doc=readFlowDocument(JSON.stringify(document)),result=await compileFlowDocument(doc)
    if(!result.ok)throw Error(JSON.stringify(result.diagnostics))
    this.host.store.atomic(()=>{
      this.host.store.requireFlowEngineSchema()
      this.host.store.put('flow-definition',doc.id,doc)
    })
    return doc
  }
  private bindings(doc:FlowDocument){
    const b=this.host.store.get<FlowBindings>('flow-binding',doc.id)
    if(!b || b.state!=='active'||b.digest!==computeFlowExecutionDigest(doc))throw Error('binding_required')
    return b
  }
  async startRun(flowId:string,inputs:unknown,options:Options={}){
    return this.start(flowId,inputs,options,randomUUID())
  }
  async startTriggered(scopeId:string,eventId:string,flowId:string,inputs:unknown){
    const doc=this.getFlow(flowId)
    if(this.bindings(doc).scopeId!==scopeId)throw Error('Workflow unavailable for this scope')
    const runId=stableDigest(['flow-trigger',scopeId,eventId])
    const previous=this.host.store.get<FlowRun>('flow-run',runId)
    if(previous){
      if(previous.flowId!==flowId||stableDigest(previous.inputs)!==stableDigest(inputs))throw Error('Flow trigger identity conflict')
      return this.active.get(runId)??previous
    }
    return this.start(flowId,inputs,{},runId)
  }
  private start(flowId:string,inputs:unknown,options:Options,runId:string){
    const doc=this.getFlow(flowId)
    if(options.mode!=='fixture')this.bindings(doc)
    check(doc.inputs,inputs)
    const run:FlowRun={runId,flowId,doc,inputs,options,state:'running',started:Date.now(),toolCalls:0}
    this.saveRun(run)
    return this.drive(run)
  }
  resumeRun(id:string){
    const run=this.getRun(id)
    if(['passed','cancelled','uncertain','waiting_approval'].includes(run.state))return Promise.resolve(run)
    return this.drive(run)
  }
  cancelRun(id:string){return this.saveRun({...this.getRun(id),state:'cancelled'})}
  stepDebug(id:string){return this.host.store.list<Step>('flow-step').filter(s=>s.runId===id)}
  async approveStep(id:string,approve:boolean){
    const a=this.host.store.get<Approval>('flow-approval',id)
    if(!a)throw Error('Unknown approval')
    const run=this.getRun(a.runId)
    if(a.state!=='waiting')return this.active.get(run.runId)??run
    if(run.state!=='waiting_approval'||run.approvalId!==id)throw Error('Approval is no longer pending')
    this.host.store.atomic(()=>{
      this.host.store.put('flow-approval',id,{...a,state:approve?'approved':'declined'})
      delete run.approvalId
      this.saveRun({...run,state:approve?'running':'cancelled'})
    })
    return approve?this.drive(run):this.getRun(run.runId)
  }
  private drive(run:FlowRun){
    const prior=this.active.get(run.runId)
    if(prior)return prior
    const promise=this.execute(run).finally(()=>this.active.delete(run.runId))
    this.active.set(run.runId,promise)
    return promise
  }
  private async execute(run:FlowRun){
    const {doc,runId,options}=run, store=this.host.store
    const steps:Record<string,{outputs:unknown}>=Object.create(null)
    const signal=AbortSignal.timeout(doc.execution.limits.maxWallMs)
    const context={inputs:run.inputs,steps}
    let iterations=0
    const requireApproval=(key:string,summary:string)=>{
      const a=store.get<Approval>('flow-approval',key)
      if(a?.state==='approved')return
      if(a?.state==='declined')throw new Pause('cancelled')
      store.put('flow-approval',key,{id:key,runId,state:'waiting',summary})
      throw new Pause('waiting_approval',key)
    }
    const visit=async(b:FlowBlock,path:string,ctx:Record<string,unknown>):Promise<unknown>=>{
      signal.throwIfAborted()
      if(this.getRun(runId).state==='cancelled')throw new Pause('cancelled')
      const key=stableDigest([runId,path,b.id]),saved=store.get<Step>('flow-step',key)
      if(saved?.state==='passed'){steps[b.id]={outputs:saved.output};return saved.output}
      const started=Date.now()
      let output:unknown=null
      switch(b.type){
        case 'sequence':
          for(const child of b.steps)output=await visit(child,path,ctx)
          return output
        case 'parallel':{
          const results:unknown[]=[],faults:unknown[]=[]
          let next=0
          await Promise.all(Array.from({length:Math.min(b.maxConcurrency,b.branches.length)},async()=>{
            while(next<b.branches.length&&!faults.length){
              const index=next++
              try{for(const child of b.branches[index]!)results[index]=await visit(child,path,ctx)}
              catch(e){faults.push(e)}
            }
          }))
          if(faults.length)throw faults[0]
          return results
        }
        case 'forEach':{
          const items=referenceValue(ctx,b.collectionRef)
          if(!Array.isArray(items)||items.length>b.maxIterations||(iterations+=items.length)>doc.execution.limits.maxTotalIterations)throw Error('Iteration limit exceeded')
          const result:unknown[]=[]
          for(const [index,item] of items.entries())result.push(await visit(b.body,path+'/'+index,{...ctx,loop:{index,item}}))
          return result
        }
        case 'branch':{
          const choice=b.cases.find(c=>evaluateFlowAssertions([c.when],ctx).passed)?.block??b.default
          return choice?visit(choice,path,ctx):null
        }
        case 'tryCatch':{
          let suspended=false
          try{
            try{output=await visit(b.try,path,ctx)}catch(e){
              if(e instanceof Pause || signal.aborted)throw e
              output=await visit(b.catch,path,{...ctx,error:{message:String(e)}})
            }
          }catch(e){
            suspended=e instanceof Pause || signal.aborted
            throw e
          }finally{
            if(!suspended && b.finally)await visit(b.finally,path,ctx)
          }
          return output
        }
        case 'approval':requireApproval(key,b.summaryTemplate);break
        default:{
          const inputs=bind(b.inputBindings,ctx) as Record<string,unknown>
          const sample=doc.fixtures.samples.find(s=>s.id===options.sampleId)??doc.fixtures.samples[0]
          const offline=options.mode==='fixture'&&(b.type==='llm'||b.type==='tool'&&doc.requirements.toolSlots[b.toolSlot]?.mode==='read')
          const dispatch=async(slot:string,name:string,args:Record<string,unknown>,callId:string)=>{
            const spec=doc.requirements.toolSlots[slot]
            if(!spec?.tools.includes(name))throw Error('Tool outside node grant')
            const requestDigest=stableDigest([name,args])
            const receipt=store.get<{state:string;output?:unknown;requestDigest:string}>('flow-command',callId)
            if(receipt){
              if(receipt.requestDigest!==requestDigest)throw Error('Request changed')
              if(receipt.state==='confirmed')return receipt.output
              throw new Pause('uncertain')
            }
            const fixture=sample?.mockWriteReceipts[b.id]
            if(options.mode==='fixture'){
              if(!fixture||fixture.toolName!==name||fixture.requestDigest!==requestDigest)throw Error('Missing fixture receipt for '+b.id)
              return fixture.mockResult
            }
            const bindings=this.bindings(doc),connection=bindings.toolBindings[slot]?.connection
            const owner=options.owner,tools=this.host.toolConnections
            if(!tools||!connection)throw Error('Missing scoped tool connection')
            const scopedTool=owner?undefined:await tools.flowTool(connection,name,()=>{
              if(this.getRun(runId).state!=='running'||this.bindings(doc).toolBindings[slot]?.connection!==connection)throw Error('Flow binding changed')
            },signal)
            const permission=scopedTool??await tools.permission(owner!,connection,name)
            if(spec.mode==='read'&&!permission.readOnly)throw Error('Binding exceeds declared permission')
            const write=spec.mode==='write'||!permission.readOnly
            if(write && options.mode==='shadow'){
              if(!fixture || fixture.toolName!==name || fixture.requestDigest!==requestDigest || stableDigest(fixture.args)!==stableDigest(args))throw Error('Shadow write mismatch: '+b.id)
              store.put('flow-command',callId,{runId,nodeId:b.id,toolName:name,state:'confirmed',shadow:true,requestDigest,output:fixture.mockResult})
              return fixture.mockResult
            }
            if(write||spec.highRisk)requireApproval(callId+':approval',name)
            if(++run.toolCalls>doc.execution.limits.maxToolCalls)throw Error('Tool budget exhausted')
            const record={runId,nodeId:b.id,requestDigest,state:'unknown'}
            store.atomic(()=>{this.saveRun(run);if(write)store.put('flow-command',callId,record)})
            let result
            try{result=scopedTool?await scopedTool.call(args,callId,runId):await tools.call(owner!,{connection,tool:name,arguments:args,requestId:callId})}
            catch(error){if(write)throw new Pause('uncertain');throw error}
            if(!result.success){if(write)throw new Pause('uncertain');throw Error('Tool failed')}
            store.put('flow-command',callId,{...record,state:'confirmed',output:result})
            return result
          }
          store.put('flow-step',key,{runId,nodeId:b.id,state:'running',started,inputs})
          for(let attempt=1;;attempt++){
          const activity=this.host.activity?.begin(b.type==='llm'?'subagent':'tool',b.id,{agentId:'flow:'+runId})
          try{
            if(offline){
              const recorded=sample?.recordedSteps?.find(s=>s.nodeId===b.id&&s.inputDigest===stableDigest(inputs))
              if(!recorded)throw Error('Missing recorded fixture output: '+b.id)
              output=recorded.output
            }
            if(b.type==='tool'&&!offline)output=await dispatch(b.toolSlot,b.toolName,inputs,key)
            if(b.type==='code'){
              if(b.inputSchema)check(b.inputSchema,inputs)
              const tools:ToolSpec[]=[],slots=new Map<string,string>()
              for(const slot of b.usesTools)for(const name of doc.requirements.toolSlots[slot]!.tools){
                if(slots.has(name))throw Error('Ambiguous code tool '+name)
                slots.set(name,slot);tools.push({type:'function',name,description:slot,inputSchema:{type:'object'}})
              }
              let interrupted:unknown
              try{
                const result=await runFlowCodeNode({source:b.source,inputs,tools,signal,callId:key,
                  timeoutMs:b.timeoutMs??doc.execution.limits.maxWallMs,maxToolCalls:doc.execution.limits.maxToolCalls,maxOutputBytes:128*1024,
                  invoke:async(name,args,id)=>{
                    try{
                      const value=await dispatch(slots.get(name)!,name,args as Record<string,unknown>,id)
                      return {success:true,contentItems:[{type:'inputText',text:JSON.stringify(value)}]}
                    }catch(e){interrupted=e;throw e}
                  }})
                output=result.output
              }catch(e){throw interrupted??e}
            }
            if(b.type==='llm'&&!offline){
              const binding=this.bindings(doc).modelBindings[b.modelSlot],model=this.host.model
              if(!binding||!model)throw Error('Missing model slot')
              const usage=this.host.usage
              usage?.begin(key,'subagent',{agentId:'flow:'+runId},'workflow')
              try{
                output=(await executeFlowLlmNode({model,backendId:binding.backendId,modelName:binding.model,instructions:b.instructions,
                  prompt:b.promptTemplate+'\n'+JSON.stringify(inputs),outputSchema:b.outputSchema,assertions:b.assertions,
                  repairMaxAttempts:b.repair.maxAttempts,signal,runContext:{cwd:options.owner?.cwd??process.cwd()},onUsage:u=>usage?.record(key,0,u)})).output
                usage?.finish(key,'completed')
              }catch(e){usage?.finish(key,'failed');throw e}
            }
            check(b.outputSchema,output)
            const checks=evaluateFlowAssertions(b.assertions??[],{...ctx,outputs:output,cwd:options.owner?.cwd})
            if(!checks.passed)throw Error(JSON.stringify(checks.failures))
            if(activity)this.host.activity!.finish(activity,'completed')
            break
          }catch(e){
            if(activity)this.host.activity!.finish(activity,'failed')
            store.put('flow-step',key,{runId,nodeId:b.id,inputs,started,ended:Date.now(),state:e instanceof Pause?e.state:'failed',error:String(e)})
            if(store.get<{state:string}>('flow-command',key)?.state==='unknown')throw new Pause('uncertain')
            if(!(e instanceof Pause)&&!signal.aborted && b.type!=='llm'){
              if(attempt<(b.retry?.maxAttempts??1))continue
              if(b.onError==='skip'){
                store.put('flow-step',key,{runId,nodeId:b.id,state:'skipped',inputs,started,ended:Date.now(),error:String(e)})
                return null
              }
            }
            throw e
          }
          }
          break
        }
      }
      steps[b.id]={outputs:output}
      store.put('flow-step',key,{...store.get<Step>('flow-step',key),runId,nodeId:b.id,state:'passed',output,started,ended:Date.now()})
      if(options.mode==='debug_step'||options.stopAfterNodeId===b.id)throw new Pause('paused')
      return output
    }
    run.state='running'
    this.saveRun(run)
    try{
      const output=await visit(doc.execution.root,'root',context)
      check(doc.outputs,output)
      return this.saveRun({...run,state:'passed',ended:Date.now(),output})
    }catch(e){
      if(e instanceof Pause)return this.saveRun({...run,state:e.state,approvalId:e.approvalId})
      return this.saveRun({...run,state:'failed',ended:Date.now(),error:String(e)})
    }
  }
}
