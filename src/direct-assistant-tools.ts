import { restriction } from './direct-execution-policy.ts'
import { z } from 'zod'
import type { ToolSpec } from './model.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { absoluteFilePath } from './local-files.ts'
import { delegatedRead, directDelegatedRead, modelReadArguments, webReadTools } from './connector-read-grants.ts'
import { maxSubagents } from './execution-limits.ts'
import { checkpointDescription, reportCheckpointInput, type JsonObject } from '#roppo-harness'
export { reportCheckpointInput } from '#roppo-harness'

export const pathInput = z.string().refine(validRetainedPath,
  'Choose a relative workspace path: no leading "/" or trailing "/", and no empty, "." or ".." segments. Absolute paths outside the workspace are not accepted here.')

export function spec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  return { type: 'function', name, description, inputSchema }
}
export const delegateInput = z
  .object({
    tasks: z
      .array(
        z
          .object({
            task: z.string().trim().min(1).max(8000).describe('Assignment and desired result.'),
            name: z.string().trim().min(1).max(48).optional().describe('Assistant name chosen by the parent.'),
            title: z.string().trim().min(1).max(80).optional().describe('Short title for the assigned task.'),
            template: z.string().max(130).optional(),
            continueFrom: z.string().uuid().optional().describe('Replace your child on the same issue. Use its job ID to reuse evidence and remaining steps.'),
            workKey: z.string().trim().min(1).max(64).optional().describe('Stable issue key for related assignments. Reuse it when checking an unresolved question.'),
            stepBudget: z.number().int().min(2).max(256).optional().describe('Optional shared step ceiling for a new issue, including descendants and replacements.'),
            reserveForHandoff: z.number().int().min(1).max(255).optional().describe('Steps held for a replacement. The original assistant, its follow-ups and descendants cannot spend them.'),
            fork: z.literal(true).optional().describe('Inherit parent history and role. Omit when selecting a template.'),
            todoId: z.string().trim().min(1).max(64).optional().describe('Optional checklist item ID.'),
            parentTodoId: z.string().trim().min(1).max(64).optional(),
            key: z.string().trim().min(1).max(64).optional(),
            after: z.array(z.string().trim().min(1).max(64)).max(maxSubagents - 1).optional(),
            connectorReads:z.array(directDelegatedRead).max(8).optional(),
            requires: z.array(z.enum(webReadTools)).min(1).max(2).optional()
              .describe('Required web tools. The host binds them from the parent grant.'),
            browser: z.boolean().optional().describe('Inherit browser access in an isolated Space. Set false to disable.'),
            restrictions: z.array(restriction).max(4).optional().describe('Additional limits inherited by all descendants.'),
            tools: z.array(z.string().trim().min(1).max(128)).max(128).optional().describe('Optional tool allowlist intersected with parent and role.'),
            startingPaths: z.array(pathInput).max(24).optional().describe('Starting points for project discovery.'),
            files: z.array(pathInput).max(24).optional().describe('Exact snapshots. Exclusive with startingPaths.'),
            sharedWord: absoluteFilePath.optional().describe('Exact absolute path returned by word_create_copy. Grants only Word reads and edits on that shared copy.'),
            localFileAccess: z.boolean().optional().describe('Defaults to the parent grant on project tasks. Set false for workspace-only reads.'),
            workspaceTask: z.enum(['explore','execute']).optional().describe('Explore read-only, or execute in a private writable copy. Omit files for project builds and tests.'),
            commands: z.boolean().optional().describe('Set false to withhold commands or true to require a shell before dispatch.'),
            createFiles: z.array(pathInput).max(24).optional(),
            proposeEdits: z.boolean().default(false)
          })
          .strict()
      )
      .min(1)
      .max(maxSubagents),
    background: z.boolean().default(false),
    wakeOnCompletion: z.literal(true).optional(),
    readers: z.number().int().min(2).max(maxSubagents).optional()
  })
  .strict()
