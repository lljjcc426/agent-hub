import { readFileSync } from 'node:fs'
import type { JsonObject, HarnessTool, ToolContext } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { builtinFileTool } from '../contracts/file-operation.js'
import { fields, pathSchema, pathValue, schema } from './file-tools.js'
import local from './change-local.cjs'

export const changeSchema = schema({
  action: { enum: ['move', 'delete'] }, path: pathSchema, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' }, to: pathSchema,
}, ['action', 'path', 'revision'])
export interface FileChange { action: 'move' | 'delete'; path: string; revision: string; to?: string }
export function parseFileChange(args: JsonObject): FileChange {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Expected a file change object.')
  fields(args, ['action', 'path', 'to', 'revision'])
  const path = pathValue(args.path)
  const { action, revision } = args
  if ((action !== 'move' && action !== 'delete') || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))
    throw Error('Choose move or delete and supply the current file revision.')
  if (action === 'delete' && args.to !== undefined) throw Error('Omit to when deleting.')
  const to = action === 'move' ? pathValue(args.to) : undefined
  if (path === to) throw Error('Choose a different destination.')
  return { action, path, revision, to }
}
export type ChangeDriver = (change: FileChange, context: ToolContext) => Promise<boolean>
export function fileChangeTool(changeFile: ChangeDriver): HarnessTool {
  return builtinFileTool('file-change', {
    name: 'file_change', effect: 'write', description: 'Move/rename or delete one file at its revision. Supply an unused to path for move.',
    inputSchema: changeSchema,
    async execute(args, context): Promise<JsonObject> {
      let change: FileChange
      try { change = parseFileChange(args); context.signal.throwIfAborted() }
      catch (e) { throw new ToolNotExecutedError(e instanceof Error ? e.message : 'Invalid file change') }
      const ok = await changeFile(change, context)
      if (ok === false) throw new ToolNotExecutedError('revision_conflict: Read the current file and check the destination.')
      if (ok !== true) throw Error('File change has no confirmed receipt')
      return change.to ? { moved: change.path, path: change.to, revision: change.revision } : { deleted: change.path }
    },
  })
}
export function localChangeDriver(root: string, maxBytes: number): ChangeDriver {
  return async ({ path, revision, to }) => {
    try { local.changeLocalFile(root, path, revision, to, maxBytes); return true }
    catch (e) {
      if (e instanceof Error && 'notExecuted' in e) throw new ToolNotExecutedError(e.message)
      throw e
    }
  }
}
/** Run the same checked mutation in the caller's existing OS sandbox after host approval. */
export function fileChangeCommand(root: string, change: FileChange, maxBytes: number) {
  const program = readFileSync(new URL('./change-local.cjs', import.meta.url), 'utf8') +
    "\nconst args=JSON.parse(Buffer.from(process.argv[1],'base64')); if (fs.realpathSync('.')!==args[0]) throw Error('Workspace changed'); console.log(JSON.stringify(changeLocalFile(...args)))"
  const payload = Buffer.from(JSON.stringify([root, change.path, change.revision, change.to ?? null, maxBytes])).toString('base64')
  return [process.execPath, '-e', program, payload].map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(' ')
}
