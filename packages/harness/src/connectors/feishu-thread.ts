import { createHash } from 'node:crypto'
import type { HarnessTool, Json, ToolContext } from '../contracts/index.js'
import type { ConnectorConnection } from './manager.js'

export function feishuReplyUuid(operationId: string) {
  return createHash('sha256').update(operationId).digest('hex').slice(0, 32)
}

/** Both operations are bound to one admitted message by the host. The model cannot supply another recipient. */
export function feishuThreadConnection(
  options: Pick<ConnectorConnection, 'id' | 'principal' | 'revision'> & {
    authorize: NonNullable<ConnectorConnection['authorize']>
    read?(ctx: ToolContext): Promise<Json>
    /** An outbox may bind its already approved body, including legacy queued messages. */
    queuedText?: string
    reply?(text: string, ctx: ToolContext): Promise<Json>
  },
): ConnectorConnection {
  const tools: HarnessTool[] = []
  if (options.read)
    tools.push({
      name: 'message_read',
      effect: 'read',
      description: 'Read the assigned Feishu message.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: (_, ctx) => options.read!(ctx),
    })
  if (options.reply)
    tools.push({
      name: 'reply',
      effect: 'write',
      description: 'Reply to the original Feishu message.',
      inputSchema: options.queuedText !== undefined ? { type: 'object', properties: {}, additionalProperties: false } : {
        type: 'object',
        required: ['text'],
        additionalProperties: false,
        properties: { text: { type: 'string', minLength: 1, maxLength: 16000 } },
      },
      execute: (args, ctx) => options.reply!(options.queuedText ?? String(args.text), ctx),
    })
  return {
    id: options.id,
    principal: options.principal,
    revision: options.revision,
    authorize: options.authorize,
    tools,
  }
}
