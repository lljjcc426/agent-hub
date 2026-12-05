import {cliMcpGrant,cliMcpFragment} from '../src/cli-mcp-profile.ts'
import {mkdtempSync,readFileSync,rmSync,existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {it,expect,afterEach} from 'vitest'
import {Runtime} from '../src/runtime.ts'
import {configSchema,type Config} from '../src/config.ts'
import type {Model} from '../src/model.ts'
import type {WorkOwner} from '../src/work.ts'
import {backupState,restoreState} from '../src/backup.ts'

const roots:string[]=[],hosts:Runtime[]=[],closers:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const host of hosts.splice(0))await host.close();for(const close of closers.splice(0))await close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const waiting:Model={async run(r){const threadId=r.threadId??'fixture-thread';r.onThread?.(threadId);return {threadId,turnId:'fixture-turn',text:JSON.stringify(r.ephemeral?{action:'accept',title:'Read',scope:'Use granted tools',reason:'requested',rules:[]}:{state:'waiting',summary:'Waiting',reply:'',question:null,handbacks:[]})}}}
async function fixture(override:Partial<Config>={}){
  const root=mkdtempSync(join(tmpdir(),'mcp-consumer-'));roots.push(root);const log=join(root,'calls.jsonl')
  const config=configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['alice'],workspace:{mode:'source'}}],execution:{workers:[{id:'one',backend:'codex',toolConnections:['docs']}]},toolConnections:{docs:{transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),log]},allowedTools:['echo','write','crash','hang','fail','image','constrained'],timeoutMs:1500}},...override})
  const host=new Runtime(config,{model:waiting});hosts.push(host)
  host.receive('local','alice',{id:'one',thread:'topic',text:'Use the tools',addressed:true})
  for(let i=0;i<200;i++){await host.tick();await new Promise(r=>setTimeout(r,2));if(host.status().tickets[0]?.run?.phase==='idle')break}
  const ticket=host.store.tickets.list()[0]!,owner:WorkOwner={ticketId:ticket.id,assignmentId:ticket.assignments.at(-1)!.id,cwd:root,sandbox:'read-only',depth:0}
  expect(host.validWork(owner)).toBe(true)
  const calls=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x)):[]
  return {host,root,config,owner,calls}
}
const input=(tool='echo',requestId=tool)=>({connection:'docs',tool,arguments:{text:'actual tool output'},requestId})

it('rejects an older backup after an MCP write and retains deduplication after restart',async()=>{
 const f=await fixture(),backup=join(f.root,'backup'),operation=input('write','stable-write')
 await backupState(f.config,backup)
 const result=await f.host.workerTools.call(f.owner,'connector_tool_call',operation)
 expect(result.success).toBe(true);expect(f.calls()).toHaveLength(1)
 hosts.splice(hosts.indexOf(f.host),1);await f.host.close()
 await expect(restoreState(f.config,backup)).rejects.toThrow('External tool or merge effects advanced')
 const restored=new Runtime(f.config,{model:waiting});hosts.push(restored)
 expect(await restored.workerTools.call(f.owner,'connector_tool_call',operation)).toEqual(result)
 expect(f.calls()).toHaveLength(1);expect(restored.toolConnections.receipts(f.owner.ticketId)).toHaveLength(1)
})

