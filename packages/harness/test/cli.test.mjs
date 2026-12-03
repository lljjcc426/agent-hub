import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const bin = process.env.HARNESS_TEST_BIN ?? fileURLToPath(new URL('../dist/cli/bin.js', import.meta.url))

function call(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

function message(content, calls = []) {
  return { choices: [{ finish_reason: calls.length ? 'tool_calls' : 'stop',
    message: { role: 'assistant', content, tool_calls: calls } }] }
}

async function fixture(t, step, childModel = '') {
  const dir = await mkdtemp(join(tmpdir(), 'harness-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'project')
  await mkdir(workspace)
  const errors = []
  let requests = 0
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions')
      assert.equal(req.method, 'POST')
      assert.equal(req.headers.authorization, 'Bearer fixture-key')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      assert.ok(body.model === 'fixture' || (childModel && body.model === childModel))
      requests++
      const reply = await step(body)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply))
    } catch (error) {
      errors.push(error)
      res.writeHead(500)
      res.end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const env = { ...process.env, HARNESS_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    HARNESS_MODEL: 'fixture', HARNESS_CHILD_MODEL: childModel, HARNESS_API_KEY: 'fixture-key' }
  async function cli(command, ...args) {
    try {
      const { stdout } = await exec(process.execPath, [bin, command, '--db', join(dir, 'runs.sqlite'), ...args],
        { env, cwd: dir, timeout: 20_000 })
      return JSON.parse(stdout)
    } finally {
      if (errors.length) throw errors[0]
    }
  }
  return { cli, dir, env, workspace, requests: () => requests }
}

test('CLI reads and edits a real file, reopens its ledger and deduplicates across processes', async t => {
  const h = await fixture(t, ({ messages, tools }) => {
    assert.deepEqual(tools.map(t => t.function.name).sort(), ['file_edit', 'file_list', 'file_read'])
    const last = messages.at(-1)
    if (last.role === 'user') return message(null, [call('r', 'file_read', { path: 'note.txt' })])
    const result = JSON.parse(last.content)
    if (last.tool_call_id === 'r') {
      assert.equal(result.text, 'draft')
      return message(null, [call('w', 'file_edit', { path: 'note.txt', revision: result.revision, text: 'accepted' })])
    }
    assert.equal(last.tool_call_id, 'w')
    assert.match(result.revision, /^[a-f0-9]{64}$/)
    return message('edit confirmed')
  })
  await writeFile(join(h.workspace, 'note.txt'), 'draft')
  const args = ['--workspace', h.workspace, '--write', '--request-id', 'edit-once', 'Finish the draft']
  const run = await h.cli('run', ...args)
  assert.equal(run.status, 'completed')
  assert.equal(run.output, 'edit confirmed')
  assert.equal(await readFile(join(h.workspace, 'note.txt'), 'utf8'), 'accepted')
  assert.deepEqual(await h.cli('status', run.runId), run)
  assert.deepEqual(await h.cli('run', ...args), run)
  assert.equal(h.requests(), 3)
  const events = await h.cli('events', run.runId)
  assert.equal(events.filter(e => e.type === 'task.started').length, 1)
  assert.equal(events.filter(e => e.type === 'tool.completed' && e.data.name === 'file_edit').length, 1)
  assert.deepEqual(await h.cli('events', run.runId, '--after', '2', '--limit', '2'), events.slice(2, 4))
})

test('CLI delegates two input snapshots to the configured child model and returns both findings', async t => {
  const tasks = [{ prompt: 'Describe A', files: ['a.txt'] }, { prompt: 'Describe B', files: ['b.txt'] }]
  const h = await fixture(t, ({ model, messages, tools }) => {
    const prompt = messages.find(m => m.role === 'user').content
    const last = messages.at(-1)
    if (prompt === 'Combine reviews') {
      assert.equal(model, 'fixture')
      assert.ok(tools.some(t => t.function.name === 'delegate'))
      if (last.role === 'user') return message(null, [call('d', 'delegate', { tasks })])
      const reports = JSON.parse(last.content)
      assert.deepEqual(reports.map(r => r.status), ['completed', 'completed'])
      return message(reports.map(r => r.output).join(' + '))
    }
    assert.equal(model, 'fixture-child')
    assert.deepEqual(tools.map(t => t.function.name), ['file_read'])
    const task = tasks.find(task => task.prompt === prompt)
    assert.ok(task)
    if (last.role === 'user') return message(null, [call('read', 'file_read', { path: task.files[0] })])
    return message(JSON.parse(last.content).text)
  }, 'fixture-child')
  await Promise.all([writeFile(join(h.workspace, 'a.txt'), 'amber'), writeFile(join(h.workspace, 'b.txt'), 'blue')])
  const run = await h.cli('run', '--workspace', h.workspace, '--delegate', 'Combine reviews')
  assert.equal(run.output, 'amber + blue')
  const events = await h.cli('events', run.runId)
  assert.equal(events.filter(e => e.type === 'task.completed' && e.taskId !== run.runId).length, 2)
  assert.equal(events.filter(e => e.type === 'tool.completed' && e.data.name === 'file_read').length, 2)
})

test('CLI rejects a ledger under its workspace before creating directories or following a dangling link', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-path-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const workspace = join(dir, 'project')
  await mkdir(workspace)
  const run = db => exec(process.execPath, [bin, 'run', '--workspace', workspace, '--db', db, 'hello'])
  const inside = join(workspace, 'nested', 'ledger.sqlite')
  await assert.rejects(run(inside), /outside the workspace/)
  await assert.rejects(lstat(join(workspace, 'nested')), { code: 'ENOENT' })
  const link = join(dir, 'ledger.sqlite')
  await symlink(join(workspace, 'missing.sqlite'), link)
  await assert.rejects(run(link), /dangling link/)
  await assert.rejects(lstat(join(workspace, 'missing.sqlite')), { code: 'ENOENT' })
})

