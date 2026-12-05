import { collaborationDirectory, collaborationRoleInstructions, ToolNotExecutedError, type CollaborationTemplate } from '#roppo-harness'
import type { CapabilityLibrary } from './capability-library.ts'
import type { ChatConversation } from './chat.ts'
import { currentCollaborationSession, currentTodoAssignment, todoAssignmentKey } from './chat-collaboration.ts'
import { canWriteChatTodo, chatTodoTools, invokeChatTodo, readChatTodo } from './chat-todo.ts'
import type { AssistantRole } from './direct-assistant-sessions.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import { currentToolName } from './tool-names.ts'
import type { TemplateEntry } from './worker-templates.ts'

type TodoAssignment = Pick<CollaborationTemplate,'id'|'todoMaintainer'>

export const collaborationGuidance = 'Use the current collaborationTemplate with the existing conversation and user constraints. Preserve the original goal and earlier results when handling updates or status questions. Select roles as needed, continue an existing assistant by ID, delegate an ad hoc assignment, or work yourself using the tools offered. The designated maintainer records meaningful changes in the shared Todo. Its labels describe progress and never authorize or gate work.'

export function mainCollaborationInput(template:CollaborationTemplate) {
  return {id:template.id,version:template.version,name:template.name,sharedInstructions:template.sharedInstructions,
    mainInstructions:template.mainInstructions,todoMaintainer:template.todoMaintainer}
}

/** Resolve only an activated role. An installed template is never itself a grant. */
export class DirectCollaboration {
  constructor(private host:Runtime, private skills:CapabilityLibrary) {}

  dispatch(conversation:string, offered:CollaborationTemplate|undefined, tasks:readonly {template?:string}[]) {
    const session=currentCollaborationSession(this.host.store,conversation)
    for(const task of tasks){
      if(!task.template)continue
      if(session && !session.template.roles.some(role=>role.id===task.template))
        throw new ToolNotExecutedError('Role '+task.template+' is unavailable. Current roles: '+(collaborationDirectory(session.template) || '(none)')+'. Omit template for an ad hoc assistant.')
      if(!session && offered)
        throw new ToolNotExecutedError('The collaboration template was unloaded. Omit template for an ad hoc assistant.')
    }
    return session
  }

  private skill(conversation:ChatConversation, key:string) {
    return this.skills.roleSkill(this.host,this.host.endpoint ?? 'http://127.0.0.1:'+this.host.config.port,conversation.project,key)
  }

  private checkBackend(conversation:ChatConversation, role:AssistantRole) {
    if(!role.backendId)return
    const available=this.host.chat.directModels(conversation.id,conversation.owner).some(model=>model.backend===role.backendId)
    const readiness=this.host.chat.readiness('direct',{backendId:role.backendId,model:role.model})
    if(!available || !readiness.ready)
      throw Error('Backend unavailable to role '+role.id+': '+role.backendId+'. Choose another role or delegate without template.')
    if(role.effort && this.host.config.backends[role.backendId]?.kind==='gemini')
      throw Error('Role '+role.id+' cannot set per-request effort on this Gemini connection.')
  }

  async resolve(conversation:ChatConversation, template:CollaborationTemplate|undefined, id:string):Promise<AssistantRole> {
    let role:AssistantRole
    if(template){
      const selected=template.roles.find(r=>r.id===id)
      if(!selected)throw Error('unknown_template: Choose a role from the current conversation or omit template for an ad hoc assistant.')
      role={id,collaboration:{id:template.id,version:template.version},digest:stableDigest([template.id,template.version,template.sharedInstructions,selected]),
        instructions:collaborationRoleInstructions(template,selected),backendId:selected.backendId,model:selected.model,effort:selected.effort,
        skills:selected.skills,tools:selected.tools?.map(currentToolName)}
      this.checkBackend(conversation,role)
    }else{
      const entry=this.host.store.get<TemplateEntry>('worker-template',id)
      if(!entry || entry.removedAt)throw Error('unknown_template: Omit template for the default assistant, or use an installed ID from assistantTemplates.')
      const {digest,instructions,backendId,model,effort,tools,skills}=entry.manifest
      role={id,digest,instructions,backendId,model,effort,tools,skills}
    }
    if(role.skills?.length){
      const entries=await Promise.all(role.skills.map(async key=>({key,skill:await this.skill(conversation,key)})))
      const missing=entries.filter(entry=>!entry.skill).map(entry=>entry.key)
      if(missing.length && !role.collaboration)throw Error('Role skill is unavailable: '+missing[0])
      if(missing.length)role.missingSkills=missing
      role.loadedSkills=entries.flatMap(entry=>entry.skill?[entry.skill]:[])
    }
    return role
  }

  async checkRetained(conversation:ChatConversation, role:AssistantRole) {
    if(!role.collaboration){
      const entry=this.host.store.get<TemplateEntry>('worker-template',role.id)
      if(!entry || entry.removedAt || entry.manifest.digest!==role.digest)throw Error('Assistant role or skill has changed')
    }else this.checkBackend(conversation,role)
    // The retained thread contains the original skill text. Reject continuation if its access changed.
    const keys=role.skills?.filter(key=>!role.missingSkills?.includes(key)) ?? []
    const loaded=await Promise.all(keys.map(key=>this.skill(conversation,key)))
    if(stableDigest(loaded)!==stableDigest(role.loadedSkills ?? []))throw Error('Assistant role or skill has changed')
  }

  private todoActor(template:TodoAssignment|undefined, epoch:string|undefined, id:string, role?:AssistantRole) {
    if(id==='main')return {id,canWrite:!template || template.todoMaintainer==='main'}
    return {id,canWrite:!!template && role?.collaboration?.id===template.id && role.id===template.todoMaintainer,
      maintainerKey:template && todoAssignmentKey(template,epoch)}
  }

  private currentActor(conversation:string, template:TodoAssignment|undefined, epoch:string|undefined, id:string, role?:AssistantRole) {
    const current=currentTodoAssignment(this.host.store,conversation)
    const activeEpoch=current?.epoch ?? undefined
    const actor=this.todoActor(current,activeEpoch,id,role)
    actor.canWrite &&= this.todoActor(template,epoch,id,role).canWrite &&
      (id==='main' || epoch===activeEpoch)
    return actor
  }

  todoTools(conversation:string, template:TodoAssignment|undefined, epoch:string|undefined, id='main', role?:AssistantRole) {
    if(!template && readChatTodo(this.host.store,conversation).version===0)return []
    const actor=this.currentActor(conversation,template,epoch,id,role)
    return chatTodoTools(canWriteChatTodo(this.host.store,conversation,actor))
  }

  todo(conversation:string, template:TodoAssignment|undefined, epoch:string|undefined, id:string, role:AssistantRole|undefined, name:string, args:unknown) {
    const actor=()=>this.currentActor(conversation,template,epoch,id,role)
    return invokeChatTodo(this.host.store,conversation,actor,name,args)
  }
}
