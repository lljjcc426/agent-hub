import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from './store.ts'
import {FlowEngine,type FlowBindings} from './flow-engine.ts'
import {computeFlowExecutionDigest,sealFlowDocument,type FlowDocument} from './flow-contract.ts'
import {compileFlowDocument} from './flow-compiler.ts'
import type {NormalizedTrialTrace} from './flow-trace-extractor.ts'
import type {Runtime} from './runtime.ts'
import type {WorkOwner} from './work.ts'
import {stableDigest} from './sources.ts'
interface ShadowDiff {nodeId?:string;message:string;expectedDigest?:string;actualDigest?:string}
interface ReplayOptions{
  principal?:import('./model.ts').ModelRequest['principal']
  runtime:Partial<Pick<Runtime,'model'|'usage'|'toolConnections'>>;document:FlowDocument;trace:NormalizedTrialTrace
  originalInputs:Record<string,unknown>;owner?:WorkOwner;bindings:Pick<FlowBindings,'modelBindings'|'toolBindings'>
}
export async function runShadowReplay({runtime,document,trace,originalInputs,owner,bindings,principal}:ReplayOptions){
  const diffs:ShadowDiff[]=[],nodeReports:ReturnType<FlowEngine['stepDebug']>=[]
  const compiled=await compileFlowDocument(document)
  let sealedDocument:FlowDocument|undefined
  if(!compiled.ok)return {verified:false,sealedDocument,diffs:compiled.diagnostics,nodeReports}
  const dir=mkdtempSync(join(tmpdir(),'roppo-flow-replay-')),store=new Store(join(dir,'state.sqlite'))
  try{
    const engine=new FlowEngine({store,model:runtime.model,toolConnections:runtime.toolConnections,usage:runtime.usage})
    await engine.saveFlow(document)
    store.put('flow-binding',document.id,{...bindings,state:'active',digest:computeFlowExecutionDigest(document)})
    let run=await engine.startRun(document.id,originalInputs,{mode:'shadow',owner,principal})
    while(run.state==='waiting_approval')run=await engine.approveStep(run.approvalId!,true)
    nodeReports.push(...engine.stepDebug(run.runId))
    if(run.state!=='passed'){
      diffs.push({nodeId:nodeReports.find(s=>s.state==='failed')?.nodeId,message:run.error??run.state})
    }else{
      const expected=trace.steps.filter(s=>s.mode==='write')
      const actual=store.list<{shadow?:boolean;toolName:string;requestDigest:string;output:unknown}>('flow-command').filter(s=>s.shadow)
      for(const write of expected){
        const index=actual.findIndex(r=>r.toolName===write.name&&r.requestDigest===write.requestDigest&&stableDigest(r.output)===stableDigest(write.result))
        if(index<0)diffs.push({message:'Missing trial write: '+write.name,expectedDigest:write.requestDigest})
        else actual.splice(index,1)
      }
      for(const extra of actual)diffs.push({message:'Unexpected write: '+extra.toolName,actualDigest:extra.requestDigest})
      if(stableDigest(run.output)!==stableDigest(trace.outputs))diffs.push({message:'Terminal output differs',expectedDigest:stableDigest(trace.outputs),actualDigest:stableDigest(run.output)})
    }
    if(!diffs.length){
      const fixtures={samples:document.fixtures.samples.map(sample=>stableDigest(sample.inputs)!==stableDigest(originalInputs)?sample:{
        ...sample,recordedSteps:nodeReports.filter(s=>s.state==='passed'&&s.inputs!==undefined&&s.output!==undefined)
          .map(s=>({nodeId:s.nodeId,inputDigest:stableDigest(s.inputs),output:s.output})),
      })}
      const simulated=Object.values(document.requirements.toolSlots).some(slot=>slot.mode==='write'||slot.highRisk)
      sealedDocument=sealFlowDocument({...document,fixtures,provenance:{...document.provenance,replayVerifiedAt:new Date().toISOString()}},!simulated)
    }
  }catch(error){diffs.push({message:String(error)})}
  finally{store.close();rmSync(dir,{recursive:true,force:true})}
  return {verified:!!sealedDocument,sealedDocument,diffs,nodeReports}
}
