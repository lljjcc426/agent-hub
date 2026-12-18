import {
  codeTool,
  createHostedToolSurface,
  fitResourcePage,
  projectHostedResult,
  resultMetadata,
  type Json,
  type ToolDefinition,
} from '#roppo-harness'
import type { ModelRequest } from './model.ts'
import type { ToolResult } from './chat-permissions.ts'
import { isParallelRead } from './tool-dispatch.ts'
import { modelToolCalls } from './execution-limits.ts'
import { delegationArguments, delegationRejection } from './delegation-arguments.ts'
import { z } from 'zod'
import { DirectWebReads } from './direct-web-reuse.ts'
import { shellPreview } from './shell-preview.ts'
import { webPreview } from './direct-web-results.ts'
import { webReadTools } from './connector-read-grants.ts'
import { collectDirectAccess, directAccess, receiptInput, withDirectSignal } from './direct-tool-results.ts'
import { kaggleConnection } from './kaggle-mcp.ts'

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

// Keep the IDs needed for the next call visible even when the full response is retained.
function kagglePreview(result: ToolResult) {
  if (!result.success || result.permission) return
  const proof = directAccess().find(p =>
    p.connection === kaggleConnection && (p.tool.startsWith('search_') ||
      ['list_models', 'get_hackathon_write_up', 'list_hackathon_write_ups', 'list_submission_episodes'].includes(p.tool)))
  if (!proof) return
  return (resource: string, reader: string): Result | undefined => {
    const text = result.contentItems[0]?.text
    if (!text) return
    let data
    try { data = JSON.parse(text) } catch { return }
    const hits = proof.tool === 'get_hackathon_write_up' ? [data] :
      data?.datasets ?? data?.models ?? data?.competitions ?? data?.kernels ?? data?.documents ??
      data?.submissions ?? data?.hackathon_write_ups ?? data?.episodes
    if (!Array.isArray(hits) || !hits.length || data.errorCount) return
    const preview = hits.slice(0, 3).map((hit: Record<string, unknown>) => {
      if (proof.tool === 'search_competition_submissions') return { ref: hit.ref, status: hit.status, bytes: hit.total_bytes }
      if (proof.tool === 'get_hackathon_write_up' || proof.tool === 'list_hackathon_write_ups') {
        const draft = hit.write_up as { id?: number; content_state?: string } | undefined
        return { hackathonWriteUpId: hit.id, writeUpId: draft?.id, state: draft?.content_state }
      }
      if (proof.tool === 'list_submission_episodes') {
        const agents = hit.agents as { submission_id: number; index?: number }[] | undefined
        return { episodeId: hit.id, state: hit.state,
          agents: agents?.map(agent => ({ submissionId: agent.submission_id, agentIndex: agent.index ?? 0 })) }
      }
      // search_content returns a site-relative link, unlike the dataset and model searches.
      const url = hit.url ?? (hit.enriched_info as { url?: string } | undefined)?.url
      return {
        ref: hit.ref, title: hit.title, slug: hit.slug, type: hit.document_type, license: hit.license_name,
        url: typeof url === 'string' && url.startsWith('/') ? 'https://www.kaggle.com' + url : url,
        versionNumber: (hit.benchmark_document as { current_published_version_number?: number } | undefined)?.current_published_version_number,
      }
    })
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({
      status: 'retained', resultSuccess: true, resource, ...resultMetadata(JSON.stringify(result)),
      returnedCount: data.returnedCount ?? hits.length, preview,
      notice: 'Read the original with ' + reader + ' using resource, offset and limit. Continue from nextOffset.',
    }) }] }
  }
}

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
  const canReadReceipt = !!scopedReader || tools.some(t => t.name === reader)
  const reads = new DirectWebReads(request, canReadReceipt ? reader : undefined)
  // The hosted surface validates and charges direct calls and program steps
  // before invoke. Only direct calls opt in to a model-facing presentation.
  const directViews = new Map<string, 'compact' | 'full' | undefined>()
  const retainResource = async (id: string, result: Result) => {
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
  // Associate pages only with real tool invocations. A program's own output
  // can contain arbitrary JSON, and cannot count as an authenticated page.
  const reportPages = new WeakMap<Result,{id:string;unit:'utf16'|'codepoint'}>()
  const account=<T extends Result>(raw:Result,shown:T):T=>{
    const ref=reportPages.get(raw)
    if(ref && request.onReportPage && shown.success){
      let receipt
      try{receipt=JSON.parse(shown.contentItems[0]?.text??'')}catch{return shown}
      const page=ref.unit==='utf16'
        ? receipt?.resource==='job/'+ref.id+'/report' && receipt
        : receipt?.id===ref.id && receipt.result
      if(typeof page?.text==='string' && Number.isSafeInteger(page.offset))
        request.onReportPage(ref.id,page.offset,page.text,ref.unit)
    }
    return shown
  }
  const surface = createHostedToolSurface<Result>({
    tools: definitions,
    inline: [...inline, reader],
    discoveryOnly: ['latex_build'],
    // delegateTool already bounds role IDs and removes field descriptions.
    // Do not replace its typed envelope with an untyped object as grants grow.
    inlineSchemaBytes: {direct_delegate: Infinity, roppo_manage: 4096},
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
    unavailableTool: () => JSON.stringify({
      status:'tool_unavailable',error:'Tool unavailable in this task',executed:false,retryable:false,
      nextAction:'Use a granted alternative. Do not retry or delegate to gain access. Report missing capabilities with partial results.',
    }),
    invalidArguments: (name, args, issue) => {
      if (name === 'direct_delegate') {
        const feedback = delegationRejection(args,tools.find(t=>t.name===name)?.inputSchema)
        if (feedback) return feedback
      }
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
        const execute = () => withDirectSignal(signal, () => onTool(name, args, id))
        if (webViewTools.has(name)) {
          if (directViews.has(id)) {
            const view = directViews.get(id)
            return reads.run(name, args, view, id, async () => {
              const raw = await execute()
              let ref: string | undefined
              const retain = async () => (ref ??= await retainResource(id, raw))
              const limit = raw.contentItems.some(b => b.type === 'inputImage') ? budget : Math.min(3072, budget)
              const web = webPreview(raw, budget, view)
              const present = web ?? kagglePreview(raw)
              const shown = await projectHostedResult(raw, limit, retain, reader,
                present ? { maxBytes: web ? budget : limit, present } : undefined)
              return { raw, shown, retain }
            })
          }
          // Programs receive original results and can change the latest evidence.
          reads.invalidate(name, args)
        }
        const result = await execute()
        if(!request.onReportPage || !result.success)return result
        if(name==='job_control' && args.action==='report' && typeof args.id==='string')
          reportPages.set(result,{id:args.id,unit:'codepoint'})
        if(name!=='resource_read' || typeof args.resource!=='string')return result
        const report=/^job\/([^/]+)\/report$/.exec(args.resource)
        if(!report)return result
        const fitted=fitResourcePage(result,Math.min(budget,16*1024))
        reportPages.set(fitted,{id:report[1]!,unit:'utf16'})
        return fitted
      }),
    programInput: async (result, id) => account(result,await projectHostedResult(
      result,Math.min(128 * 1024, budget),(r) => retainResource(id, r),reader,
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
      webView: {
        type: 'string', enum: ['compact', 'full'],
        description: 'Compact shortens search snippets. Identical reads may return the same inline text or a receipt. ' +
          'Open only an explicit resource field with the indicated reader. Passage links are citations. ' +
          'Full bypasses reuse.' + (t.name === 'connector_tool_call' ? ' Use a new requestId for a new read.' : ''),
      },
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
        if (name === 'direct_delegate') args = delegationArguments(args)
        const call = () => surface.call(name, args, id)
        if (webViewTools.has(name)) {
          directViews.set(id, view)
          try { return await call() } finally { directViews.delete(id) }
        }
        const observed = activityControls.has(name) || !!scopedReader && name===reader
        const result = await (observeControl && observed ? observeControl(name,args,call) : call())
        if (name === reader) return account(result,fitResourcePage(result, Math.min(16 * 1024, budget)))
        // A requested page or image is direct evidence. A delegated batch is
        // already bounded and can show several reports without another turn.
        const limit =
          explicitPages.has(name) || (!result.success && (name==='file_patch'||name==='direct_edit')) || result.contentItems.some((b) => b.type === 'inputImage')
            ? budget
            : Math.min(name === 'direct_delegate' ? 12 * 1024 : 3072, budget)
        const shown=await projectHostedResult(result, limit, (r) => retainResource(id, r), reader,
          name==='workspace_shell' && Buffer.byteLength(JSON.stringify(result))>limit
            ? shellPreview(result,Math.min(budget,8192)) : undefined)
        return account(result,shown)
      }),
  }
}
