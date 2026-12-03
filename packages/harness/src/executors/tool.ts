import type { HarnessTool, Json } from '../contracts/index.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import type { ExternalExecutor, ExternalGrant } from './native-cli.js'

/** A root-only, explicitly authorized native turn. Native inference is a billed side effect. */
export function createExternalExecutorTool(
  executor: ExternalExecutor,
  binding: {
    principal: string
    scopeKey: string
    grant: ExternalGrant
  },
): HarnessTool {
  const { principal, scopeKey, grant } = binding
  if (!principal?.trim() || !scopeKey?.trim() || grant !== executor.capabilities.grant)
    throw new Error('The executor cannot honor this grant')
  return {
    name: 'external_run',
    effect: 'write',
    unmeteredInference: true,
    description:
      'Run or continue a separately authorized native agent turn. Supply its returned session ID to resume.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', minLength: 1 },
        session: { type: 'string', minLength: 1 },
      },
    },
    async execute(args, context) {
      if (context.principal !== principal || context.taskId !== context.runId)
        throw new ToolNotExecutedError('External agent is outside this task grant')
      if (typeof args.prompt !== 'string' || (args.session !== undefined && typeof args.session !== 'string'))
        throw new ToolNotExecutedError('Invalid external request')
      const result = await executor.run({
        context,
        scopeKey,
        grant,
        prompt: args.prompt,
        session: args.session,
      })
      return result as unknown as Json
    },
  }
}
