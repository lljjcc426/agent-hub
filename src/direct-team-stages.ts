import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { formOption, questionForm, type JsonObject } from '#roppo-harness'
import type { BudgetLimit, StageSelection } from './team-confirmation-types.ts'
import { planRemovals, type PlanBase, type ReportBinding } from './team-checks.ts'
import { spec } from './direct-assistant-tools.ts'
import type { TeamNode } from './direct-team-template.ts'
import type { WorkItem } from './work.ts'

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
export const teamStage = z.strictObject({
  role: id,
  todo: z.string().trim().min(1).max(64),
  after: z.array(id).max(32).optional(),
  append: z.boolean().optional(),
  requireApproval: z.boolean().optional(),
  // Read older snapshots without scheduling a question on acceptance.
  userReview: z.enum(['topic','experiment']).optional(),
  readInputs: z.boolean().optional(),
})
type Stage = z.infer<typeof teamStage>

// Earlier choice cards used append for log lookup. They should not take
// control of the lead's answer, including for saved team snapshots.
export function publishesStageReports(stages: readonly Stage[]) {
  return stages.some(s=>s.requireApproval || (s.append && !s.userReview))
}

// Declaration order is a topological ordering, not a scheduling constraint.
export function stageProblem(node: TeamNode) {
  const roles = new Set<string>(), todos = new Set<string>()
  for (const {role, todo, after = [], readInputs} of node.stages ?? []) {
    if (readInputs && !after.length) return 'Stage readInputs requires at least one predecessor'
    if (!node.children.some(child => child.id === role) || roles.has(role))
      return 'Stage requires a distinct direct child: ' + role
    if (!node.todo.some(item => item.id === todo) || todos.has(todo))
      return 'Stage requires a distinct initial Todo: ' + todo
    if (after.some(name => !roles.has(name)) || new Set(after).size !== after.length)
      return 'Stage after must name distinct earlier stages: ' + role
    roles.add(role)
    todos.add(todo)
  }
}

const standardReview = z.strictObject({
  id: z.string().uuid(),
  decision: z.enum(['accept','revise']),
  confirmChange: z.strictObject({from:z.string().uuid(), reason:z.string().trim().min(1).max(500)}).optional(),
  summary: z.string().trim().min(1).max(1800),
})
const caption = z.string().trim().min(1).max(120)
const execution = z.strictObject({
  scopeLabel: caption,
  deviceLabel: caption,
  choices: z.array(formOption.extend({
    through: z.string().min(1).max(80).describe('Last included task ID. The host computes cost for this prefix, adding reserve only for the complete list.'),
  })).min(1).max(20),
  devices: z.array(z.string().min(1).max(180)).max(50).optional().describe('Optionally narrow the authorized device IDs.'),
  limitLabel: caption.optional().describe('Offer a numeric cap when asking for changes.'),
})
const ask = questionForm.extend({
  question: z.string().trim().min(1).max(500),
  fields: questionForm.shape.fields.optional(),
  reportLabel: caption.optional().describe('Include the reviewed report only if requested, under this heading. Omit when supplying details.'),
  reviseLabel: caption.optional(),
  stopLabel: caption.optional(),
  execution: execution.optional().describe('For a validated logged task plan only. Adds verified scope and device selections.'),
})
const reviewFields = standardReview.extend({ask: ask.optional()})
// Providers sometimes encode a nested argument once as JSON. Validate the same object either way.
const encoded = z.string().max(64000).transform((text,ctx):unknown=>{
  try { return JSON.parse(text) }
  catch { ctx.addIssue({code:'custom',message:'Supply an ask object with question and fields or execution'}); return z.NEVER }
})
export const reviewInput = standardReview.extend({ask:z.union([ask, encoded.pipe(ask)]).optional()})
const reviewDescription = 'Review one completed direct stage by its latest job id. Read its report with resource_read first. Give the reason and evidence in summary. If a plan lost required inputs, request a correction. Only explicitly justify intentional changes in confirmChange. For revise, then message that assistant with the correction.'
export const reviewTool = spec('team_review', reviewDescription, standardReview)
export const userReviewTool = {
  ...spec('team_review', reviewDescription+' Optionally include ask on accept to wait for user input. Write the question and fields yourself, just as for ask_user. Use execution only when requesting a bounded task grant.', reviewInput),
  modelInputSchema: spec('team_review', reviewDescription, reviewFields).inputSchema as JsonObject,
}

