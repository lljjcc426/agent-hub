import {parseTree, type Node, type ParseError} from 'jsonc-parser'
import {z} from 'zod'
import {stableDigest} from './sources.ts'
import {criterionSchema} from './goal-contract.ts'

export const MAX_FLOW_BYTES = 512_000
export const FLOW_MAX_NESTING = 24
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const text = z.string().min(1)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const positive = z.number().int().positive()
const object = z.record(z.string(), z.json())
const schema = object
const byId = <T extends z.ZodType>(value: T) => z.record(id, value)
const op = z.enum(['eq','ne','gt','gte','lt','lte','in','contains','notContains','startsWith','endsWith','empty','notEmpty','matches','exists','and','or','not'])
const predicate = z.strictObject({op, args: z.array(z.json())})
const assertions = z.array(z.union([predicate, criterionSchema.shape.check.unwrap()])).optional()
const loopVariable=z.strictObject({type:z.enum(['string','number','boolean','object','array']),initial:z.json()})
const loopVariables=z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),loopVariable)
const leaf = {id, inputBindings: object, outputSchema: schema, assertions}
const retry = z.strictObject({maxAttempts: positive}).optional()
const onError = z.enum(['fail','skip']).optional()
const primitives = z.discriminatedUnion('type', [
  z.strictObject({...leaf, type: z.literal('tool'), variant:z.enum(['agent','knowledge','agentKnowledge','http']).optional(), toolName: text, toolSlot: id, generatedOutput:z.enum(['value','receipt']).optional(), retry, onError}),
  z.strictObject({...leaf, type: z.literal('code'), language:z.enum(['python3','javascript']).optional(), variant:z.enum(['output','aggregate','assign','list','document','template']).optional(), source: text.max(32_768), usesTools: z.array(id),
    inputSchema: schema.optional(), timeoutMs: positive.optional(), retry, onError}),
  z.strictObject({...leaf, type: z.literal('llm'), variant:z.enum(['classifier','parameters','agent']).optional(), agentTools:z.array(id).optional(), agentResources:z.array(z.strictObject({kind:z.enum(['skill','file']),name:text,text:z.string()})).optional(), maxRounds:positive.max(32).optional(), modelSlot: id, instructions: text, promptTemplate: text, messages:z.array(z.strictObject({role:z.enum(['system','user','assistant']),content:z.string()})).optional(),
    repair: z.strictObject({maxAttempts: z.number().int().min(0).max(3)})}),
  z.strictObject({id, type: z.literal('approval'), form:z.strictObject({webapp:z.boolean(),content:z.string(),actions:z.array(z.strictObject({id:text,label:text,stop:z.boolean().optional()}))}).optional(),summaryTemplate: text, riskLevel: z.enum(['normal','high']), timeoutMs: positive.optional()}),
])
export type FlowBlock = z.infer<typeof primitives>
  | {type: 'sequence'; id: string; steps: FlowBlock[]; links?: {source:string;target:string;port?:string}[]}
  | {type: 'parallel'; id: string; branches: FlowBlock[][]; maxConcurrency: number}
  | {type: 'branch'; id: string; routed?:boolean; outputSchema?:z.infer<typeof schema>; cases: {when: z.infer<typeof predicate>; block: FlowBlock}[]; default?: FlowBlock}
  | {type: 'forEach'; id: string; collectionRef: string; parallelism?:number; iterationError?:'terminate'|'continue'|'remove'; flatten?:boolean; resultRef?:string; variables?:z.infer<typeof loopVariables>; until?: z.infer<typeof predicate>; maxIterations: number; body: FlowBlock}
  | {type: 'tryCatch'; id: string; try: FlowBlock; catch: FlowBlock; finally?: FlowBlock}

