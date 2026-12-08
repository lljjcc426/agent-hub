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
import { collectDirectAccess, receiptInput, withDirectSignal } from './direct-tool-results.ts'

type Result = Awaited<ReturnType<NonNullable<ModelRequest['onTool']>>>
const inline = [
  'direct_list',
  'direct_read',
  'direct_search',
  'direct_delegate',
  'direct_connector_read',
  'connector_tool_call',
  'connector_tool_search',
  'resource_read',
  'job_control',
  'chat_opening',
]
const explicitPages = new Set([
  'resource_read',
  'direct_list',
  'direct_search',
  'direct_read',
  'direct_attachment',
  'job_control',
  'read_artifact',
])

/** Direct owns grants, durable history and presentation; the Harness owns the provider-facing tool surface. */
export function withDirectToolSurface(
  request: ModelRequest,
  maxCalls = modelToolCalls.default,
): ModelRequest {
  const { onTool, retainToolResult, tools } = request
  if (!onTool || !tools?.length) return request
  const budget = request.contextBudget?.toolReserveBytes ?? 128 * 1024
  const issued = new Set<string>()
  const scopedReader = !tools.some((t) => t.name === 'resource_read') && request.readDirectPage
  const reader = scopedReader ? 'tool_result' : 'resource_read'
  const resource = async (id: string, result: Result) => {
    if (!retainToolResult) throw Error('Missing Direct result store')
    const ref = 'model-tool-receipt/' + (await retainToolResult(id, result))
    if (scopedReader) issued.add(ref)
    return ref
  }
  const helps = 'Use tools.<name>(args) inside code_mode. Each action returns {success,contentItems}.'
  const definitions: ToolDefinition[] = [...tools] as ToolDefinition[]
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
    discoveryOnly: ['latex_build','tool_build','flow_build','flow_inspect',...programTools.filter(name=>name.startsWith('custom_'))],
    threshold: 20,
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
      if (
        name === 'direct_delegate' &&
        args &&
        typeof args === 'object' &&
        'tasks' in args &&
        Array.isArray(args.tasks) &&
        args.tasks.some((t) => t && typeof t === 'object' && 'template' in t)
      )
        return (
          issue + '. Omit template for the default assistant, or choose a listed ID from assistantTemplates.'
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
        return withDirectSignal(signal, () => onTool(name, args, id))
      }),
    programInput: async (result, id) =>
      (await projectHostedResult(
        result,
        Math.min(128 * 1024, budget),
        (r) => resource(id, r),
        reader,
      )) as Json,
  })
  const guidance = [surface.guidance, surface.tools.some((t) => t.name === codeTool.name) && helps]
    .filter(Boolean)
    .join(' ')
  const offered = surface.tools.map((t) => ({ type: 'function' as const, ...t }))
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
        const result = await surface.call(name, args, id)
        if (name === reader) return fitResourcePage(result, Math.min(16 * 1024, budget))
        // A requested page and image are both direct evidence. Their backend wire cap still applies.
        const limit =
          explicitPages.has(name) || result.contentItems.some((b) => b.type === 'inputImage')
            ? budget
            : Math.min(3072, budget)
        return projectHostedResult(result, limit, (r) => resource(id, r), reader)
      }),
  }
}
