import { maxResultBytes, type JsonObject, type ToolDefinition } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { schemaCompiler, schemaError } from './registry.js'

export type ArtifactPage = { view?: 'change' | 'file'; offset?: number; limit?: number }
export type ArtifactRead = ({ id: string } & ArtifactPage) | { ids: string[] }
type Review = (id: string, page: ArtifactPage) => JsonObject | undefined

const maxIds = 8
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const hints = {
  invalid_id: 'Copy the full proposal ID from the assistant result.',
  unavailable: 'Use a proposal ID returned in this run.',
  read_separately: 'Read this id individually. Use view=file for pages.',
}

export const unavailableProposal = 'unavailable: ' + hints.unavailable

// An object at the schema root works with model APIs that reject top-level unions.
const inputSchema: JsonObject = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string' },
    ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: maxIds },
    view: { type: 'string', enum: ['change', 'file'] },
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    limit: { type: 'integer', minimum: 1, maximum: 2048 },
  },
}
const validate = schemaCompiler()(inputSchema)

export function createArtifactReader(idPattern: RegExp, singleDescription: string) {
  const definition: ToolDefinition = {
    name: 'read_artifact',
    description: 'Pass id for one proposal or ids for up to ' + maxIds + ' change previews in one call. ' + singleDescription,
    inputSchema: structuredClone(inputSchema),
  }
  function parse(args: unknown): ArtifactRead {
    if (!validate(args)) throw schemaError(validate)
    const input = args as ArtifactPage & { id?: string; ids?: string[] }
    if ((input.id === undefined) === (input.ids === undefined))
      throw new Error('invalid_arguments: Supply exactly one of id or ids.')
    if (input.ids) {
      if (input.view === 'file' || input.offset !== undefined || input.limit !== undefined)
        throw new Error('invalid_arguments: Use one id for file pages. Use ids for change previews.')
      return { ids: input.ids }
    }
    if (!idPattern.test(input.id!)) throw new Error('invalid_id: ' + hints.invalid_id)
    if (input.view === 'change' && (input.offset !== undefined || input.limit !== undefined))
      throw new Error('invalid_arguments: Use view=file to page proposal text.')
    return input as { id: string } & ArtifactPage
  }

  function read(input: ArtifactRead, review: Review): JsonObject {
    if ('id' in input) {
      const item = review(input.id, input)
      if (!item) throw new ToolNotExecutedError(unavailableProposal)
      return item
    }
    const advice: JsonObject = {}
    const items: JsonObject[] = []
    const seen = new Set<string>()
    for (const [index, id] of input.ids.entries()) {
      if (seen.has(id)) continue
      seen.add(id)
      if (!idPattern.test(id)) {
        items.push({ index, error: 'invalid_id' })
        advice.invalid_id = hints.invalid_id
        continue
      }
      const item = review(id, { view: 'change' })
      if (item?.change) {
        const { baseRevision, revision, ...preview } = item
        items.push(preview)
      } else if (item) {
        items.push({ id, error: 'read_separately' })
        advice.read_separately = hints.read_separately
      } else {
        items.push({ id, error: 'unavailable' })
        advice.unavailable = hints.unavailable
      }
    }

    const result = (): JsonObject => Object.keys(advice).length ? { items, hints: advice } : { items }
    if (jsonBytes(result()) > maxResultBytes) {
      // Reserve space for each ID before spending the rest on complete, ordered previews.
      advice.read_separately = hints.read_separately
      const short = items.map(item => item.error ? item : { id: item.id!, error: 'read_separately' })
      let available = maxResultBytes - jsonBytes({ items: short, hints: advice })
      for (const [index, item] of items.entries()) {
        const extra = jsonBytes(item) - jsonBytes(short[index])
        if (extra <= available) available -= extra
        else items[index] = short[index]!
      }
    }
    return result()
  }
  return { definition, parse, read }
}