const block: z.ZodType<FlowBlock> = z.lazy(() => z.discriminatedUnion('type', [
  ...primitives.options,
  z.strictObject({id, type: z.literal('sequence'), steps: z.array(block),links:z.array(z.strictObject({source:text,target:text,port:text.optional()})).optional()}),
  z.strictObject({id, type: z.literal('parallel'), branches: z.array(z.array(block)).min(1), maxConcurrency: positive}),
  z.strictObject({id, type: z.literal('branch'), routed:z.boolean().optional(),outputSchema:schema.optional(), cases: z.array(z.strictObject({when: predicate, block})).min(1), default: block.optional()}),
  z.strictObject({id, type: z.literal('forEach'), collectionRef: text, parallelism:positive.max(10).optional(), iterationError:z.enum(['terminate','continue','remove']).optional(),flatten:z.boolean().optional(),resultRef:text.optional(),variables:loopVariables.optional(), until:predicate.optional(), maxIterations: positive.max(1000), body: block}),
  z.strictObject({id, type: z.literal('tryCatch'), try: block, catch: block, finally: block.optional()}),
]))
const description = z.string().optional()
export function parseNodeEdit(nodeId:string,nodeType:string,value:unknown):FlowBlock {
  const parsed=block.parse(value)
  if(parsed.id!==nodeId || parsed.type!==nodeType)throw Error('Node ID and type must stay stable')
  return parsed
}
const requirements = z.strictObject({
  modelSlots: byId(z.strictObject({tier: z.enum(['reasoning','fast','coding','general']), capabilities: z.array(z.enum(['jsonSchema','vision','cached-web-search'])), description})),
  toolSlots: byId(z.strictObject({kind: z.enum(['host_tool','mcp','connector','sandbox_shell','browser']), tools: z.array(text).min(1),
    mode: z.enum(['read','write']), highRisk: z.boolean().optional(), description})),
  connectorSlots: byId(z.strictObject({connectorType: text, scopeHint: description})),
})
const point = {x: z.number(), y: z.number()}
export const FlowDocumentSchema = z.strictObject({
  apiVersion: z.literal(1), format: z.literal('roppo-workflow'), id, version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/),
  name: text, description: z.string(), status: z.enum(['draft','verified']), executionDigest: digest,
  requirements, inputs: schema, outputs: schema,
  execution: z.strictObject({limits: z.strictObject({maxWallMs: positive, maxTotalIterations: positive, maxToolCalls: z.number().int().nonnegative()}), root: block, outputBindings:object.optional()}),
  fixtures: z.strictObject({samples: z.array(z.strictObject({id, name: text, inputs: object,
    mockWriteReceipts: byId(z.strictObject({toolName: text, args: object, requestDigest: digest, mockResult: z.json()})),
    recordedSteps: z.array(z.strictObject({nodeId:id,inputDigest:digest,output:z.json()})).optional(),
    expectedOutputs: z.json().optional(), expectedAssertionsPass: z.boolean()}))}),
  provenance: z.strictObject({distilledFrom: z.enum(['router-goal','direct-harness','manual']).optional(),
    replacesFlowId: id.optional(),
    trialDurationMs: z.number().nonnegative().optional(), trialTotalTokens: z.number().int().nonnegative().optional(),
    compiledAt: description, replayVerifiedAt: description}).optional(),
  meta: z.strictObject({nodeTitles: byId(text).optional(),nodeDescriptions: byId(z.string()).optional(), notes: byId(z.strictObject({...point, text:z.string(), html:z.string().optional(),
    color:z.enum(['blue','cyan','green','yellow','pink','purple']).optional(), size:z.enum(['small','medium','large']).optional(),
    width:z.number().positive().optional(), height:z.number().positive().optional(), author:z.string().optional(), showAuthor:z.boolean().optional()})).optional(), layout: z.strictObject({nodes: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,63}(:exit)?$/), z.strictObject(point)),
    viewport: z.strictObject({...point, zoom: z.number().positive()}).optional()}).optional()}).optional(),
})
export type FlowDocument = z.infer<typeof FlowDocumentSchema>
export function computeFlowExecutionDigest({apiVersion, format, id, version, requirements, inputs, outputs, execution}: FlowDocument) {
  return stableDigest({apiVersion, format, id, version, requirements, inputs, outputs, execution})
}
export function sealFlowDocument(body: object, verified: boolean): FlowDocument {
  const doc = FlowDocumentSchema.parse({...body, status: verified ? 'verified' : 'draft', executionDigest: '0'.repeat(64)})
  doc.executionDigest = computeFlowExecutionDigest(doc)
  return readFlowDocument(JSON.stringify(doc))
}
function rejectDuplicates(node: Node) {
  if (node.type === 'object') {
    const keys = (node.children ?? []).map(field => field.children![0]!.value)
    if (new Set(keys).size !== keys.length) throw Error('flow_duplicate_key')
  }
  node.children?.forEach(rejectDuplicates)
}
export function readFlowDocument(raw: string): FlowDocument {
  if (Buffer.byteLength(raw) > MAX_FLOW_BYTES) throw Error('flow_size_exceeded')
  let depth = 0, quoted = false, escaped = false
  for (const c of raw) {
    if (quoted) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '[' || c === '{') {
      if (++depth > FLOW_MAX_NESTING) throw Error('flow_depth_exceeded')
    } else if (c === ']' || c === '}') depth--
  }
  const errors: ParseError[] = []
  const tree = parseTree(raw, errors, {disallowComments: true, allowTrailingComma: false})
  if (!tree || errors.length) throw Error('flow_invalid_json')
  rejectDuplicates(tree)
  const doc = FlowDocumentSchema.parse(JSON.parse(raw))
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk-[\w-]{20,}|gh[pousr]_[\w]{20,}|xox[baprs]-[\w-]{15,}|AKIA[A-Z0-9]{16}|Bearer [\w.~+/-]{16,})\b/i.test(JSON.stringify(doc)))
    throw Error('flow_secret_detected')
  if (doc.status === 'verified' && computeFlowExecutionDigest(doc) !== doc.executionDigest) throw Error('flow_digest_mismatch')
  return doc
}
