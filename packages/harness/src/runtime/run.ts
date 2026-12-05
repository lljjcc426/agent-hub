import { bindCollaboration, collaborationProvider, collaborationSkillInstructions } from './collaboration.js'
import { SdkPeers, peerTools } from './sdk-peers.js'
import { peerInstructions } from './peer-team.js'
import {publishedConnectorEvidence,recheckCachedOutput} from './connector-evidence.js'
import type { ConnectorScope } from '../connectors/manager.js'
import { TaskToolSurface } from './tool-surface.js'
import { runJournaledProgram, checkProgramGrants } from './tool-program.js'
import { codeTool } from '../tools/code-mode.js'
import { RunOriginals } from './result-store.js'
import { serializeResult } from '../tools/results.js'
import { contextRecall, projectContext } from '../context/projection.js'
import type { EvidencePassage, SessionEvidence } from '../context/evidence.js'
import { PublicTestGate, publicTestName } from './public-tests.js'
import { TaskProgress, type ToolReceipt } from './progress.js'
import { FileReadCoverage } from './file-read-coverage.js'
import { createHash } from 'node:crypto'
import { ToolNotExecutedError, ToolArgumentError } from '../contracts/errors.js'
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
import { InFlight } from '../environments/in-flight.js'
import { createProposalWorkspace } from '../environments/proposals.js'
import { createArtifactReader, unavailableProposal, type ArtifactRead } from './artifact-reader.js'
import { reviewProposal } from './proposal-review.js'
import { ToolDispatch } from '../tools/dispatch.js'
import { configure } from './configuration.js'
import { outputAcceptance } from './acceptance.js'
import { awaitApproval } from './approval.js'
import { budget } from './budget.js'
import { handoffs, inlineDelegation, reportPage, reportReader } from './handoff.js'
import { TaskTeam, teamDefinitions } from './team.js'
import { TaskControls } from './control.js'
import { delegationSchema, parseDelegation, schedule, withDependencyProposals } from './delegate.js'
import { executionLog, stableId } from './journal.js'
import {
  canonical,
  errorMessage,
  taskErrorMessage,
  schemaError,
  excerpt,
  maxResultBytes,
  parseArgs,
  register,
  type Registered,
} from './registry.js'

const delegationReports = new Set(['delegate', 'wait_tasks', 'task_result'])
const artifactInput: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
}
const artifactReader = createArtifactReader(/^[0-9a-f]{64}$/, 'Single id returns the full small proposal by default. Use view=change for one diff.')
const readArtifact = artifactReader.definition
const applyArtifact = {
  name: 'apply_artifact',
  description: 'Apply one proposed file to the root workspace at its original version.',
  inputSchema: artifactInput,
}

interface Task {
  connectors?: ConnectorScope
  surface?: TaskToolSurface
  offered?: Set<string>
  callable?: ReadonlySet<string>
  evidenceChecks?: Map<string, () => Promise<void>>
  fileReads: FileReadCoverage
  id: string
  provider: ModelProvider
  prompt: string
  instructions: string
  tools: Map<string, Registered>
  allowDelegation: boolean
  templateTools?: readonly string[]
  requestedTools?: readonly string[]
  peersAllowed?:boolean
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
  const raw = serializeResult(value)
  const bytes = Buffer.byteLength(raw)
  const output =
    bytes <= maxResultBytes
      ? raw
      : JSON.stringify({ truncated: true, bytes, preview: excerpt(raw, Math.floor(maxResultBytes / 6) - 64) })
  return { output, bytes }
}

