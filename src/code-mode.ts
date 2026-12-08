import {
  codeTool,
  runToolProgram,
  createToolSchemaCompiler,
  type Json,
  type JsonObject,
} from '#roppo-harness'
import { ContextBudgetExceeded, protocolBytes, receiptReference } from './context-budget.ts'
import { modelToolCalls } from './execution-limits.ts'
import type { ModelRequest, ToolSpec } from './model.ts'
import { WorkerToolNotDispatched, workerToolChildren } from './worker-tool-dispatch.ts'
import { failedRead, isParallelRead, isReadOnlyOperation, ToolDispatch } from './tool-dispatch.ts'

type Invoke = NonNullable<ModelRequest['onTool']>
type ToolResult = Awaited<ReturnType<Invoke>>
const message = (text: string, success: boolean): ToolResult => ({
  success,
  contentItems: [{ type: 'inputText', text }],
})
export const codeModeTool: ToolSpec = {
  type: 'function',
  ...codeTool,
  description:
    codeTool.description + ' Call tools.<name>(args). Each action returns {success, contentItems}.',
}

/** Product policy and receipt formatting. QuickJS and its limits belong to the harness. */
export function withCodeMode(
  request: ModelRequest,
  maxToolCalls = request.options?.maxToolCalls ?? modelToolCalls.default,
  scheduled = false,
): ModelRequest {
  if (
    !request.managed ||
    !(request.coordinationTurn || request.allowNativeTools || request.directTurn) ||
    request.ephemeral ||
    (request.role === 'subagent' && !request.options?.tools?.includes(codeTool.name)) ||
    !request.onTool ||
    !request.tools?.length ||
    (request.options?.tools && !request.options.tools.includes(codeTool.name))
  )
    return request
  const invoke = request.onTool
  const granted = request.tools.filter(
    (t) =>
      t.name !== codeTool.name &&
      t.name !== 'chat_opening' &&
      (!request.options?.tools || request.options.tools.includes(t.name)),
  )
  const specs = new Map(granted.map((tool) => [tool.name, tool]))
  let compile: ReturnType<typeof createToolSchemaCompiler> | undefined
  const names = [...specs.keys()]
  const aliases = Object.fromEntries(names.map((name) => ['roppo_' + name, name]))
  const dispatch = scheduled ? undefined : new ToolDispatch(request.signal)
  const outputBytes = Math.min(128 * 1024, request.contextBudget?.toolReserveBytes ?? Infinity)
  let calls = 0
  return {
    ...request,
    tools: [...request.tools, codeModeTool],
    onTool: async (name, args, id) => {
      if (++calls > maxToolCalls) return message('Tool-call budget exhausted', false)
      if (name !== codeTool.name) return invoke(name, args, id)
      const source = (args as { source?: unknown } | null)?.source
      if (typeof source !== 'string') return message('Provide a JavaScript source string', false)
      try {
        const value = await runToolProgram(source, {
          names,
          aliases,
          signal: request.signal,
          outputBytes,
          invoke: async (action, input, index, signal) => {
            compile ??= createToolSchemaCompiler()
            const spec = specs.get(action)
            if (!spec || !compile(spec.inputSchema as JsonObject)(input))
              return message('Invalid tool arguments', false) as unknown as Json
            if (++calls > maxToolCalls) return message('Tool-call budget exhausted', false) as unknown as Json
            const childId = id + ':code:' + index
            const perform = async () => {
              signal.throwIfAborted()
              request.signal?.throwIfAborted()
              const record = workerToolChildren.getStore()
              let result: ToolResult
              if (record) result = await record(action, input, childId, () => invoke(action, input, childId))
              else
                try {
                  result = await invoke(action, input, childId)
                } catch (error) {
                  if (
                    request.signal?.aborted ||
                    error instanceof WorkerToolNotDispatched ||
                    error instanceof ContextBudgetExceeded ||
                    !isReadOnlyOperation(action, input)
                  )
                    throw error
                  result = failedRead(action, error)
                }
              if (protocolBytes(result) <= outputBytes) return result as unknown as Json
              if (!request.retainToolResult)
                return message('Tool result exceeds output budget', false) as unknown as Json
              return receiptReference(
                result,
                await request.retainToolResult(childId, result),
                request.role === 'router' ? 'router_read' : 'resource_read',
              ) as unknown as Json
            }
            return dispatch ? dispatch.run(isParallelRead(action), perform) : perform()
          },
        })
        return message(JSON.stringify(value), true)
      } catch (error) {
        request.signal?.throwIfAborted()
        if (error instanceof WorkerToolNotDispatched || error instanceof ContextBudgetExceeded) throw error
        return message('Tool program stopped. Inspect the recorded calls before retrying.', false)
      }
    },
  }
}
export {runFlowCodeNode} from './flow-code-cell.ts'
