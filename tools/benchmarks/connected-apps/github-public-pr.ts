/**
 * See github-catalog.ts for the official release download and tokenizer prerequisites.
 * Requires a local gh login. Reads only pull request 4017 in the public github/github-mcp-server repo.
 * node --import tsx tools/benchmarks/connected-apps/github-public-pr.ts --binary ./github-mcp-server --tokenizer http://127.0.0.1:19272
 * On Node 24 behind an HTTP proxy, add --use-env-proxy.
 * Use --diagnostics for redacted phase timings, and --idle-ms N to investigate gaps between pairs.
 * Add --samples 20 for interleaved single-attempt latency measurements with warm bindings.
 * Save that run to a separate file, e.g. --output tools/benchmarks/connected-apps/github-latency.json.
 * Use --output PATH to save the report. The report contains only public fields and aggregate sizes.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ConnectorManager, type JsonObject } from '#roppo-harness'
import { developmentConnection } from '../../../src/connected-apps/development.ts'
import { GithubReader } from '../../../src/github-read.ts'
import { githubCliToken } from './github-cli.ts'
import type { Runtime } from '../../../src/runtime.ts'
import { digest, openTokenizer } from './measure.ts'
import { openReadProbe } from './github-read-probe.ts'

const { values } = parseArgs({
  options: {
    binary: { type: 'string' },
    tokenizer: { type: 'string' },
    output: { type: 'string' },
    samples: { type: 'string' },
    diagnostics: { type: 'boolean' },
    'idle-ms': { type: 'string' },
  },
})
if (!values.binary || (!values.samples && !values.tokenizer))
  throw Error('Supply --binary and either --samples or --tokenizer')
const samples = values.samples === undefined ? undefined : Number(values.samples)
if (samples !== undefined && (!Number.isSafeInteger(samples) || samples < 1 || samples > 100))
  throw Error('--samples must be an integer between 1 and 100')
if (
  samples !== undefined &&
  values.output &&
  resolve(values.output) === resolve('tools/benchmarks/connected-apps/github-public-pr.json')
)
  throw Error('Choose a separate output file for latency measurements')
const idleMs = Number(values['idle-ms'] ?? 0)
if (!Number.isSafeInteger(idleMs) || idleMs < 0 || idleMs > 15000) throw Error('--idle-ms must be between 0 and 15000')
const binary = resolve(values.binary)
const tokenizerSession = values.tokenizer ? await openTokenizer(values.tokenizer) : undefined
const repository = 'github/github-mcp-server'
const number = 4017
const account = execFileSync('gh', ['config', 'get', 'user', '--host', 'github.com'], {
  encoding: 'utf8',
}).trim()
const credential = await githubCliToken(account)
const proxied: Record<string, string> = {}
for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'])
  if (process.env[name]) proxied[name] = process.env[name]!
async function openOfficial() {
  const client = new Client({ name: 'roppo-public-pr-benchmark', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: binary,
    args: ['stdio', '--read-only', '--tools=pull_request_read'],
    stderr: 'ignore',
    env: { ...proxied, GITHUB_PERSONAL_ACCESS_TOKEN: credential },
  })
  try {
    await client.connect(transport)
    return client
  } catch (error) {
    await client.close()
    throw error
  }
}
async function readOfficial(client: Client) {
  const response = await client.callTool(
    {
      name: 'pull_request_read',
      arguments: { owner: 'github', repo: 'github-mcp-server', pullNumber: number, method: 'get' },
    },
    undefined,
    { signal: AbortSignal.timeout(30_000) },
  )
  if (!Array.isArray(response.content)) throw Error('Official MCP returned no content block')
  if (response.isError) {
    const message = response.content
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join(' ')
    const status = message.match(/\b(?:400|401|403|404|408|422|429|500|502|503|504)\b/)?.[0]
    const reason = message
      .replaceAll(credential, '[redacted]')
      .replace(/(?:github_pat_|gh[pours]_)[A-Za-z0-9_]+/g, '[redacted]')
    throw Error(
      'Official pull_request_read failed' +
        (status ? ' (HTTP ' + status + ')' : '') +
        ' ' +
        reason.slice(0, 240),
    )
  }
  const content = response.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
  if (!content) throw Error('Official MCP returned no text')
  return { content, value: JSON.parse(content) }
}
async function full() {
  const client = await openOfficial()
  try {
    return await readOfficial(client)
  } finally {
    await client.close()
  }
}
function bindProjection() {
  // Measure the production read/projection over one public PR; the benchmark
  // credential stays in memory and does not register an application account.
  const reader = new GithubReader(), revision = 'public-pr-benchmark'
  const runtime = {
    config: {work: {network: true}},
    github: {
      chatBinding: (principal: string) => principal === 'reader' ? revision : undefined,
      snapshot: () => ({account}),
      boundRepositoryRead: (login:string, binding:string, repo:string, suffix:string, signal:AbortSignal) => {
        if (login!==account || binding!==revision || repo!==repository || suffix!=='/pulls/'+number)
          throw Error('Outside the public PR benchmark')
        return reader.readRest('repos/'+repo+suffix, credential, {signal,fresh:true,retryReadOnReset:true})
      },
    },
  } as unknown as Runtime
  const app = developmentConnection(runtime, 'github', 'reader', repository)!
  const manager = new ConnectorManager()
  manager.register(app)
  const [get] = manager.bind('reader', [{ connection: app.id, tool: 'pull_get', where: { number } }]).tools
  return async () => {
    const value = await get!.execute(
      { number },
      {
        principal: 'reader',
        taskId: 'pr',
        callId: 'read',
        runId: 'bench',
        operationId: 'read',
        signal: AbortSignal.timeout(30_000),
      },
    )
    return { content: JSON.stringify(value), value }
  }
}
function factCheck(value: JsonObject) {
  const branch = (ref: unknown) => (ref && typeof ref === 'object' && 'sha' in ref ? ref.sha : null)
  const facts = {
    number: value.number,
    title: value.title,
    base: branch(value.base),
    head: branch(value.head),
  }
  if (
    facts.number !== number ||
    typeof facts.title !== 'string' ||
    ![facts.base, facts.head].every((v) => typeof v === 'string' && /^[a-f0-9]{40}$/i.test(v))
  )
    throw Error('Missing the requested PR facts')
  return facts
}
async function measureRead(operation: string, read: () => Promise<{ content: string; value: unknown }>) {
  const attempts: string[] = []
  for (let i = 0; i < 3; i++) {
    try {
      const reply = await read()
      const facts = factCheck(reply.value as JsonObject)
      attempts.push('success')
      return {
        operation,
        success: true,
        attempts,
        facts,
        utf8Bytes: Buffer.byteLength(reply.content),
        tokens: await tokenizerSession!.count(reply.content),
        contentSha256: digest(reply.content),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Read failed'
      attempts.push(message.replaceAll(credential, '[redacted]').slice(0, 260))
      if (i < 2) await delay(750)
    }
  }
  return { operation, success: false, attempts }
}
type Reader = () => Promise<{ content: string; value: unknown }>
type Phase = {phase:string; atMs:number; status?:number; code?:string; name?:string}
type Sample = { ms: number; accepted: boolean; factsSha256?: string; error?: string; phases?:Phase[] }
async function timed(read: Reader, probe?: ReturnType<typeof openReadProbe>): Promise<Sample> {
  const start = performance.now()
  let accepted = false
  try {
    const reply = await read()
    accepted = true
    const facts = factCheck(reply.value as JsonObject)
    return {
      ms: Number((performance.now() - start).toFixed(2)),
      accepted,
      factsSha256: digest(JSON.stringify(facts)),
    }
  } catch (error) {
    probe?.failure(error)
    const message = error instanceof Error ? error.message : 'Read failed'
    const status = message.match(/\b(?:400|401|403|404|408|409|422|429|500|502|503|504)\b/)?.[0]
    // Save outcome classes only. Native errors and proxy responses can contain diagnostic details.
    const reason = status
      ? 'HTTP ' + status
      : accepted
        ? 'missing_required_fields'
        : /timeout|timed out|abort/i.test(message)
          ? 'timeout_or_aborted'
          : 'provider_or_network_error'
    return { ms: Number((performance.now() - start).toFixed(2)), accepted, error: reason }
  }
}
function stats(observations: Sample[]) {
  const completed = observations.filter((s) => !!s.factsSha256),
    accepted = observations.filter((s) => s.accepted).length
  const percentiles = (items: Sample[]) => {
    const ms = items.map((s) => s.ms).sort((a, b) => a - b)
    const rank = (p: number) => (ms.length ? ms[Math.ceil(p * ms.length) - 1] : null)
    return { p50: rank(0.5), p95: rank(0.95) }
  }
  return {
    attempted: observations.length,
    providerCallAccepted: accepted,
    completedWithRequiredFields: completed.length,
    firstAttemptSuccessRate: completed.length / observations.length,
    allAttemptsMs: percentiles(observations),
    successfulAttemptsMs: percentiles(completed),
  }
}
function transportCounts(samples: Sample[]) {
  let fetchAttempts = 0, firstFetchReturnedSuccess = 0, retriedCalls = 0, recoveredCalls = 0, connectionResets = 0
  for (const sample of samples) {
    const events = sample.phases ?? []
    const attempts = events.filter(e => e.phase === 'fetch_begin').length
    const first = events.find(e => e.phase === 'fetch_error' || e.phase === 'fetch_headers')
    if (first?.status && (first.status === 304 || first.status >= 200 && first.status < 300)) firstFetchReturnedSuccess++
    fetchAttempts += attempts
    if (attempts > 1) {
      retriedCalls++
      if (sample.factsSha256) recoveredCalls++
    }
    connectionResets += events.filter(e => e.phase === 'fetch_cause' && e.code === 'ECONNRESET').length
  }
  return {observedCalls:samples.length,fetchAttempts,firstFetchReturnedSuccess,retriedCalls,recoveredCalls,connectionResets}
}
async function measureLatency(n: number) {
  const officialClient = await openOfficial()
  const probe = values.diagnostics ? openReadProbe() : undefined
  try {
    const operations = { official: () => readOfficial(officialClient), roppo: bindProjection() }
    async function sample(side: 'official' | 'roppo'): Promise<Sample> {
      if (!probe || side === 'official') return timed(operations[side])
      const { result, events } = await probe.observe(() => timed(operations[side], probe))
      return { ...result, phases: events }
    }
    const warmup = { official: await sample('official'), roppo: await sample('roppo') }
    const pairs = []
    for (let i = 0; i < n; i++) {
      if (i > 0 && idleMs) await delay(idleMs)
      const order = i % 2 === 0 ? (['official', 'roppo'] as const) : (['roppo', 'official'] as const)
      const first = await sample(order[0]),
        second = await sample(order[1])
      const official = order[0] === 'official' ? first : second,
        roppo = order[0] === 'roppo' ? first : second
      pairs.push({
        pair: i + 1,
        order,
        official,
        roppo,
        sameRequiredFields:
          official.factsSha256 && roppo.factsSha256 ? official.factsSha256 === roppo.factsSha256 : null,
      })
    }
    const comparable = pairs.filter((p) => p.sameRequiredFields !== null).length
    const identical = pairs.filter((p) => p.sameRequiredFields === true).length
    return {
      measuredAt: new Date().toISOString(),
      url: 'https://github.com/' + repository + '/pull/' + number,
      official: {
        version: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(),
        sha256: digest(readFileSync(binary)),
      },
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        nodeEnvironmentProxy:
          process.execArgv.includes('--use-env-proxy') || process.env.NODE_USE_ENV_PROXY === '1',
        httpsProxyConfigured: !!proxied.HTTPS_PROXY,
        httpProxyConfigured: !!proxied.HTTP_PROXY,
        noProxyConfigured: !!proxied.NO_PROXY,
        githubBypassConfigured: (proxied.NO_PROXY ?? '').split(',').some((e) => {
          const entry = e.trim().toLowerCase()
          return (
            entry === '*' || entry === 'api.github.com' || entry === '.github.com' || entry === 'github.com'
          )
        }),
      },
      method:
        'One local machine, one public PR, one existing gh identity. Establish one official read-only stdio session and one Roppo bound adapter, then do one untimed read per side (warmup outcomes shown, excluded from statistics). Alternate which side goes first and run the two reads serially in each pair. Each measured sample calls the adapter once; no benchmark-level retry or dropped failure. Time includes connector dispatch, network/stdio and result decoding to the four requested facts, excluding setup, tokenization and model inference. Percentiles use nearest rank. Sampling measures client-visible end-to-end invocations, not HTTP wire counts or the server cache policy. Outputs differ in size. Network/proxy conditions are shared and time dependent; this single-host sample does not establish service-wide latency or reliability.',
      requiredFields: ['number', 'title', 'base.sha', 'head.sha'],
      warmup,
      summary: {
        samplesPerSide: n,
        ...(probe && {roppoTransport:transportCounts(pairs.map(pair=>pair.roppo))}),
        ...(idleMs && {interPairIdleMs: idleMs}),
        official: stats(pairs.map((p) => p.official)),
        roppo: stats(pairs.map((p) => p.roppo)),
        comparablePairs: comparable,
        identicalPairs: identical,
        agreementAmongComparable: comparable ? identical / comparable : null,
        bothSucceededAndMatchedRate: identical / n,
      },
      pairs,
    }
  } finally {
    probe?.close()
    await officialClient.close()
  }
}
async function sizeReport() {
  const results = await Promise.all([
    measureRead('pull_request_read(method=get)', full),
    measureRead('github__pull_get', () => bindProjection()()),
  ])
  const sameFacts =
    results.every((result) => result.success) &&
    JSON.stringify(results[0]!.facts) === JSON.stringify(results[1]!.facts)
  if (!sameFacts) process.exitCode = 1
  return {
    measuredAt: new Date().toISOString(),
    url: 'https://github.com/' + repository + '/pull/' + number,
    official: {
      version: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(),
      sha256: digest(readFileSync(binary)),
    },
    tokenizer: tokenizerSession!.tokenizer,
    method:
      'Authenticated public PR reads per connector with up to three independent attempts. The official MCP text is measured as delivered and the Roppo tool result as compact JSON, before result-retention envelopes. Excludes input, tool selection, latency and billing. Compares the number, title, base SHA and head SHA for this public PR. Official get returns additional fields.',
    sameFacts,
    results,
  }
}
const report = samples === undefined ? await sizeReport() : await measureLatency(samples)
const output = JSON.stringify(report, null, 2) + '\n'
if (values.output) writeFileSync(values.output, output)
else process.stdout.write(output)
