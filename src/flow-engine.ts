import {prepareHttpArguments} from './flow-http-request.ts'
import {ToolNotExecutedError} from '#roppo-harness'
import {generatedConnection} from './generated-tools.ts'
import {prepareVisionInputs} from './flow-vision-input.ts'
import {flowLayers} from './flow-graph-shared.ts'
import {randomUUID} from 'node:crypto'
import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import {stableDigest} from './sources.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import {computeFlowExecutionDigest,readFlowDocument,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import {referenceValue,evaluateFlowAssertions} from './flow-assertions.ts'
import {runFlowCodeNode} from './flow-code-cell.ts'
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
interface Options {principal?:import('./model.ts').ModelRequest['principal'];conversationId?:string;triggerId?:string;buildToolExamples?:Record<string,unknown>;userId?:string;mode?:RunMode;owner?:WorkOwner;sampleId?:string;stopAfterNodeId?:string}
export interface FlowRun {
  runId:string;flowId:string;doc:FlowDocument;inputs:unknown;options:Options;state:RunState
  pendingForm?:{content:string;actions:{id:string;label:string}[];expiresAt?:number}
  previewBindings?:FlowBindings
  started:number;ended?:number;toolCalls:number;approvalId?:string;output?:unknown;error?:string
}
interface Step {runId:string;nodeId:string;state:string;output?:unknown;inputs?:unknown}
function isGeneratedToolReceipt(value:unknown):value is {success:true;contentItems:[{type:'inputText';text:string}]} {
  if(!value || typeof value!=='object' || !('success' in value) || value.success!==true || !('contentItems' in value))return false
  const items=value.contentItems
  return Array.isArray(items) && items.length===1 && items[0]?.type==='inputText' && typeof items[0].text==='string'
}
interface Approval {id:string;runId:string;state:'waiting'|'approved'|'declined';summary:string;actionId?:string}
class Pause extends Error {constructor(readonly state:RunState,readonly approvalId?:string){super(state)}}
function check(schema:FlowDocument['inputs'],value:unknown,legacyToolValue?:()=>unknown){
  const dialect=schema.$schema==='https://json-schema.org/draft/2020-12/schema'?Ajv2020:Ajv
  const ajv=new dialect({allErrors:true}), validate=ajv.compile(schema)
  if(validate(value))return value
  if(legacyToolValue){
    value=legacyToolValue()
    if(validate(value))return value
  }
  throw Error(ajv.errorsText(validate.errors))
}
function bind(value:unknown,context:Record<string,unknown>,allowMissing=false):unknown{
  if(!value||typeof value!=='object')return value
  if(Array.isArray(value))return value.map(v=>bind(v,context,allowMissing))
  if('$ref' in value && typeof value.$ref==='string'){
    const found=referenceValue(context,value.$ref)
    if(found===undefined&&allowMissing)return null
    if(found===undefined)throw Error('Missing reference '+value.$ref)
    return found
  }
  return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,bind(v,context,allowMissing)]))
}
export class FlowEngine {
  private active=new Map<string,Promise<FlowRun>>()
  constructor(private host:Host){
    for(const run of host.store.list<FlowRun>('flow-run')){
      if(run.state==='passed' && this.host.store.get<FlowDocument>('flow-definition',run.flowId)?.status==='draft'){
        this.verifySuccessfulRun(run)
      }
      if(run.state!=='running')continue
      const uncertain=host.store.list<{runId:string;state:string}>('flow-command').some(c=>c.runId===run.runId&&c.state==='unknown')
      this.saveRun({...run,state:uncertain?'uncertain':'paused'})
    }
  }
  private saveRun(run:FlowRun){this.host.store.put('flow-run',run.runId,run);return run}
  getRun(id:string){const run=this.host.store.get<FlowRun>('flow-run',id);if(!run)throw Error('Unknown flow run')
    if(run.state==='waiting_approval'&&run.pendingForm?.expiresAt&&Date.now()>=run.pendingForm.expiresAt){
      return this.saveRun({...run,state:'failed',error:'表单已超时',ended:Date.now(),approvalId:undefined,pendingForm:undefined})
    }
    return run}
  getFlow(id:string){const doc=this.host.store.get<FlowDocument>('flow-definition',id);if(!doc)throw Error('Unknown flow');return doc}
  listFlows(){return this.host.store.list<FlowDocument>('flow-definition')}
  verifySuccessfulRun(run:FlowRun){
    if(run.state!=='passed'||run.previewBindings||(run.options.mode??'live')!=='live')return
    const current=this.host.store.get<FlowDocument>('flow-definition',run.flowId)
    if(!current)return
    const executionDigest=computeFlowExecutionDigest(current)
    if(executionDigest!==computeFlowExecutionDigest(run.doc))return
    if(current.status==='verified')return current
    const verified:FlowDocument={...current,executionDigest,status:'verified'}
    this.host.store.put('flow-definition',current.id,verified)
    return verified
  }
  activeFlows(scopeId:string){return this.listFlows().filter(doc=>{
    const binding=this.host.store.get<FlowBindings>('flow-binding',doc.id)
    return binding?.state==='active'&&binding.scopeId===scopeId&&binding.digest===computeFlowExecutionDigest(doc)
  })}
  runsFor(id:string){return this.host.store.list<FlowRun>('flow-run').filter(r=>r.flowId===id)}
  async saveFlow(document:FlowDocument,bindings?:FlowBindings){
    const doc=readFlowDocument(JSON.stringify(document)),result=await compileFlowDocument(doc)
    if(!result.ok)throw Error(JSON.stringify(result.diagnostics))
    return this.host.store.atomic(()=>{
      this.host.store.requireFlowEngineSchema()
      const current=this.host.store.get<FlowDocument>('flow-definition',doc.id)
      const saved:FlowDocument=doc.status==='draft'&&current?.status==='verified'&&current.executionDigest===computeFlowExecutionDigest(doc)
        ? {...doc,status:'verified',executionDigest:current.executionDigest} : doc
      this.host.store.put('flow-definition',doc.id,saved)
      if(bindings)this.host.store.put('flow-binding',doc.id,bindings)
      return saved
    })
  }
  private bindings(doc:FlowDocument){
    const b=this.host.store.get<FlowBindings>('flow-binding',doc.id)
    if(!b || b.state!=='active'||b.digest!==computeFlowExecutionDigest(doc))throw Error('binding_required')
    return b
  }
  async startRun(flowId:string,inputs:unknown,options:Options={}){
    return this.start(flowId,inputs,options,randomUUID())
  }
  async startPreview(doc:FlowDocument,inputs:unknown,bindings:FlowBindings,debug:boolean,userId?:string,principal?:Options['principal']){
    return this.start(doc.id,inputs,{userId,principal,mode:debug?'debug_step':'live'},randomUUID(),doc,bindings)
  }
  async testBuild(doc:FlowDocument,inputs:unknown,bindings:FlowBindings,toolExamples:Record<string,unknown>,principal?:Options['principal'],triggerId?:string){
    return this.start(doc.id,inputs,{buildToolExamples:toolExamples,principal,triggerId},randomUUID(),doc,bindings)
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
  private start(flowId:string,inputs:unknown,options:Options,runId:string,doc=this.getFlow(flowId),previewBindings?:FlowBindings){
    if(!previewBindings&&options.mode!=='fixture')this.bindings(doc)
    if (inputs && typeof inputs==='object' && !Array.isArray(inputs)) {
      const properties=doc.inputs.properties as Record<string,FlowDocument['inputs']>|undefined
      const defaults=Object.entries(properties??{}).filter(([,field])=>field?.default!==undefined)
      inputs={...Object.fromEntries(defaults.map(([name,field])=>[name,field.default])),...inputs}
    }
    try {
      check(doc.inputs,inputs)
    } catch(error) {
      const reason=error instanceof Error?error.message:String(error)
      throw new ToolNotExecutedError('工作流尚未启动。'+reason+'。输入定义：'+JSON.stringify(doc.inputs))
    }
    const run:FlowRun={runId,flowId,doc,inputs,options,previewBindings,state:'running',started:Date.now(),toolCalls:0}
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
  async approveStep(id:string,approve:boolean,actionId?:string){
    const a=this.host.store.get<Approval>('flow-approval',id)
    if(!a)throw Error('Unknown approval')
    const run=this.getRun(a.runId)
    if(a.state!=='waiting')return this.active.get(run.runId)??run
    if(run.state!=='waiting_approval'||run.approvalId!==id)throw Error('Approval is no longer pending')
    if(run.pendingForm&&approve&&!run.pendingForm.actions.some(action=>action.id===actionId))throw Error('请选择表单中的操作')
    this.host.store.atomic(()=>{
      this.host.store.put('flow-approval',id,{...a,state:approve?'approved':'declined',actionId})
      delete run.pendingForm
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
    const context={inputs:run.inputs,steps,sys:{user_id:options.userId??'',app_id:doc.id,workflow_id:doc.id,workflow_run_id:runId,timestamp:Math.floor(run.started/1000)}}
    const runBindings=()=>run.previewBindings??this.bindings(doc)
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
      const localSteps=ctx.steps as typeof steps
      const loopValues=referenceValue(ctx,'$.loop.variables') as Record<string,unknown>|undefined
      function restoreAssignment(value:unknown){
        if(b.type==='code'&&b.variant==='assign'&&loopValues&&value&&typeof value==='object'){
          for(const [name,result] of Object.entries(value))if(Object.hasOwn(loopValues,name))loopValues[name]=result
        }
      }
      if(saved?.state==='passed'){
        restoreAssignment(saved.output)
        localSteps[b.id]={outputs:saved.output}
        return saved.output
      }
      const started=Date.now()
      let output:unknown=null
      switch(b.type){
        case 'sequence':
          if(b.links){
            const results=new Map<string,unknown>()
            const selectedPorts=new Map<string,string>()
            function active(link:{source:string;port?:string}){
              return (link.source===b.id||results.has(link.source)) && (!selectedPorts.has(link.source)||selectedPorts.get(link.source)===link.port)
            }
            for(const group of flowLayers(b)){
              const layer=group.filter(child=>b.links!.some(link=>link.target===child.id&&active(link)))
              const settled=await Promise.allSettled(layer.map(child=>visit(child,path,ctx)))
              for(const [i,result] of settled.entries()){
                if(result.status==='rejected')throw result.reason
                const child=layer[i]!
                results.set(child.id,result.value)
                if(child.type==='branch' && child.routed){
                  const route=(result.value as {selected_case_id:string}).selected_case_id
                  const index=route==='true'?0:route==='false'?-1:child.cases.findIndex(c=>c.block.id===route)
                  selectedPorts.set(child.id,String(index<0?child.cases.length:index))
                }
                if(child.type==='llm' && child.variant==='classifier'){
                  const names=(child.outputSchema.properties as {class_name:{enum:string[]}}).class_name.enum
                  selectedPorts.set(child.id,String(names.indexOf((result.value as {class_name:string}).class_name)))
                }
              }
            }
            const ends=b.links.filter(link=>link.target===b.id+':exit'&&active(link)).map(link=>link.source)
            const leaves=ends.length?ends:b.steps.filter(step=>results.has(step.id)&&!b.links!.some(link=>link.source===step.id)).map(step=>step.id)
            return leaves.length===1?results.get(leaves[0]!)??null:Object.fromEntries(leaves.map(id=>[id,results.get(id)??null]))
          }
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
          if (b.until) {
            const variables=Object.fromEntries(Object.entries(b.variables??{}).map(([name,spec])=>{
              const value=bind(spec.initial,ctx)
              check({type:spec.type},value)
              return [name,value]
            }))
            for (let index=0;index<b.maxIterations;index++) {
              if (++iterations>doc.execution.limits.maxTotalIterations) throw Error('Iteration limit exceeded')
              const scope={...ctx,steps:{...localSteps},loop:{index,item:output,variables}}
              output=await visit(b.body,path+'/'+index,scope)
              scope.loop.item=output
              if (evaluateFlowAssertions([b.until],scope).passed) break
            }
            if(b.variables)output=variables
            break
          }
          const items=referenceValue(ctx,b.collectionRef)
          if(!Array.isArray(items)||items.length>b.maxIterations||(iterations+=items.length)>doc.execution.limits.maxTotalIterations)throw Error('Iteration limit exceeded')
          const result:unknown[]=new Array(items.length)
          let cursor=0
          let stopped=false
          const worker=async()=>{
            while(cursor<items.length&&!stopped){
              const index=cursor++
              const iteration={...ctx,steps:{...localSteps},loop:{index,item:items[index]}}
              try{
                const last=await visit(b.body,path+'/'+index,iteration)
                result[index]=b.resultRef?bind({$ref:b.resultRef},iteration):last
              }catch(error){
                if(error instanceof Pause || signal.aborted || !b.iterationError || b.iterationError==='terminate'){
                  stopped=true
                  throw error
                }
                if(b.iterationError==='continue')result[index]=null
              }
            }
          }
          const workers=await Promise.allSettled(Array.from({length:Math.min(b.parallelism??1,items.length)},worker))
          for(const worker of workers)if(worker.status==='rejected')throw worker.reason
          output=b.flatten?result.flat():result.filter(()=>true)
          break
        }
        case 'branch':{
          if(b.routed){
            const index=b.cases.findIndex(c=>evaluateFlowAssertions([c.when],ctx).passed)
            output={result:index>=0,selected_case_id:index<0?'false':index===0?'true':b.cases[index]!.block.id}
            break
          }
          const choice=b.cases.find(c=>evaluateFlowAssertions([c.when],ctx).passed)?.block??b.default
          if(!b.outputSchema)return choice?visit(choice,path,ctx):null
          output=choice?await visit(choice,path,ctx):null
          check(b.outputSchema,output)
          break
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
        case 'approval':{
          if(!b.form){requireApproval(key,b.summaryTemplate);break}
          if(!b.form.webapp||!b.form.actions.length)throw Error('请先选择提交方式并添加用户操作')
          const prior=store.get<Approval>('flow-approval',key)
          const content=b.form.content.replace(/\{\{\s*(\$\.[a-zA-Z0-9_.-]+)\s*\}\}/g,(_,path:string)=>{
            const value=referenceValue(ctx,path)
            return typeof value==='string'?value:JSON.stringify(value)??''
          })
          if(prior?.state==='approved'){
            const action=b.form.actions.find(item=>item.id===prior.actionId)!
            if(action.stop){
              run.output={status:'已停止',reason:action.label}
              run.ended=Date.now()
              throw new Pause('cancelled')
            }
            output={__action_id:action.id,__action_value:action.label,__rendered_content:prior.summary}
          }else{
            run.pendingForm={content,actions:b.form.actions,expiresAt:b.timeoutMs?Date.now()+b.timeoutMs:undefined}
            requireApproval(key,content)
          }
          break
        }
        default:{
          // A skipped branch contributes no value to its downstream aggregator.
          const inputs=bind(b.inputBindings,ctx,b.type==='code'&&b.variant==='aggregate') as Record<string,unknown>
          const sample=doc.fixtures.samples.find(s=>s.id===options.sampleId)??doc.fixtures.samples[0]
          const offline=options.mode==='fixture'&&(b.type==='llm'||b.type==='tool'&&doc.requirements.toolSlots[b.toolSlot]?.mode==='read'||b.type==='code'&&b.usesTools.length>0&&!!sample?.recordedSteps?.some(s=>s.nodeId===b.id))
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
            const bindings=runBindings(),connection=bindings.toolBindings[slot]?.connection
            const owner=options.owner,tools=this.host.toolConnections
            if(!tools||!connection)throw Error('Missing scoped tool connection')
            const scopedTool=owner&&connection!==generatedConnection?undefined:await tools.flowTool(connection,name,()=>{
              if(this.getRun(runId).state!=='running'||runBindings().toolBindings[slot]?.connection!==connection)throw Error('Flow binding changed')
            },signal,owner?async(id,action)=>{if(!(await tools.permission(owner,id,action)).readOnly)throw Error('Read not granted')}:undefined,owner)
            const permission=scopedTool??await tools.permission(owner!,connection,name)
            if(spec.mode==='read'&&!permission.readOnly)throw Error('Binding exceeds declared permission')
            const write=spec.mode==='write'||!permission.readOnly
            if(options.buildToolExamples && (write||spec.highRisk)){
              if(!scopedTool||!Object.hasOwn(options.buildToolExamples,name))throw Error('Missing test response for '+name)
              check(scopedTool.inputSchema as FlowDocument['inputs'],args)
              if(++run.toolCalls>doc.execution.limits.maxToolCalls)throw Error('Tool budget exhausted')
              if(sample&&b.type==='tool'){
                sample.mockWriteReceipts[b.id]={toolName:name,args:args as FlowDocument['inputs'],requestDigest,mockResult:options.buildToolExamples[name] as FlowDocument['fixtures']['samples'][number]['mockWriteReceipts'][string]['mockResult']}
              }
              return options.buildToolExamples[name]
            }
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
          let legacyToolValue:(()=>unknown)|undefined
          const activity=this.host.activity?.begin(b.type==='llm'?'subagent':'tool',b.id,{agentId:'flow:'+runId})
          try{
            if(offline){
              const recorded=sample?.recordedSteps?.find(s=>s.nodeId===b.id&&s.inputDigest===stableDigest(inputs))
              if(!recorded)throw Error('Missing recorded fixture output: '+b.id)
              output=recorded.output
            }
            if(b.type==='tool'&&!offline){
              const args=b.variant==='http'&&('bodyType' in inputs||'params' in inputs||'auth' in inputs)?prepareHttpArguments(inputs):inputs
              output=await dispatch(b.toolSlot,b.toolName,args,key)
              if(b.generatedOutput!=='receipt' && options.mode!=='fixture' && runBindings().toolBindings[b.toolSlot]?.connection===generatedConnection && isGeneratedToolReceipt(output)){
                const text=output.contentItems[0].text
                if(b.generatedOutput==='value')output=JSON.parse(text)
                // Keep an old node's receipt if its schema accepts it, otherwise validate the tool's value.
                else legacyToolValue=()=>JSON.parse(text)
              }
            }
            if(b.type==='code' && b.variant==='template'){
              const {Environment}=await import('minijinja-js')
              const environment=new Environment()
              try{
                environment.fuel=100_000
                output={output:environment.renderStr(b.source,inputs)}
              }finally{environment.free()}
            } else if(b.type==='code' && b.variant==='document') {
              const {extractFlowDocument}=await import('./flow-document-text.ts')
              output=await extractFlowDocument(inputs.file)
            } else if(b.type==='code' && b.language==='python3'){
              if(b.inputSchema)check(b.inputSchema,inputs)
              const {runFlowPython}=await import('./flow-python.ts')
              output=await runFlowPython(b.source,inputs,Math.min(b.timeoutMs??Infinity,Math.max(1,run.started+doc.execution.limits.maxWallMs-Date.now())))
            } else if(b.type==='code'&&!offline){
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
              const caps=doc.requirements.modelSlots[b.modelSlot]?.capabilities??[]
              const media=caps.includes('vision')?await prepareVisionInputs(inputs):{inputs,images:[]}
              const binding=runBindings().modelBindings[b.modelSlot],model=this.host.model
              if(!binding||!model)throw Error('Missing model slot')
              const usage=this.host.usage
              usage?.begin(key,'subagent',{agentId:'flow:'+runId,triggerId:options.triggerId},'workflow')
              try{
                const inputs=media.inputs
                const resources=b.variant==='agent' ? b.agentResources??[] : []
                const messages=b.messages?.map(message=>({...message,content:message.content.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g,(token,name:string)=>{
                  if(!Object.hasOwn(inputs,name))return token
                  const value=inputs[name]
                  return typeof value==='string'?value:JSON.stringify(value)??''
                })})).filter(message=>message.content.trim())
                if(b.messages&&!messages?.length)throw Error('请至少填写一条提示词')
                const chat=messages?.flatMap(message=>message.role==='system'?[]:[{role:message.role,content:message.content}])
                const instructions=[messages?messages.filter(m=>m.role==='system').map(m=>m.content).join('\n\n'):b.instructions,...resources.filter(r=>r.kind==='skill').map(r=>r.text),
                  ...(caps.includes('cached-web-search')?['Use the native cached web search in this turn. Base results on retrieved sources; for current news check publication dates and report when freshness cannot be established.']:[])].join('\n\n')
                const common={model,principal:options.principal,managed:true,promptOnlySchema:true,inputImageUrls:media.images,workflowCachedSearch:caps.includes('cached-web-search'),backendId:binding.backendId,modelName:binding.model,instructions,repairMaxAttempts:b.repair.maxAttempts,
                  signal,runContext:{cwd:options.owner?.cwd??process.cwd()},onUsage:(u:Parameters<NonNullable<import('./model.ts').ModelRequest['onUsage']>>[0])=>usage?.record(key,0,u)}
                const files=resources.filter(r=>r.kind==='file')
                const inputContext=Object.keys(inputs).length?JSON.stringify(inputs):''
                if(messages&&(inputContext||!chat?.length))chat!.push({role:'user',content:inputContext||b.promptTemplate})
                const prompt=messages?JSON.stringify(chat):b.promptTemplate+'\n'+JSON.stringify(inputs)+(files.length?'\n'+JSON.stringify({files}):'')
                const history:{tool:string;result:unknown}[]=[]
                if(b.variant==='agent' && b.agentTools?.length){
                  const grants=b.agentTools.flatMap(slot=>doc.requirements.toolSlots[slot]!.tools.map(name=>({slot,name})))
                  for(let round=0;round<(b.maxRounds??3);round++){
                    const decisionKey=stableDigest([key,'decision',round])
                    let decision=store.get<{choice:number;args:Record<string,unknown>}>('flow-agent-decision',decisionKey)
                    if(!decision){
                      const schema={type:'object',properties:{choice:{type:'integer',minimum:-1,maximum:grants.length-1},args:{type:'object'}},required:['choice','args']}
                      decision=(await executeFlowLlmNode({...common,outputSchema:schema,prompt:JSON.stringify({request:prompt,tools:grants,observations:history,
                        instruction:'Choose the index of a tool to call, or -1 when ready to answer. Supply the tool arguments in args.'})})).output as {choice:number;args:Record<string,unknown>}
                      store.put('flow-agent-decision',decisionKey,decision)
                    }
                    if(decision.choice<0)break
                    const grant=grants[decision.choice]!
                    const result=await dispatch(grant.slot,grant.name,decision.args,decisionKey+':call')
                    history.push({tool:grant.name,result})
                  }
                }
                output=(await executeFlowLlmNode({...common,messages:chat,prompt:history.length?JSON.stringify({request:prompt,observations:history}):prompt,outputSchema:b.outputSchema,assertions:b.assertions})).output
                usage?.finish(key,'completed')
              }catch(e){usage?.finish(key,'failed');throw e}
            }
            output=check(b.outputSchema,output,legacyToolValue)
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
      restoreAssignment(output)
      localSteps[b.id]={outputs:output}
      store.put('flow-step',key,{...store.get<Step>('flow-step',key),runId,nodeId:b.id,state:'passed',output,started,ended:Date.now()})
      if(options.mode==='debug_step'||options.stopAfterNodeId===b.id)throw new Pause('paused')
      return output
    }
    run.state='running'
    this.saveRun(run)
    try{
      const last=await visit(doc.execution.root,'root',context)
      const output=doc.outputs.type==='null'?null:doc.execution.outputBindings ? bind(doc.execution.outputBindings,context) : last
      check(doc.outputs,output)
      return store.atomic(()=>{
        const passed=this.saveRun({...run,state:'passed',ended:Date.now(),output})
        this.verifySuccessfulRun(passed)
        return passed
      })
    }catch(e){
      if(e instanceof Pause)return this.saveRun({...run,state:e.state,approvalId:e.approvalId})
      return this.saveRun({...run,state:'failed',ended:Date.now(),error:String(e)})
    }
  }
}