it('discovers real stdio tools, validates arguments, preserves structured/image/error results and fences grants',async()=>{
  const {host,owner,calls}=await fixture()
  const list=await host.workerTools.call(owner,'connector_tool_search',{})
  expect(list.contentItems[0]!.text).toContain('echo');expect(list.contentItems[0]!.text).not.toContain('hidden')
  expect(list.contentItems[0]!.text!.length).toBeLessThan(1000);expect(list.contentItems[0]!.text).not.toContain('inputSchema')
  const schema=await host.workerTools.call(owner,'connector_tool_search',{connection:'docs',tool:'constrained'})
  expect(schema.contentItems[0]!.text).toContain('https://json-schema.org/draft/2020-12/schema');expect(schema.contentItems[0]!.text).not.toContain('data:image')
  await expect(host.workerTools.call(owner,'connector_tool_search',{tool:'echo'})).resolves.toMatchObject({success:false,contentItems:[{text:expect.stringContaining('connection')}]})
  await expect(host.workerTools.call(owner,'connector_tool_search',{connection:'docs',tool:'hidden'})).rejects.toThrow('not advertised')
  await expect(host.workerTools.call(owner,'connector_tool_search',{connection:'ungranted'})).rejects.toThrow()

  const output=await host.workerTools.call(owner,'connector_tool_call',input())
  expect(output).toMatchObject({success:true,contentItems:[{type:'inputText',text:'actual tool output'},{type:'inputText',text:JSON.stringify({structuredContent:{text:'actual tool output'}})}]})
  expect((await host.workerTools.call(owner,'connector_tool_call',input('image'))).contentItems[0]!.type).toBe('inputImage')
  expect((await host.workerTools.call(owner,'connector_tool_call',input('fail'))).success).toBe(false)
  await expect(host.workerTools.call(owner,'connector_tool_call',{...input('write'),arguments:{text:3}})).resolves.toMatchObject({success:false,contentItems:[{text:expect.stringContaining('Invalid tool arguments')}]})
  await expect(host.workerTools.call(owner,'connector_tool_call',{...input('constrained'),arguments:{text:'valid',extra:'reject under draft 2020-12'}})).resolves.toMatchObject({success:false,contentItems:[{text:expect.stringContaining('Invalid tool arguments')}]})
  await expect(host.workerTools.call(owner,'connector_tool_call',input('hidden'))).rejects.toThrow('not allowed')
  const run=host.store.get<any>('run',owner.ticketId);host.store.put('run',owner.ticketId,{...run,agentOptions:{...run.agentOptions,toolConnections:[]}})
  await expect(host.workerTools.call(owner,'connector_tool_call',input('write'))).rejects.toThrow('not enabled')
  expect(calls().map(c=>c.name)).toEqual(['echo','image','fail'])
})

it('rejects unknown connections and explicit Router execution grants instead of accepting unused settings',async()=>{
  const {host}=await fixture()
  expect(()=>host.updateSettings(0,{execution:{...host.config.execution,workers:[{id:'one',backend:'codex',toolConnections:['missing']}]}})).toThrow('Unknown tool connection')
  expect(()=>host.updateSettings(0,{execution:{...host.config.execution,router:{mode:'host',toolConnections:['docs']}}})).toThrow('executed by Workers')
  expect(host.settings.current().revision).toBe(0)
})

it('deduplicates concurrent and restarted calls and rejects request identity reuse',async()=>{
  const f=await fixture(),operation=input('write','stable')
  const [a,b]=await Promise.all([f.host.workerTools.call(f.owner,'connector_tool_call',operation),f.host.workerTools.call(f.owner,'connector_tool_call',operation)])
  expect(a).toEqual(b);expect(f.calls()).toHaveLength(1)
  await expect(f.host.workerTools.call(f.owner,'connector_tool_call',{...operation,arguments:{text:'different'}})).rejects.toThrow('reused')
  hosts.splice(hosts.indexOf(f.host),1);await f.host.close()
  const restored=new Runtime(f.config,{model:waiting});hosts.push(restored)
  expect(await restored.workerTools.call(f.owner,'connector_tool_call',operation)).toEqual(a)
  expect(f.calls()).toHaveLength(1)
})

it('never replays a write after disconnect, including restart, and reconnects for a distinct operation',async()=>{
  const f=await fixture(),operation=input('crash','lost-reply')
  const unknown=await f.host.workerTools.call(f.owner,'connector_tool_call',operation)
  expect(unknown.success).toBe(false);expect(unknown.contentItems[0]!.text).toContain('uncertain')
  const receipts=await f.host.resources.read({resource:'tool-calls'},f.owner)
  expect(receipts.items[0]).toMatchObject({state:'uncertain',connection:'docs',tool:'crash'})
  expect((await f.host.resources.read({resource:receipts.items[0].resource},f.owner)).text).toContain('uncertain')
  await expect(f.host.resources.read({resource:receipts.items[0].resource},{ticketId:'another-task'})).rejects.toThrow('outside')
  expect(await f.host.workerTools.call(f.owner,'connector_tool_call',operation)).toEqual(unknown)
  hosts.splice(hosts.indexOf(f.host),1);await f.host.close()
  const restored=new Runtime(f.config,{model:waiting});hosts.push(restored)
  expect(await restored.workerTools.call(f.owner,'connector_tool_call',operation)).toEqual(unknown)
  expect((await restored.workerTools.call(f.owner,'connector_tool_call',input('echo','read-after-disconnect'))).success).toBe(true)
  expect(f.calls().map(c=>c.name)).toEqual(['crash','echo'])
})

