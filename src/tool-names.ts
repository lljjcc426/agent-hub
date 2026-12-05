// Persisted grants, receipts and effect identities may predate the public tool names.
const names:Record<string,string> = {
  superagent_tools: 'connector_tool_search',
  superagent_tool: 'connector_tool_call',
  superagent_shell: 'workspace_shell',
  superagent_browser: 'browser_control',
  superagent_desktop: 'desktop_control',
  superagent_job: 'job_control',
  superagent_read: 'resource_read',
  superagent_artifact: 'artifact_capture',
  superagent_artifact_read: 'artifact_open',
  superagent_spawn: 'agent_spawn',
  superagent_ack: 'message_acknowledge',
  superagent_event: 'event_subscription',
  superagent_follow: 'thread_follow',
  superagent_knowledge: 'knowledge_lookup',
  superagent_memory: 'memory_search',
  superagent_plan: 'chat_plan_update',
  superagent_progress: 'task_progress_update',
  superagent_publish: 'draft_pr_publish',
  superagent_review: 'pr_review_respond',
  superagent_status: 'chat_status_update',
  superagent_workflow: 'issue_workflow',
}
const original = Object.fromEntries(Object.entries(names).map(([old,name])=>[name,old]))
export function currentToolName(name:string) { return Object.hasOwn(names,name) ? names[name]! : name }
export function storedToolIdentity(name:string) { return Object.hasOwn(original,name) ? original[name]! : name }
