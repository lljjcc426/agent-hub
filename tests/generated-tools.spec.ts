import {it,expect} from 'vitest'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../src/store.ts'
import {buildGeneratedTool,generatedConnection} from '../src/generated-tools.ts'
import {ToolConnections} from '../src/tool-connections.ts'
import {toolConnectionsSchema} from '../src/connector-config.ts'
import type {Runtime} from '../src/runtime.ts'

it('registers only tested tools and runs them on fresh workflow inputs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'roppo-tools-'))
  const path=join(dir,'state.sqlite')
  let store=new Store(path)
  const connections=()=>new ToolConnections({store,config:{toolConnections:{}}} as Runtime)
  const tool={name:'custom_double',description:'Double a number',inputSchema:{type:'object',required:['n'],properties:{n:{type:'number'}}},
    source:'return 2*inputs.n',examples:[{inputs:{n:3},expected:6}]}
  try{
    await expect(buildGeneratedTool(store,{...tool,source:'return 7'})).rejects.toThrow('example')
    expect(await connections().workflowCatalog()).toEqual([])
    await buildGeneratedTool(store,tool)
    store.close()
    store=new Store(path)
    const tools=connections()
    expect(await tools.workflowCatalog()).toContainEqual({id:generatedConnection,enabled:true,tools:[tool.name]})
    const action=await tools.flowTool(generatedConnection,tool.name,()=>{},new AbortController().signal)
    expect((await action.call({n:8},'one','run')).contentItems[0]?.text).toBe('16')
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})

it('builds from a declared MCP read using fixtures, then dispatches fresh arguments under the current grant',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'roppo-tool-read-'))
  const log=join(dir,'calls')
  const store=new Store(join(dir,'state.sqlite'))
  const config={toolConnections:toolConnectionsSchema.parse({docs:{
    transport:{kind:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/mcp-tool-server.mjs',import.meta.url)),log]},
    allowedTools:['echo','write'],readOnlyTools:['echo'],
  }})}
  const connections=new ToolConnections({store,config} as Runtime)
  const signal=new AbortController().signal
  const resolve=(connection:string,name:string)=>connections.flowTool(connection,name,()=>{},signal)
  const tool={name:'custom_echo_upper',description:'Uppercase the echoed first line',
    inputSchema:{type:'object',required:['request'],properties:{request:{type:'object'}}},
    readFrom:{connection:'docs',tool:'echo',argumentsKey:'request'},
    source:"return inputs.readResult.split('\\n')[0].toUpperCase()",
    examples:[{inputs:{request:{text:'fixture'}},readResult:'fixture',expected:'FIXTURE'}]}
  try{
    await expect(buildGeneratedTool(store,{...tool,readFrom:{...tool.readFrom,tool:'write'}},signal,resolve)).rejects.toThrow('read action')
    await expect(buildGeneratedTool(store,tool,signal,resolve)).resolves.toMatchObject({verification:'examples_passed_with_mock_read'})
    expect(existsSync(log)).toBe(false)
    expect(await connections.workflowCatalog()).toContainEqual({id:generatedConnection,enabled:true,tools:[tool.name]})
    let granted=true
    const action=await connections.flowTool(generatedConnection,tool.name,()=>{},signal,async()=>{if(!granted)throw Error('grant expired')})
    expect((await action.call({request:{text:'fresh'}},'call','run')).contentItems[0]?.text).toBe('"FRESH"')
    granted=false
    await expect(action.call({request:{text:'later'}},'later','run')).rejects.toThrow('grant expired')
    expect(JSON.parse(readFileSync(log,'utf8')).arguments).toEqual({text:'fresh'})
    config.toolConnections.docs!.enabled=false
    expect(await connections.workflowCatalog()).toEqual([])
  }finally{await connections.close();store.close();rmSync(dir,{recursive:true,force:true})}
})