it('bounds tool deadlines and does not retry an uncertain timed-out call',async()=>{
  const f=await fixture();await f.host.workerTools.call(f.owner,'connector_tool_search',{})
  f.config.toolConnections.docs!.timeoutMs=100
  const operation=input('hang','timeout'),result=await f.host.workerTools.call(f.owner,'connector_tool_call',operation)
  expect(result.success).toBe(false);expect(result.contentItems[0]?.text).toContain('uncertain')
  expect(await f.host.workerTools.call(f.owner,'connector_tool_call',operation)).toEqual(result)
  expect(f.calls()).toHaveLength(1)
})

it('cancels in-flight tools with the assignment and recovers unfinished receipts conservatively',async()=>{
  const f=await fixture(),operation=input('hang')
  const pending=f.host.workerTools.call(f.owner,'connector_tool_call',operation)
  for(let n=0;n<200&&!f.calls().length;n++)await new Promise(r=>setTimeout(r,5))
  expect(f.calls()).toHaveLength(1)
  await f.host.stop(f.owner.ticketId)
  expect((await pending).success).toBe(false)
  await expect(f.host.workerTools.call(f.owner,'connector_tool_call',operation)).rejects.toThrow('ended')
  f.host.store.put('tool-receipt','interrupted',{id:'interrupted',ticketId:f.owner.ticketId,connection:'docs',tool:'write',fingerprint:'x',state:'running'})
  hosts.splice(hosts.indexOf(f.host),1);await f.host.close()
  const restored=new Runtime(f.config,{model:waiting});hosts.push(restored)
  expect(restored.store.get<any>('tool-receipt','interrupted')?.state).toBe('uncertain')
  expect(f.calls()).toHaveLength(1)
})

it.each(['host','gemini'] as const)('uses Streamable HTTP with %s credential references',async(kind)=>{
  const seen:string[]=[],instances:Server[]=[]
  const http=createServer(async(req,res)=>{
    seen.push(String(req.headers.authorization))
    const mcp=new Server({name:'http-tools',version:'1'},{capabilities:{tools:{}}});instances.push(mcp)
    mcp.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'echo',inputSchema:{type:'object',properties:{text:{type:'string'}}}}]}))
    mcp.setRequestHandler(CallToolRequestSchema,async r=>({content:[{type:'text',text:'HTTP '+r.params.arguments!.text}]}))
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
    await mcp.connect(transport);await transport.handleRequest(req,res)
    res.on('close',()=>{void mcp.close()})
  })
  await new Promise<void>(r=>http.listen(0,'127.0.0.1',r))
  process.env.AGENTHUB_MCP_FIXTURE_AUTH='Bearer fixture-only'
  closers.push(async()=>{delete process.env.AGENTHUB_MCP_FIXTURE_AUTH;await Promise.allSettled(instances.map(s=>s.close()));http.closeAllConnections();await new Promise<void>(r=>http.close(()=>r()))})
  const url='http://127.0.0.1:'+(http.address() as any).port
  const root=mkdtempSync(join(tmpdir(),'mcp-http-profile-'));roots.push(root)
  const profile=join(root,'settings.json')
  const save=(httpUrl:string)=>writeFileSync(profile,JSON.stringify({mcpServers:{docs:{httpUrl,headers:{Authorization:'$AGENTHUB_MCP_FIXTURE_AUTH'},includeTools:['echo']}}}))
  save(url)
  const transport=kind==='gemini'?cliMcpGrant('gemini',profile,'docs','one',['echo']):{kind:'http' as const,url,headerEnv:{Authorization:'AGENTHUB_MCP_FIXTURE_AUTH'}}
  const f=await fixture({toolConnections:{docs:{enabled:true,transport,allowedTools:['echo'],timeoutMs:1500}}})
  expect((await f.host.workerTools.call(f.owner,'connector_tool_call',input())).contentItems[0]?.text).toBe('HTTP actual tool output')
  expect(seen.length).toBeGreaterThan(2);expect(new Set(seen)).toEqual(new Set(['Bearer fixture-only']))
  if(kind==='gemini'){
    expect(()=>cliMcpGrant('gemini',profile,'docs','one',['write'])).toThrow('not explicitly allowed')
    save(url+'/changed')
    await expect(f.host.workerTools.call(f.owner,'connector_tool_call',input('echo','after-change'))).rejects.toThrow('renew its grant')
  }
})

