import { contextRecall, projectContext } from '../context/projection.js'
import type { EvidencePassage, SessionEvidence } from '../context/evidence.js'
import { PublicTestGate, publicTestName } from './public-tests.js'
import { FileReadCoverage } from './file-read-coverage.js'
import { createHash } from 'node:crypto'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { inferenceRunner } from './inference.js'
import type {
  Json,
  JsonObject,
  Message,
  ModelProvider,
  RunOptions,
  RunRecord,
  ToolCall,
  ToolContext,
  ToolDefinition,
  WorkspaceFiles,
} from '../contracts/index.js'
import { createProposalWorkspace } from '../environments/proposals.js'
import { reviewProposal } from './proposal-review.js'
import { ToolDispatch } from '../tools/dispatch.js'
import { configure } from './configuration.js'
import { outputAcceptance } from './acceptance.js'
import { awaitApproval } from './approval.js'
import { budget } from './budget.js'
import { handoffs, inlineDelegation, reportPage, reportReader } from './handoff.js'
import { Team, teamTools } from './team.js'
import { TaskControls } from './control.js'
import { delegateSchema, parseDelegation, schedule } from './delegate.js'
import { executionLog, stableId } from './journal.js'
import {
  canonical,
  errorMessage,
  excerpt,
  maxResultBytes,
  parseArgs,
  register,
  type Registered,
} from './registry.js'

const delegate: ToolDefinition = {
  name: 'delegate',
  description:
    'Delegate a batch of tasks. Each receives its prompt and selected files. Optional key and after declare dependencies. writeFiles permits private proposals only. Return all reports.',
  inputSchema: delegateSchema,
}
const artifactInput: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
}
const readArtifact = {
  name: 'read_artifact',
  description: 'Inspect a file proposal. Use view=change for its changed span, or view=file to page its text by Unicode character.',
  inputSchema: {
    ...artifactInput, properties: { id: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      view: { enum: ['change', 'file'] }, offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: 'integer', minimum: 1, maximum: 2048 } }
  } as JsonObject,
}
const applyArtifact = {
  name: 'apply_artifact',
  description: 'Apply one proposed file to the root workspace at its original version.',
  inputSchema: artifactInput,
}

interface Task {
  fileReads: FileReadCoverage
  id: string
  provider: ModelProvider
  prompt: string
  instructions: string
  tools: Map<string, Registered>
  allowDelegation: boolean
  depth: number
  signal: AbortSignal
  publicTestGate?: PublicTestGate
  maxSteps: number
  recallContext?: (args: JsonObject) => JsonObject
  parentId?: string
  contextBytes?: number
  canPageReports?: boolean
  dependencies?: ReadonlySet<string>
  roleLimit?: number
  validate?: ReturnType<ReturnType<typeof configure>['compile']>
  workspace?: ReturnType<typeof createProposalWorkspace>
}
function boundedResult(value: Json) {
  const raw = JSON.stringify(value, (_key, item: unknown) => {
    if (
      item === undefined ||
      ['function', 'symbol', 'bigint'].includes(typeof item) ||
      (typeof item === 'number' && !Number.isFinite(item))
    )
      throw new Error('Tool returned a non-JSON value')
    return item
  })
  if (typeof raw !== 'string') throw new Error('Tool returned a non-JSON value')
  const bytes = Buffer.byteLength(raw)
  const output =
    bytes <= maxResultBytes
      ? raw
      : JSON.stringify({ truncated: true, bytes, preview: excerpt(raw, Math.floor(maxResultBytes / 6) - 64) })
  return { output, bytes }
}

