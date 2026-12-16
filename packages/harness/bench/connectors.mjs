// Both arms use the same granted actions, inputs, backend data and expected output.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { ConnectorManager, SqliteRunStore, runHarness } from '../dist/index.js'

const offline = process.argv.includes('--offline')
if (offline && process.argv.includes('--live')) throw Error('Choose either --offline or --live')
const endpoint = process.env.ROPPO_TOKEN_URL ?? 'http://127.0.0.1:19272'
const model = process.env.ROPPO_BENCH_MODEL ?? 'qwen3-8b'
const post = async (path, body) => {
  const res = await fetch(endpoint + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  })
  if (!res.ok) throw Error(path + ' HTTP ' + res.status)
  return res.json()
}
const ask = (name, args = {}, id = name) => ({
  text: '',
  calls: [{ name, arguments: JSON.stringify(args), id }],
})
const say = (text) => ({ text, calls: [] })
function wire(messages, tools) {
  return {
    messages: messages.map((m) =>
      m.role === 'tool'
        ? { role: 'tool', tool_call_id: m.callId, content: m.content }
        : m.role === 'assistant' && m.calls?.length
          ? {
              role: m.role,
              content: m.content || null,
              tool_calls: m.calls.map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: c.arguments },
              })),
            }
          : { role: m.role, content: m.content },
    ),
    ...(tools.length && {
      tools: tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
    }),
  }
}
async function measure(scenario, optimized, live = false) {
  const store = new SqliteRunStore(':memory:'),
    manager = new ConnectorManager(),
    trace = []
  let reads = 0,
    liveInput = 0,
    liveOutput = 0
  const simple = scenario !== 'team' && !live
  const names = ['issue_get', ...Array.from({ length: simple ? 0 : 39 }, (_, i) => 'listing_' + i)]
  const actions = names.map((name) => ({
    name,
    description:
      name === 'issue_get'
        ? 'Read the ticket ledger by issue number.'
        : 'List entries in section ' + name + ' of the connected application catalog.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        number: { type: 'integer', description: 'The exact object number from the assigned task.' },
      },
      required: ['number'],
      additionalProperties: false,
    },
    async execute({ number }) {
      reads++
      await delay(12)
      return {
        status: 'open',
        number,
        amount: number * 3,
        detail: scenario === 'batch' ? 'archived detail '.repeat(65) : 'fixture',
      }
    },
  }))
  manager.register({ id: 'records', revision: '1', principal: 'p', tools: actions, shareReads: optimized })
  const grants = names.map((tool) => ({ connection: 'records', tool }))
  const team = scenario === 'team' || scenario === 'team-live'
  const prompt =
    scenario === 'team-live'
      ? 'Delegate exactly two independent checks to two analyst assistants using delegate. Each must read issue number 7 in the ticket ledger with its own tool call and report the observed status. Return the status after both finish.'
      : live
        ? 'Read issue number 7 from the ticket ledger and return only its status.'
        : scenario === 'team'
          ? 'Coordinate two independent ledger checks.'
          : scenario === 'batch'
            ? 'Sum amounts for records 1 through 8.'
            : 'Read record 7.'
  const step = async ({ messages, tools }) => {
    const packet = wire(messages, tools)
    trace.push(packet)
    if (live) {
      const reply = await post('/v1/chat/completions', {
        model,
        ...packet,
        temperature: 0,
        seed: 31,
        max_tokens: 220,
        chat_template_kwargs: { enable_thinking: false },
      })
      liveInput += reply.usage.prompt_tokens
      liveOutput += reply.usage.completion_tokens
      const m = reply.choices[0].message
      return {
        text: m.content ?? '',
        calls: (m.tool_calls ?? []).map((c) => ({
          id: c.id,
          name: c.function.name,
          arguments: c.function.arguments,
        })),
      }
    }
    const task = messages.find((m) => m.role === 'user').content,
      last = messages.at(-1)
    if (scenario === 'team' && task === prompt) {
      if (last.role === 'user')
        return ask('delegate', {
          tasks: ['first', 'second'].map((prompt) => ({ prompt, role: 'analyst', files: [] })),
        })
      const reports = JSON.parse(last.content)
      assert.deepEqual(
        reports.map((r) => r.output),
        ['open', 'open'],
      )
      return say('open/open')
    }
    if (scenario === 'batch') {
      if (last.role === 'user') {
        if (optimized)
          return ask('code_mode', {
            source:
              'const rows=await Promise.all(Array.from({length:8},(_,i)=>tools.records__issue_get({number:i+1})));return rows.reduce((sum,r)=>sum+r.amount,0)',
          })
        return {
          text: '',
          calls: Array.from(
            { length: 8 },
            (_, i) => ask('records__issue_get', { number: i + 1 }, 'get' + i).calls[0],
          ),
        }
      }
      return say(
        String(
          optimized
            ? JSON.parse(last.content)
            : messages
                .filter((m) => m.role === 'tool')
                .reduce((sum, m) => sum + JSON.parse(m.content).amount, 0),
        ),
      )
    }
    if (last.role === 'user' && !tools.some((t) => t.name === 'records__issue_get'))
      return ask('tool_search', { query: 'issue_get' })
    if (last.role === 'user' || last.callId === 'tool_search') return ask('records__issue_get', { number: 7 })
    return say(JSON.parse(last.content).status)
  }
  try {
    const run = await runHarness({
      principal: 'p',
      scopeKey: 'benchmark',
      prompt,
      requestId: 'bench',
      store,
      provider: { id: live ? model : 'fixed', step },
      connectors: manager.bind('p', grants),
      codeMode: scenario === 'batch' && optimized,
      toolExposure: { threshold: optimized ? 8 : 256, ...(scenario === 'team-live' && { rootActions: [] }) },
      instructions:
        scenario === 'team-live'
          ? 'Coordinate using delegate. Give each assistant the numbered ledger question and the analyst role. The checks are independent. Omit key and after on both tasks. Use the observed reports.'
          : undefined,
      allowDelegation: team,
      roles: team
        ? {
            analyst: {
              connectorGrants: grants,
              instructions: 'Look up the issue using a tool. Return its observed status.',
            },
          }
        : undefined,
      limits: { maxSteps: 14 },
    })
    const expected = scenario === 'team' ? 'open/open' : scenario === 'batch' ? '108' : 'open'
    const events = store.events('p', run.runId, 0, 1000)
    const childReads = new Set(
      events
        .filter(
          (e) =>
            e.type === 'tool.completed' && e.data.name === 'records__issue_get' && e.taskId !== run.runId,
        )
        .map((e) => e.taskId),
    ).size
    const correct =
      (!team || childReads === 2) &&
      run.status === 'completed' &&
      (live
        ? /\bopen\b/i.test(run.output ?? '') && !/\bclosed\b/i.test(run.output ?? '')
        : run.output === expected) &&
      reads > 0
    if (!live) assert.ok(correct, JSON.stringify(run))
    let inputTokens = liveInput
    if (!live && !offline)
      for (const packet of trace) {
        const { prompt } = await post('/apply-template', packet)
        inputTokens += (await post('/tokenize', { content: prompt, add_special: true, parse_special: true }))
          .tokens.length
      }
    return {
      scenario,
      mode: optimized ? 'compact' : 'eager',
      measurement: live ? 'provider usage' : offline ? 'fixed trace' : 'fixed trace / tokenizer',
      correct,
      ...(team && { childrenWithReadReceipt: childReads }),
      modelSteps: trace.length,
      upstreamReads: reads,
      inputTokens: offline ? null : inputTokens,
      ...(live && {
        outputTokens: liveOutput,
        answer: run.output,
        ...(scenario === 'live' && { exactFormat: /^open[.!]?$/i.test(run.output?.trim() ?? '') }),
      }),
    }
  } finally {
    store.close()
  }
}
const rows = []
for (const scenario of ['single', 'team', 'batch'])
  for (const optimized of [false, true]) rows.push(await measure(scenario, optimized))
if (process.argv.includes('--live'))
  for (const scenario of ['live', 'team-live'])
    for (const optimized of [false, true]) rows.push(await measure(scenario, optimized, true))
console.log(JSON.stringify({ model, rows }, null, 2))
