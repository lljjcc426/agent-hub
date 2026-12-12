import type { ModelRequest } from './model.ts'
import { isAlias, isNode, parseDocument, visit } from 'yaml'
import { z } from 'zod'
import { teamStage, stageProblem } from './direct-team-stages.ts'
import { validatorName } from './team-validators.ts'
import { writeTodos, type TodoBoard } from '#roppo-harness'
import { TEMPLATE_MAX_BYTES, workerTemplateSchema } from './worker-templates.ts'

const text = z.string().trim()
const initialTodo = z.strictObject({ id: text, title: text, after: z.array(text).optional() })
const role = workerTemplateSchema.pick({
  id: true, description: true, instructions: true,
  backendId: true, model: true, effort: true, tools: true, skills: true,
}).extend({
  preferredEffort: workerTemplateSchema.shape.effort,
  stages: z.array(teamStage).min(1).max(32).optional(),
  validator: validatorName.optional(),
  requireCapacity: z.boolean().optional(),
  todo: z.array(initialTodo).superRefine((items, ctx) => {
    // Validate with the live tool's DAG rules without creating a board or recording progress.
    try { writeTodos(undefined, { items }) }
    catch (error) {
      ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid initial Todo' })
    }
  }),
})

export type TeamNode = z.infer<typeof role> & { children: TeamNode[] }
const node: z.ZodType<TeamNode> = role.extend({
  children: z.lazy(() => z.array(node)).default([]).refine(children =>
    new Set(children.map(child => child.id)).size === children.length, 'Duplicate child role ID'),
}).superRefine((node,ctx) => {
  const message = stageProblem(node)
  if (message) ctx.addIssue({code:'custom',path:['stages'],message})
  if (node.requireCapacity !== undefined && node.validator !== 'plan-summary')
    ctx.addIssue({code:'custom',path:['requireCapacity'],message:'Only plan-summary can require capacity checks'})
  if (node.validator === 'plan-summary' && node.stages?.filter(stage => stage.append &&
      node.children.some(child=>child.id===stage.role && child.validator==='task-plan')).length !== 1)
    ctx.addIssue({code:'custom',path:['validator'],message:'plan-summary requires one appended task-plan stage'})
})
const template = z.strictObject({
  id: workerTemplateSchema.shape.id, name: workerTemplateSchema.shape.label,
  root: node.refine(root=>!root.validator,'Report validators apply to child roles only'),
  commandLogs: z.enum(['explicit','task-plan']).optional(),
}).superRefine(({root,commandLogs},ctx)=>{
  const nested=(node:TeamNode):boolean=>node.stages?.some(s=>s.userReview) || node.children.some(nested)
  if (root.children.some(nested))
    ctx.addIssue({code:'custom',path:['root'],message:'Only a root stage may request userReview'})
  const userStages=root.stages?.filter(s=>s.userReview) ?? []
  if (new Set(userStages.map(s=>s.userReview)).size!==userStages.length)
    ctx.addIssue({code:'custom',path:['root','stages'],message:'Duplicate userReview step'})
  const topic=userStages.find(s=>s.userReview==='topic')
  const execution=userStages.find(s=>s.userReview==='experiment')
  if (execution && (commandLogs!=='task-plan' || !execution.append ||
      !root.children.some(c=>c.id===execution.role && c.validator==='task-plan') ||
      (topic && (!execution.after?.includes(topic.role) || !execution.readInputs))))
    ctx.addIssue({code:'custom',path:['root','stages'],message:'Experiment userReview needs the logged task-plan and must read the selected topic'})
  if (commandLogs==='task-plan' && root.stages?.filter(s=>s.append &&
      root.children.some(c=>c.id===s.role && c.validator==='task-plan')).length!==1)
    ctx.addIssue({code:'custom',path:['commandLogs'],message:'Select one appended task-plan stage for command logs'})
})
export type TeamTemplate = z.infer<typeof template>

export function parseTeamTemplate(raw: string): TeamTemplate {
  if (Buffer.byteLength(raw) > TEMPLATE_MAX_BYTES) throw Error('Team template exceeds ' + TEMPLATE_MAX_BYTES + ' bytes')
  // JSON is a YAML 1.2 subset. Accept one data document and never expand references.
  const doc = parseDocument(raw, { prettyErrors: false, stringKeys: true, merge: false, resolveKnownTags: false })
  if (doc.errors.length || doc.warnings.length) throw Error('Invalid team template YAML or JSON')
  visit(doc, (_, value, path) => {
    if (path.length > 256) throw Error('Excessive team template nesting')
    if (isAlias(value) || (isNode(value) && (value.tag || value.anchor)))
      throw Error('Team template tags, anchors and aliases are not supported')
  })
  const result = template.safeParse(doc.toJS({ maxAliasCount: 0 }))
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw Error('Invalid team template ' + issue.path.join('.') + ': ' + issue.message)
  }
  return result.data
}