export async function runHarness(options: RunOptions): Promise<RunRecord> {
  // Bind host policy before invoking callbacks. Signal and provider/service instances stay live.
  options = {
    ...options,
    limits: options.limits && { ...options.limits },
    publicTests: options.publicTests && { id: options.publicTests.id, run: options.publicTests.run.bind(options.publicTests) },
    approvals: options.approvals && {
      tools: [...options.approvals.tools],
      timeoutMs: options.approvals.timeoutMs,
    },
    deliverables: options.deliverables?.map((item) => ({ ...item })),
    roles:
      options.roles &&
      Object.fromEntries(
        Object.entries(options.roles).map(([key, role]) => [
          key,
          {
            ...role,
            tools: role.tools && [...role.tools],
            outputSchema: role.outputSchema && structuredClone(role.outputSchema),
          },
        ]),
      ),
  }
  const { store, principal, requestId, provider, scopeKey, prompt } = options
  const {
    maxInput,
    maxSteps,
    maxToolCalls,
    maxChildren,
    concurrency,
    maxDepth,
    maxRepairs,
    maxTokens,
    maxCostMicros,
    instructions,
    compile,
    validateOutput,
    rootTools,
    grants,
    allowDelegation,
    childProvider,
    roles,
    roleBindings,
    fingerprint,
  } = configure(options)
  const approvalTools = options.approvals?.tools ?? []
  const protectedFileOps = new Set(approvalTools.map(name => rootTools.get(name)?.fileOperation))
  const protectWholeFile = approvalTools.includes('file_edit') || protectedFileOps.has('whole-file-edit')
  const validateDelegate = compile(delegateSchema)
  if (options.resume && !store.takeOver) throw new Error('This store does not support recovery')
  const claim = options.resume
    ? store.takeOver!(principal, requestId, fingerprint)
    : store.claim(principal, requestId, fingerprint)
  try {
    void Promise.resolve(options.onClaimed?.({ ...claim.run })).catch(() => {})
  } catch {}
  if (!claim.fresh) return claim.run
  const runId = claim.run.runId
  const grantDigest = stableId(scopeKey, canonical(grants))
  const ledgerFailure = new AbortController()
  const log = executionLog(store, principal, runId, (error) => ledgerFailure.abort(error))
  const format = log.read('format')
  const compactReports = format?.compactReports === true || (!options.resume && options.reportDelivery !== 'inline')
  // SQLite seeds format at claim time. Preserve the start time and the delivery contract on takeover.
  if (!format || (!options.resume && format.compactReports === undefined))
    log.commit('format', { version: 1, retryVersion: 1, startedAt: Date.now(), ...format, compactReports, contextVersion: 1 })
  const attemptId = (taskId: string) => taskId + '/' + (log.read('attempt/' + taskId)?.number ?? 1)
  const lifecycle = new AbortController()
  const signals = [ledgerFailure.signal, lifecycle.signal]
  if (options.signal) signals.push(options.signal)
  const duration = options.limits?.maxWallMs
  const remaining =
    duration === undefined ? undefined : Number(log.read('format')!.startedAt) + duration - Date.now()
  const deadline =
    remaining === undefined
      ? undefined
      : remaining <= 0
        ? AbortSignal.abort(new Error('Run deadline expired'))
        : AbortSignal.timeout(remaining)
  if (deadline) signals.push(deadline)
  const runSignal = AbortSignal.any(signals)
  const team = new Team(log)
  // A recovered parent can already hold a proposal ID in its saved transcript.
  let hasProposals = options.resume === true
  const controls = new TaskControls(log.commands, (error) => ledgerFailure.abort(error))
  let history: Message[] = []
  let sessionEvidence: SessionEvidence | undefined
  const contextBytes = options.contextBytes ?? (options.resume && format?.contextVersion !== 1 ? 0 : 64 * 1024)
  // Paged references are run-local. Persist the original visible report in a bound session so
  // a later turn can answer a follow-up without granting cross-run tool access.
  const sessionToolText = new Map<string, string>()
  const sessionJoinText = new WeakMap<Message, string>()
  const acceptance = outputAcceptance(options, log, runId)
  const rootSignal = controls.attach(runId, runSignal)
  const io = new ToolDispatch(runSignal, concurrency),
    inferenceSlots = new ToolDispatch(runSignal, concurrency)
  const meter = budget(log, { maxSteps, maxToolCalls, maxChildren, maxTokens, maxCostMicros })
  function emit(taskId: string, type: string, data: JsonObject) {
    try {
      store.append(principal, runId, { taskId, type, data: { ...data, attemptId: attemptId(taskId) } })
    } catch (cause) {
      const error = new Error('Could not persist run event: ' + type, { cause })
      ledgerFailure.abort(error)
      throw error
    }
  }
  const infer = inferenceRunner(log, meter, inferenceSlots, maxInput, emit, attemptId, options.onText)
  function canDelegate(task: Task) {
    return task.allowDelegation && task.depth < maxDepth
  }
  function proposalTools(task: Task) {
    if (task.depth || !allowDelegation || !options.captureFiles) return []
    return rootTools.get('file_edit')?.effect === 'write' ? [readArtifact, applyArtifact] : []
  }

  function presentReports(task: Task, reports: JsonObject[], limit?: number) {
    const views = handoffs(reports, limit).map(view => {
      const id=String(view.taskId)
      const record=log.read('citations/'+id)
      if (!record || record.parentId!==task.id) return view
      task.canPageReports=true
      return {...view,citedPassages:(record.passages as Json[]).length}
    })
    // Inline a child's cited originals only for its direct parent and only within the report budget.
    for(const view of views){
      if (!view.citedPassages) continue
      const cited=log.read('citations/'+view.taskId)!.passages
      const next=views.map(v => v===view ? {...v,evidence:cited} : v)
      if(Buffer.byteLength(JSON.stringify(next))<=Math.min(limit??maxResultBytes,4096))view.evidence=cited!
    }
    if (views.some(view => view.truncated === true)) task.canPageReports = true
    return views
  }

  async function dispatchChildren(args: JsonObject, parent: Task, owner: ToolContext): Promise<JsonObject[]> {
    const plans = parseDelegation(args)
    meter.children(plans.length, 'batch/' + owner.operationId)
    const reports = await schedule(plans, concurrency, parent.signal, async (plan, index, deps) => {
      const id = stableId(runId, owner.operationId, index)
      const finished = log.read('task/' + id)
      const planDigest = stableId(
        plan.prompt,
        JSON.stringify(plan.files),
        JSON.stringify(plan.writeFiles),
        plan.key,
        JSON.stringify(plan.after),
        plan.role ?? '',
      )
      const priorPlan = finished?.plan as JsonObject | undefined
      if (priorPlan?.planDigest && priorPlan.planDigest !== planDigest)
        throw new Error('Recovered delegation plan mismatch')
      if (finished?.phase === 'done') return finished.report as JsonObject
      const role = plan.role ? roles.get(plan.role) : undefined
      const bound = role?.provider ?? childProvider
      const metadata = {
        parentId: parent.id,
        operationId: owner.operationId,
        planDigest,
        attemptId: attemptId(id),
        index,
        provider: bound.id,
        dependencies: deps.map((d) => String(d.taskId)),
      }
      if (!finished)
        log.commit(
          'task/' + id,
          { phase: 'started', plan: metadata },
          { taskId: id, type: 'task.started', data: metadata },
        )
      const signal = controls.attach(id, parent.signal)
      let report: JsonObject
      try {
        signal.throwIfAborted()
        if (plan.role && !role) throw new Error('Unknown task role')
        if (deps.some((dep) => dep.status !== 'completed')) throw new Error('Upstream task did not complete')
        let workspace: Task['workspace']
        const context = { ...owner, taskId: id, attemptId: attemptId(id), signal }
        if (options.captureFiles || parent.workspace) {
          const key = 'inputs/' + id
          let inputs = log.read(key)?.files as WorkspaceFiles | undefined
          if (!inputs) {
            inputs = parent.workspace
              ? parent.workspace.readFiles(plan.files)
              : await options.captureFiles!(plan.files, context)
            log.commit(key, { files: inputs as unknown as JsonObject })
          }
          if (parent.workspace && plan.writeFiles.some((path) => !parent.workspace!.canWrite(path)))
            throw new Error('Write outside the parent proposal grant')
          if (plan.writeFiles.length && parent.tools.get('file_edit')?.effect !== 'write')
            throw new Error('Parent has no file write grant')
          workspace = createProposalWorkspace(inputs, plan.writeFiles, {
            search: parent.tools.has('file_search'),
            patch: parent.tools.has('file_patch'),
          })
        } else if (plan.writeFiles.length || (plan.files.length && !options.childTools))
          throw new Error('This host cannot supply the requested workspace')
        // Custom scoped readers are a root-only extension. A nested task can capture only its parent materials.
        const offered =
          workspace?.tools ??
          (parent.depth === 0 ? await options.childTools?.(plan.files, context) : undefined) ??
          []
        const inherited = offered.filter(
          (t) =>
            parent.tools.get(t.name)?.effect === t.effect &&
            (t.effect === 'read' || (workspace && (t.name === 'file_edit' || t.name === 'file_patch'))) &&
            (!role?.tools || role.tools.includes(t.name)),
        )
        const upstream = compactReports ? handoffs(deps, 8192) : deps
        const task: Task = {
          fileReads: new FileReadCoverage(),
          canPageReports: compactReports && upstream.some(view => view.truncated === true),
          parentId: parent.id,
          contextBytes: role?.contextBytes && parent.contextBytes ? Math.min(role.contextBytes,parent.contextBytes) : role?.contextBytes ?? parent.contextBytes,
          dependencies: new Set(metadata.dependencies),
          id,
          allowDelegation: parent.allowDelegation && (!role?.tools || role.tools.includes('delegate')),
          depth: parent.depth + 1,
          signal,
          provider: bound,
          workspace,
          tools: register(inherited, compile),
          maxSteps: role?.maxSteps ?? maxSteps,
          roleLimit: role?.maxSteps,
          validate: role?.outputSchema && compile(role.outputSchema),
          prompt: plan.prompt,
          instructions: [
            'Work on the assigned task and return findings to your parent. Available files: ' +
              JSON.stringify(plan.files),
            plan.writeFiles.length ? 'Edits stage automatically. When finished, return your findings; your parent receives the proposals.' : 'Your inputs are read-only.',
            role?.instructions,
            deps.length ? 'Upstream task reports: ' + excerpt(JSON.stringify(upstream), 8192) : '',
          ]
            .filter(Boolean)
            .join('\n'),
        }
        const output = await loop(task)
        const artifacts = (workspace?.changes() ?? []).map((change) => {
          const key = stableId(id, String(change.path), String(change.revision))
          const summary = {
            id: key,
            taskId: id,
            path: change.path!,
            baseRevision: change.baseRevision!,
            revision: change.revision!,
          }
          log.commit(
            'artifact/' + key,
            { ...change, ...summary },
            { taskId: id, type: 'artifact.proposed', data: summary },
          )
          hasProposals = true
          return summary
        })
        report = { taskId: id, status: 'completed', output, ...(artifacts.length && { artifacts }) }
      } catch (error) {
        report = { taskId: id, status: signal.aborted ? 'cancelled' : 'failed', error: errorMessage(error) }
      } finally {
        controls.abort(id)
        await team.settle(id)
        controls.detach(id)
      }
      log.commit(
        'task/' + id,
        { phase: 'done', report, plan: metadata },
        { taskId: id, type: 'task.' + report.status, data: report },
      )
      return report
    })
    return reports
  }

  async function callTool(task: Task, call: ToolCall): Promise<string> {
    const op = stableId(runId, task.id, call.id),
      key = 'tool/' + op
    const details = { operationId: op, callId: call.id, name: call.name, attemptId: attemptId(task.id) }
    const tool = task.tools.get(call.name)
    const recall = call.name === contextRecall.name ? task.recallContext : undefined
    const delegating = canDelegate(task) && call.name === 'delegate'
    const coordination = call.name === reportReader.name && task.canPageReports
      ? reportReader
      : options.asyncTeam && canDelegate(task) ? teamTools.find((t) => t.name === call.name) : undefined
    const spawn = () => {
      const raw = parseArgs(call)
      const plans = parseDelegation(raw)
      const ids = plans.map((_, index) => stableId(runId, op, index))
      meter.children(ids.length, 'batch/' + op)
      return team.start(op, task.id, ids, () => dispatchChildren(raw, task, context))
    }
    const artifact = proposalTools(task).some((t) => t.name === call.name)
    const effect = tool?.effect ?? (call.name === 'apply_artifact' ? 'write' : 'read')
    const context = {
      principal,
      runId,
      taskId: task.id,
      attemptId: details.attemptId,
      grantDigest,
      operationId: op,
      callId: call.id,
      signal: task.signal,
    }
    const digest = createHash('sha256').update(call.arguments).digest('hex')
    const previous = log.read(key)
    if (previous && (previous.name !== call.name || previous.inputDigest !== digest))
      throw new Error('Recovered tool identity mismatch')
    const observeTest = (content: string, recovered: boolean) => {
      task.publicTestGate?.observe(call.name, effect === 'write', content, recovered)
    }
    if (previous?.phase === 'done') {
      observeTest(String(previous.content), true)
      if (task.workspace && Array.isArray(previous.changes))
        task.workspace.restore(previous.changes as JsonObject[])
      if (coordination?.name === 'spawn_tasks') spawn()
      if (!task.depth && typeof previous.sessionContent === 'string') sessionToolText.set(call.id, previous.sessionContent)
      if (previous.canPageReports === true) task.canPageReports = true
      if (coordination && Array.isArray(previous.observed))
        team.observed(
          task.id,
          previous.observed.map((taskId) => ({ taskId })),
        )
      if (tool?.fileOperation === 'page-read') task.fileReads.observe(call.arguments, String(previous.content))
      return String(previous.content)
    }
    const sessionReport = !!options.sessionId && !task.depth && compactReports
    let sessionContent: string | undefined
    const intent = { ...details, effect, inputDigest: digest, taskId: task.id }
    const done = (content: string, type: string, data: JsonObject, observed?: JsonObject[]) => {
      const changes = task.workspace && effect === 'write' ? task.workspace.changes() : undefined
      log.commit(
        key,
        {
          ...intent,
          phase: 'done',
          content,
          ...(changes && { changes }),
          ...(sessionContent !== undefined && { sessionContent }),
          ...(coordination || delegating ? { canPageReports: !!task.canPageReports } : {}),
          ...(observed && { observed: observed.map((r) => r.taskId!) }),
        },
        { taskId: task.id, type, data: { ...details, ...data } },
      )
      if (type === 'tool.completed' && tool?.fileOperation === 'page-read') task.fileReads.observe(call.arguments, content)
      if (sessionContent !== undefined) sessionToolText.set(call.id, sessionContent)
      if (observed) team.observed(task.id, observed)
      observeTest(content, false)
      return content
    }
    const unknown = (message: string): never => {
      if (!previous?.unknown)
        log.commit(
          key,
          { ...intent, phase: 'started', unknown: true },
          { taskId: task.id, type: 'tool.unknown', data: { ...details, error: message } },
        )
      throw new Error('Outcome unknown for write operation ' + op + '; inspect before retrying')
    }
    if (previous && effect === 'write' && !task.workspace)
      return unknown('Recovered a write intent without a result')
    let args: JsonObject
    let proposedFile: JsonObject | undefined
    let reviewedEdit: JsonObject | undefined
    try {
      if (!tool && !delegating && !coordination && !artifact && !recall)
        throw new Error('Tool is not available to this task')
      args = parseArgs(call)
      if (
        (tool && !tool.validate(args)) ||
        (recall && !compile(contextRecall.inputSchema)(args)) ||
        (delegating && !validateDelegate(args)) ||
        (coordination && !compile(coordination.inputSchema)(args))
      )
        throw new Error('Arguments do not match the tool schema')
      if (tool?.fileOperation === 'whole-file-edit') task.fileReads.requireWholeFile(args)
      if (delegating || coordination?.name === 'spawn_tasks') parseDelegation(args)
      if (artifact) {
        if (!compile(call.name === 'read_artifact' ? readArtifact.inputSchema : artifactInput)(args)) throw new Error('Invalid artifact arguments')
        if (args.view === 'change' && (args.offset !== undefined || args.limit !== undefined))
          throw new Error('Use view=file for proposal text pages')
        proposedFile = log.read('artifact/' + args.id)
        if (!proposedFile) throw new Error('Unknown artifact in this run')
        if (call.name === 'apply_artifact') {
          reviewedEdit = {
            path: proposedFile.path!,
            revision: proposedFile.baseRevision!,
            text: proposedFile.text!,
          }
          if (!rootTools.get('file_edit')!.validate(reviewedEdit))
            throw new Error('Proposed edit falls outside the root tool schema')
        }
      }
    } catch (error) {
      const message = errorMessage(error)
      return done(JSON.stringify({ error: message, executed: false }), 'tool.rejected', { error: message })
    }
    task.signal.throwIfAborted()
    const filePatch = call.name === 'file_patch' || tool?.fileOperation === 'file-patch'
    const requiresApproval =
      approvalTools.includes(call.name) ||
      (protectWholeFile && (call.name === 'apply_artifact' || tool?.fileOperation === 'whole-file-edit' || filePatch)) ||
      (filePatch && protectedFileOps.has('file-patch'))
    const approval =
      requiresApproval && options.approvals
        ? await awaitApproval(
            log,
            options.approvals,
            {
              ...details,
              runId,
              taskId: task.id,
              grantDigest,
              inputDigest: reviewedEdit ? stableId(digest, canonical(reviewedEdit)) : digest,
            },
            reviewedEdit ? { ...args, fileEdit: reviewedEdit } : args,
            task.signal,
          )
        : undefined
    const execute = async () => {
      task.signal.throwIfAborted()
      if (approval && (!approval.allowed || Date.now() >= approval.expiresAt)) {
        const error = 'Approval denied or expired'
        return done(JSON.stringify({ error, executed: false }), 'tool.rejected', { error })
      }
      if (!previous)
        log.commit(
          key,
          { ...intent, phase: 'started' },
          { taskId: task.id, type: 'tool.started', data: intent },
        )
      if (approval) {
        // Recording intent can block on another SQLite writer. Stop commands or expiry may win
        // during that wait. No external method has run, so an intervening cancellation is known.
        controls.refresh()
        if (task.signal.aborted || Date.now() >= approval.expiresAt) {
          const error = 'Approval interrupted or expired before dispatch'
          return done(JSON.stringify({ error, executed: false }), 'tool.rejected', { error })
        }
      }
      let observed: JsonObject[] | undefined
      let result: ReturnType<typeof boundedResult>
      try {
        let value: Json
        if (recall) value = recall(args)
        else if (delegating) {
          const reports = await dispatchChildren(args, task, context)
          const views = compactReports ? presentReports(task, reports) : inlineDelegation(reports)
          value = views
          if (sessionReport && views.some(report => report.truncated))
            sessionContent = boundedResult(inlineDelegation(reports)).output
        } else if (coordination) {
          if (call.name === 'spawn_tasks') value = spawn()
          else if (call.name === 'wait_tasks') {
            observed = await team.wait(task.id, args.ids as string[], args.mode === 'any', task.signal)
            const views: JsonObject[] = compactReports ? presentReports(task, observed).map((report) => {
              if (!team.wasObserved(task.id, String(report.taskId))) return report
              const pointer = { taskId: report.taskId!, status: report.status!, previouslyReturned: true }
              return JSON.stringify(pointer).length < JSON.stringify(report).length ? pointer : report
            }) : observed
            value = views
            if (sessionReport && views.some(report => report.truncated || report.previouslyReturned))
              sessionContent = boundedResult(observed).output
          } else {
            const child = String(args.id)
            const saved = call.name === 'task_result' && compactReports ? log.read('task/' + child) : undefined
            const isRelated = saved && ((saved.plan as JsonObject)?.parentId === task.id || task.dependencies?.has(child))
            const report = isRelated && saved.phase === 'done' ? saved.report as JsonObject : team.result(task.id, child)
            if (call.name === 'task_result') {
              if (!compactReports || ['running', 'queued'].includes(String(report.status))) value = report
              else {
                const pageRequested = args.offset !== undefined || args.limit !== undefined || args.section !== undefined
                if (args.section === 'evidence') {
                  const record=log.read('citations/'+child)
                  if (!record || record.parentId!==task.id) throw Error('No cited originals available to this task')
                  const all=record.passages as Json[], offset=Number(args.offset??0)
                  if (offset>all.length) throw Error('Evidence offset beyond the end')
                  const evidence=all.slice(offset,offset+Number(args.limit??all.length)), end=offset+evidence.length
                  value={taskId:child,evidence,nextOffset:end<all.length?end:null}
                } else value = pageRequested ? reportPage(report, args) : presentReports(task, [report])[0]!
                if (!pageRequested && sessionReport && value.truncated) sessionContent = boundedResult(report).output
                if (!pageRequested && options.asyncTeam && (saved?.plan as JsonObject)?.parentId === task.id)
                  observed = [report]
              }
            } else {
              if (!store.command) throw new ToolNotExecutedError('Store has no task command channel')
              store.command(principal, runId, {
                id: op,
                taskId: child,
                action: call.name === 'stop_task' ? 'stop' : 'message',
                text: String(args.text ?? args.reason),
              })
              value = { taskId: child, queued: true }
            }
          }
        } else if (artifact) {
          value =
            call.name === 'read_artifact'
              ? reviewProposal(proposedFile!, args, () => {
                  const inputs = log.read('inputs/' + proposedFile!.taskId)?.files as WorkspaceFiles | undefined
                  return inputs?.[String(proposedFile!.path)]
                })
              : await rootTools.get('file_edit')!.execute(reviewedEdit!, context)
        } else value = await tool!.execute(args, context)
        result = boundedResult(value)
      } catch (error) {
        const message = errorMessage(error)
        if (error instanceof ToolNotExecutedError) {
          const rejection = { error: message, executed: false, ...(error.details && { diagnostic: error.details }) }
          const bounded = boundedResult(rejection)
          const receipt = bounded.bytes <= maxResultBytes ? rejection : { error: message, executed: false }
          return done(JSON.stringify(receipt), 'tool.rejected', receipt)
        }
        if (effect === 'write') return unknown(message)
        task.signal.throwIfAborted()
        return done(JSON.stringify({ error: message }), 'tool.failed', { error: message })
      }
      return done(result.output, 'tool.completed', result, observed)
    }
    return delegating || coordination ? execute() : io.run(effect === 'read', execute)
  }

  async function appendResults(task: Task, calls: ToolCall[], messages: Message[]) {
    let index = 0
    while (index < calls.length) {
      task.signal.throwIfAborted()
      const first = index
      while (index < calls.length && task.tools.get(calls[index]!.name)?.effect === 'read') index++
      if (index > first) {
        const reads = calls.slice(first, index)
        const results = await Promise.allSettled(reads.map((call) => callTool(task, call)))
        for (const [i, r] of results.entries()) {
          if (r.status === 'rejected') throw r.reason
          messages.push({ role: 'tool', callId: reads[i]!.id, content: r.value })
        }
      } else {
        const call = calls[index++]!
        const content = await callTool(task, call)
        messages.push({ role: 'tool', callId: call.id, content })
      }
    }
  }

  async function loop(task: Task): Promise<string> {
    const messages: Message[] = []
    if (task.instructions) messages.push({ role: 'system', content: task.instructions })
    if (!task.depth) messages.push(...history)
    const exposed = new Map<string,EvidencePassage>()
    const pins = new Set<number>()
    const historyStart = messages.length
    messages.push({ role: 'user', content: task.prompt })
    const tools = [...task.tools.values()].map((t) => t.spec)
    if (canDelegate(task)) {
      tools.push(delegate)
      if (options.asyncTeam) tools.push(...teamTools)
    }
    const seen = new Set<string>(),
      consumed = new Set<string>()
    let repairs = 0
    for (let turn = 0; turn < task.maxSteps; turn++) {
      task.signal.throwIfAborted()
      const key = 'model/' + task.id + '/' + turn
      const saved = log.read(key)
      const notes =
        (saved?.notes as unknown as ReturnType<typeof controls.messages> | undefined) ??
        controls.messages(task.id, consumed)
      for (const note of notes) {
        pins.add(messages.length)
        consumed.add(note.id)
        messages.push({ role: 'user', content: note.text })
      }
      const roundTools = task.canPageReports
        ? [...tools.filter(t => t.name !== reportReader.name), reportReader]
        : tools
      const visibleTools = hasProposals && !task.depth ? [...roundTools, ...proposalTools(task)] : roundTools
      const view = projectContext(messages, visibleTools, historyStart, pins, task.contextBytes ?? contextBytes, task.depth ? undefined : sessionEvidence,
        task.contextBytes === undefined && options.contextBytes === undefined)
      for (const item of view.selected??[]) if(item.id.startsWith('m')) exposed.set(item.id,item)
      const recall=view.recall
      task.recallContext = recall && (args => {
        const previous=typeof args.id==='string' ? exposed.get(args.id) : undefined
        return previous ? {passages:[{...previous}]} : recall(args)
      })
      if (view.receipt && !saved?.reply && !log.read('context/' + task.id + '/' + turn))
        log.commit('context/' + task.id + '/' + turn, view.receipt,
          { taskId:task.id, type:'context.compacted', data:view.receipt })
      const reply = await infer({
        taskId: task.id,
        turn,
        provider: task.provider,
        signal: task.signal,
        reserveParent: task.depth > 0,
        taskLimit: task.roleLimit,
        tools: view.tools,
        messages: view.messages,
        notes,
        seen,
        key,
        saved,
      })
      messages.push({
        role: 'assistant',
        content: reply.text,
        calls: reply.calls,
        ...(reply.providerState && { providerState: reply.providerState }),
      })
      if (reply.calls.length) {
        const from=messages.length
        await appendResults(task, reply.calls, messages)
        for(const [i,call] of reply.calls.entries()){
          if (call.name!==contextRecall.name) continue
          // Rehydrate exactly the same publication grant when a tool result came from the journal.
          try {
            const page=JSON.parse(messages[from+i]!.content) as {passages?:EvidencePassage[]}
            for(const item of page.passages??[])if(item.id.startsWith('m'))exposed.set(item.id,item)
          } catch { /* A rejected or oversized result grants no additional source. */ }
        }
        continue
      }
      const joinKey = 'join/' + task.id + '/' + turn
      const recordedJoin = log.read(joinKey)
      const pending = recordedJoin ? [] : team.pending(task.id)
      if (recordedJoin || pending.length) {
        const reports = recordedJoin
          ? (recordedJoin.reports as JsonObject[])
          : await team.wait(task.id, pending, false, task.signal)
        // Persist the parent transition before hiding any finished child from pending().
        if (!recordedJoin) log.commit(joinKey, { reports })
        team.observed(task.id, reports)
        const views = compactReports ? presentReports(task, reports, 8192) : reports
        const prefix = 'Your remaining children have finished. Give the final result using these reports: '
        const message: Message = { role: 'user', content: prefix + excerpt(JSON.stringify(views), 8192) }
        if (options.sessionId && !task.depth && compactReports && views.some(view => view.truncated))
          sessionJoinText.set(message, prefix + excerpt(JSON.stringify(reports), 8192))
        messages.push(message)
        continue
      }
      const feedback = await acceptance.check(
        { id: task.id, root: !task.depth, validate: task.validate, signal: task.signal, testFeedback: task.publicTestGate?.feedback },
        turn,
        reply.text,
      )
      if (feedback) {
        if (++repairs > maxRepairs) throw new Error('Output acceptance failed: ' + excerpt(feedback, 2048))
        messages.push({ role: 'user', content: excerpt(feedback, 8192) })
        continue
      }
      if (controls.messages(task.id, consumed).length) continue
      task.signal.throwIfAborted()
      if (!log.sealTask(task.id, consumed)) continue
      if (task.parentId && exposed.size) {
        const ids=new Set(reply.text.match(/\bm\d+\.\d+\b/gu)??[])
        // Some providers expose their opaque tool receipt as the citation. Resolve it only
        // to passages actually presented to this child, never to a new read of the workspace.
        const words=new Set(reply.text.match(/[\w-]+/gu)??[])
        const tagged=new Set(reply.text.match(/\btool:[\w-]+/gu)??[])
        for(const ref of exposed.keys()){
          const index=Number(ref.slice(1,ref.indexOf('.')))
          const message=messages[index]
          if(message?.role==='tool' && ((message.callId.length>=12 && words.has(message.callId)) ||
            tagged.has('tool:'+message.callId)))ids.add(ref)
        }
        const cited=[...ids].flatMap(id=>exposed.get(id)??[]).slice(0,4)
        if(cited.length)log.commit('citations/'+task.id,{parentId:task.parentId,passages:cited.map(p=>({...p}))})
      }
      if (!task.depth && options.sessionId) {
        const transcript = messages.slice(historyStart).map(message => {
          const content = message.role === 'tool' ? sessionToolText.get(message.callId) : sessionJoinText.get(message)
          return content === undefined ? message : { ...message, content }
        })
        log.commit('transcript', { messages: transcript as unknown as Json })
      }
      return reply.text
    }
    throw new Error('Task model step budget exhausted')
  }
  let status: Exclude<RunRecord['status'], 'running'>, output: string
  try {
    if (options.sessionId) {
      if (!store.attachSession) throw new Error('Store does not support sessions')
      history = store.attachSession(
        principal,
        runId,
        options.sessionId,
        stableId(
          scopeKey,
          provider.id,
          canonical(grants),
          instructions,
          canonical(roleBindings),
          childProvider.id,
          ...(allowDelegation || options.captureFiles || options.childTools
            ? [
                canonical({
                  allowDelegation,
                  maxDepth,
                  asyncTeam: !!options.asyncTeam,
                  capture: !!options.captureFiles,
                  scopedChildTools: !!options.childTools,
                }),
              ]
            : []),
          ...(options.publicTests ? [publicTestName, options.publicTests.id] : []),
          ...(options.approvals ? [canonical([...new Set(options.approvals.tools)].sort())] : []),
        ),
        contextBytes && store.sessionEvidence ? 3 : undefined,
        contextBytes || undefined,
      )
      if (contextBytes) sessionEvidence = store.sessionEvidence?.(principal, runId)
    }
    await acceptance.captureBaseline(rootSignal)
    if (!log.read('root'))
      log.commit(
        'root',
        { started: true },
        {
          taskId: runId,
          type: 'task.started',
          data: { provider: provider.id, scopeDigest: stableId(scopeKey), attemptId: attemptId(runId) },
        },
      )
    output = await loop({
      fileReads: new FileReadCoverage(),
      id: runId,
      allowDelegation,
      depth: 0,
      signal: rootSignal,
      provider,
      prompt,
      instructions,
      tools: rootTools,
      publicTestGate: options.publicTests && new PublicTestGate(),
      validate: validateOutput,
      maxSteps,
    })
    rootSignal.throwIfAborted()
    status = 'completed'
  } catch (error) {
    status =
      rootSignal.aborted && !ledgerFailure.signal.aborted && !deadline?.aborted ? 'cancelled' : 'failed'
    output = errorMessage(error)
  } finally {
    lifecycle.abort()
    await team.settle()
    controls.close()
  }
  emit(runId, 'task.' + status, { output })
  return store.finish(principal, runId, status, output)
}
