import {z} from 'zod'
import type {FlowEngine} from './flow-engine.ts'
import type {ToolSpec} from './model.ts'
import type {WorkOwner} from './work.ts'

const id=z.string().min(1)
const schemas={
  flow_list:z.strictObject({}),
  flow_build:z.strictObject({nlDescription:id,goalId:id.optional(),conversationId:id.optional(),traceSource:z.strictObject({kind:id,id}).optional(),runReplay:z.boolean().optional()}),
  flow_run:z.strictObject({flowId:id,inputs:z.record(z.string(),z.json())}),
  flow_inspect:z.strictObject({flowId:id,runId:id.optional()}),
}
type ToolName=keyof typeof schemas
const descriptions:Record<ToolName,string>={
  flow_list:'List active workflows available in the current scope, with their input schemas.',
  flow_build:'Build and save a workflow from a natural-language description, optionally using an accepted trial in this scope.',
  flow_run:'Run an active workflow with structured inputs.',
  flow_inspect:'Inspect a scoped workflow or a run in this scope.',
}
export const flowSpecs:ToolSpec[]=(Object.keys(schemas) as ToolName[]).map(name=>({
  type:'function',name,description:descriptions[name],inputSchema:z.toJSONSchema(schemas[name],{target:'draft-7',io:'input'}),
}))
export type FlowBuildRequest=z.infer<typeof schemas.flow_build>
interface Caller {scopeId:string;owner?:WorkOwner;build?:(request:FlowBuildRequest)=>Promise<unknown>}
export async function executeFlowTool(flows:FlowEngine,caller:Caller,name:string,args:unknown){
  if(name==='flow_build'){
    const request=schemas.flow_build.parse(args)
    if(!caller.build)throw Error('Trial building unavailable on this channel')
    return caller.build(request)
  }
  if(!caller.scopeId)throw Error('Missing flow scope')
  const active=flows.activeFlows(caller.scopeId)
  if(name==='flow_list'){
    schemas.flow_list.parse(args)
    return active.map(({id,name,inputs,description})=>({id,name,inputs,description}))
  }
  if(name==='flow_run'){
    const {flowId,inputs}=schemas.flow_run.parse(args)
    if(!active.some(f=>f.id===flowId))throw Error('Workflow unavailable')
    const run=await flows.startRun(flowId,inputs,{owner:caller.owner})
    return {runId:run.runId,state:run.state,output:run.output,approvalId:run.approvalId,error:run.error}
  }
  if(name==='flow_inspect'){
    const {flowId,runId}=schemas.flow_inspect.parse(args),doc=active.find(f=>f.id===flowId)
    if(!doc)throw Error('Workflow unavailable')
    if(runId){
      const run=flows.getRun(runId)
      if(run.flowId!==doc.id||run.doc.executionDigest!==doc.executionDigest||run.options.owner?.ticketId!==caller.owner?.ticketId)throw Error('Run unavailable')
      return {runId,state:run.state,steps:flows.stepDebug(runId).map(s=>({nodeId:s.nodeId,state:s.state}))}
    }
    return {id:doc.id,name:doc.name,description:doc.description,version:doc.version,status:doc.status,inputs:doc.inputs,outputs:doc.outputs}
  }
  throw Error('Unknown flow tool')
}
