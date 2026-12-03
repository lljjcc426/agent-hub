import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import type { Runtime } from './runtime.ts'
import { ChatError } from './chat-errors.ts'
import { openTerminal, terminalChange } from './terminal-contract.ts'

export const terminalPath = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/workbench\/terminals(?:\/([a-f0-9-]{36})(\/output)?)?$/
export async function chatTerminalRequest(runtime: Runtime, req: IncomingMessage, res: ServerResponse,
  match: RegExpMatchArray, owner: string, local: boolean, query: URLSearchParams,
  body: () => Promise<unknown>, authorize: () => void) {
  const [, conversation, id, output] = match
  authorize()
  if (!local || !runtime.terminals.enabled) {
    if (req.method === 'GET' && !id) return { enabled: false, sessions: [] }
    throw new ChatError('terminal_disabled', 'Terminals are available on an enabled local host.', 403)
  }
  const scope = () => runtime.chat.terminalScope(conversation!, owner)
  if (!id && req.method === 'GET') return runtime.terminals.list(scope())
  if (!id && req.method === 'POST') {
    const { requestId, ifEmpty } = openTerminal.parse(await body())
    await runtime.chat.prepareTerminal(conversation!, owner)
    authorize()
    const current = scope()
    if (ifEmpty) {
      const list = runtime.terminals.list(current)
      const existing = list.sessions.find(s => s.id === list.selectedId)
      if (existing) return existing
    }
    return runtime.terminals.open(current, 'user', requestId)
  }
  if (id && output && req.method === 'GET') {
    const after = z.coerce.number().int().nonnegative().safe().optional().parse(query.get('after') ?? undefined)
    const controller = new AbortController()
    const abort = () => controller.abort()
    res.once('close', abort)
    try {
      const result = await runtime.terminals.output(scope(), id, after, controller.signal)
      authorize()
      return result
    } finally { res.off('close', abort) }
  }
  if (id && !output && req.method === 'POST') {
    const change = terminalChange.parse(await body())
    const current = scope()
    switch (change.action) {
      case 'select': runtime.terminals.select(current, id); break
      case 'resize': runtime.terminals.resize(current, id, change.cols, change.rows); break
      case 'input': runtime.terminals.write(current, id, change.data, change.requestId); break
      case 'interrupt': runtime.terminals.write(current, id, '\x03', crypto.randomUUID()); break
      case 'close': runtime.terminals.closeSession(current, id); break
    }
    return { ok: true }
  }
  throw new ChatError('method_not_allowed', 'Unsupported terminal operation.', 405)
}
