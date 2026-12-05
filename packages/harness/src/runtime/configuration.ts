import { publicTestTool } from './public-tests.js'
import { createHash } from 'node:crypto'
import type { AgentRole, RunOptions, JsonObject } from '../contracts/index.js'
import { integer } from './budget.js'
import { canonical, register, requiredText, schemaCompiler } from './registry.js'

function roleBinding(role: AgentRole, defaultProvider: string, maxSteps: number): JsonObject {
  return {
    ...(role.outputSchema && { outputSchema: role.outputSchema }),
    provider: role.provider?.id ?? defaultProvider,
    ...(role.contextBytes !== undefined && { contextBytes: role.contextBytes }),
    instructions: role.instructions ?? '',
    ...(role.connectorGrants && {
      connectorGrants: structuredClone(role.connectorGrants) as unknown as JsonObject[],
    }),
    tools: role.tools ? [...role.tools] : null,
    maxSteps: role.maxSteps ?? maxSteps,
  }
}

export function configure(options: RunOptions, sessionRoles?: NonNullable<RunOptions['roles']>) {
  const { principal, requestId, provider, scopeKey, prompt } = options
  const maxInput = integer('maxInputBytes', options.limits?.maxInputBytes ?? 128 * 1024, 1, 64 * 1024 * 1024)
  for (const [name, value, max] of [
    ['principal', principal, 1024],
    ['requestId', requestId, 1024],
    ['scopeKey', scopeKey, 8192],
    ['provider ID', provider.id, 8192],
    ['prompt', prompt, maxInput],
  ] as const)
    requiredText(name, value, max)
  if (options.deliverables?.length && !options.captureFiles)
    throw new Error('Deliverable acceptance requires a file capture adapter')
  const instructions = options.instructions ?? ''
  if (Buffer.byteLength(instructions) > maxInput) throw new Error('Instructions exceed size limit')
  const maxSteps = integer('maxSteps', options.limits?.maxSteps ?? 32, 1, 2048)
  const maxToolCalls = integer('maxToolCalls', options.limits?.maxToolCalls ?? 128, 0, 32768)
  const maxChildren = integer('maxChildren', options.limits?.maxChildren ?? 4, 0, 256)
  const concurrency = integer('concurrency', options.limits?.concurrency ?? 4, 1, 64)
  const maxDepth = integer('maxDepth', options.limits?.maxDepth ?? 1, 0, 16)
  const maxRepairs = integer('maxOutputRepairs', options.maxOutputRepairs ?? 2, 0, 10)
  const maxTokens = options.limits?.maxTokens,
    maxCostMicros = options.limits?.maxCostMicros
  if (maxTokens !== undefined) integer('maxTokens', maxTokens, 0, Number.MAX_SAFE_INTEGER)
  if (maxCostMicros !== undefined) integer('maxCostMicros', maxCostMicros, 0, Number.MAX_SAFE_INTEGER)
  for (const [name, value, ceiling] of [
    ['parentReserveTokens', options.limits?.parentReserveTokens, maxTokens],
    ['parentReserveCostMicros', options.limits?.parentReserveCostMicros, maxCostMicros],
  ] as const) {
    if (value !== undefined) {
      if (ceiling === undefined) throw new Error(name + ' requires a run limit')
      integer(name, value, 0, ceiling)
    }
  }
  const modelRetry = {
    maxAttempts: integer('model retry attempts', options.modelRetry?.maxAttempts ?? 3, 1, 10),
    baseDelayMs: integer('model retry base delay', options.modelRetry?.baseDelayMs ?? 250, 0, 60000),
    maxDelayMs: integer('model retry maximum delay', options.modelRetry?.maxDelayMs ?? 30000, 0, 3600000),
  }
  if (modelRetry.baseDelayMs > modelRetry.maxDelayMs) throw new Error('Model retry base delay exceeds maximum')
  const compile = schemaCompiler()
  const validateOutput = options.outputSchema && compile(options.outputSchema)

  if (
    (maxTokens !== undefined || maxCostMicros !== undefined) &&
    [...(options.tools ?? []), ...(options.connectors?.tools ?? [])].some((tool) => tool.unmeteredInference)
  )
    throw new Error('A granted external executor cannot guarantee this run budget')
  options.connectors?.assertCurrent()
  if (options.connectors && options.connectors.principal !== principal)
    throw new Error('Connector principal mismatch')
  if (options.toolExposure?.threshold !== undefined)
    integer('tool threshold', options.toolExposure.threshold, 0, 256)
  if (options.toolExposure?.maxActive !== undefined) integer('maxActive', options.toolExposure.maxActive, 1, 1024)
  const retention = options.resultRetention
  if (retention?.inlineBytes !== undefined) integer('inlineBytes', retention.inlineBytes, 1, 32768)
  if (retention?.maxBytes !== undefined) integer('maxBytes', retention.maxBytes, 1, Number.MAX_SAFE_INTEGER)
  if (retention?.ttlMs !== undefined) integer('ttlMs', retention.ttlMs, 1, Number.MAX_SAFE_INTEGER - Date.now())
  if (retention?.store) requiredText('Original body store ID', retention.store.id, 1024)
  const tools = [...(options.tools ?? []), ...(options.connectors?.tools ?? [])]
  const rootTools = register(options.publicTests ? [...tools, publicTestTool(options.publicTests)] : tools, compile)
  if (options.toolExposure?.rootActions?.some((name) => !rootTools.has(name)))
    throw new Error('Unknown root action')
  const grants = [...rootTools.values()].map(({ spec, effect }) => ({ ...spec, effect }))
  const allowDelegation = options.allowDelegation === true && maxChildren > 0 && maxDepth > 0
  if (options.approvals) {
    integer('approval timeout', options.approvals.timeoutMs, 1, 2_147_483_647)
    if (!options.store.decideApproval || !options.store.journal)
      throw new Error('This store does not support durable approvals')
    if (
      !options.approvals.tools.length ||
      options.approvals.tools.some(
        (name) =>
          !rootTools.has(name) &&
          !(
            name === 'apply_artifact' &&
            allowDelegation &&
            options.captureFiles &&
            rootTools.get('file_edit')?.effect === 'write'
          ),
      )
    )
      throw new Error('Approval policy names an unavailable tool')
  }
  const childProvider = allowDelegation ? (options.childProvider ?? provider) : provider
  if (allowDelegation) requiredText('child provider ID', childProvider.id, 8192)
  const maxContextBytes = options.contextBytes === 0 ? 64 * 1024 * 1024 : options.contextBytes ?? 64 * 1024
  const roles = new Map(Object.entries(options.roles ?? {}))
  const roleBindings: JsonObject = Object.create(null)
  for (const [name, role] of roles) {
    requiredText('role', name, 64)
    if (role.connectorGrants?.length) {
      if (!options.connectors) throw new Error('Role needs a connector scope')
      options.connectors.narrow(role.connectorGrants)
    }
    if (role.maxSteps !== undefined) integer('role maxSteps', role.maxSteps, 1, maxSteps)
    if (role.outputSchema) compile(role.outputSchema)
    if (role.contextBytes !== undefined) integer('role contextBytes', role.contextBytes, 1, maxContextBytes)
    roleBindings[name] = roleBinding(role, childProvider.id, maxSteps)
  }
  const extra: JsonObject = {}
  if (options.collaboration) extra.collaboration = canonical(options.collaboration.template)
  if (options.connectors) extra.connectorScope = options.connectors.key
  if (options.toolExposure)
    extra.toolExposure = {
      ...(options.toolExposure.rootActions && { rootActions: [...options.toolExposure.rootActions] }),
      inline: [...(options.toolExposure.inline ?? [])],
      threshold: options.toolExposure.threshold ?? 8,
    }
  if (options.toolExposure?.maxActive !== undefined) (extra.toolExposure as JsonObject).maxActive = options.toolExposure.maxActive
  if (retention) extra.resultRetention = {
    ...(retention.store && { storeId: retention.store.id }), ...(retention.maxBytes !== undefined && { maxBytes: retention.maxBytes }),
    ...(retention.inlineBytes !== undefined && { inlineBytes: retention.inlineBytes }), ...(retention.ttlMs !== undefined && { ttlMs: retention.ttlMs }),
  }
  if (options.codeMode) extra.codeMode = true
  if (options.contextBytes !== undefined) extra.contextBytes = integer('contextBytes', options.contextBytes, 0, 64 * 1024 * 1024)
  if (maxDepth !== 1) extra.maxDepth = maxDepth
  if (maxInput !== 128 * 1024) extra.maxInputBytes = maxInput
  if (options.modelRetry) extra.modelRetry = modelRetry
  if (options.limits?.parentReserveTokens !== undefined) extra.parentReserveTokens = options.limits.parentReserveTokens
  if (options.limits?.parentReserveCostMicros !== undefined) extra.parentReserveCostMicros = options.limits.parentReserveCostMicros
  if (maxTokens !== undefined) extra.maxTokens = maxTokens
  if (maxCostMicros !== undefined) extra.maxCostMicros = maxCostMicros
  if (roles.size) extra.roles = roleBindings
  if (options.reportDelivery !== undefined && !['compact', 'inline'].includes(options.reportDelivery))
    throw new Error('Unknown report delivery mode')
  if (allowDelegation && options.reportDelivery === 'inline') extra.reportDelivery = 'inline'
  if (options.asyncTeam) extra.asyncTeam = true
  if (options.approvals)
    extra.approvals = {
      tools: [...new Set(options.approvals.tools)].sort(),
      timeoutMs: options.approvals.timeoutMs,
    }
  const unmetered = tools.filter((tool) => tool.unmeteredInference).map((tool) => tool.name)
  if (unmetered?.length) extra.unmeteredInference = unmetered
  if (options.sessionId) extra.sessionId = options.sessionId
  if (options.captureFiles) extra.capture = true
  if (options.deliverables?.length) extra.deliverables = options.deliverables.map((item) => ({ ...item }))
  if (options.limits?.maxWallMs !== undefined)
    extra.maxWallMs = integer('maxWallMs', options.limits.maxWallMs, 1, 2_147_483_647)
  if (options.outputSchema) extra.outputSchema = options.outputSchema
  if (options.acceptOutput) extra.accept = true
  if (options.repositoryRepair) {
    requiredText('repository repair policy identity', options.repositoryRepair.id, 1024)
    extra.repositoryRepair = options.repositoryRepair.id
  }
  if (options.publicTests) extra.publicTests = options.publicTests.id
  if (maxRepairs !== 2) extra.maxRepairs = maxRepairs
  const fingerprint = createHash('sha256')
    .update(
      canonical({
        provider: provider.id,
        scopeKey,
        prompt,
        instructions,
        grants,
        allowDelegation,
        maxSteps,
        maxToolCalls,
        maxChildren,
        concurrency,
        hasChildTools: !!options.childTools,
        ...(childProvider.id !== provider.id && { childProvider: childProvider.id }),
        ...(Object.keys(extra).length && { extensions: extra }),
      }),
    )
    .digest('hex')
  return {
    modelRetry,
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
    sessionRoleBindings: sessionRoles
      ? Object.fromEntries(Object.entries(sessionRoles).map(([name,role])=>[name,roleBinding(role,childProvider.id,maxSteps)]))
      : roleBindings,
    fingerprint,
  }
}
