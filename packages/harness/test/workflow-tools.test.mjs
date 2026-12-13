import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkflowTools } from '../dist/index.js'

test('a host can grant build alone and receives the harness call identity', async () => {
  const tools = createWorkflowTools({
    flow_build: async (args, context) => ({ name: args.nlDescription, principal: context.principal })
  })
  assert.deepEqual(tools.map(t => t.name), ['flow_build'])
  assert.equal(tools[0].effect, 'write')
  assert.equal(tools[0].unmeteredInference, true)
  assert.deepEqual(await tools[0].execute({nlDescription:'daily report'}, {
    principal:'alice', signal:new AbortController().signal
  }), {name:'daily report', principal:'alice'})
})

test('runHarness dispatches a workflow build and resumes the completed request', async t => {
  const {runHarness, SqliteRunStore} = await import('../dist/index.js')
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const builds = []
  const options = {
    store, principal:'alice', scopeKey:'project', requestId:'workflow', prompt:'build report',
    tools:createWorkflowTools({
      flow_build:async (args, context) => {
        builds.push([args.nlDescription, context.principal])
        return {id:'report'}
      },
    }),
    provider:{id:'test', step:async ({messages}) => messages.at(-1).role === 'user'
      ? {text:'', calls:[{id:'build', name:'flow_build', arguments:JSON.stringify({nlDescription:'report'})}]}
      : {text:'created', calls:[]}},
  }
  assert.equal((await runHarness(options)).output, 'created')
  assert.equal((await runHarness(options)).output, 'created')
  assert.deepEqual(builds, [['report','alice']])
})