/** Same instructions for every activation. Only the first one needs the seed.
 * A saved board with zero items was deliberately cleared and must stay empty. */
function promptParts(node: TeamNode | undefined, board: TodoBoard | undefined, hasTodos: boolean) {
  const guide = hasTodos && (node?.stages
    ? 'Keep the stage Todo IDs. Use todo_write to reflect actual progress. Stage acceptance is recorded separately by team_review.'
    : 'Maintain your own Todo with todo_write. You can set active items to running on creation, combine status changes and start independent reads in the same reply. Use todo_read as needed. Adjust steps and dependencies freely and verify before completion. Todo never gates tools, delegation or handoff.')
  const progress = !hasTodos ? undefined : board
      ? 'Continue your existing Todo (' + board.items.filter(item => item.status === 'completed').length + '/' +
        board.items.length + ' completed). Do not reinitialize it.'
      : node
        ? 'Adapt this initial Todo to your assignment and initialize with todo_write: ' + JSON.stringify({ items: node.todo })
        : 'Create your own Todo for the assignment with todo_write.'
  const role = node && 'Your role: ' + node.id + ' — ' + node.description + '\n' + node.instructions
  const rest = [
    node?.tools?.length && 'Optional tool suggestions: ' + node.tools.join(', '),
    node?.children.length && 'Direct members: ' + JSON.stringify(node.children.map(({ id, description, validator }) => ({ id, description, validator }))) +
      '\nUse a role ID as direct_delegate template for a new instance or assistant_message id to contact a member. Use the returned instance ID to continue a specific assistant. Optionally pass parentTodoId to link work to your Todo. Update your own progress after reviewing results.',
    node?.children.some(child=>child.validator) &&
      'A child with a validator must supply structured data. The host renders its checked data as a table. Correct the underlying values and the related prose, never request deletion of a required table. If the same issue recurs, verify your assumption against the input before retrying.',
    node?.stages
      ? 'Required stages for this assignment: ' + JSON.stringify(node.stages) +
        '\nFor substantive work use direct_delegate with template=role and parentTodoId=todo. Batch independent roles once. Omit readers and background. ' +
        'For each completed job, read job/<id>/report via resource_read from offset 0 through nextOffset, then call team_review({id,decision:"accept",summary:"key findings, evidence, constraints and gaps"}). ' +
        'For defects use decision="revise", then assistant_message the instance for a corrected full report and review the new job ID. ' +
        'Only accepted predecessors unlock dependent roles. Give successors matching source grants to read priorReports. Delegate with the relevant facts, not references outside that child’s own priorReports. A requireApproval stage must return APPROVE alone on its first line. ' +
        (node.stages.some(s=>s.userReview) ?
          'A userReview stage pauses team_review(accept) for the human. For topic include topics:[{label,detail}] from the report. For experiment summarize budget, constraints and risks, restrict devices when applicable and set blocked for missing requirements. Follow userSelection exactly. Never simulate consent. For revise, relay feedback to the original assistant, reread and resubmit. For stop, end this assignment immediately. ' : '') +
        'Accepted reports marked append are attached by the host. Do not copy them into your reply. Finalize only after all required stages pass.'
      : 'You can work independently, delegate suitable parallel work, or create temporary assistants without a template.',
  ]
  const lines = (parts: (string | false | 0 | undefined)[]) => parts.filter(Boolean).join('\n')
  return {
    source: lines([guide, progress, role, ...rest]),
    stable: lines([guide, role]),
    live: lines([progress, ...rest]),
  }
}

export function teamPrompt(node: TeamNode | undefined, board: TodoBoard | undefined, hasTodos=true) {
  return promptParts(node, board, hasTodos).source
}

export function withTeamPrompt(request: ModelRequest, node: TeamNode | undefined, board: TodoBoard | undefined, hasTodos: boolean): ModelRequest {
  const layout = promptParts(node, board, hasTodos)
  return { ...request, directLayout: layout, instructions: layout.source + '\n' + request.instructions }
}