test('a killed CLI leaves its confirmed file edit inspectable and an in-flight request cannot launch it again', { timeout: 20_000 }, async t => {
  const waiting = Promise.withResolvers()
  const stop = Promise.withResolvers()
  const h = await fixture(t, async ({ messages }) => {
    if (messages.at(-1).role === 'user') {
      return message(null, [call('create', 'file_edit', { path: 'receipt.txt', revision: 'new', text: 'written' })])
    }
    waiting.resolve()
    await stop.promise
    return message('done')
  })
  const args = ['--workspace', h.workspace, '--write', '--request-id', 'interrupted', 'Create a receipt']
  const child = spawn(process.execPath, [bin, 'run', '--db', join(h.dir, 'runs.sqlite'), ...args],
    { env: h.env, cwd: h.dir, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const exited = once(child, 'exit')
  t.after(() => { child.kill('SIGKILL'); stop.resolve() })
  try {
    await Promise.race([waiting.promise, exited.then(() => { throw new Error('CLI exited before writing: ' + stderr) })])
    child.kill('SIGKILL')
    assert.equal((await exited)[1], 'SIGKILL')
  } finally {
    stop.resolve()
  }
  const notice = stderr.split('\n').find(line => line.startsWith('{'))
  assert.ok(notice, 'the admitted run ID should be visible before completion')
  const { runId } = JSON.parse(notice)
  assert.equal(await readFile(join(h.workspace, 'receipt.txt'), 'utf8'), 'written')
  const active = await h.cli('status', runId)
  assert.equal(active.status, 'running')
  assert.deepEqual(await h.cli('run', ...args), active)
  assert.equal(h.requests(), 2)
  const events = await h.cli('events', runId)
  assert.equal(events.filter(e => e.type === 'tool.completed' && e.data.name === 'file_edit').length, 1)
})

test('trusted CLI interactive command takes stdin and exposes its exit receipt through the model entry point', async t => {
  let jobId
  const h=await fixture(t,async({messages,tools})=>{
    const last=messages.at(-1)
    if(last.role==='user'){
      assert.ok(tools.some(t=>t.function.name==='job_input'))
      return message(null,[call('start','job_start',{command:"read line && printf '%s' \"$line\" > receipt.txt",inputMode:'pipe'})])
    }
    const page=JSON.parse(last.content)
    if(last.tool_call_id==='start'){jobId=page.jobId;return message(null,[call('send','job_input',{jobId,text:'verified\n',eof:true})])}
    if(last.tool_call_id==='send')assert.equal(page.accepted,true)
    if(page.state==='completed'){assert.equal(page.exitCode,0);return message('received')}
    await new Promise(resolve=>setTimeout(resolve,20))
    return message(null,[call('state'+messages.length,'job_status',{jobId})])
  })
  await assert.rejects(h.cli('run','--workspace',h.workspace,'--shell','one command'),/--shell requires/)
  const run=await h.cli('run','--workspace',h.workspace,'--write','--shell','one command')
  assert.equal(run.output,'received')
  assert.equal(await readFile(join(h.workspace,'receipt.txt'),'utf8'),'verified')
})

test('an undeclared role is corrected before allocating children for synchronous and asynchronous delegation', async t => {
  for(const asyncTeam of [false,true]){
    const tool=asyncTeam?'spawn_tasks':'delegate'
    let childRequests=0
    const h=await fixture(t,({messages,tools})=>{
      const last=messages.at(-1)
      if(messages.find(m=>m.role==='user').content==='read material'){childRequests++;return message('done')}
      const task={prompt:'read material',files:[]}
      if(last.role==='user'){
        const schema=tools.find(t=>t.function.name===tool).function.parameters
        assert.equal(schema.properties.tasks.items.properties.role,undefined)
        return message(null,[call('bad',tool,{tasks:[{...task,role:'assistant'}]})])
      }
      if(last.tool_call_id==='bad'){
        assert.match(JSON.parse(last.content).error,/Omit role/)
        return message(null,[call('good',tool,{tasks:[task]})])
      }
      if(asyncTeam&&last.tool_call_id==='good'){
        const result=JSON.parse(last.content)
        return message(null,[call('wait','wait_tasks',{ids:result.map(item=>item.taskId),mode:'all'})])
      }
      return message('fixed')
    })
    const run=await h.cli('run','--workspace',h.workspace,asyncTeam?'--async-team':'--delegate','dispatch')
    assert.equal(run.output,'fixed')
    assert.equal(childRequests,1)
    const events=await h.cli('events',run.runId)
    const rows=Array.isArray(events)?events:events.events
    assert.equal(rows.filter(row=>row.type==='task.started').length,2)
  }
})

test('CLI binds a fixed repository issue probe and rejects unavailable checks before inference', async t => {
  const h = await fixture(t, () => message('already meets the requirement'))
  await exec('git', ['init','-q',h.workspace])
  await writeFile(join(h.workspace,'settings'), 'strict')
  const command = script => ['--workspace',h.workspace,'--repair-check-command',JSON.stringify([process.execPath,'-e',script]),'verify']
  const run = await h.cli('run', ...command("process.exit(require('fs').readFileSync('settings','utf8')==='strict'?0:1)"))
  assert.equal(run.status,'completed')
  const events = await h.cli('events',run.runId)
  assert.ok(events.some(e => e.type === 'repository.already-satisfied'))
  await assert.rejects(h.cli('run', ...command('process.exit(2)')), /failed|Command failed/i)
  assert.equal(h.requests(),1)
})

test('standalone CLI opens a scoped stdio profile, reads in Code Mode, and closes it',async t=>{
  const h=await fixture(t,body=>{
    if(body.messages.at(-1).role==='user'){
      assert.deepEqual(body.tools.map(tool=>tool.function.name),['docs__echo','code_mode'])
      return message(null,[call('batch','code_mode',{source:'return (await tools.docs__echo({text:"kept"})).structuredContent.text'})])
    }
    assert.equal(body.messages.at(-1).content,'"kept"')
    return message('profile done')
  })
  const cwd=fileURLToPath(new URL('../',import.meta.url))
  const source=[
    "import {Server} from '@modelcontextprotocol/sdk/server/index.js'",
    "import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'",
    "import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'",
    "const s=new Server({name:'fixture',version:'1'},{capabilities:{tools:{}}})",
    "s.setRequestHandler(ListToolsRequestSchema,()=>({tools:[{name:'echo',inputSchema:{type:'object',properties:{text:{type:'string'}}}}]}))",
    "s.setRequestHandler(CallToolRequestSchema,r=>({content:[],structuredContent:r.params.arguments}))",
    "await s.connect(new StdioServerTransport())",
  ].join('\n')
  const profile=join(h.workspace,'..','profile.json')
  await writeFile(profile,JSON.stringify({connections:[{id:'docs',revision:'a',allowTools:{echo:'read'},
    transport:{kind:'stdio',command:process.execPath,args:['--input-type=module','-e',source],cwd}}],
    grants:[{connection:'docs',tool:'echo'}]}))
  const run=await h.cli('run','--connector-profile',profile,'--code-mode','read the fixture')
  assert.equal(run.output,'profile done')
})

test('a named session can inspect an explicitly backgrounded command after the original CLI exits', async t => {
  if (process.platform === 'win32') return t.skip('POSIX shell fixture')
  let jobId
  const h = await fixture(t, ({messages}) => {
    const last = messages.at(-1)
    if (last.role === 'user') {
      if (last.content.includes('start retained'))
        return message(null,[call('launch','job_start',{command:'while [ ! -f released ]; do sleep .05; done; echo observed; exit 7',background:true})])
      if (last.content.includes('start cancellable'))
        return message(null,[call('launch','job_start',{command:'sleep 12',background:true})])
      return message(null,[last.content.includes('stop the job') ? call('stop','job_stop',{jobId}) : call('inspect','job_status',{jobId})])
    }
    return message(last.content)
  })
  const run = (session, prompt) => h.cli('run','--workspace',h.workspace,'--write','--shell','--session',session,prompt)
  const first = await run('conversation','start retained')
  assert.equal(first.status,'completed')
  assert.equal(first.sessionId,'conversation')
  const initial = JSON.parse(first.output)
  jobId = initial.jobId
  try {
    assert.equal(initial.state,'running')
    assert.equal(initial.exitCode,null)
    const denied = await run('different-conversation','inspect')
    assert.match(denied.output,/outside this task/)
    const same = await run('conversation','inspect')
    assert.notEqual(same.runId,first.runId)
    assert.equal(JSON.parse(same.output).state,'running')
  } finally { await writeFile(join(h.workspace,'released'),'go') }
  let state
  for (let i=0; i<8; i++) {
    const next = await run('conversation','inspect')
    state = JSON.parse(next.output)
    if (state.state !== 'running') break
  }
  assert.equal(state.state,'failed')
  assert.equal(state.exitCode,7)
  assert.match(state.output,/observed/)
  assert.deepEqual(await h.cli('status',first.runId),first)
  const cancellable = await run('conversation','start cancellable')
  jobId = JSON.parse(cancellable.output).jobId
  const receipt = JSON.parse((await run('conversation','stop the job')).output)
  assert.ok(['stopping','cancelled'].includes(receipt.state))
  let stopped
  for (let i=0; i<8; i++) {
    stopped = JSON.parse((await run('conversation','inspect')).output)
    if (stopped.state === 'cancelled') break
  }
  assert.equal(stopped.state,'cancelled')
})
