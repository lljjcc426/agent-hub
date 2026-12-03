import { z } from 'zod'

export const connectionCatalogInput = z
  .object({
    connection: z.string().optional(),
    tool: z.string().optional(),
    query: z.string().trim().min(1).max(256).optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine(
    (x) =>
      (!x.tool || (!!x.connection && !x.query)) &&
      (x.offset === undefined || (!!x.connection && !x.query && !x.tool)),
    'Select a connection for an exact tool or a catalog page',
  )
export const directConnectionCatalogInput = connectionCatalogInput
  .safeExtend({includeSchema:z.boolean().optional()})
  .refine(x=>!x.includeSchema || !!x.query,'Supply query to request a matching schema')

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
    name: 'superagent_tools',
    description:
      'Find granted tools by query, page a connection using offset, or supply connection and tool for the exact input schema before calling superagent_tool.',
    validator: connectionCatalogInput,
  },
  {
    name: 'superagent_tool',
    description:
      'Call a granted MCP tool using its exact schema. Reuse requestId only for the same operation. Uncertain results require reconciliation; never issue a new requestId just to repeat an uncertain write.',
    validator: connectionCallInput,
  },
].map((tool) => {
  // JSON arguments on the wire are already JSON. Preserve the compact provider contract.
  if (tool.name === 'superagent_tool')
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