// Independent resource_read calls can complete out of order. Never count a hole or
// a repeated page as coverage of the report's missing prefix.
class ReadCoverage {
  private ranges = new Map<number,number>()
  cursor = 0
  add(offset: number, size: number) {
    if (size < 1) return
    this.ranges.set(offset,Math.max(this.ranges.get(offset) ?? 0,offset+size))
    for (const start of [...this.ranges.keys()].sort((a,b)=>a-b)) {
      if (start > this.cursor) break
      this.cursor = Math.max(this.cursor,this.ranges.get(start)!)
      this.ranges.delete(start)
    }
  }
}

interface Entry {
  id: string
  read: ReadCoverage
  inputs: Map<string,ReadCoverage>
  predecessor?: string
  review?: z.infer<typeof reviewInput>
  selection?: StageSelection
}

type Task = { template?: string; parentTodoId?: string; todoId?: string }

// One ledger per parent identity in a single turn. No acceptance carries to a new user request.
export class StageLedger {
  private jobs = new Map<string, Entry>()
  stopped = false
  budgetLimit?: BudgetLimit
  // A user-selected scope cannot silently expand when the plan changes.
  scopedExperiment = false

  stop(id:string) {
    this.stopped=true
    this.mark?.(id,'stopped')
    return {decision:'stop'}
  }

  execution() {
    for (const entry of this.jobs.values()) if (entry.selection?.execution) return entry.selection.execution
  }

  get publishesReports() {
    return publishesStageReports(this.stages)
  }

  // Invalidation removes approval, but must not erase what the reviewer last approved.
  private plans = new Map<string, PlanBase>()
  private lastJob = new Map<string,string>()
  constructor(
    readonly stages: Stage[],
    private load: (id: string) => WorkItem | undefined,
    private started = false,
    private mark?: (id: string, state: NonNullable<WorkItem['stageReview']>) => void,
  ) {}

  bindBatch(tasks: Task[], readers?: number) {
    // A helper can share the stage's Todo without taking the role explicitly
    // assigned to its sibling. Resolve explicit roles first in either order.
    const assigned = new Set(tasks.flatMap(t=>t.template ? [t.template] : []))
    for (const task of tasks) this.bind(task,readers,assigned)
  }

  bind(task: Task, readers?: number, assigned?: ReadonlySet<string>) {
    const todo = task.parentTodoId ?? task.todoId
    if (task.todoId && task.parentTodoId && task.todoId !== task.parentTodoId) throw Error('Conflicting Todo IDs')
    const stage = this.stages.find(s => s.role === task.template || s.todo === todo)
    if (!stage || (!task.template && assigned?.has(stage.role))) return
    if (readers || (task.template && task.template !== stage.role) || (todo && todo !== stage.todo))
      throw Error('Assign one task with template=' + stage.role + ' and parentTodoId=' + stage.todo + ', without readers. Keep its other fields, including requires or connectorReads.')
    task.template = stage.role
    task.parentTodoId = stage.todo
    this.ready(stage)
    return stage
  }

  private ready(stage: Stage) {
    if (this.stopped) throw Error('The user stopped this assignment.')
    for (const role of stage.after ?? []) {
      if (this.jobs.get(role)?.review?.decision !== 'accept')
        throw Error('Before assigning ' + stage.role + ', read and accept ' + role + ' with team_review.')
    }
  }

  // Check again after asynchronous material capture, inside the reservation transaction.
  checkBatch(roles: (string | undefined)[]) {
    const invalidated = new Set<string>()
    for (const stage of this.stages) {
      const matches = roles.filter(role => role === stage.role)
      const stale = stage.after?.some(role => invalidated.has(role))
      if (!matches.length && !stale) continue
      const current = this.jobs.get(stage.role)
      if (current && ['starting','running'].includes(this.load(current.id)?.state ?? ''))
        throw Error('Stage still running: ' + stage.role + '. Wait for its result.')
      if (matches.length) {
        if (stale || matches.length > 1) throw Error('Assign each stage once, separately from its prerequisites.')
        this.ready(stage)
      }
      invalidated.add(stage.role)
    }
  }

