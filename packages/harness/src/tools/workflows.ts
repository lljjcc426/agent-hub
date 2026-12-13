import type { HarnessTool, Json, JsonObject, ToolContext } from '../contracts/index.js'
import {z} from 'zod'
import {ToolNotExecutedError} from '../contracts/errors.js'

const id=z.string().min(1)
const object=z.record(z.string(),z.json())
const sample={sampleInputs:object.optional(),expectedOutput:z.json().optional()}
const target={nodeId:id,annotationNumber:z.number().int().positive().optional()}
const nodeEdit=z.strictObject({...target,action:z.enum(['insert_approval','add_condition','update_condition','update_node']),
  position:z.enum(['before','after']).optional(),reworkOnce:z.boolean().optional(),
  caseIndex:z.number().int().nonnegative().optional(),when:z.strictObject({op:id,args:z.array(z.json())}).optional(),
  settings:object.optional(),nodeTitle:id.optional(),
  override:z.strictObject({source:id,inputBindings:object}).optional()})
const optionalInputs=z.record(id,object).optional()
const workflowEdit=z.union([
  nodeEdit.extend({flowId:id,optionalInputs,...sample}),
  z.strictObject({action:z.literal('patch'),flowId:id,optionalInputs,...sample,
    changes:z.array(z.union([
      nodeEdit,
      z.strictObject({...target,action:z.literal('replace_node'),block:object,nodeTitle:id.optional()}),
    ])).min(1),
    document:z.strictObject({name:id.optional(),description:z.string().optional(),inputs:object.optional(),
      outputs:object.optional(),outputBindings:object.optional(),requirements:object.optional(),
      nodeTitles:z.record(id,id).optional()}).optional(),
  }),
])
const schemas={
  flow_list:z.strictObject({}),
  flow_build:z.strictObject({nlDescription:id,goalId:id.optional(),conversationId:id.optional(),traceSource:z.strictObject({kind:id,id}).optional(),runReplay:z.boolean().optional(),replacesFlowId:id.optional(),referenceFlowId:id.optional(),
    edit:workflowEdit.optional()}),
  flow_run:z.strictObject({flowId:id,inputs:z.record(z.string(),z.json())}),
  flow_inspect:z.strictObject({flowId:id,runId:id.optional()}),
}
type ToolName=keyof typeof schemas
const descriptions:Record<ToolName,string>={
  flow_list:'Find saved workflows by names or descriptions across conversations. For "this workflow", use the conversation context and savedInThisChat clues. In chat, results are newest first. Use the matching ID to inspect, edit, reference or run.',
  flow_build:'Build, test and save a workflow. To modify a saved workflow, resolve it from the chat or flow_list, inspect its graph, then submit edit. For one node use edit with flowId, nodeId and action. For multiple changes or a structural change use edit:{flowId,action:"patch",changes:[{nodeId,action,...}]}. In a patch, replace_node takes block, a complete replacement for just that node or subtree with the same id and any new children. Use it to split a step, add stages, or define approval and rework branches. Keep existing nodes and references wherever possible. Only include changed workflow-level fields in edit.document. For numbered edits attach annotationNumber to each affected node change. update_node takes settings with complete changed field values (such as source or instructions) or nodeTitle. update_condition takes when and optional caseIndex. For review after a step use insert_approval with position:"after". Set reworkOnce:true on an LLM step to review the original result, revise only that step on rejection, review once more, stop on second rejection and pass accepted content downstream. Use one patch for multiple reviews. Omitted position means before the step. add_condition takes when {op,args}; for an optional override also provide edit.optionalInputs and override {inputBindings,source}. Include edit.sampleInputs exercising the change and edit.expectedOutput when deterministic. The host applies edits together to the saved definition and validates the revised version. Use referenceFlowId to build an independent workflow based on a saved one. Report the tool receipt and verification status.',
  flow_run:'Run a saved workflow. Use exact input keys from the build receipt, flow_list or flow_inspect. Map the user’s values to those keys. A waiting_approval result is a pending real run. Never repeat it to simulate a decision.',
  flow_inspect:'Read the saved workflow graph using an ID from flow_list or the conversation. Supply runId to inspect a previous run.',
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
  const parsed = schemas[name].safeParse(args)
  if (!parsed.success) throw new ToolNotExecutedError(z.prettifyError(parsed.error))
  return handler(parsed.data as z.infer<(typeof schemas)[K]>, context)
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
