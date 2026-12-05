import type { ExecutionLog } from './journal.js'
import type { ModelProvider, RunOptions } from '../contracts/index.js'
import {
  collaborationDirectory, collaborationTemplateSchema,
  type CollaborationRole, type CollaborationTemplate,
} from '../contracts/collaboration-template.js'

/** A provider/Skill reference is data until the embedding host resolves it under its own authority. */
export interface CollaborationBinding {
  template: CollaborationTemplate
  resolveProvider?(role: CollaborationRole): ModelProvider | undefined
  resolveSkill?(reference: string, role: CollaborationRole): string | undefined
}

export function bindCollaboration(options: RunOptions, binding: CollaborationBinding): RunOptions {
  const template = collaborationTemplateSchema.parse(binding.template)
  const roles = new Map(Object.entries(options.roles ?? {}))
  for (const role of template.roles) {
    const configured = roles.get(role.id)
    const tools = configured?.tools && role.tools ? role.tools.filter(name => configured.tools!.includes(name))
      : role.tools ?? configured?.tools
    roles.set(role.id,{...configured,tools})
  }
  const delegation=options.allowDelegation===true && options.limits?.maxChildren!==0 && options.limits?.maxDepth!==0
  return {...options, collaboration:{...binding,template}, roles:Object.fromEntries(roles), instructions:[
    options.instructions, template.name+' ('+template.id+'@'+template.version+')', template.sharedInstructions,
    template.mainInstructions, delegation && collaborationDirectory(template),
    delegation && roles.size>0 && 'Choose named roles with tasks[].role when useful. Omit role for an ad hoc assistant. Simple tasks may be handled directly.',
  ].filter(Boolean).join('\n')}
}

/** Resolve an optional backend only for a task that will actually run. Never substitute another model. */
export function collaborationProvider(binding: CollaborationBinding | undefined, role: CollaborationRole | undefined, fallback: ModelProvider) {
  if (!binding || !role || !(role.backendId || role.model || role.effort)) return fallback
  try { return binding.resolveProvider?.(role) } catch { return undefined }
}

/** Bind only this assistant's Skills. Recovery cannot restore instructions for a revoked Skill. */
export function collaborationSkillInstructions(binding: CollaborationBinding | undefined, role: CollaborationRole | undefined,
  task: string, log: ExecutionLog) {
  if (!binding || !role?.skills?.length) return undefined
  const key = 'collaboration-skills/' + task
  const current = role.skills.map(ref => {
    try { return binding.resolveSkill?.(ref,role) || null } catch { return null }
  })
  const saved = log.read(key)?.contents as (string|null)[] | undefined
  if (!saved) log.commit(key,{contents:current})
  const contents = saved ?? current
  const missing = role.skills.filter((_,index) => !contents[index] || !current[index])
  return [...contents.filter((text,index) => text && current[index]),
    missing.length ? 'Unavailable Skills: '+missing.join(', ') : undefined].filter(Boolean).join('\n')
}
