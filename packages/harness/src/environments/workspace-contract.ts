import { z } from 'zod'
export const validRetainedPath=(path:string)=>path.length<=1000&&path.split('/').every(
  part=>part!==''&&part!=='.'&&part!=='..'&&!/[\\:\x00-\x1f\x7f]/.test(part)&&!/^\.(git|env(?:\..*)?|ssh|aws|superagent(?:-.*)?)$/i.test(part)
)
export const pathSchema = z.string().refine(validRetainedPath, 'Choose a relative workspace file')
const directoryInput = z.string().default('').describe('Workspace directory. Omit for the root. Prefer workspace-relative paths.')
const pageOffset = z.number().int().nonnegative().default(0)
const limit = z.number().int().min(1).max(200).default(60)
export const listInput = z
  .object({
    directory: directoryInput,
    pattern: z.string().max(200).optional(),
    glob: z.string().min(1).max(200).optional(),
    firstMatch: z.boolean().optional().describe('Return one suitable file, checking files in the current directory before subdirectories.'),
    cursor: z.string().min(1).max(16384).optional(),
    offset: pageOffset,
    limit
  })
  .strict()
export const searchInput = z
  .object({
    directory: directoryInput,
    query: z.string().min(1).max(200),
    regex: z.boolean().optional(), contextLines: z.number().int().min(0).max(3).optional(),
    pattern: z.string().max(200).optional(),
    glob: z.string().min(1).max(200).optional(),
    offset: pageOffset,
    path: pathSchema.optional(), paths: z.array(pathSchema).max(24).optional(),
    limit: z.number().int().min(1).max(60).optional(),
    lineOffset: pageOffset
  })
  .strict()
export const readInput = z
  .object({
    path: pathSchema,
    offset: pageOffset,
    limit: z.number().int().min(4).max(20000).default(10000),
    revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    startLine: z.number().int().positive().optional(),
    lineCount: z.number().int().min(1).max(1000).optional()
  })
  .strict()
export function fileDefinition<S extends z.ZodObject>(name: string, description: string, validator: S) {
  const { $schema, ...schema } = z.toJSONSchema(validator, { target: 'draft-7', io: 'input' })
  return {
    name,
    description,
    validator,
    schema,
    spec: { type: 'function' as const, name, description, inputSchema: schema }
  }
}
export const workspaceReadDefinitions = {
  list: fileDefinition(
    'direct_list',
    'List visible files. glob matches names or relative paths, pattern is a substring. For any one file use a type glob and firstMatch:true. A partial page can be empty. Pass nextCursor as cursor with the same filters to continue.',
    listInput
  ),
  read: fileDefinition(
    'direct_read',
    'Read UTF-8 text. Use startLine (1-based) and lineCount, or offset in bytes. Continue with nextLine or nextOffset. Editable files include a revision.',
    readInput
  ),
  search: fileDefinition(
    'direct_search',
    'Search visible UTF-8 files. revisions maps matched editable paths to versions. Set regex for RE2 or contextLines for nearby lines. Restrict by directory and glob. Results include line numbers. Continue with nextOffset and nextLineOffset.',
    searchInput
  ),
} as const

export interface SnapshotFile {path:string; text:string; revision:string}
