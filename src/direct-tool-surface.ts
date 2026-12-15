import {
  codeTool,
  createHostedToolSurface,
  fitResourcePage,
  projectHostedResult,
  type Json,
  type ToolDefinition,
} from '#roppo-harness'
import type { ModelRequest } from './model.ts'
import { isParallelRead } from './tool-dispatch.ts'
import { modelToolCalls } from './execution-limits.ts'
import { z } from 'zod'
import { webPreview } from './direct-web-results.ts'
import { webReadTools } from './connector-read-grants.ts'
import { collectDirectAccess, receiptInput, withDirectSignal } from './direct-tool-results.ts'

type Result = Awaited<ReturnType<NonNullable<ModelRequest['onTool']>>>
type ObserveControl = (name:string,args:unknown,run:()=>Promise<Result>)=>Promise<Result>
const activityControls = new Set(['tool_search', 'tool_describe', codeTool.name])
export const defaultDirectToolBudget = 128 * 1024
const inline = [
  'direct_list',
  'direct_read',
  'direct_search',
  'direct_attachment',
  'view_image',
  'chat_send_images',
  'browser_control',
  'desktop_control',
  'roppo_manage',
  'roppo_goal',
  'roppo_experience',
  'roppo_method',
  'direct_delegate',
  'team_review',
  'report_checkpoint',
  'todo_write',
  'todo_read',
  'direct_connector_read',
  ...webReadTools,
  'connector_tool_call',
  'connector_tool_search',
  'resource_read',
  'job_control',
  'chat_opening',
]
const webViewTools = new Set(['direct_connector_read', 'connector_tool_call', ...webReadTools])
const explicitPages = new Set([
  'resource_read',
  'direct_list',
  'direct_search',
  'direct_read',
  'direct_attachment',
  'view_image',
  'job_control',
  'read_artifact',
])

