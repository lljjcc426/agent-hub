import assert from 'node:assert/strict'
import test from 'node:test'
import { createSandboxTools, sandboxJobId } from '../dist/index.js'

const context = { principal: 'owner', runId: 'run', taskId: 'task', operationId: 'command', signal: new AbortController().signal }
const job = { state: 'running', exitCode: null, output: '', nextOffset: null }
test('a sandbox must pass the execution probe and authorize each scoped operation', async () => {
  assert.deepEqual(await createSandboxTools({ probe: async () => false }), [])
  const requests = []
  const driver = {
    probe: async () => true,
    authorize: async (action, owner) => { requests.push(action.type); return owner.principal === 'owner' },
    start: async () => job,
    inspect: async (_id, offset, limit) => ({ ...job, output: 'page', nextOffset: offset + Math.min(4, limit) }),
    stop: async () => ({ ...job, state: 'stopping' })
  }
  const tools = Object.fromEntries((await createSandboxTools(driver)).map(t => [t.name, t]))
  const start = await tools.job_start.execute({ command: 'test' }, context)
  assert.equal(start.jobId, sandboxJobId(context))
  assert.equal((await tools.job_status.execute({ jobId: start.jobId, offset: 20 }, context)).nextOffset, 24)
  await assert.rejects(tools.job_stop.execute({ jobId: start.jobId }, { ...context, taskId: 'other' }), /outside/)
  assert.equal((await tools.job_stop.execute({ jobId: start.jobId }, context)).state, 'stopping')
  await assert.rejects(tools.job_start.execute({ command: 'test' }, { ...context, principal: 'different' }), { name: 'ToolNotExecutedError', message: 'Sandbox operation is not authorized' })
  assert.deepEqual(requests, ['start', 'inspect', 'stop', 'start'])
})

test('lost sandbox start response can be queried by original operation identity without relaunch', async () => {
  let starts = 0
  const driver = {
    probe: async () => true, authorize: async () => true,
    start: async () => { starts++; throw Error('connection lost') },
    inspect: async () => ({ ...job, state: 'completed', exitCode: 0 }), stop: async () => job
  }
  const [start, inspect] = await createSandboxTools(driver)
  const jobId = sandboxJobId(context)
  await assert.rejects(start.execute({ command: 'test' }, context), error => error.message.includes(jobId))
  assert.equal((await inspect.execute({ jobId }, context)).exitCode, 0)
  assert.equal(starts, 1)
  driver.inspect = async () => ({ ...job, output: 'x'.repeat(9000) })
  await assert.rejects(inspect.execute({ jobId }, context), /invalid job receipt/)
  await assert.rejects(start.execute({ command: 'test' }, { ...context, signal: AbortSignal.abort() }), { name: 'ToolNotExecutedError' })
  assert.equal(starts, 1)
})
