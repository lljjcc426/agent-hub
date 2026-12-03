import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { connectMcpTools } from '../dist/connectors/mcp.js'

const fixture = `
  import { Server } from '@modelcontextprotocol/sdk/server/index.js'
  import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
  import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
  const server = new Server({name:'fixture',version:'1'}, {capabilities:{tools:{listChanged:true}}})
  const inputSchema = {type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false}
  if (process.env.HARNESS_MCP_ASYNC === 'yes') inputSchema.$async = true
  const tool = name => ({name, inputSchema, annotations:{readOnlyHint:true}})
  let calls = 0
  server.setRequestHandler(ListToolsRequestSchema, request => request.params?.cursor === 'next'
    ? {tools:[tool('fail'),tool('hidden')]}
    : {tools:[tool('echo.text')],nextCursor:'next'})
  server.setRequestHandler(CallToolRequestSchema, async request => {
    calls++
    if (request.params.name === 'fail') return {isError:true,content:[{type:'text',text:'private diagnostic'}]}
    if (request.params.arguments.value === 'refresh') await server.sendToolListChanged()
    return {content:[{type:'text',text:request.params.arguments.value,_meta:{internal:true}},
      {type:'image',mimeType:'image/png',data:'YWJj'}],structuredContent:{calls,
      inherited:process.env.HARNESS_MCP_TEST_SECRET || null, explicit:process.env.HARNESS_MCP_ALLOW},_meta:{private:true}}
  })
  await server.connect(new StdioServerTransport())
`
const options = {
  namespace: 'issues', principal: 'alice', allowTools: { 'echo.text': 'write', fail: 'read' },
  transport: {
    kind: 'stdio', command: process.execPath, args: ['--input-type=module', '-e', fixture],
    cwd: fileURLToPath(new URL('../', import.meta.url)), env: { HARNESS_MCP_ALLOW: 'ok' },
  },
}
const ctx = { principal: 'alice', runId: 'root', taskId: 'root', operationId: 'receipt', signal: new AbortController().signal }

test('stdio pins only explicitly classified tools across catalog pages and restricts their context', async t => {
  const original = process.env.HARNESS_MCP_TEST_SECRET
  process.env.HARNESS_MCP_TEST_SECRET = 'must stay in host'
  t.after(() => {
    if (original === undefined) delete process.env.HARNESS_MCP_TEST_SECRET
    else process.env.HARNESS_MCP_TEST_SECRET = original
  })
  const connection = await connectMcpTools(options)
  t.after(() => connection.close())
  assert.deepEqual(connection.tools.map(tool => [tool.name, tool.effect]), [['issues__echo_text', 'write'], ['issues__fail', 'read']])
  const [echo, fail] = connection.tools
  const args = { value: 'hello' }
  assert.match(echo.inputSchema.$schema, /2020-12/)
  for (const forbidden of [{ ...ctx, principal: 'bob' }, { ...ctx, taskId: 'child' }]) {
    await assert.rejects(echo.execute(args, forbidden), { name: 'ToolNotExecutedError' })
  }
  await assert.rejects(echo.execute({ value: 123 }, ctx), { name: 'ToolNotExecutedError' })
  await assert.rejects(echo.execute(args, { ...ctx, signal: AbortSignal.abort() }), { name: 'ToolNotExecutedError' })
  await assert.rejects(fail.execute(args, ctx), { name: 'Error', message: 'MCP server reported tool failure' })
  assert.deepEqual(await echo.execute(args, ctx), {
    content: [{ type: 'text', text: 'hello' }, { type: 'image', mimeType: 'image/png', binaryOmitted: true }],
    structuredContent: { calls: 2, inherited: null, explicit: 'ok' },
  })
  await echo.execute({ value: 'refresh' }, ctx)
  await assert.rejects(echo.execute(args, ctx), { name: 'ToolNotExecutedError', message: /catalog changed/ })
  await Promise.all([connection.close(), connection.close()])
  await assert.rejects(echo.execute(args, ctx), { name: 'ToolNotExecutedError' })
})

test('unknown and colliding catalog grants fail closed', async () => {
  await assert.rejects(connectMcpTools({ ...options, allowTools: { unknown: 'read' } }), /initialize/)
  await assert.rejects(connectMcpTools({ ...options, allowTools: { 'a.b': 'read', a_b: 'write' } }), /colliding/)
  await assert.rejects(connectMcpTools({ ...options, transport: { ...options.transport, env: { HARNESS_MCP_ASYNC: 'yes' } } }),
    error => error.cause?.message.includes('Async MCP tool schemas') === true)
})

