import type { HarnessTool } from './index.js'

export type FileOperation = 'page-read' | 'content-search' | 'whole-file-edit' | 'file-patch' | 'file-change'

// Preserve built-in semantics when a host copies the schema or changes the tool name.
// An unrelated tool called file_edit has its own implementation and contract.
const implementations = new WeakMap<HarnessTool['execute'], FileOperation>()
export function builtinFileTool(operation: FileOperation, tool: HarnessTool): HarnessTool {
  implementations.set(tool.execute, operation)
  return tool
}
export function fileOperation(tool: HarnessTool): FileOperation | undefined {
  return implementations.get(tool.execute)
}
