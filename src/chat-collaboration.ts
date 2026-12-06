import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { collaborationTemplateSchema, type CollaborationTemplate } from '#roppo-harness'
import { stableDigest } from './sources.ts'
import type { Store } from './store.ts'

/** Keep the original lightweight starter available to existing users. */
const research: CollaborationTemplate = {
  id: 'research', version: '1.0.0', name: '科研协作', description: '组织资料研究、实验、审阅、论文写作和科研绘图，可按任务选择分工。',
  sharedInstructions: '遵循用户给出的目标、材料、授权和约束。记录数据与文件来源，区分实测、推断和待核实内容。需要核对问题时，可在授权范围内直接联系同级。',
  mainInstructions: '保持原始研究目标，把补充要求与已有结果衔接起来。简单问题可自行处理，需要协作时选择合适角色或创建临时助手。记录重要进展、阻塞和成果，按需复用原助手，整理可核查的交付。',
  todoMaintainer: 'main',
  roles: [
    {id:'researcher', name:'资料研究', description:'查找和核对研究依据，梳理证据缺口。', instructions:'从研究问题和已有材料出发，列出可追溯的来源、证据和限制。将关键发现与资料索引交给需要它们的角色。'},
    {id:'planner', name:'研究规划', description:'形成可审查的研究方案，厘清需要用户确认的实验。', instructions:'依据已有材料形成具体计划，写明问题、依据、方法、实验设计、资源和交付物。通过主聊天提交用户确认，已获授权的内容可继续。对确实依赖新确认的实验等待决定，同时标明其他可推进的工作。'},
    {id:'experimenter', name:'实验执行', description:'执行已授权实验，保存原始结果和复现条件。', instructions:'按获准的方法执行实验，记录配置、数据版本、原始结果和失败。可以派出辅助 Agent 分别跑实验、查错或核对统计。汇总他们的结果，区分观察、解释和待验证结论。'},
    {id:'reviewer', name:'验证审阅', description:'核对方法、统计和证据，指出可复现的问题。', instructions:'基于原始记录、实现及交付物实际检查。直接联系可寻址的相关角色，提供具体问题和修改建议；向主 Agent 回报已核实的结果、残留问题及依据。'},
    {id:'writer', name:'论文写作', description:'把经过核查的方法和结果整理成论文或报告。', instructions:'依据研究计划、真实结果及引用撰写可编辑章节，标记需核实的陈述。与绘图及实验角色核对图表编号、方法和数据版本，交付源文件和引用。'},
    {id:'illustrator', name:'科研绘图', description:'依照给定风格制作可编辑 SVG。', instructions:'根据实际方法或数据制作可编辑 SVG，优先采用用户提供的参考风格，标明图例、量纲和数据或材料版本。核对图文一致性，将 SVG 源文件和必要说明交给写作者。'},
  ],
}

interface SavedTemplate {owner:string; template:CollaborationTemplate}
const libraryKind = 'collaboration-template-library'
const sessionKind = 'chat-collaboration-template'
const key = (template:CollaborationTemplate) => template.id+'@'+template.version

// Load the full prompt set only when someone browses the catalog. Runs use their saved snapshot.
let researchV3: CollaborationTemplate | undefined
export function listCollaborationTemplates(store:Store, owner:string) {
  researchV3 ??= collaborationTemplateSchema.parse(JSON.parse(
    readFileSync(new URL('./collaboration-templates/research@3.0.0.json', import.meta.url), 'utf8'),
  ))
  const templates = new Map([[key(researchV3), researchV3], [key(research), research]])
  const rows = store.db.prepare("SELECT body FROM records WHERE kind=? AND json_extract(body,'$.owner')=? ORDER BY id").all(libraryKind,owner)
  for (const row of rows) {
    const {template} = JSON.parse(String(row.body)) as SavedTemplate
    templates.set(key(template),template)
  }
  return [...templates.values()]
}

export function saveCollaborationTemplate(store:Store, owner:string, template:CollaborationTemplate) {
  store.put(libraryKind,stableDigest([owner,template.id,template.version]),{owner,template} satisfies SavedTemplate)
}

interface CollaborationSession { template:CollaborationTemplate; todoMaintainerEpoch?:string }
export function currentCollaborationSession(store:Store, conversationId:string) {
  return store.get<CollaborationSession>(sessionKind,conversationId)
}

export function currentCollaborationTemplate(store:Store, conversationId:string) {
  return currentCollaborationSession(store,conversationId)?.template
}

export function setCollaborationTemplate(store:Store, conversationId:string, template:CollaborationTemplate|null) {
  store.atomic(()=>{
    if(!template){
      store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(sessionKind,conversationId)
      return
    }
    const previous=currentCollaborationSession(store,conversationId)
    // Editing instructions preserves the writer. Reassigning or reloading after unload starts a new tenure.
    const sameMaintainer=previous?.template.id===template.id && previous.template.todoMaintainer===template.todoMaintainer
    const todoMaintainerEpoch=sameMaintainer ? previous.todoMaintainerEpoch : randomUUID()
    store.put(sessionKind,conversationId,{conversationId,template,todoMaintainerEpoch})
  })
}

/** Read just the write assignment for permission checks; role prompts may be large. */
export function currentTodoAssignment(store:Store, conversationId:string) {
  return store.db.prepare("SELECT json_extract(body,'$.template.id') AS id,json_extract(body,'$.template.todoMaintainer') AS todoMaintainer,json_extract(body,'$.todoMaintainerEpoch') AS epoch FROM records WHERE kind=? AND id=?")
    .get(sessionKind,conversationId) as {id:string;todoMaintainer:string;epoch:string|null}|undefined
}

export function todoAssignmentKey(template:Pick<CollaborationTemplate,'id'|'todoMaintainer'>, epoch:string|undefined) {
  return epoch ?? JSON.stringify([template.id,template.todoMaintainer])
}

export function collaborationBadge(store:Store, conversationId:string) {
  return store.db.prepare("SELECT json_extract(body,'$.template.id') AS id,json_extract(body,'$.template.version') AS version,json_extract(body,'$.template.name') AS name FROM records WHERE kind=? AND id=?")
    .get(sessionKind,conversationId) as {id:string;version:string;name:string}|undefined
}
