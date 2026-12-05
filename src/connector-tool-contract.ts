import { z } from 'zod'

const catalogFields = z
  .object({
    connection: z.string().optional(),
    tool: z.string().optional(),
    query: z.string().trim().min(1).max(256).optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict()

export const connectionCatalogInput = catalogFields
  .refine(
    (x) =>
      (!x.tool || (!!x.connection && !x.query)) &&
      (x.offset === undefined || (!!x.connection && !x.query && !x.tool)),
    'Select a connection for an exact tool or a catalog page',
  )
export const directConnectionCatalogInput = catalogFields
  .extend({ includeSchema: z.boolean().optional() })
  .refine(x => !x.tool || (!!x.connection && !x.query && x.offset === undefined),
    { path: ['tool'], message: 'For an exact schema, supply connection and tool only.' })
  .refine(x => x.offset === undefined || !!(x.connection || x.query),
    { path: ['offset'], message: 'To continue, pass nextOffset with the same query and connection as the preceding page.' })
  .refine(x => !x.includeSchema || !!x.query,
    { path: ['includeSchema'], message: 'Supply query to request the first matching schema on this page.' })

export const connectionCallInput = z
  .object({
    connection: z.string(),
    tool: z.string(),
    arguments: z.record(z.string(), z.json()),
    requestId: z.string().min(1).max(200),
  })
  .strict()

export const connectorToolDefinitions = [
  {
    name: 'connector_tool_search',
    description:
      'Find granted tools by query, page a connection using offset, or supply connection and tool for the exact input schema before calling connector_tool_call.',
    validator: connectionCatalogInput,
  },
  {
    name: 'connector_tool_call',
    description:
      'Call a granted MCP tool using its exact schema. Reuse requestId only for the same operation. Uncertain results require reconciliation; never issue a new requestId just to repeat an uncertain write.',
    validator: connectionCallInput,
  },
].map((tool) => {
  // JSON arguments on the wire are already JSON. Preserve the compact provider contract.
  if (tool.name === 'connector_tool_call')
    return {
      ...tool,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['connection', 'tool', 'arguments', 'requestId'],
        properties: {
          connection: { type: 'string' },
          tool: { type: 'string' },
          arguments: { type: 'object', additionalProperties: true },
          requestId: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    }
  return { ...tool, schema: z.toJSONSchema(tool.validator, { target: 'draft-7', io: 'input' }) }
})
