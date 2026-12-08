import type { HarnessTool, Json, JsonObject, ToolContext } from '../contracts/index.js'
import {z} from 'zod'

const id=z.string().min(1)
const schemas={
  flow_list:z.strictObject({}),
  flow_build:z.strictObject({nlDescription:id,goalId:id.optional(),conversationId:id.optional(),traceSource:z.strictObject({kind:id,id}).optional(),runReplay:z.boolean().optional(),
    edit:z.strictObject({flowId:id,nodeId:id,action:z.enum(['insert_approval','add_condition']),when:z.strictObject({op:id,args:z.array(z.json())}).optional(),
      optionalInputs:z.record(id,z.record(id,z.json())).optional(),
      override:z.strictObject({source:id,inputBindings:z.record(id,z.json())}).optional()}).optional()}),
  flow_run:z.strictObject({flowId:id,inputs:z.record(z.string(),z.json())}),
  flow_inspect:z.strictObject({flowId:id,runId:id.optional()}),
}
type ToolName=keyof typeof schemas
const descriptions:Record<ToolName,string>={
  flow_list:'List active workflows available in the current scope, with their input schemas.',
  flow_build:'Build and save a workflow. To revise a canvas use edit with its flowId and nodeId. insert_approval inserts a gate. add_condition with when {op,args} alone gates execution. For an optional override with an existing default, supply optionalInputs (field name to JSON Schema), when, and override {inputBindings,source}. source is a JS body reading inputs and returning the original node output shape. The host runs the override on true and the original step otherwise, preserving downstream references. Returns a new draft.',
  flow_run:'Run an active workflow with structured inputs.',
  flow_inspect:'Inspect a scoped workflow or a run in this scope.',
}
export type WorkflowName = ToolName
export type FlowBuildRequest = z.infer<typeof schemas.flow_build>
export type WorkflowHandlers<C> = {
  [K in ToolName]?: (args: z.infer<(typeof schemas)[K]>, context: C) => Promise<Json>
}
export const workflowDefinitions = (Object.keys(schemas) as ToolName[]).map(name => {
  const writes = name === 'flow_run' || name === 'flow_build'
  return {
    name, description: descriptions[name],
    inputSchema: z.toJSONSchema(schemas[name], {target:'draft-7', io:'input'}) as JsonObject,
    effect: writes ? 'write' as const : 'read' as const,
    ...(writes ? {unmeteredInference:true as const} : {}),
  }
})

export async function invokeWorkflowTool<C, K extends ToolName>(
  handlers: WorkflowHandlers<C>, name: K, args: unknown, context: C,
): Promise<Json> {
  const handler = handlers[name]
  if (!handler) throw Error('Workflow tool unavailable')
  const parsed = schemas[name].parse(args) as z.infer<(typeof schemas)[K]>
  return handler(parsed, context)
}

export function createWorkflowTools(handlers: WorkflowHandlers<ToolContext>): HarnessTool[] {
  return workflowDefinitions.filter(tool => handlers[tool.name]).map(tool => ({
    ...tool,
    execute(args, context) {
      context.signal.throwIfAborted()
      return invokeWorkflowTool(handlers, tool.name, args, context)
    },
  }))
}

/** The embedding host owns persistence, trusted caller identity and model bindings. */
interface WorkflowStore<Owner> {
  activeFlows(scopeId:string): {
    id:string; name:string; description:string; version:string; status:string
    inputs:JsonObject; outputs:JsonObject; executionDigest:string
  }[]
  startRun(flowId:string, inputs:JsonObject, options:{owner?:Owner}): Promise<{
    runId:string; state:string; output?:unknown; approvalId?:string; error?:string
  }>
  getRun(id:string): {state:string; flowId:string; doc:{executionDigest:string}; options:{owner?:Owner}}
  stepDebug(id:string): {nodeId:string; state:string}[]
}
export interface WorkflowCaller<Owner> {scopeId:string;owner?:Owner;build?:(request:FlowBuildRequest)=>Promise<unknown>}

function scopedFlows<Owner extends {ticketId:string}>(flows:WorkflowStore<Owner>, caller:WorkflowCaller<Owner>) {
  if (!caller.scopeId) throw Error('Missing flow scope')
  return flows.activeFlows(caller.scopeId)
}

export function workflowHandlers<Owner extends {ticketId:string}>(flows:WorkflowStore<Owner>): WorkflowHandlers<WorkflowCaller<Owner>> {
  return {
    async flow_build(request, caller) {
      if (!caller.build) throw Error('Trial building unavailable on this channel')
      return await caller.build(request) as Json
    },
    async flow_list(_, caller) {
      return scopedFlows(flows,caller).map(({id,name,inputs,description}) => ({id,name,inputs,description})) as Json
    },
    async flow_run({flowId,inputs}, caller) {
      if (!scopedFlows(flows,caller).some(f => f.id === flowId)) throw Error('Workflow unavailable')
      const run = await flows.startRun(flowId,inputs,{owner:caller.owner})
      return {runId:run.runId,state:run.state,output:run.output,approvalId:run.approvalId,error:run.error} as Json
    },
    async flow_inspect({flowId,runId}, caller) {
      const doc = scopedFlows(flows,caller).find(f => f.id === flowId)
      if (!doc) throw Error('Workflow unavailable')
      if (runId) {
        const run = flows.getRun(runId)
        if (run.flowId !== doc.id || run.doc.executionDigest !== doc.executionDigest || run.options.owner?.ticketId !== caller.owner?.ticketId) throw Error('Run unavailable')
        return {runId,state:run.state,steps:flows.stepDebug(runId).map(({nodeId,state})=>({nodeId,state}))}
      }
      return {id:doc.id,name:doc.name,description:doc.description,version:doc.version,status:doc.status,inputs:doc.inputs,outputs:doc.outputs} as Json
    },
  }
}

/** Mount the shared operations in runHarness using this host's scope and grants. */
export function bindWorkflowTools<Owner extends {ticketId:string}>(
  store: WorkflowStore<Owner>,
  caller: (context: ToolContext) => WorkflowCaller<Owner>,
  granted: readonly WorkflowName[],
): HarnessTool[] {
  const handlers = workflowHandlers(store)
  return workflowDefinitions.filter(tool => granted.includes(tool.name)).map(tool => ({
    ...tool,
    execute(args, context) {
      context.signal.throwIfAborted()
      return invokeWorkflowTool(handlers, tool.name, args, caller(context))
    },
  }))
}
