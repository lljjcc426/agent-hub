import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { createWorkspace } from '../environments/workspace.js'
import { createChatCompletionsProvider } from '../providers/chat-completions.js'
import { runHarness } from '../runtime/run.js'
import { SqliteRunStore } from '../storage/sqlite.js'

const help = `Usage:
  roppo-harness run [--workspace DIR] [--write] [--delegate] [--request-id ID] "prompt"
  roppo-harness status RUN_ID
  roppo-harness events RUN_ID [--after SEQUENCE] [--limit COUNT]

The run command prints its run ID on stderr as soon as it is admitted.
Use --db PATH to select the SQLite ledger. Keep it outside the model's workspace.
Runs use HARNESS_MODEL and HARNESS_BASE_URL (OpenAI-compatible API base);
HARNESS_API_KEY is optional. HARNESS_CHILD_MODEL can select another model on that endpoint for delegates.
Results and events are JSON. Ctrl-C cancels the run.
Files are exposed only with --workspace. --write enables version-checked edits.
--delegate allows one level of assistants on selected, read-only input snapshots.`

const principal = 'local-cli'

// Resolve existing ancestors before creating anything. A dangling link could point back
// into the exposed workspace even if its own directory is outside it.
async function destination(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (entry?.isSymbolicLink()) throw new Error('Database path contains a dangling link')
  const ancestor = dirname(path)
  if (ancestor === path) throw new Error('Database path has no accessible parent')
  return join(await destination(ancestor), basename(path))
}

async function databasePath(input: string | undefined, workspace: string | undefined) {
  const file = resolve(input ?? join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'roppo-harness', 'runs.sqlite'))
  const canonical = await destination(file)
  if (workspace) {
    const path = relative(await realpath(workspace), canonical)
    if (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)) {
      throw new Error('Choose a database outside the workspace')
    }
  }
  return canonical
}

export async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args
  if (!command || ['--help', '-h', 'help'].includes(command) || rest.includes('--help')) {
    console.log(help)
    return 0
  }
  let store: SqliteRunStore | undefined
  try {
    if (!['run', 'status', 'events'].includes(command)) throw new Error('Expected run, status or events')
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        db: { type: 'string' }, workspace: { type: 'string' }, write: { type: 'boolean' },
        delegate: { type: 'boolean' }, 'request-id': { type: 'string' },
        after: { type: 'string' }, limit: { type: 'string' }
      }
    })
    const allowed = command === 'run' ? ['db', 'workspace', 'write', 'delegate', 'request-id']
      : command === 'events' ? ['db', 'after', 'limit'] : ['db']
    if (Object.keys(values).some(name => !allowed.includes(name))) throw new Error('Option unavailable for this command')
    if (values.write && !values.workspace) throw new Error('--write requires --workspace')
    if (positionals.length !== 1 || !positionals[0]?.trim()) {
      throw new Error(command === 'run' ? 'Provide one quoted prompt' : 'Provide one run ID')
    }
    const argument = positionals[0]
    const file = await databasePath(values.db, values.workspace)
    if (command !== 'run') await lstat(file)
    store = new SqliteRunStore(file)
    if (command !== 'run') {
      const run = store.get(principal, argument)
      if (!run) throw new Error('Run not found')
      const result = command === 'events'
        ? store.events(principal, argument, Number(values.after ?? 0), Number(values.limit ?? 100))
        : run
      console.log(JSON.stringify(result))
      return 0
    }
    const model = process.env.HARNESS_MODEL, baseUrl = process.env.HARNESS_BASE_URL
    if (!model || !baseUrl) throw new Error('Set HARNESS_MODEL and HARNESS_BASE_URL')
    const connection = { baseUrl, apiKey: process.env.HARNESS_API_KEY }
    const provider = createChatCompletionsProvider({ ...connection, model })
    const childModel = values.delegate && process.env.HARNESS_CHILD_MODEL
    const childProvider = childModel ? createChatCompletionsProvider({ ...connection, model: childModel }) : undefined
    const workspace = values.workspace ? await createWorkspace(values.workspace, { writable: values.write }) : undefined
    const controller = new AbortController()
    const interrupt = () => controller.abort(new Error('Run interrupted'))
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', interrupt)
    try {
      const run = await runHarness({
        provider, childProvider, store, principal, requestId: values['request-id'] ?? randomUUID(),
        prompt: argument, scopeKey: workspace?.scopeKey ?? 'no-environment',
        tools: workspace?.tools, childTools: workspace?.childTools,
        signal: controller.signal, allowDelegation: values.delegate === true,
        onClaimed: run => console.error(JSON.stringify({ runId: run.runId, requestId: run.requestId })),
      })
      console.log(JSON.stringify(run))
      return run.status === 'completed' || run.status === 'running' ? 0 : run.status === 'cancelled' ? 130 : 1
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Harness command failed')
    return 1
  } finally {
    store?.close()
  }
}
