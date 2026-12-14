import {toolParallelism} from './execution-limits.ts'
import {ToolDispatch as HarnessDispatch} from '#roppo-harness/dispatch'
import type {ToolResult} from './chat-permissions.ts'

export class ToolResourceUnavailable extends Error {}

export function failedRead(tool:string,error:unknown):ToolResult {
  const unavailable=error instanceof ToolResourceUnavailable
  return {success:false,contentItems:[{type:'inputText',text:JSON.stringify({
    status:unavailable?'resource_unavailable':'read_failed',tool,
    message:tool==='browser_control'&&error&&typeof error==='object'&&'code' in error&&error.code==='browser_session_required'?'Select the current session using its returned sessionId, then read its snapshot.':unavailable?'This receipt is unavailable. Use an exact resource reference returned by the host.':'The read returned no result. Check its arguments or continue with another authorized source.',
  })}]}
}

// These host tools only read scoped resources. Unclassified tools take the
// exclusive path, including externally advertised MCP tools and browser input.
export const toolDescriptionName = 'tool_describe'
const independentReads = new Set([
  toolDescriptionName, 'todo_read', 'tool_search', 'github__issue_get','direct_connector_read','web_search','web_read','tool_read', 'read_artifact', 'direct_list', 'direct_read', 'direct_search', 'direct_attachment', 'view_image', 'router_read', 'router_skill', 'resource_read', 'connector_tool_search', 'knowledge_lookup',
  'goal_evidence', 'review_file', 'review_directory', 'review_revision', 'orchestrator_eval_read', 'orchestrator_followup_read', 'backend_recall', 'github_read', 'chat_artifact_find',
])

export function isParallelRead(name: string): boolean {
  return independentReads.has(name)
}

// A failed observation has no external write to replay. Stateful readers still
// use the exclusive queue so a snapshot cannot overtake browser input.
export function isReadOnlyOperation(name:string,args?:unknown){
  if(name==='workspace_terminal' && typeof args==='object' && args!==null && 'action' in args)
    return args.action==='list'||args.action==='read'
  return isParallelRead(name)||(name==='browser_control'&&typeof args==='object'&&args!==null&&
    'action' in args&&args.action==='snapshot')
}

export class ToolDispatch extends HarnessDispatch {
  constructor(signal?: AbortSignal, concurrency = toolParallelism) { super(signal, concurrency) }
}