export async function runHarness(options: RunOptions): Promise<RunRecord> {
  // A session is bound to host policy. A collaboration template is a per-input snapshot.
  const sessionInstructions = options.instructions ?? ''
  const sessionRoles = options.sessionId && options.collaboration ? options.roles ?? {} : undefined
  if (options.collaboration) options = bindCollaboration(options, options.collaboration)
  // Bind host policy before invoking callbacks. Signal and provider/service instances stay live.
  options = {
    ...options,
    toolExposure: options.toolExposure && { ...options.toolExposure, rootActions:options.toolExposure.rootActions && [...options.toolExposure.rootActions], inline:[...(options.toolExposure.inline??[])] },
    limits: options.limits && { ...options.limits },
    resultRetention: options.resultRetention && { ...options.resultRetention },
    modelRetry: options.modelRetry && { ...options.modelRetry },
    repositoryRepair: options.repositoryRepair && {
      id: options.repositoryRepair.id,
      snapshot: options.repositoryRepair.snapshot.bind(options.repositoryRepair),
      verify: options.repositoryRepair.verify.bind(options.repositoryRepair),
    },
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
            connectorGrants: role.connectorGrants && structuredClone(role.connectorGrants),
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
    modelRetry,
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
    sessionRoleBindings,
    fingerprint,
  } = configure(options, sessionRoles)
  const approvalTools = options.approvals?.tools ?? []
  const protectedFileOps = new Set(approvalTools.map(name => rootTools.get(name)?.fileOperation))
  const protectWholeFile = approvalTools.includes('file_edit') || protectedFileOps.has('whole-file-edit')
  const connectorOnly = !!options.connectors && !options.captureFiles && !options.childTools
  const delegateSchema = delegationSchema([...roles.keys()], connectorOnly ? 'none' : 'files')
  const teamTools = teamDefinitions(delegateSchema)
  const coordinationNames = new Set([...teamTools,...peerTools].map(tool=>tool.name))
  const delegate: ToolDefinition = {
    name: 'delegate',
    description: connectorOnly
      ? 'Delegate a batch of connector tasks. Give each assistant a prompt and the role authorized to read the resource. Returns their reports.'
      : 'Delegate a batch of tasks. Each receives its prompt and selected files. Optional key and after declare dependencies. writeFiles permits private proposals only. Return all reports.',
    inputSchema: delegateSchema,
  }
  const validateDelegate = compile(delegationSchema(undefined, connectorOnly ? 'empty-lists' : 'files'))
  if (options.resume && !store.takeOver) throw new Error('This store does not support recovery')
  const claim = options.resume
    ? store.takeOver!(principal, requestId, fingerprint)
    : store.claim(principal, requestId, fingerprint)
  if (!claim.fresh && claim.run.status === 'completed' && options.connectors) {
    await recheckCachedOutput(
      options.connectors,
      store.journal?.(principal, claim.run.runId),
      claim.run.runId,
      options.signal ?? new AbortController().signal,
    )
  }
  try {
    void Promise.resolve(options.onClaimed?.({ ...claim.run })).catch(() => {})
  } catch {}
  if (!claim.fresh) return claim.run
  const runId = claim.run.runId
  const grantDigest = stableId(
    scopeKey,
    canonical(grants),
    ...(options.connectors ? [options.connectors.key] : []),
  )
  const ledgerFailure = new AbortController()
  const log = executionLog(store, principal, runId, (error) => ledgerFailure.abort(error))
  const originals = new RunOriginals(log, options, runId)
  const publishEvidence = options.connectors && publishedConnectorEvidence(log)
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
  const peers=options.asyncTeam ? new SdkPeers(log) : undefined
  const team = new TaskTeam({
    report(id) {
      const task = log.read('task/' + id)
      return task?.phase === 'done' ? task.report as JsonObject : { taskId: id, status: task ? 'running' : 'queued' }
    },
    wasObserved: (owner, id) => !!log.read('observed/' + owner + '/' + id),
    observe: (owner, id) => log.commit('observed/' + owner + '/' + id, { done: true }),
  })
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
  const sessionId = options.sessionId ?? claim.run.sessionId
  const rootTaskId = claim.run.taskId ?? runId
  const rootSignal = controls.attach(rootTaskId, runSignal)
  const io = new ToolDispatch(runSignal, concurrency),
    inferenceSlots = new ToolDispatch(runSignal, concurrency)
  const meter = budget(log, { ...options.limits, maxSteps, maxToolCalls, maxChildren, maxTokens, maxCostMicros })
  function emit(taskId: string, type: string, data: JsonObject) {
    try {
      store.append(principal, runId, { taskId, type, data: { ...data, attemptId: attemptId(taskId) } })
    } catch (cause) {
      const error = new Error('Could not persist run event: ' + type, { cause })
      ledgerFailure.abort(error)
      throw error
    }
  }
  const infer = inferenceRunner(log, meter, inferenceSlots, maxInput, emit, attemptId, modelRetry, options)
  function canDelegate(task: Task) {
    return task.allowDelegation && task.depth < maxDepth
  }
  function permits(task: Task, name: string) {
    return !task.templateTools || task.templateTools.includes(name)
  }
  function childToolScope(parent: Task, roleTools?: readonly string[]) {
    if (!options.collaboration) return undefined
    return parent.templateTools && roleTools ? roleTools.filter(name => permits(parent,name))
      : roleTools ?? parent.templateTools
  }
  function coordinationFor(task: Task) {
    const tools = canDelegate(task) ? [delegate, ...(options.asyncTeam ? teamTools : [])] : []
    if (peers) tools.push(...peerTools.filter(t => task.peersAllowed || (!task.depth && t.name==='team_board' && canDelegate(task))))
    return task.templateTools ? tools.filter(t=>permits(task,t.name)) : tools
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
    const searches = new InFlight<import('../contracts/index.js').Json>()
    const plans = parseDelegation(args)
    meter.children(plans.length, 'batch/' + owner.operationId)
    if(peers)for(const [index,plan] of plans.entries()){
      const role=plan.role ? roles.get(plan.role) : undefined
      // Custom readers and connector evidence can be task scoped even for identical nominal roles.
      // A host with such readers can supply its own independently authorized PeerTeam adapter.
      const eligible=!options.childTools && !role?.connectorGrants?.length && permits(parent,'message_peer') && (!role?.tools || role.tools.includes('message_peer'))
      if(eligible)peers.register(stableId(runId,owner.operationId,index),parent.id,plan.key,
        stableId(parent.id,JSON.stringify([...plan.files].sort()),JSON.stringify(plan.after.map(key=>stableId(runId,owner.operationId,plans.findIndex(p=>p.key===key))).sort())))
    }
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
      if (finished?.phase === 'done') {
        const report=finished.report as JsonObject
        peers?.state(id,String(report.status))
        return report
      }
      const role = plan.role ? roles.get(plan.role) : undefined
      const templateRole = plan.role ? options.collaboration?.template.roles.find(candidate => candidate.id === plan.role) : undefined
      const bound = collaborationProvider(options.collaboration, templateRole, role?.provider ?? childProvider)
      const metadata = {
        parentId: parent.id,
        operationId: owner.operationId,
        planDigest,
        attemptId: attemptId(id),
        index,
        provider: priorPlan?.provider ?? bound?.id ?? null,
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
        if (!bound?.id) throw new Error('Model settings unavailable for role '+plan.role+'. Choose another role or delegate without a role.')
        if (priorPlan?.provider && priorPlan.provider !== bound.id) throw new Error('The model previously bound to role '+plan.role+' is unavailable.')
        if (deps.some((dep) => dep.status !== 'completed')) throw new Error('Upstream task did not complete')
        let workspace: Task['workspace']
        const context = { ...owner, taskId: id, attemptId: attemptId(id), signal }
        if (options.captureFiles || parent.workspace) {
          const key = 'inputs/' + id
          let inputs = log.read(key)?.files as WorkspaceFiles | undefined
          if (!inputs) {
            const captured = parent.workspace
              ? parent.workspace.readFiles(plan.files)
              : await options.captureFiles!(plan.files, context)
            inputs = deps.length ? withDependencyProposals(captured, deps, id => log.read('artifact/' + id)) : captured
            log.commit(key, { files: inputs as unknown as JsonObject })
          }
          if (parent.workspace && plan.writeFiles.some((path) => !parent.workspace!.canWrite(path)))
            throw new Error('Write outside the parent proposal grant')
          if (plan.writeFiles.length && parent.tools.get('file_edit')?.effect !== 'write')
            throw new Error('Parent has no file write grant')
          workspace = createProposalWorkspace(inputs, plan.writeFiles, {
            search: parent.tools.has('file_search'), searches,
            patch: parent.tools.has('file_patch'),
          })
        } else if (plan.writeFiles.length || (plan.files.length && !options.childTools))
          throw new Error('This host cannot supply the requested workspace')
        // Custom scoped readers are a root-only extension. A nested task can capture only its parent materials.
        const offered =
          workspace?.tools ??
          (parent.depth === 0 ? await options.childTools?.(plan.files, context) : undefined) ??
          []
        const connectors = role?.connectorGrants?.length
          ? parent.connectors?.narrow(role.connectorGrants)
          : undefined
        const templateTools = childToolScope(parent,role?.tools)
        const inherited = [...offered, ...(connectors?.tools ?? [])].filter(
          (t) =>
            parent.tools.get(t.name)?.effect === t.effect &&
            (t.effect === 'read' || (workspace && (t.name === 'file_edit' || t.name === 'file_patch'))) &&
            (!role?.tools || role.tools.includes(t.name)) && permits(parent,t.name),
        )
        const upstream = compactReports ? handoffs(deps, 8192) : deps
        const peersAllowed=!!peers?.room.member(id)
        const roster=peersAllowed ? peers!.room.roster(id).slice(0,8) : []
        if(peersAllowed)peers!.state(id,'running')
        const task: Task = {
          peersAllowed,
          fileReads: new FileReadCoverage(),
          canPageReports: compactReports && upstream.some(view => view.truncated === true),
          parentId: parent.id,
          contextBytes: role?.contextBytes && parent.contextBytes ? Math.min(role.contextBytes,parent.contextBytes) : role?.contextBytes ?? parent.contextBytes,
          dependencies: new Set(metadata.dependencies),
          id,
          templateTools,
          requestedTools: templateRole?.tools,
          allowDelegation: parent.allowDelegation && (!role?.tools || role.tools.includes('delegate') ||
            (!!options.collaboration && !!options.asyncTeam && role.tools.includes('spawn_tasks'))),
          depth: parent.depth + 1,
          signal,
          provider: bound,
          workspace,
          tools: register(inherited, compile), connectors,
          maxSteps: role?.maxSteps ?? maxSteps,
          roleLimit: role?.maxSteps,
          validate: role?.outputSchema && compile(role.outputSchema),
          prompt: plan.prompt,
          instructions: [
            'Work on the assigned task and return findings to your parent. Available files: ' +
              JSON.stringify(plan.files),
            plan.writeFiles.length ? 'Edits stage automatically. When finished, return your findings; your parent receives the proposals.' : 'Your inputs are read-only.',
            roster.length ? peerInstructions+' Teammates: '+JSON.stringify(roster) : undefined,
            role?.instructions,
            options.collaboration?.template.sharedInstructions,
            templateRole?.instructions,
            collaborationSkillInstructions(options.collaboration,templateRole,id,log),
            deps.length ? 'Your assigned files include the proposed versions from your direct dependencies. Upstream task reports: ' + excerpt(JSON.stringify(upstream), 8192) : '',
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
        report = { taskId: id, status: signal.aborted ? 'cancelled' : 'failed', error: taskErrorMessage(error) }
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
      peers?.state(id,String(report.status))
      team.changed()
      return report
    })
    return reports
  }

  function trackConnectorEvidence(task: Task, name: string, args: JsonObject, ctx: ToolContext) {
    const scope = task.connectors
    if (!scope?.hasPolicy(name)) return
    task.evidenceChecks ??= new Map()
    task.evidenceChecks.set(canonical([name, args]), () => scope.check(name, args, { ...ctx, signal: task.signal }))
    publishEvidence?.(name, args, ctx)
  }

  class UnknownToolEffect extends Error {}

  async function callTool(task: Task, call: ToolCall, withheld?: string, programOperation?: string, signal=task.signal): Promise<ToolReceipt> {
    // Provider call IDs may restart in a later activation of the same hosted task.
    const op = programOperation ?? (claim.run.taskId
      ? stableId(runId, task.id, requestId, call.id)
      : stableId(runId, task.id, call.id)),
      key = 'tool/' + op
    const details = { operationId: op, callId: call.id, name: call.name, attemptId: attemptId(task.id) }
    const tool = task.tools.get(call.name)
    const program = options.codeMode === true && call.name === codeTool.name
    const recall = call.name === contextRecall.name ? task.recallContext : undefined
    const delegating = canDelegate(task) && permits(task,'delegate') && call.name === 'delegate'
    const coordination = call.name === reportReader.name && task.canPageReports
      ? reportReader
      : coordinationNames.has(call.name)
        ? coordinationFor(task).find(t=>t.name===call.name) : undefined
    const spawn = () => {
      const raw = parseArgs(call)
      const plans = parseDelegation(raw)
      const ids = plans.map((_, index) => stableId(runId, op, index))
      meter.children(ids.length, 'batch/' + op)
      return team.start(op, task.id, ids, () => dispatchChildren(raw, task, context))
    }
    const artifact = proposalTools(task).some((t) => t.name === call.name)
    const effect = tool?.effect ?? (call.name === 'apply_artifact' ? 'write' : 'read')
    const effectiveGrant = task.connectors ? stableId(grantDigest, task.connectors.key) : grantDigest
    const context = {
      principal,
      ...(sessionId && {sessionId, scopeKey}),
      runId,
      taskId: task.id,
      attemptId: details.attemptId,
      grantDigest: effectiveGrant,
      operationId: op,
      callId: call.id,
      signal: signal,
    }
    const digest = createHash('sha256').update(call.arguments).digest('hex')
    const previous = log.read(key)
    const trackEvidence = () => {
      if (task.connectors?.hasPolicy(call.name)) trackConnectorEvidence(task, call.name, parseArgs(call), context)
    }
    if (previous && (previous.name !== call.name || previous.inputDigest !== digest))
      throw new Error('Recovered tool identity mismatch')
    const observeTest = (content: string, recovered: boolean) => {
      task.publicTestGate?.observe(call.name, effect === 'write', content, recovered)
    }
    if (previous?.phase === 'done') {
      if (task.connectors?.has(call.name)) await task.connectors.check(call.name, parseArgs(call), context)
      if (task.surface && call.name === task.surface.readerName && previous.outcome === 'tool.completed') {
        const page = await task.surface.reader().execute(parseArgs(call), context)
        return { content: JSON.stringify(page), outcome: 'tool.completed' }
      }
      if (previous.outcome === 'tool.completed') trackEvidence()
      if (program && task.surface) {
        await checkProgramGrants(log, op, task.connectors, context)
        if (previous.hasOriginal === true) task.surface.hasOriginal = true
      }
      observeTest(String(previous.content), true)
      if (task.workspace && Array.isArray(previous.changes))
        task.workspace.restore(previous.changes as JsonObject[])
      // Successful spawn receipts contain task IDs. A rejected batch has no work to restore.
      if (coordination?.name === 'spawn_tasks' && Array.isArray(JSON.parse(String(previous.content)))) spawn()
      if (!task.depth && typeof previous.sessionContent === 'string') sessionToolText.set(call.id, previous.sessionContent)
      if (previous.canPageReports === true) task.canPageReports = true
      if (coordination && Array.isArray(previous.observed))
        team.observed(
          task.id,
          previous.observed.map((taskId) => ({ taskId })),
        )
      if (tool?.fileOperation === 'page-read') task.fileReads.observe(call.arguments, String(previous.content))
      return { content: String(previous.content), outcome: previous.outcome as string | undefined, checkFailure: previous.checkFailure === true }
    }
    const sessionReport = !!options.sessionId && !task.depth && compactReports
    let sessionContent: string | undefined
    const intent = { ...details, effect, inputDigest: digest, taskId: task.id }
    const done = (content: string, type: string, data: JsonObject, observed?: JsonObject[], checkFailure = false) => {
      const changes = task.workspace && effect === 'write' ? task.workspace.changes() : undefined
      log.commit(
        key,
        {
          ...intent,
          phase: 'done',
          ...(program && task.surface?.hasOriginal && { hasOriginal: true }),
          content,
          outcome: type,
          ...(checkFailure && { checkFailure }),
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
      return { content, outcome: type, checkFailure }
    }
    const unknown = (message: string): never => {
      if (!previous?.unknown)
        log.commit(
          key,
          { ...intent, phase: 'started', unknown: true },
          { taskId: task.id, type: 'tool.unknown', data: { ...details, error: message } },
        )
      throw new UnknownToolEffect('Outcome unknown for write operation ' + op + '; inspect before retrying')
    }
    if (previous && effect === 'write' && (!task.workspace || !tool?.fileOperation))
      return unknown('Recovered a write intent without a result')
    if (withheld === call.name) {
      const error = 'This tool is paused for this turn after repeated failures. Choose another offered action.'
      return done(JSON.stringify({ error, executed: false }), 'tool.rejected', { error })
    }
    let args: JsonObject
    let readRequest: ArtifactRead | undefined
    let proposedFile: JsonObject | undefined
    let reviewedEdit: JsonObject | undefined
    try {
      if (task.offered && !task.offered.has(call.name) && !task.callable?.has(call.name))
        throw new Error('Tool was not offered in this task turn')
      if (!tool && !delegating && !coordination && !artifact && !recall)
        throw new Error('Tool is not available to this task')
      args = parseArgs(call)
      if (tool && !tool.validate(args)) throw schemaError(tool.validate)
      if (task.connectors?.has(call.name)) await task.connectors.check(call.name, args, context)
      if (
        (recall && !compile(contextRecall.inputSchema)(args)) ||
        ((delegating || coordination?.name === 'spawn_tasks') && !validateDelegate(args)) ||
        (coordination && coordination.name !== 'spawn_tasks' && !compile(coordination.inputSchema)(args))
      )
        throw new Error('Arguments do not match the tool schema')
      if (tool?.fileOperation === 'whole-file-edit') task.fileReads.requireWholeFile(args)
      if (delegating || coordination?.name === 'spawn_tasks') parseDelegation(args, roles)
      if (artifact) {
        if (call.name === 'read_artifact') {
          readRequest = artifactReader.parse(args)
          if ('id' in readRequest) {
            proposedFile = log.read('artifact/' + readRequest.id)
            if (!proposedFile) throw new Error(unavailableProposal)
          }
        } else {
          if (!compile(artifactInput)(args)) throw new Error('invalid_arguments: apply_artifact takes one proposal id.')
          proposedFile = log.read('artifact/' + args.id)
          if (!proposedFile) throw new Error('Unknown artifact in this run')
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
      return done(JSON.stringify({ error: message, executed: false }), 'tool.rejected', { error: message }, undefined, true)
    }
    signal.throwIfAborted()
    const filePatch = call.name === 'file_patch' || tool?.fileOperation === 'file-patch'
    const requiresApproval =
      approvalTools.includes(call.name) ||
      (call.name === 'job_input' && approvalTools.includes('job_start')) ||
      (protectWholeFile && (call.name === 'apply_artifact' || tool?.fileOperation === 'whole-file-edit' || filePatch || tool?.fileOperation === 'file-change')) ||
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
              grantDigest: effectiveGrant,
              inputDigest: reviewedEdit ? stableId(digest, canonical(reviewedEdit)) : digest,
            },
            reviewedEdit ? { ...args, fileEdit: reviewedEdit } : args,
            signal,
          )
        : undefined
    const execute = async () => {
      signal.throwIfAborted()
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
        if (signal.aborted || Date.now() >= approval.expiresAt) {
          const error = 'Approval interrupted or expired before dispatch'
          return done(JSON.stringify({ error, executed: false }), 'tool.rejected', { error })
        }
      }
      let observed: JsonObject[] | undefined
      let result: ReturnType<typeof boundedResult>
      try {
        let value: Json
        if(coordination && peerTools.includes(coordination))value=peers!.call(call.name,task.id,op,args) as unknown as Json
        else if (recall) value = recall(args)
        else if (delegating) {
          const reports = await dispatchChildren(args, task, context)
          const views = compactReports ? presentReports(task, reports) : inlineDelegation(reports)
          value = views
          if (sessionReport && views.some(report => report.truncated))
            sessionContent = boundedResult(inlineDelegation(reports)).output
        } else if (coordination) {
          if (call.name === 'spawn_tasks') value = spawn()
          else if (call.name === 'wait_tasks') {
            observed = await team.wait(task.id, args.ids as string[], args.mode === 'any', signal)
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
          if (readRequest) {
            const originals = new Map<string, WorkspaceFiles | undefined>()
            value = artifactReader.read(readRequest, (id, page) => {
              const file = proposedFile ?? log.read('artifact/' + id)
              if (!file) return undefined
              return reviewProposal(file, page, () => {
                const taskId = String(file.taskId)
                if (!originals.has(taskId)) originals.set(taskId, log.read('inputs/' + taskId)?.files as WorkspaceFiles | undefined)
                return originals.get(taskId)?.[String(file.path)]
              })
            })
          } else value = await rootTools.get('file_edit')!.execute(reviewedEdit!, context)
        } else value = await tool!.execute(args, context)
        if (tool && call.name !== task.surface?.readerName &&
            (program || !task.surface?.controls.some(control => control.name === call.name))) {
          const raw = serializeResult(value),
            bytes = Buffer.byteLength(raw)
          const limit = options.resultRetention?.inlineBytes ?? (options.toolExposure || options.connectors ? 3072 : maxResultBytes)
          const output =
            bytes > limit ? await originals.retain(op, { taskId: task.id, name: call.name, args }, raw, task.surface!.readerName) : raw
          result = { output, bytes }
        } else result = boundedResult(value)
      } catch (error) {
        if (error instanceof UnknownToolEffect) throw error
        const message = errorMessage(error)
        if (error instanceof ToolNotExecutedError) {
          const rejection = { error: message, executed: false, ...(error.details && { diagnostic: error.details }) }
          const bounded = boundedResult(rejection)
          const receipt = bounded.bytes <= maxResultBytes ? rejection : { error: message, executed: false }
          return done(JSON.stringify(receipt), 'tool.rejected', receipt, undefined, error instanceof ToolArgumentError || !!error.details)
        }
        if (effect === 'write') return unknown(message)
        signal.throwIfAborted()
        return done(JSON.stringify({ error: message }), 'tool.failed', { error: message })
      }
      trackEvidence()
      return done(result.output, 'tool.completed', result, observed)
    }
    return delegating || coordination || program
      ? execute()
      : io.run(effect === 'read', execute)
  }

  async function appendResults(task: Task, calls: ToolCall[], messages: Message[], progress: TaskProgress, withheld?: string) {
    function append(call: ToolCall, receipt: ToolReceipt) {
      const operation = task.tools.get(call.name)?.fileOperation
      let hint = progress.observe(call, receipt, operation === 'file-patch' || operation === 'whole-file-edit')
      let content = receipt.content
      if (task.canPageReports && receipt.outcome === 'tool.completed' && (call.name === 'delegate' || call.name === 'wait_tasks'))
        progress.observeReportPreviews(content)
      if (task.canPageReports && operation === 'file-patch' && receipt.outcome === 'tool.rejected') {
        const response = JSON.parse(content)
        const diagnostic = response.diagnostic
        const path = diagnostic?.candidateRanges && parseArgs(call).path
        if (typeof path === 'string') {
          const report = progress.relatedReview(id => {
            if ((log.read('task/' + id)?.plan as JsonObject | undefined)?.parentId !== task.id) return false
            const files = log.read('inputs/' + id)?.files as WorkspaceFiles | undefined
            return files && Object.hasOwn(files,path) ? files[path]?.revision === diagnostic.revision : false
          })
          if (report) {
            response.relatedReview = { tool: reportReader.name, arguments: report,
              description: 'This assistant received the same file revision. Continue its report if needed to choose the intended occurrence.' }
            content = JSON.stringify(response)
          }
        }
      }
      if (operation === 'content-search' && receipt.outcome === 'tool.completed') {
        const page = JSON.parse(content) as JsonObject
        hint = progress.observeSearch(call, page)
        if (page.searchedRevision !== undefined) {
          delete page.searchedRevision
          content = JSON.stringify(page)
        }
      }
      if (hint) {
        const op = stableId(runId, task.id, call.id), key = 'progress/' + op
        if (!log.read(key)) log.commit(key, hint, { taskId: task.id, type: 'task.progress_hint',
          data: { name: call.name, operationId: op, ...hint } })
        const response = { ...JSON.parse(content), runtimeHint: hint.message }
        content = JSON.stringify(response)
        if (operation === 'content-search' && Buffer.byteLength(content) > maxResultBytes) {
          delete response.unreadableExamples
          content = JSON.stringify(response)
        }
      }
      task.surface?.observe(call.name, content)
      if (delegationReports.has(call.name)) task.surface?.observeHandoff(content)
      messages.push({ role: 'tool', callId: call.id, content })
    }
    let index = 0
    while (index < calls.length) {
      task.signal.throwIfAborted()
      const first = index
      while (index < calls.length && task.tools.get(calls[index]!.name)?.effect === 'read') index++
      if (index > first) {
        const reads = calls.slice(first, index)
        const results = await Promise.allSettled(reads.map((call) => callTool(task, call, withheld)))
        for (const [i, r] of results.entries()) {
          if (r.status === 'rejected') throw r.reason
          append(reads[i]!, r.value)
        }
      } else {
        const call = calls[index++]!
        append(call, await callTool(task, call, withheld))
      }
    }
  }

  async function loop(task: Task): Promise<string> {
    const messages: Message[] = []
    if (task.instructions) messages.push({ role: 'system', content: task.instructions })
    if (!task.depth) messages.push(...history)
    const exposed = new Map<string,EvidencePassage>()
    const pins = new Set<number>()
    let historyStart = messages.length
    messages.push({ role: 'user', content: task.prompt })
    const rootActions =
      !task.depth && options.toolExposure?.rootActions ? new Set(options.toolExposure.rootActions) : undefined
    const definitions = [...task.tools.values()]
      .map((t) => t.spec)
      .filter((t) => !rootActions || rootActions.has(t.name))
    const exposure = options.toolExposure ?? (task.connectors ? {} : undefined)
    const surface: TaskToolSurface = new TaskToolSurface(
      definitions,
      exposure,
      !!options.codeMode && permits(task,codeTool.name),
      originals,
      async (owner, name, args, context, ref) => {
        if (options.codeMode && owner === task.id && name === codeTool.name) {
          await checkProgramGrants(log, ref, task.connectors, context)
          return true
        }
        if (!surface.hasDefinition(name) && !(owner === task.id && surface.controls.some((t) => t.name === name)))
          return false
        const connected = task.connectors?.has(name)
        if (
          owner !== task.id &&
          (!connected ||
            (!task.dependencies?.has(owner) &&
              (log.read('task/' + owner)?.plan as JsonObject | undefined)?.parentId !== task.id))
        )
          return false
        if (connected) {
          await task.connectors!.check(name, args, context)
          trackConnectorEvidence(task, name, args, context)
        }
        return true
      },
      async (args, ctx) => {
        return runJournaledProgram(String(args.source), ctx, {
          log,
          originals,
          names: [...(task.callable ?? [])],
          isWrite: (name) => task.tools.get(name)?.effect === 'write',
          connected: (name) => !!task.connectors?.has(name),
          charge: (child) => meter.programCall(child),
          call: (call, child, signal) => callTool(task, call, undefined, child, signal),
          observe: (name, content) => surface.observe(name, content),
        })
      },
    )
    const discovery = surface.prime(task.prompt)
    if (discovery) {
      if (messages[0]?.role === 'system')
        messages[0] = { ...messages[0], content: messages[0].content + '\n' + discovery }
      else {
        messages.unshift({ role: 'system', content: discovery })
        historyStart++
      }
    }
    task.surface = surface
    surface.observeHandoff(task.instructions)
    for (const [name, tool] of register([...surface.controls, surface.reader()], compile)) {
      if (task.tools.has(name)) throw new Error('Tool name reserved by active tool surface: ' + name)
      task.tools.set(name, tool)
    }
    const coordinationTools = coordinationFor(task)
    if (task.requestedTools?.length && messages[0]?.role === 'system') {
      const available = new Set([...definitions,...surface.offered(),...coordinationTools].map(t=>t.name))
      const missing = task.requestedTools.filter(name=>!available.has(name))
      if (missing.length) messages[0].content += '\nUnavailable tools for this task: '+missing.join(', ')
    }
    const seen = new Set<string>(),
      consumed = new Set<string>()
    const progress = new TaskProgress()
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
      const peerText=task.peersAllowed ? peers!.input(task.id,turn) : undefined
      if(peerText){pins.add(messages.length);messages.push({role:'user',content:peerText})}
      const tools = [...surface.offered(), ...coordinationTools]
      const roundTools = task.canPageReports
        ? [...tools.filter(t => t.name !== reportReader.name), reportReader]
        : tools
      const visibleTools = hasProposals && !task.depth ? [...roundTools, ...proposalTools(task)] : roundTools
      const suggested = progress.takeAlternative()
      const strategyKey = 'strategy/' + task.id + '/' + turn
      let withheld = (suggested || options.resume ? log.read(strategyKey)?.name : undefined) as string | undefined
      if (!withheld && !saved?.reply && suggested && turn + 1 < task.maxSteps &&
          visibleTools.some(tool => tool.name === suggested) && visibleTools.some(tool => tool.name !== suggested)) {
        withheld = suggested
        log.commit(strategyKey, { name: withheld }, { taskId: task.id, type: 'task.strategy_changed',
          data: { name: withheld, turn, reason: 'repeated tool failure' } })
      }
      if (withheld) messages.push({ role: 'user', content: withheld +
        ' is paused for this turn after repeated failures. Use a different offered action to make progress, or give a short revised plan. The tool returns on the following turn.' })
      const offeredTools = withheld ? visibleTools.filter(tool => tool.name !== withheld) : visibleTools
      const byteWindow = task.contextBytes ?? contextBytes
      const reply = await infer({
        taskId: task.id, turn, provider: task.provider, signal: task.signal,
        reserveParent: task.depth > 0, taskLimit: task.roleLimit, notes, seen, key, saved,
        async authorize() {
          task.connectors?.assertCurrent()
          for (const check of task.evidenceChecks?.values() ?? []) await check()
        },
        project(target) {
          const bytes = target === undefined ? byteWindow : Math.min(byteWindow || target, target)
          return projectContext(messages, offeredTools, historyStart, pins, bytes, task.depth ? undefined : sessionEvidence,
            target !== undefined || (task.contextBytes === undefined && options.contextBytes === undefined))
        },
        expose(view) {
          for (const item of view.selected ?? []) if (item.id.startsWith('m')) exposed.set(item.id, item)
          const recall = view.recall
          task.recallContext = recall && (args => {
            const previous = typeof args.id === 'string' ? exposed.get(args.id) : undefined
            return previous ? { passages: [{ ...previous }] } : recall(args)
          })
          if (view.receipt && !saved?.reply && !log.read('context/' + task.id + '/' + turn))
            log.commit('context/' + task.id + '/' + turn, view.receipt,
              {taskId: task.id, type: 'context.compacted', data: view.receipt})
          task.offered = new Set(view.tools.map(t => t.name))
          task.callable = surface.callableNames(withheld)
        },
      })
      messages.push({
        role: 'assistant',
        content: reply.text,
        calls: reply.calls,
        ...(reply.providerState && { providerState: reply.providerState }),
      })
      if (reply.calls.length) {
        const from = messages.length
        await appendResults(task, reply.calls, messages, progress, withheld)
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
      if (withheld) {
        messages.push({ role: 'user', content: 'Continue the task with your revised plan. Your original tools are available again.' })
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
        task.surface?.observeHandoff(JSON.stringify(views))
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
      if(task.peersAllowed && await peers!.beforeFinish(task.id,turn,task.signal))continue
      if (!log.sealTask(task.id, consumed)) continue
      if(task.peersAllowed)peers!.state(task.id,'closing')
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
          ...(options.connectors ? [options.connectors.key] : []),
          ...(options.toolExposure || options.codeMode
            ? [
                canonical({
                  exposure: options.toolExposure
                    ? {
                        ...(options.toolExposure.rootActions && {
                          rootActions: [...options.toolExposure.rootActions],
                        }),
                        inline: [...(options.toolExposure.inline ?? [])],
                        threshold: options.toolExposure.threshold ?? 8,
                      }
                    : null,
                  codeMode: !!options.codeMode,
                }),
              ]
            : []),
          provider.id,
          canonical(grants),
          sessionInstructions,
          canonical(sessionRoleBindings),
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
          ...(options.repositoryRepair ? ['repository-repair', options.repositoryRepair.id] : []),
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
          taskId: rootTaskId,
          type: 'task.started',
          data: { provider: provider.id, scopeDigest: stableId(scopeKey), attemptId: attemptId(rootTaskId) },
        },
      )
    output = await loop({
      connectors: options.connectors,
      fileReads: new FileReadCoverage(),
      id: rootTaskId,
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
    output = deadline?.aborted && !ledgerFailure.signal.aborted ? 'Run deadline expired' : taskErrorMessage(error)
  } finally {
    lifecycle.abort()
    await team.settle()
    controls.close()
  }
  emit(rootTaskId, 'task.' + status, { output })
  return store.finish(principal, runId, status, output)
}
