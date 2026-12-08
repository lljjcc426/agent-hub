import {computeFlowExecutionDigest,readFlowDocument,sealFlowDocument,type FlowBlock,type FlowDocument} from './flow-contract.ts'
import {childLists} from './flow-graph-shared.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import type {Runtime} from './runtime.ts'
import {stableDigest} from './sources.ts'
import type {FlowBindings} from './flow-engine.ts'
import {CredentialReferences} from './credential-references.ts'
import {BackendRegistry} from './backends/registry.ts'
import {ModelCapabilityCatalog} from './model-capabilities.ts'
import {isApiBackend} from './backend-config.ts'
import {apiOutputFormat} from './backends/api-request.ts'

export interface FlowCatalog {
  models:{id:string;capabilities:string[];models?:string[]}[]
  tools:{id:string;tools:string[];enabled:boolean}[]
  connectors:{id:string;type:string}[]
}
type LocalBindings=Pick<FlowBindings,'toolBindings'|'modelBindings'>&{connectorBindings:Record<string,string>}
type Host=Pick<Runtime,'store'|'flows'>
export function runtimeFlowPortability(runtime:Runtime,modelScope?:{backendId?:string}){
  const modelCatalog=new ModelCapabilityCatalog()
  return new FlowPortability(runtime,async()=>{
    const credentials=new CredentialReferences(()=>runtime).snapshot().connections
    const usable=(kind:'backend'|'source'|'tool',id:string)=>!credentials.some(c=>c.kind===kind&&c.id===id&&c.state==='missing')
    const registry=runtime.model
    const backendId=modelScope&&registry instanceof BackendRegistry?modelScope.backendId??registry.selected('subagent'):undefined
    const models=registry instanceof BackendRegistry?registry.configured().filter(m=>usable('backend',m.id)&&(!backendId||m.id===backendId)).map(m=>{
      const def=registry.definition(m.id)
      const structured=isApiBackend(def)&&def.outputFormat!=='json-object'&&Object.keys(apiOutputFormat(def,{type:'object'})).length>0
      return {id:m.id,capabilities:[...(m.images&&def.kind!=='gemini'&&def.kind!=='plugin'?['vision']:[]),...(structured?['jsonSchema']:[])]}
    }):[]
    const tools=(await runtime.toolConnections.workflowCatalog()).filter(t=>usable('tool',t.id))
    const connectors=runtime.config.sources.filter(s=>s.enabled&&usable('source',s.id)).map(s=>({id:s.id,type:s.kind}))
    return {models,tools,connectors}
  },async(backend,model)=>{
    const info=await modelCatalog.read(runtime,backend)
    return !info.catalogUnavailable && info.models.includes(model)
  },async(connection,name)=>runtime.toolConnections.flowTool(connection,name,()=>{},new AbortController().signal))
}
export class FlowPortability{
  constructor(readonly host:Host,readonly catalog:()=>Promise<FlowCatalog>,private modelAvailable?:(backend:string,model:string)=>Promise<boolean>,
    private inspectTool?:(connection:string,name:string)=>Promise<{readOnly:boolean;inputSchema:Record<string,unknown>}>){}
  async previewImport(raw:string){
    const document=readFlowDocument(raw),catalog=await this.catalog(),risks:string[]=[]
    if(document.status==='draft')risks.push('unverified_draft')
    const tools:Record<string,string[]>={},models:Record<string,string[]>={},connectors:Record<string,string[]>={}
    for(const [id,slot] of Object.entries(document.requirements.toolSlots)){
      if(slot.mode==='write'||slot.highRisk||['sandbox_shell','browser'].includes(slot.kind))risks.push(id+':'+slot.kind+':'+slot.mode)
      const candidates=catalog.tools.filter(t=>t.enabled&&slot.tools.every(name=>t.tools.includes(name)))
      tools[id]=[]
      for(const connection of candidates){
        if(this.inspectTool){
          try{
            for(const name of slot.tools){
              const spec=await this.inspectTool(connection.id,name)
              if(slot.mode==='read'&&!spec.readOnly)throw Error('Tool requires write permission')
              const check=(block:FlowBlock)=>{
                if(block.type==='tool'&&block.toolSlot===id&&block.toolName===name&&block.variant!=='http'){
                  const required=Array.isArray(spec.inputSchema.required)?spec.inputSchema.required:[]
                  const missing=required.filter(key=>!Object.hasOwn(block.inputBindings,key))
                  const props=spec.inputSchema.properties
                  const extra=spec.inputSchema.additionalProperties===false&&props&&typeof props==='object'
                    ?Object.keys(block.inputBindings).filter(key=>!Object.hasOwn(props,key)):[]
                  if(missing.length||extra.length)throw Error(block.id+' · '+name+' '+JSON.stringify(spec.inputSchema))
                }
                childLists(block).flat().forEach(check)
              }
              check(document.execution.root)
            }
          }catch(error){risks.push(connection.id+' · '+String(error));continue}
        }
        tools[id].push(connection.id)
      }
      if(slot.description && tools[id]!.includes(slot.description)) tools[id]=[slot.description,...tools[id]!.filter(connection=>connection!==slot.description)]
    }
    for(const [id,slot] of Object.entries(document.requirements.modelSlots))
      models[id]=catalog.models.filter(m=>slot.capabilities.every(c=>m.capabilities.includes(c))).map(m=>m.id)
    for(const [id,slot] of Object.entries(document.requirements.connectorSlots))
      connectors[id]=catalog.connectors.filter(c=>c.type===slot.connectorType).map(c=>c.id)
    function visit(b:FlowBlock){
      if(b.type==='code'&&b.usesTools.length)risks.push(b.id+':uses:'+b.usesTools.join(','))
      childLists(b).flat().forEach(visit)
    }
    visit(document.execution.root)
    return {document,risks,suggestions:{tools,models,connectors}}
  }
  private command<T>(id:string,input:unknown,apply:()=>T):T{
    if(!id.trim())throw Error('requestId required')
    const key='portability:'+id,fingerprint=stableDigest(input),store=this.host.store
    return store.atomic(()=>{
      const prior=store.get<{fingerprint:string;result:T}>('flow-command',key)
      if(prior){if(prior.fingerprint!==fingerprint)throw Error('requestId conflict');return prior.result}
      store.requireFlowEngineSchema()
      const result=apply();store.put('flow-command',key,{fingerprint,result})
      return result
    })
  }
  async importFlow(raw:string,requestId:string){
    const doc=readFlowDocument(raw),compiled=await compileFlowDocument(doc)
    if(!compiled.ok)throw Error(JSON.stringify(compiled.diagnostics))
    return this.command(requestId,['import',doc],()=>{
      this.host.store.put('flow-definition',doc.id,doc)
      this.host.store.put('flow-binding',doc.id,{state:'unbound',digest:computeFlowExecutionDigest(doc)})
      return {flowId:doc.id,bindingState:'unbound' as const}
    })
  }
  async bindFlow(id:string,bindings:LocalBindings,requestId:string,scopeId?:string){
    const doc=this.host.flows.getFlow(id)
    const {suggestions}=await this.previewImport(JSON.stringify(doc))
    const exact=(actual:object,expected:object)=>Object.keys(actual).sort().join('|')===Object.keys(expected).sort().join('|')
    if(!exact(bindings.modelBindings,suggestions.models)||!exact(bindings.toolBindings,suggestions.tools)||!exact(bindings.connectorBindings,suggestions.connectors))throw Error('Binding slots differ')
    for(const [key,binding] of Object.entries(bindings.modelBindings)){
      if(!suggestions.models[key]?.includes(binding.backendId)||binding.model&&this.modelAvailable && !await this.modelAvailable(binding.backendId,binding.model))
        throw Error('Unavailable model slot '+key)
    }
    for(const [key,binding] of Object.entries(bindings.toolBindings))if(!suggestions.tools[key]?.includes(binding.connection))throw Error('Unavailable tool slot '+key)
    for(const [key,id] of Object.entries(bindings.connectorBindings))if(!suggestions.connectors[key]?.includes(id))throw Error('Unavailable connector slot '+key)
    return this.command(requestId,['bind',id,computeFlowExecutionDigest(doc),bindings,scopeId??null],()=>{
      if(stableDigest(this.host.flows.getFlow(id))!==stableDigest(doc))throw Error('Flow changed while binding')
      this.host.store.put('flow-binding',id,{...bindings,state:'active',scopeId,digest:computeFlowExecutionDigest(doc)})
      return {flowId:id,bindingState:'active' as const}
    })
  }
  async dryRunWithFixtures(id:string,sampleId?:string){
    const doc=this.host.flows.getFlow(id),sample=sampleId?doc.fixtures.samples.find(s=>s.id===sampleId):doc.fixtures.samples[0]
    if(!sample)throw Error('Fixture not found')
    let run=await this.host.flows.startRun(id,sample.inputs,{mode:'fixture',sampleId:sample.id})
    while(run.state==='waiting_approval')run=await this.host.flows.approveStep(run.approvalId!,true)
    if((run.state==='passed')!==sample.expectedAssertionsPass || run.state==='passed' && sample.expectedOutputs!==undefined &&
      stableDigest(sample.expectedOutputs)!==stableDigest(run.output))throw Error('Fixture expectation failed')
    return run
  }
  exportFlow(id:string){
    const doc=this.host.flows.getFlow(id)
    return JSON.stringify(sealFlowDocument(doc,doc.status==='verified'),null,2)
  }
}