for(const cli of ['codex','claude','gemini','opencode'] as const){
 it(`runs the selected ${cli} profile MCP tool and rejects a changed grant`,async()=>{
  const root=mkdtempSync(join(tmpdir(),'cli-profile-'));roots.push(root)
  const profile=join(root,cli==='codex'?'config.toml':'settings.json'),log=join(root,'calls.jsonl')
  const args=[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),log]
  const save=(enabled:boolean)=>{
   const stdio={command:process.execPath,args,env:{PRIVATE_FIXTURE:'private-value'}}
   if(cli==='codex')writeFileSync(profile,'[mcp_servers.docs]\ncommand = '+JSON.stringify(process.execPath)+'\nargs = '+JSON.stringify(args)+'\nenabled = '+enabled+'\n[mcp_servers.docs.env]\nPRIVATE_FIXTURE = "private-value"\n')
   else if(cli==='opencode')writeFileSync(profile,JSON.stringify({mcp:{docs:{type:'local',command:[process.execPath,...args],environment:stdio.env,enabled}}}))
   else writeFileSync(profile,JSON.stringify({mcpServers:{docs:{...stdio,disabled:!enabled}}}))
  }
  save(true)
  const fragment=cliMcpFragment(cli,profile,'docs','one',['echo']);expect(JSON.stringify(fragment)).not.toContain('private-value')
  const connection={enabled:true,label:'docs',timeoutMs:3000,allowedTools:['echo'],transport:cliMcpGrant(cli,profile,'docs','one',['echo'])}
  const {host,owner}=await fixture({toolConnections:{docs:connection}})
  const call=()=>host.workerTools.call(owner,'connector_tool_call',input('echo','first'))
  expect((await call()).contentItems[0]?.text).toBe('actual tool output')
  expect((await call()).success).toBe(true);expect(readFileSync(log,'utf8').trim().split('\n')).toHaveLength(1)
  const run=host.store.get<any>('run',owner.ticketId);host.store.put('run',owner.ticketId,{...run,workerId:'other'})
  await expect(call()).rejects.toThrow('not granted to this Worker');host.store.put('run',owner.ticketId,run)
  save(false);await expect(call()).rejects.toThrow('disabled')
 })
}

it('reads the configured operator catalog without invoking a tool or widening the Worker grant',async()=>{
  const {host,calls}=await fixture()
  const tools=await host.toolConnections.inspect('docs')
  expect(tools.map(t=>t.name)).toContain('echo')
  expect(tools.map(t=>t.name)).not.toContain('hidden')
  expect(tools.find(t=>t.name==='echo')?.inputSchema.properties).toHaveProperty('text')
  expect(calls()).toEqual([])
  await expect(host.toolConnections.inspect('missing')).rejects.toThrow('unavailable')
})

it('rechecks each Worker child read against its durable grant and the parent connection',async()=>{
 const {host,owner,calls}=await fixture()
 host.config.toolConnections.docs!.readOnlyTools=['echo']
 const args={connection:'docs',tool:'echo',arguments:{text:'assigned'}}
 const [pin]=await Promise.all([host.toolConnections.pinRead(owner,args)])
 const child={...owner,depth:1,agentId:'scoped-child'}
 // Admission records use the same shape written by WorkManager.agentBatch.
 host.store.put('work',child.agentId,{...owner,id:child.agentId,state:'running',kind:'agent',connectorReads:[pin]})
 expect(await host.toolConnections.catalog(child)).toEqual([{connection:'docs',tools:[{name:'echo',arguments:{text:'assigned'}}]}])
 await expect(host.toolConnections.call(child,{...args,arguments:{text:'outside'},requestId:'no'})).rejects.toThrow('outside')
 await expect(host.toolConnections.pinRead(child,{...args,tool:'write'})).rejects.toThrow()
 expect((await host.workerTools.call(child,'connector_tool_call',{...args,requestId:'one'})).success).toBe(true)
 expect(calls()).toHaveLength(1)
 const run=host.store.get<any>('run',owner.ticketId);host.store.put('run',owner.ticketId,{...run,agentOptions:{...run.agentOptions,toolConnections:[]}})
 await expect(host.toolConnections.call(child,{...args,requestId:'one'})).rejects.toThrow()
 expect(calls()).toHaveLength(1)
})
