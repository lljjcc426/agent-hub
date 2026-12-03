/**
 * From the repository root use Node 22.19+ and the official github/github-mcp-server release.
 * gh release download v2.3.0 -R github/github-mcp-server -p 'github-mcp-server_Darwin_arm64.tar.gz' -p '*_checksums.txt'
 * rg 'Darwin_arm64' github-mcp-server_2.3.0_checksums.txt | shasum -a 256 -c -
 * tar -xzf github-mcp-server_Darwin_arm64.tar.gz
 * node --import tsx tools/benchmarks/connected-apps/github-catalog.ts --binary ./github-mcp-server --tokenizer http://127.0.0.1:19272
 * The tokenizer must implement llama.cpp /v1/models, /props and /tokenize. Use --output PATH to save JSON.
 * Only MCP initialize, tools/list, and shutdown are used. No account or repository is required.
 */
import { digest, openTokenizer } from './measure.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ConnectorManager } from '#roppo-harness'
import { developmentConnection } from '../../../src/connected-apps/development.ts'
import type { Runtime } from '../../../src/runtime.ts'

const { values } = parseArgs({
  options: {
    binary: { type: 'string' },
    tokenizer: { type: 'string' },
    output: { type: 'string' },
  },
})
if (!values.binary || !values.tokenizer) throw Error('Supply --binary and --tokenizer')
const binary = resolve(values.binary)
const { tokenizer, count } = await openTokenizer(values.tokenizer)
const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
type Definition = { name: string; description?: string; inputSchema: unknown }
const measure = async (tools: readonly Definition[]) => {
  // Use the same model-facing OpenAI function shape, compact JSON, sorted names and no chat template.
  const printed = JSON.stringify(
    tools
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
      .map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description ?? '', parameters: tool.inputSchema },
      })),
  )
  return {
    tools: tools.length,
    bytes: Buffer.byteLength(printed),
    tokens: await count(printed),
    serializedSha256: digest(printed),
    names: tools.map((t) => t.name).sort(),
  }
}
const official = []
for (const [label, args] of [
  ['default_read_only', ['--read-only']],
  ['pull_requests_read_only', ['--read-only', '--toolsets=pull_requests']],
  ['exact_pull_request_read', ['--read-only', '--tools=pull_request_read']],
] as const) {
  const transport = new StdioClientTransport({
    command: binary,
    args: ['stdio', ...args],
    stderr: 'ignore',
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'unused-in-schema-only-benchmark' },
  })
  const client = new Client({ name: 'roppo-catalog-benchmark', version: '1.0.0' })
  try {
    await client.connect(transport)
    let cursor: string | undefined
    const tools: Definition[] = []
    do {
      const page = await client.listTools(cursor ? { cursor } : {})
      tools.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor)
    if (label === 'exact_pull_request_read' && (tools.length !== 1 || tools[0]?.name !== 'pull_request_read'))
      throw Error('Official server did not honor its exact-tool configuration')
    official.push({ label, args: ['stdio', ...args], ...(await measure(tools)) })
  } finally {
    await client.close()
  }
}
const fixture = {
  config: { work: { network: true } },
  github: { snapshot: () => ({ account: 'fixture' }), issueBinding: () => 'fixture' },
} as unknown as Runtime
const app = developmentConnection(fixture, 'github', 'fixture', 'fixture/example')!
const manager = new ConnectorManager()
manager.register(app)
const githubView = (names: string[]) =>
  manager.bind(
    'fixture',
    names.map((tool) => ({ connection: app.id, tool })),
  ).tools
const actions = app.tools.filter((tool) => tool.effect === 'read').map((t) => t.name)
const adapterCatalog = [
  { label: 'all_github_reads', ...(await measure(githubView(actions))) },
  { label: 'exact_pull_get', ...(await measure(githubView(['pull_get']))) },
]
const report = {
  measuredAt: new Date().toISOString(),
  source: 'https://github.com/github/github-mcp-server',
  executable: {
    version,
    sha256: digest(readFileSync(binary)),
    platform: process.platform,
    arch: process.arch,
  },
  tokenizer,
  method:
    'UTF-8 compact JSON of equally shaped, name-sorted OpenAI function definitions only. No chat template, discovery round-trips, tool results or successful task completion measured.',
  official,
  adapterCatalog,
  scope:
    'Roppo rows measure granted GitHub action schemas before the ordinary-mode tool-discovery surface. pull_get provides PR summary and optional body; pull_request_read also offers other methods.',
}
const output = JSON.stringify(report, null, 2) + '\n'
if (values.output) writeFileSync(values.output, output)
else process.stdout.write(output)
