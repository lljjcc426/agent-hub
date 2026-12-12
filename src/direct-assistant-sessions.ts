import { stableDigest } from './sources.ts'
import type { TeamNode, TeamTemplate } from './direct-team-template.ts'
import type { Store } from './store.ts'
import type { WorkItem } from './work.ts'
import type { WorkerTemplate } from './worker-templates.ts'
import type { SelectedChatSkill } from './chat-skills.ts'

export type AssistantProfile = Pick<WorkerTemplate,'backendId'|'model'|'effort'|'tools'|'skills'>
export interface AssistantRole extends AssistantProfile {
  preferredEffort?: TeamNode['preferredEffort']
  id: string
  digest: string
  instructions: string
  loadedSkills?: SelectedChatSkill[]
}

export function teamNode(template: TeamTemplate | undefined, path: string[] | undefined): TeamNode | undefined {
  if (!template || !path) return
  let node=template.root
  for (const id of path) {
    const child=node.children.find(role=>role.id===id)
    if(!child)throw Error('Team member no longer exists')
    node=child
  }
  return node
}

export function assistantIdentity(item: WorkItem) { return item.assistantId ?? item.id }

// The durable identity belongs to the conversation. Each activation keeps its own
// job, approval receipts, change set and usage. History deletion removes these rows.
export class DirectAssistantSessions {
  constructor(private store: Store) {
    store.db.exec("CREATE INDEX IF NOT EXISTS work_assistant_identity ON records(coalesce(json_extract(body,'$.assistantId'),id)) WHERE kind='work'")
  }
  team(conversationId: string) {
    const saved=this.store.get<{template:TeamTemplate}>('direct-team-template',conversationId)
    if (!saved?.template) throw Error('The conversation team template is unavailable')
    return saved.template
  }
  // Standby roles cost no work items or model calls. Materialize the slot only
  // on first contact; two instances of the same parent role have distinct slots.
  standby(conversationId: string, parent: string | undefined, role: string) {
    const id=stableDigest(['standby',conversationId,parent ?? null,role])
    return { id, assistantId:this.store.get<{assistantId:string}>('direct-team-slot',id)?.assistantId }
  }
  bindStandby(id: string, conversationId: string, item: WorkItem) {
    const old = this.store.get<{assistantId:string}>('direct-team-slot',id)
    const assistantId=assistantIdentity(item)
    if(old && old.assistantId!==assistantId) throw Error('This team member just started. Retry the message by role ID.')
    this.store.put('direct-team-slot',id,{conversationId,assistantId,runId:item.assignmentId})
  }
  roles(node?: TeamNode) {
    const rows=this.store.db.prepare(`
      SELECT id,json_extract(body,'$.manifest.label') AS label FROM records
      WHERE kind='worker-template' AND json_extract(body,'$.removedAt') IS NULL ORDER BY rowid
    `).all()
    return [...(node?.children.map(child=>({id:child.id,label:child.description})) ?? []),
      ...rows.map(row=>({id:String(row.id),label:String(row.label)}))]
  }
  parent(item: WorkItem) {
    if (item.assistantParentId) return item.assistantParentId
    if (!item.agentId) return undefined
    const parent = this.store.get<WorkItem>('work', item.agentId)
    return parent && assistantIdentity(parent)
  }
  latest(session: string, id: string) {
    id=this.store.get<WorkItem>('work',id)?.assistantId ?? id
    const row = this.store.db.prepare(`
      SELECT w.body FROM records w JOIN records r
        ON r.kind='chat-run' AND r.id=json_extract(w.body,'$.assignmentId')
      WHERE w.kind='work' AND json_extract(w.body,'$.kind')='agent'
        AND coalesce(json_extract(w.body,'$.assistantId'),w.id)=?
        AND json_extract(r.body,'$.conversationId')=? ORDER BY w.rowid DESC LIMIT 1
    `).get(id,session)
    return row ? JSON.parse(String(row.body)) as WorkItem : undefined
  }
  recent(session: string, parent?: string, limit=4, offset=0) {
    const rows = this.store.db.prepare(`
      SELECT coalesce(json_extract(w.body,'$.assistantId'),w.id) AS id,
        json_extract(w.body,'$.prompt') ->> '$.template.id' AS role,
        json_extract(w.body,'$.state') AS state
      FROM records w
      LEFT JOIN records p ON p.kind='work' AND p.id=json_extract(w.body,'$.agentId')
      WHERE w.kind='work' AND json_extract(w.body,'$.kind')='agent' AND json_valid(json_extract(w.body,'$.prompt'))
        AND json_extract(w.body,'$.ticketId') IN (SELECT 'direct:'||id FROM records WHERE kind='chat-run' AND json_extract(body,'$.conversationId')=?) AND coalesce(json_extract(w.body,'$.assistantParentId'),json_extract(p.body,'$.assistantId'),p.id) IS ?
      GROUP BY coalesce(json_extract(w.body,'$.assistantId'),w.id) ORDER BY max(w.rowid) DESC LIMIT ? OFFSET ?
    `).all(session,parent ?? null,limit,offset)
    return rows.map(row=>({id:String(row.id),...(row.role && {role:String(row.role)}),state:String(row.state)}))
  }
}

export function intersectTools(parent: readonly string[] | undefined, selected: readonly string[] | undefined) {
  if (!parent) return selected && [...selected]
  return selected ? selected.filter(name => parent.includes(name)) : [...parent]
}
