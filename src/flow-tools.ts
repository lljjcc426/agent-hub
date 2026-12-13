import {invokeWorkflowTool, workflowDefinitions, workflowHandlers, type WorkflowCaller} from '#roppo-harness'
import type {FlowEngine} from './flow-engine.ts'
import type {ToolSpec} from './model.ts'
import type {WorkOwner} from './work.ts'

export type {FlowBuildRequest} from '#roppo-harness'
export const flowSpecs = workflowDefinitions.map(tool => ({
  type:'function' as const, ...tool,
})) satisfies ToolSpec[]
export async function executeFlowTool(flows:FlowEngine,caller:WorkflowCaller<WorkOwner>,name:string,args:unknown) {
  const tool = workflowDefinitions.find(tool => tool.name === name)
  if (!tool) throw Error('Unknown flow tool')
  return invokeWorkflowTool(workflowHandlers(flows),tool.name,args,caller)
}
