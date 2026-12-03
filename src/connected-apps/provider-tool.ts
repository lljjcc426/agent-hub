import {
  type HarnessTool,
  type Json,
  type JsonObject,
  type ToolContext,
  ToolNotExecutedError,
} from '#roppo-harness'
import { z } from 'zod'

function action<S extends z.ZodObject>(
  effect: 'read' | 'write',
  name: string,
  description: string,
  schema: S,
  perform: (input: z.output<S>, signal: AbortSignal, context: ToolContext) => Promise<Json>,
): HarnessTool {
  return {
    name,
    description,
    effect,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as JsonObject,
    async execute(args: JsonObject, ctx: ToolContext) {
      const input = schema.safeParse(args)
      if (!input.success) throw new ToolNotExecutedError('Invalid arguments for ' + name)
      return perform(input.data, ctx.signal, ctx)
    },
  }
}

export function readAction<S extends z.ZodObject>(
  name: string,
  description: string,
  schema: S,
  perform: (input: z.output<S>, signal: AbortSignal, context: ToolContext) => Promise<Json>,
) {
  return action('read', name, description, schema, perform)
}
export function writeAction<S extends z.ZodObject>(
  name: string,
  description: string,
  schema: S,
  perform: (input: z.output<S>, signal: AbortSignal, context: ToolContext) => Promise<Json>,
) {
  return action('write', name, description, schema, perform)
}

export function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Provider returned an unexpected record')
  return value as JsonObject
}

export function select(row: JsonObject, fields: string[]) {
  return Object.fromEntries(
    fields.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]!]),
  )
}