  start(role: string | undefined, id: string) {
    if (!role || !this.stages.some(s => s.role === role)) return
    this.started = true
    const old = this.jobs.get(role)
    if (old) this.mark?.(old.id,'superseded')
    this.jobs.set(role, {id, read: new ReadCoverage(), inputs: new Map(), predecessor:this.lastJob.get(role)})
    this.lastJob.set(role,id)
    this.mark?.(id,'pending')
    const changed = new Set([role])
    for (const stage of this.stages) {
      if (stage.after?.some(name => changed.has(name))) {
        changed.add(stage.role)
        const stale = this.jobs.get(stage.role)
        if (stale) this.mark?.(stale.id,'superseded')
        this.jobs.delete(stage.role)
      }
    }
  }

  // A revised lead report must not silently republish its original attachments.
  // The lead can reaffirm an unchanged file or replace it via its original role.
  reopenAttachments() {
    const ids = this.accepted()
    for (const id of ids) {
      const entry = this.find(id)![1]
      entry.review = undefined
      entry.selection = undefined
      entry.read = new ReadCoverage()
      this.mark?.(id,'pending')
    }
    return ids
  }

  previousJob(id:string) {
    return this.find(id)?.[1].predecessor
  }

  owns(role:string | undefined, id:string) {
    return !!role && this.jobs.get(role)?.id === id
  }

  current(id: string) {
    return !!this.find(id)
  }

  private find(id: string) {
    return [...this.jobs].find(([,entry]) => entry.id === id)
  }

  page(id: string, offset: number, size: number) {
    const entry = this.find(id)?.[1]
    if (entry && this.load(id)?.state === 'completed') entry.read.add(offset,size)
  }

  inputPage(reader: string, source: string, offset: number, size: number) {
    const entry = this.find(reader)?.[1]
    if (!entry || !this.sources(reader).some(r=>r.id===source)) return
    const coverage = entry.inputs.get(source) ?? new ReadCoverage()
    coverage.add(offset,size)
    entry.inputs.set(source,coverage)
  }

  requiredReads(reader: string) {
    const row = this.find(reader)
    if (!row || !this.stages.find(s=>s.role===row[0])?.readInputs) return []
    return this.sources(reader).flatMap(({id})=>{
      const offset = row[1].inputs.get(id)?.cursor ?? 0
      const source = this.load(id)?.result as {report?:string} | undefined
      return !source?.report || offset < source.report.length ? [{resource:'job/'+id+'/report',offset}] : []
    })
  }

  missingInput(reader: string) {
    const reads = this.requiredReads(reader)
    if (reads.length) return 'Read the accepted input via resource_read '+
      reads.map(r=>r.resource+' from offset '+r.offset).join(', ')+', then check your answer against it.'
  }

  // Preflight and commit both check the exact current report. An answer can arrive much later.
  private checkReview(input: z.infer<typeof reviewInput>, binding?:ReportBinding) {
    if (this.stopped) throw Error('The user stopped this assignment.')
    const row = this.find(input.id)
    if (!row) throw Error('Review the latest job ID of a direct required stage.')
    const [role, entry] = row
    const job = this.load(entry.id)
    const result = job?.result as {report?:string; attention?:string; partialRecovery?:boolean} | undefined
    if (job?.state !== 'completed' || job.userStopped || !result?.report?.trim() || result.partialRecovery)
      throw Error('A completed report is required. Resume the failed or empty job first.')
    if (input.decision === 'accept') {
      const stage = this.stages.find(s => s.role === role)!
      this.ready(stage)
      if (stage.requireApproval && !/^APPROVE(?:\r?\n|$)/.test(result.report.trim()))
        throw Error('Explicit APPROVE is missing. Resolve the review findings and request a new report.')
      if (result.attention) throw Error('Resolve outstanding ' + result.attention + ' before acceptance.')
      if (entry.read.cursor < result.report.length)
        throw Error('Read resource_read job/' + entry.id + '/report from offset ' + entry.read.cursor + ' before acceptance.')
    }
    if (entry.review && entry.review.decision !== input.decision)
      throw Error('Request a new revision with assistant_message before changing this decision.')
    if (binding && input.decision==='accept' && !entry.review) {
      const previous = this.plans.get(role)
      if (previous && previous.id !== entry.id) {
        const removed = planRemovals(previous.binding,binding)
        if (removed.length && input.confirmChange?.from!==previous.id)
          throw Error('Changed reviewed plan: '+removed.join('; ').slice(0,900)+
            '. Restore lost inputs, tasks and dependencies. Only for an intentional change, review again with confirmChange: {from:"'+previous.id+'",reason:"..."} .')
      }
    }
    if (input.ask && input.decision !== 'accept') throw Error('Use ask only with an acceptance review.')
    const required = isDeepStrictEqual(input.ask,entry.review?.ask) ? undefined : input.ask
    if (required && entry.review && !(binding && required.execution))
      throw Error('Already reviewed. Use ask_user for a follow-up question. An implementation retry needs no new review.')
    return {role,entry,required,report:result.report}
  }