/** Direct owns grants, durable history and presentation; the Harness owns the provider-facing tool surface. */
export function withDirectToolSurface(
  request: ModelRequest,
  maxCalls = modelToolCalls.default,
  observeControl?: ObserveControl,
): ModelRequest {
  const { onTool, retainToolResult, tools } = request
  if (!onTool || !tools?.length) return request
  const budget = request.contextBudget?.toolReserveBytes ?? defaultDirectToolBudget
  const issued = new Set<string>()
  const scopedReader = !tools.some((t) => t.name === 'resource_read') && request.readDirectPage
  const reader = scopedReader ? 'tool_result' : 'resource_read'
  const resource = async (id: string, result: Result) => {
    if (!retainToolResult) throw Error('Missing Direct result store')
    const ref = 'model-tool-receipt/' + (await retainToolResult(id, result))
    if (scopedReader) issued.add(ref)
    return ref
  }
  const helps = 'In code_mode, check result.success before parsing result.contentItems[0].text.' +
    (tools.some(t => webViewTools.has(t.name))
      ? ' For known batches you can filter, deduplicate or sort there. Return evidence, exceptions and source links.'
      : '')
  const modelSchemas = new Map<string, ToolDefinition['inputSchema']>()
  const definitions: ToolDefinition[] = tools.map(({modelInputSchema, ...tool}) => {
    if (modelInputSchema) modelSchemas.set(tool.name, modelInputSchema)
    return tool as ToolDefinition
  })
  if (scopedReader)
    definitions.push({
      name: reader,
      description: 'Read a retained result returned in this activation.',
      inputSchema: z.toJSONSchema(receiptInput, {
        target: 'draft-7',
        io: 'input',
      }) as ToolDefinition['inputSchema'],
    })
  const programTools = definitions.map((t) => t.name).filter((name) => name !== 'chat_opening')
  const surface = createHostedToolSurface<Result>({
    tools: definitions,
    inline: [...inline, reader],
    discoveryOnly: ['latex_build'],
    inlineSchemaBytes: {direct_delegate: 3200, roppo_manage: 4096},
    modelSchemas,
    lazySchemas: request.role === 'subagent' ? ['todo_read'] : undefined,
    // Preserve the existing workspace catalog when these controls are added.
    threshold: 20 + definitions.filter(tool => ['todo_write', 'todo_read', 'chat_send_images', 'view_image', 'roppo_manage', 'roppo_goal', 'roppo_experience', 'roppo_method', 'desktop_control'].includes(tool.name)).length,
    maxCalls,
    programTools,
    aliases: Object.fromEntries(programTools.map((name) => ['roppo_' + name, name])),
    codeMode:
      request.directCodeMode === true &&
      (!request.options?.tools || request.options.tools.includes(codeTool.name)),
    read: (name) => name === reader || isParallelRead(name),
    signal: request.signal,
    pageBytes: Math.min(3072, budget),
    invalidArguments: (name, args, issue) => {
      if (name === 'apply_artifact') return 'invalid_arguments: apply_artifact takes one proposal id.'
      if (name === 'direct_delegate' && args && typeof args === 'object' && ('requires' in args || 'connectorReads' in args))
        return issue + '. Supply tasks as an array of objects. Put requires or connectorReads inside the corresponding task if permitted. Keep the other task fields.'
      if (
        name === 'direct_delegate' &&
        args &&
        typeof args === 'object' &&
        'tasks' in args &&
        Array.isArray(args.tasks) &&
        args.tasks.some((t) => t && typeof t === 'object' && 'template' in t)
      )
        return (
          issue + (tools.some(tool => tool.name === 'team_review')
            ? '. Use a direct role ID as template and the matching stage Todo.'
            : '. Omit template for the default assistant, or use an installed ID from assistantTemplates.')
        )
      return issue
    },
    text: (text, success) => ({ success, contentItems: [{ type: 'inputText', text }] }),
    invoke: (name, args, id, signal) =>
      collectDirectAccess(async () => {
        if (scopedReader && name === reader) {
          const page = receiptInput.parse(args)
          if (!issued.has(page.resource))
            return {
              success: false,
              contentItems: [{ type: 'inputText', text: 'Result unavailable in this activation' }],
            }
          return fitResourcePage(await scopedReader(page), Math.min(budget, 16 * 1024))
        }
        const result = await withDirectSignal(signal, () => onTool(name, args, id))
        if (name !== 'resource_read' || !request.onReportPage || !result.success) return result
        const resource = (args as {resource?:string}).resource
        if (!resource?.startsWith('job/')) return result
        // Account for the bytes actually returned, not the requested page size.
        const fitted = fitResourcePage(result, Math.min(budget, 16 * 1024))
        if (fitted.success) {
          const page = JSON.parse(fitted.contentItems[0]!.text!)
          if (page.resource === resource && typeof page.text === 'string' && Number.isSafeInteger(page.offset))
            request.onReportPage(resource.split('/')[1]!, page.offset, page.text.length)
        }
        return fitted
      }),
    programInput: async (result, id) =>
      (await projectHostedResult(
        result,
        Math.min(128 * 1024, budget),
        (r) => resource(id, r),
        reader,
      )) as Json,
  })
  const guidance = [surface.guidance, surface.tools.some((t) => t.name === codeTool.name) && helps,
    !tools.some(t=>t.name==='team_review') && surface.tools.some(t => t.name === 'direct_delegate') &&
      'Use sufficient report previews directly. Check missing or conflicting evidence by section offset with job_control(action="report") or the indicated resource_read. Full results remain available via readResult.',
    surface.tools.some(t => t.name === 'todo_write') &&
      'Use one todo_write for all current changes, e.g. {"updates":[{"id":"a","status":"completed"},{"id":"b","status":"running"}]}. Pair it with independent tool calls in the same response when useful. Mark complete only after verification.',
  ]
    .filter(Boolean)
    .join(' ')
  // A display preference on direct calls only. Programs always get the original
  // tool contract and input, and grants never see the presentation option.
  const offered = surface.tools.map((t) => {
    const spec = { type: 'function' as const, ...t }
    const fields = t.inputSchema.properties
    if (!webViewTools.has(t.name) || !fields || typeof fields !== 'object' || Array.isArray(fields)) return spec
    return { ...spec, inputSchema: { ...t.inputSchema, properties: { ...fields,
      webView: { type: 'string', enum: ['compact', 'full'], description: 'Optional for web calls. Compact shortens search snippets. Full pins details or returns a receipt.' },
    } } }
  })
  return {
    ...request,
    tools: offered,
    instructions: guidance ? request.instructions + '\n' + guidance : request.instructions,
    onActive:
      request.onActive &&
      ((control) =>
        request.onActive!({
          ...control,
          ...(control.refresh &&
            guidance && { refresh: (s: string) => control.refresh!(s + '\n' + guidance) }),
        })),
    onTool: (name, args, id) =>
      collectDirectAccess(async () => {
        let view: 'compact' | 'full' | undefined
        if (webViewTools.has(name) && args && typeof args === 'object' && 'webView' in args &&
            (args.webView === 'compact' || args.webView === 'full')) {
          const { webView, ...input } = args
          view = webView
          args = input
        }
        const call = () => surface.call(name, args, id)
        const observed = activityControls.has(name) || !!scopedReader && name===reader
        const result = await (observeControl && observed ? observeControl(name,args,call) : call())
        if (name === reader) return fitResourcePage(result, Math.min(16 * 1024, budget))
        // A requested page and image are both direct evidence. Their backend wire cap still applies.
        // A delegated batch already consists of bounded report previews. Show
        // several together instead of spending a model turn opening their receipt.
        const limit =
          explicitPages.has(name) || result.contentItems.some((b) => b.type === 'inputImage')
            ? budget
            : Math.min(name === 'direct_delegate' ? 12 * 1024 : 3072, budget)
        const present = webViewTools.has(name) ? webPreview(result, budget, view) : undefined
        return projectHostedResult(result, limit, (r) => resource(id, r), reader,
          present ? { maxBytes: budget, present } : undefined)
      }),
  }
}