// Keep an object at the schema root for providers that reject top-level unions.
const messageFields = z.strictObject({
  history: z.enum(['focused','full']).optional().describe('Resuming a child: focus on indexed evidence or keep full web history for close reading.'),
  scope: z.literal('peer').optional(),
  question: z.literal(true).optional(),
  replyTo: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  id: z.union([z.string().uuid(),z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)]).optional(),
  parentTodoId: z.string().trim().min(1).max(64).optional(),
  message: z.string().trim().min(1).max(8000).optional(),
  list: z.literal(true).optional(),
  offset: z.number().int().nonnegative().optional(),
})
export const messageInput=messageFields.transform((args,ctx)=>{
  if (args.list && !args.history && !args.parentTodoId && !args.id && !args.message && !args.question && !args.replyTo) return {list:true as const,scope:args.scope,offset:args.offset ?? 0}
  if (!args.list && (!args.history || !args.scope) && args.id && args.message && args.offset===undefined && ((!args.question && !args.replyTo) || args.scope==='peer' && !(args.question && args.replyTo)))
    return {id:args.id,message:args.message,history:args.history,scope:args.scope,question:args.question,replyTo:args.replyTo,parentTodoId:args.parentTodoId}
  ctx.addIssue({code:'custom',message:'Supply id and message, or list=true and an optional offset.'})
  return z.NEVER
})
const standardMessage=messageFields.omit({parentTodoId:true}).extend({id:z.string().uuid().optional()})
const rootMessage='Continue a previous child by id and message, or list your children with list=true.'
const peerMessage='Message a teammate with scope=peer, id and message. Add question=true for an answer or replyTo for the answer to a question. list=true with scope=peer lists teammates. Omit scope for your child. A plain message to an exact active sibling ID also routes to that peer.'
const teamMessage=' A direct role ID wakes its standby member. Use an instance ID for a specific child.'
const rootOnly={scope:true,replyTo:true,question:true} as const
export const messageTool=spec('assistant_message',rootMessage,standardMessage.omit(rootOnly))
export const peerTool=spec('assistant_message',peerMessage,standardMessage)
export const teamMessageTool=spec('assistant_message',rootMessage+teamMessage,messageFields.omit(rootOnly))
export const teamPeerTool=spec('assistant_message',peerMessage+teamMessage,messageFields)
export const boardInput=z.strictObject({since:z.number().int().nonnegative().optional()})
export const boardTool=spec('team_status','Read team stages, blockers and deliverable references. Pass the last cursor as since for changes only.',boardInput)
export const planReads=new Set(['direct_list','direct_read','direct_search','direct_attachment','view_image','resource_read','direct_delegate','assistant_message','assistant_progress','report_checkpoint','team_status'])
export const reportCheckpointTool=spec('report_checkpoint',checkpointDescription,reportCheckpointInput)
export const delegateFilesHint = 'Use "files": [] if the task needs no workspace files.'
interface ParentGrant {project?:boolean;localFileAccess?:boolean;writable:boolean;proposals:boolean}
export function delegateTool(templates: readonly { id: string }[], connectors=false, parent?:ParentGrant, planning=false, sharedWordAvailable=false, assistantReads=false, team:boolean|'staged'=false, egoBrowser=false) {
  const task=delegateInput.shape.tasks.element.shape
  const {template:_template,todoId,parentTodoId,connectorReads,requires,browser,commands,startingPaths,localFileAccess,createFiles,workspaceTask,proposeEdits,sharedWord,...common}=task
  const reads = assistantReads
    ? connectorReads.describe('Use a fixed arguments object or arguments="assistant" for a listed tool the child can call with its own arguments.')
    : z.array(delegatedRead).max(8).optional()
  const fields={
    ...common,
    ...((!parent || parent.project) && {startingPaths}),
    ...(!planning && {
      todoId, ...(team && {parentTodoId}),
      ...(egoBrowser && {browser}),
      commands,
      ...(!parent && sharedWordAvailable && {sharedWord}),
      ...((!parent || parent.localFileAccess) && {localFileAccess}),
      ...((!parent || parent.writable) && {workspaceTask}),
      ...((!parent || parent.proposals) && {createFiles,proposeEdits}),
      ...(connectors && { connectorReads:reads, ...(assistantReads && {requires}) }),
    }),
  }
  const selected = z.strictObject({
    ...fields,
    ...(templates.length && { template: z.enum(templates.map(role => role.id)).optional() }),
  })
  const available=connectors ? delegateInput : delegateInput.omit({readers:true})
  const envelope = parent || planning ? available.omit({wakeOnCompletion:true}) : available
  const description = planning
    ? 'Delegate read-only research. Omit files to explore, or specify permitted snapshots.'
    : 'Start up to '+maxSubagents+' assistants from the tasks array. Use "files": [] for work without files. '
      + (team==='staged' ? 'Use one task per stage with its template and parentTodoId. Omit readers for stages. For additional helpers omit both role fields. ' : '')
      + (parent ? '' : 'Use wakeOnCompletion only with background=true. ')
      + (assistantReads ? 'Omit connectorReads to inherit permitted web reads even with files=[]. Use tasks[i].requires for a required subset. Explicit connectorReads replaces defaults. ' : '')
      + (connectors ? 'For readers=N supply just one connector-only task. ' : '')
      + (egoBrowser ? 'Browser Spaces are isolated. Set browser=false to disable. ' : '')
      + (planning ? '' : 'Project tasks inherit execution permissions. Narrow with workspaceTask=explore, localFileAccess=false, commands=false, tools or restrictions. files limits to snapshots without shell. Set commands=true to require shell. ')
      + 'Use continueFrom to reuse a previous job’s report and budget.'
      + ((!parent || parent.project && parent.writable) ? ' For project edits, builds and tests use workspaceTask=execute and omit files.' : '')
  const roleIds = templates.map(role=>role.id)
  const modelRead = delegatedRead.extend({
    arguments: assistantReads ? z.union([modelReadArguments,z.literal('assistant')]) : modelReadArguments,
  })
  const modelTask = z.strictObject({
    ...fields,
    ...(connectors && {connectorReads:z.array(modelRead).max(8).optional()}),
    ...(roleIds.length > 0 && {
      template: Buffer.byteLength(JSON.stringify(roleIds)) <= 256 ? z.enum(roleIds).optional() : task.template,
    }),
  })
  const { $schema, ...modelInputSchema } = z.toJSONSchema(envelope.extend({tasks:z.array(modelTask).min(1).max(maxSubagents)}), {
    target:'draft-7',io:'input',
    override({jsonSchema}) { delete jsonSchema.description },
  })
  return {
    ...spec('direct_delegate',description,envelope.extend({tasks:z.array(selected).min(1).max(maxSubagents)})),
    modelInputSchema: modelInputSchema as JsonObject,
  }
}