  confirmation(input:z.infer<typeof reviewInput>,binding?:ReportBinding) {
    const {required,report}=this.checkReview(input,binding)
    return required && {ask:required,report}
  }

  // Only the answer to a live question can withdraw an accepted grant. A
  // model-authored "revise" still cannot reverse the user's earlier decision.
  userRevision(id:string,feedback:string) {
    const row=this.find(id)
    if (!row) throw Error('The reviewed stage has changed.')
    const [role,entry]=row
    entry.review={id,decision:'revise',summary:feedback.slice(0,1800)}
    entry.selection=undefined
    this.mark?.(id,'revise')
    return {role,decision:entry.review.decision,stages:this.status()}
  }

  review(input: z.infer<typeof reviewInput>, binding?:ReportBinding, selection?:StageSelection) {
    const {role,entry,required}=this.checkReview(input,binding)
    if (required && (selection?.jobId !== entry.id || !!required.execution !== !!selection.execution))
      throw Error('Wait for the user to approve this version.')
    if (binding && input.decision==='accept' && !entry.review)
      this.plans.set(role,{id:entry.id,binding})
    if (required && selection) {
      entry.selection=selection
      if (selection.execution) this.scopedExperiment=true
      entry.review={...input,summary:selection.summary+'\n'+input.summary}
    }
    entry.review ??= input
    this.mark?.(entry.id,input.decision)
    return {role, decision: entry.review.decision, stages: this.status(), ...(entry.selection && {userSelection:entry.selection})}
  }

  sources(id: string) {
    const role = this.find(id)?.[0]
    const stage = this.stages.find(s => s.role === role)
    return (stage?.after ?? []).flatMap(name => {
      const review = this.jobs.get(name)?.review
      return review?.decision === 'accept' ? [review] : []
    })
  }

  status() {
    return this.stages.map(({role, after}) => {
      const entry = this.jobs.get(role)
      const waitingFor = after?.filter(name => this.jobs.get(name)?.review?.decision !== 'accept')
      const state = entry ? entry.review?.decision ?? this.load(entry.id)?.state : waitingFor?.length ? 'waiting' : 'ready'
      const last = this.lastJob.get(role)
      const job = last && this.load(last)
      return {role, state, id:entry?.id, ...(waitingFor?.length && {waitingFor}),
        ...(job && !job.userStopped && {assistantId:job.assistantId ?? job.id})}
    })
  }

  pending() {
    return !this.stopped && this.started && this.stages.some(s => this.jobs.get(s.role)?.review?.decision !== 'accept')
  }

  incomplete(zh: boolean, timedOut = false) {
    const stages = this.status()
    const done = stages.filter(s=>s.state==='accept').map(s=>s.role)
    const todo = stages.filter(s=>s.state!=='accept').map(s=>s.role)
    if (zh) return (timedOut ? '本轮已超时。' : '') + '阶段验收尚未完成，未发布定稿。' +
      (done.length ? '已验收 ' + done.join('、') + '。' : '') + '待处理 ' + todo.join('、') + '。'
    return (timedOut ? 'This turn timed out. ' : '') + 'Review incomplete. No final release. ' +
      (done.length ? 'Accepted ' + done.join(', ') + '. ' : '') + 'Outstanding roles include ' + todo.join(', ') + '.'
  }

  reminder() {
    return 'Required stages remain. Complete ready roles, read completed reports with resource_read then team_review each latest job ID. Resume failed/revise jobs via assistant_message. ' + JSON.stringify(this.status())
  }

  accepted(scope: 'attachments' | 'all' = 'attachments') {
    return this.stages.flatMap(s => {
      const entry = this.jobs.get(s.role)
      return (scope==='all' || s.append) && entry?.review?.decision === 'accept' ? [entry.id] : []
    })
  }
}