test('Streamable HTTP bounds wire output, cancels in-flight calls once and releases its session', { timeout: 8_000 }, async t => {
  let notifyCall
  const dispatched = new Promise(resolve => { notifyCall = resolve })
  const counts = { calls: 0, close: 0 }
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer host-token') { response.writeHead(403).end(); return }
    if (request.method === 'DELETE') { counts.close++; response.writeHead(200).end(); return }
    if (request.method === 'GET') { response.writeHead(405).end(); return }
    let body = ''
    for await (const chunk of request) body += chunk
    const message = JSON.parse(body)
    if (message.id === undefined) { response.writeHead(202).end(); return }
    let result
    if (message.method === 'initialize') {
      result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } }
    } else if (message.method === 'tools/list') {
      result = { tools: [{ name: 'save', inputSchema: { type: 'object' } }] }
    } else if (message.method === 'tools/call') {
      counts.calls++
      if (message.params.arguments.oversize) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [] } }))
        response.end(' '.repeat(4 * 1024 * 1024))
        return
      }
      notifyCall()
      return
    } else { response.writeHead(400).end(); return }
    response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'fixture-session' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const connection = await connectMcpTools({ ...options, allowTools: { save: 'write' }, timeoutMs: 3_000,
    transport: { kind: 'http', url: 'http://127.0.0.1:' + server.address().port, headers: { Authorization: 'Bearer host-token' } } })
  t.after(() => connection.close())
  await assert.rejects(connection.tools[0].execute({ oversize: true }, ctx), /without a confirmed tool result/)
  const abort = new AbortController()
  const pending = connection.tools[0].execute({}, { ...ctx, signal: abort.signal })
  await dispatched
  abort.abort()
  await assert.rejects(pending, { name: 'Error', message: 'MCP call ended without a confirmed tool result' })
  await connection.close()
  assert.deepEqual(counts, { calls: 2, close: 1 })
})

test('managed MCP grants retain original dotted names while model aliases remain callable on granted children',async t=>{
  const {ConnectorManager}=await import('../dist/index.js')
  const manager=new ConnectorManager()
  await manager.connectMcp('issues','v1',{...options,allowTools:{'echo.text':'read'}})
  t.after(()=>manager.disconnect('issues'))
  const grant={connection:'issues',tool:'echo.text',where:{value:'hello'}}
  const scope=manager.bind('alice',[grant]).narrow([grant])
  assert.equal(scope.tools[0].name,'issues__echo_text')
  const value=await scope.tools[0].execute({value:'hello'},{...ctx,taskId:'child'})
  assert.equal(value.content[0].type,'text')
})

test('official GitHub MCP operation and REST projection agree on account, target and evidence',async t=>{
  const {ConnectorManager, connectGithubIssueMcp, githubIssueConnection}=await import('../dist/index.js')
  const issue={number:17,title:'Receipt',state:'open',body:'evidence',html_url:'https://github.com/org/repo/issues/17'}
  const server=[
    "import {Server} from '@modelcontextprotocol/sdk/server/index.js'",
    "import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'",
    "import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'",
    "const server=new Server({name:'github',version:'1'},{capabilities:{tools:{}}})",
    "server.setRequestHandler(ListToolsRequestSchema,()=>({tools:['get_me','issue_read'].map(name=>({name,inputSchema:{type:'object'}}))}))",
    "server.setRequestHandler(CallToolRequestSchema,({params:p})=>{const a=p.arguments;return p.name==='get_me'?{content:[{type:'text',text:JSON.stringify({login:'alice'})}]}:",
    "a.method==='get'&&a.owner==='org'&&a.repo==='repo'&&a.issue_number===17?{content:[],structuredContent:{method:'get',issue:"+JSON.stringify(issue)+"}}:{isError:true,content:[]}})",
    "await server.connect(new StdioServerTransport())",
  ].join('\n')
  const binding={id:'github',principal:'alice',account:'alice',revision:'1',repository:'org/repo'}
  const manager=new ConnectorManager(),settings={transport:{...options.transport,args:['--input-type=module','-e',server]}}
  await connectGithubIssueMcp(manager,binding,settings)
  t.after(()=>manager.disconnect('github'))
  const tool=manager.bind('alice',[{connection:'github',tool:'issue_get'}]).tools[0]
  const value=await tool.execute({number:17},ctx)
  assert.deepEqual(value,await githubIssueConnection(binding,async()=>issue).tools[0].execute({number:17},ctx))
  assert.equal(value.url,issue.html_url)
  await connectGithubIssueMcp(manager,{...binding,id:'other',account:'other'},settings)
  t.after(()=>manager.disconnect('other'))
  await assert.rejects(manager.bind('alice',[{connection:'other',tool:'issue_get'}]).tools[0].execute({number:17},ctx),/account binding changed/)
})
