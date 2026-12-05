import { z } from 'zod'
import type { ToolSpec } from './model.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { absoluteFilePath } from './local-files.ts'
import { delegatedRead, directDelegatedRead } from './connector-read-grants.ts'
import { maxSubagents } from './execution-limits.ts'

export const pathInput = z.string().refine(validRetainedPath)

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
            task: z.string().trim().min(1).max(8000).describe('Assignment and desired result. A fork can refer to the inherited conversation.'),
            title: z.string().trim().min(1).max(80).optional().describe('Short sidebar title in the user’s language.'),
            template: z.string().max(130).optional(),
            fork: z.literal(true).optional().describe('Inherit the parent conversation history.'),
            key: z.string().trim().min(1).max(64).optional(),
            after: z.array(z.string().trim().min(1).max(64)).max(maxSubagents - 1).optional(),
            connectorReads:z.array(directDelegatedRead).max(8).optional(),
            startingPaths: z.array(pathInput).max(24).optional().describe('Starting points for project discovery.'),
            files: z.array(pathInput).max(24).optional().describe('Exact file snapshots. [] grants no files. Use files or startingPaths.'),
            sharedWord: absoluteFilePath.optional().describe('Exact absolute path returned by word_create_copy. Grants only Word reads and edits on that shared copy.'),
            localFileAccess: z.boolean().optional().describe('Allow reads outside the workspace.'),
            workspaceTask: z.enum(['explore','execute']).optional().describe('Execute edits, builds or tests in a private writable copy. Host commands require an authorized writable project and network. Explore uses file tools.'),
            commands: z.boolean().optional().describe("Legacy flag. Use workspaceTask=execute for a project build or test."),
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
  scope: z.literal('peer').optional(),
  question: z.literal(true).optional(),
  replyTo: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  id: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(8000).optional(),
  list: z.literal(true).optional(),
  offset: z.number().int().nonnegative().optional(),
})
export const messageInput=messageFields.transform((args,ctx)=>{
  if (args.list && !args.id && !args.message && !args.question && !args.replyTo) return {list:true as const,scope:args.scope,offset:args.offset ?? 0}
  if (!args.list && args.id && args.message && args.offset===undefined && ((!args.question && !args.replyTo) || args.scope==='peer' && !(args.question && args.replyTo)))
    return {id:args.id,message:args.message,scope:args.scope,question:args.question,replyTo:args.replyTo}
  ctx.addIssue({code:'custom',message:'Supply id and message, or list=true and an optional offset.'})
  return z.NEVER
})
export const messageTool=spec('assistant_message','Continue a previous child by id and message, or list your children with list=true.',messageFields.omit({scope:true,replyTo:true,question:true}))
export const peerTool=spec('assistant_message','Message a teammate with scope=peer, id and message. Add question=true for an answer or replyTo for the answer to a question. list=true with scope=peer lists teammates. Omit scope to contact your own child.',messageInput)
export const boardInput=z.strictObject({since:z.number().int().nonnegative().optional()})
export const boardTool=spec('team_status','Read team stages, blockers and deliverable references. Pass the last cursor as since for changes only.',boardInput)
export const planReads=new Set(['direct_list','direct_read','direct_search','direct_attachment','resource_read','direct_delegate','assistant_message','assistant_progress','team_status','chat_plan_read'])
export const delegateFilesHint = 'Use "files": [] if the task needs no workspace files.'
interface ParentGrant {project?:boolean;localFileAccess?:boolean;writable:boolean;proposals:boolean}
export function delegateTool(templates: readonly { id: string }[], connectors=false, parent?:ParentGrant, planning=false, sharedWordAvailable=false, assistantReads=false, sessionRoles=false) {
  const task=delegateInput.shape.tasks.element.shape
  const {template:_template,connectorReads,commands,startingPaths,localFileAccess,createFiles,workspaceTask,proposeEdits,sharedWord,...common}=task
  const reads = assistantReads
    ? connectorReads.describe('Use a fixed arguments object or arguments="assistant" for a listed tool the child can call with its own arguments.')
    : z.array(delegatedRead).max(8).optional()
  const fields={
    ...common,
    ...((!parent || parent.project) && {startingPaths}),
    ...(!planning && {
      ...(!parent && {commands}),
      ...(!parent && sharedWordAvailable && {sharedWord}),
      ...((!parent || parent.localFileAccess) && {localFileAccess}),
      ...((!parent || parent.writable) && {workspaceTask}),
      ...((!parent || parent.proposals) && {createFiles,proposeEdits}),
      ...(connectors && {connectorReads:reads}),
    }),
  }
  const selected = z.strictObject({
    ...fields,
    ...(sessionRoles ? {template:z.string().min(1).max(64).optional().describe('Choose a role ID from assistantTemplates. Omit for an ad hoc assistant.')} :
      templates.length ? {template:z.enum(templates.map(role=>role.id)).optional()} : {}),
  })
  const available=connectors?delegateInput:delegateInput.omit({readers:true})
  return spec('direct_delegate',
    planning ? 'Delegate read-only research. Omit files to explore, or specify permitted snapshots.' :
    parent ? 'Delegate within your grant. Pass a task and optionally files. Each child returns a report.' :
    `Start up to ${maxSubagents} assistants. Use "files": [] if none are needed. Omit files for discovery.` +
    ' Set background=true and wakeOnCompletion=true to report back later.' +
    ' Use workspaceTask=execute for private edits or localFileAccess=true for local reads.' +
    (connectors ? ' Use connectorReads for fixed app reads and readers for parallel checks.' : '') +
    (sharedWordAvailable ? ' For concurrent Word edits, first use word_create_copy, then pass the same absolute sharedWord path to each assistant and ask each to call word_batch_edit directly.' : '') +
    ' Use job_control to integrate changeSetId.',
    (parent || planning ? available.omit({wakeOnCompletion:true}) : available)
      .extend({ tasks: z.array(selected).min(1).max(maxSubagents) }))
}
