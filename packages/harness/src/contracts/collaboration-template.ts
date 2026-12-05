import { z } from 'zod'

export const collaborationEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/, 'Use a lowercase identifier')
const text = (limit: number) => z.string().trim().min(1).max(limit)
const references = (limit: number, length: number) => z.array(text(length)).max(limit)
  .refine(items => new Set(items).size === items.length, 'Duplicate reference')

export const collaborationRoleSchema = z.object({
  id: id.refine(value => value !== 'main', 'main identifies the conversation agent'),
  name: text(100), description: text(400), instructions: text(32000),
  backendId: text(128).optional(), model: text(240).optional(), effort: z.enum(collaborationEfforts).optional(),
  tools: references(64, 128).optional(), skills: references(16, 256).optional(),
}).strict()

export const collaborationTemplateSchema = z.object({
  id, version: z.string().max(64).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[a-zA-Z0-9.-]+)?$/),
  name: text(100), description: text(1000),
  sharedInstructions: z.string().trim().max(32000), mainInstructions: z.string().trim().max(32000),
  roles: z.array(collaborationRoleSchema).max(32), todoMaintainer: id.default('main'),
}).strict().superRefine((template, ctx) => {
  const ids = new Set(template.roles.map(role => role.id))
  if (ids.size !== template.roles.length) ctx.addIssue({code:'custom', path:['roles'], message:'Duplicate role ID'})
  if (template.todoMaintainer !== 'main' && !ids.has(template.todoMaintainer))
    ctx.addIssue({code:'custom', path:['todoMaintainer'], message:'Unknown Todo maintainer'})
  if (new TextEncoder().encode(JSON.stringify(template)).byteLength > 128000)
    ctx.addIssue({code:'custom', message:'Template exceeds 128000 bytes'})
})

export type CollaborationRole = z.infer<typeof collaborationRoleSchema>
export type CollaborationTemplate = z.infer<typeof collaborationTemplateSchema>

export function collaborationDirectory(template: CollaborationTemplate): string {
  return template.roles.map(role => `${role.id}: ${role.name} — ${role.description}`).join('\n')
}

export function collaborationRoleInstructions(template: CollaborationTemplate, role: CollaborationRole): string {
  return [template.sharedInstructions, role.instructions].filter(Boolean).join('\n')
}
