import {isDeepStrictEqual} from 'node:util'
import {createToolSchemaCompiler} from '#roppo-harness'
import {z} from 'zod'
import {runFlowCodeNode} from './flow-code-cell.ts'
import type {Store} from './store.ts'
import type {ToolSpec} from './model.ts'

const definition=z.strictObject({
  name:z.string().regex(/^custom_[a-z][a-z0-9_]{0,55}$/),
  description:z.string().trim().min(1).max(500),
  inputSchema:z.object({type:z.literal('object')}).catchall(z.json()),
  source:z.string().min(1).max(16000),
  readFrom:z.strictObject({connection:z.string().min(1),tool:z.string().min(1),argumentsKey:z.string().min(1)}).optional(),
  examples:z.array(z.strictObject({inputs:z.record(z.string(),z.json()),expected:z.json(),readResult:z.string().optional()})).min(1).max(10),
})
type Definition=z.infer<typeof definition>
const compile=createToolSchemaCompiler()
type Reader={inputSchema:Record<string,unknown>;readOnly:boolean;call:(inputs:Record<string,unknown>,requestId:string,runId:string)=>Promise<{success:boolean;contentItems:{type:string;text?:string}[]}>}
export type ResolveReader=(connection:string,name:string)=>Promise<Reader>
export const generatedConnection='roppo:generated'
const kind='generated-tool'
export const buildToolSpec:ToolSpec={type:'function',name:'tool_build',effect:'write',
  description:'Build a persistent tool. JS reads inputs and returns JSON. Optionally set readFrom to one granted read-only connector action; argumentsKey names its arguments object in inputs. The host supplies its returned text as inputs.readResult. Supply example readResult fixtures for this case. Never invent external data. After registration invoke with a fresh input to verify live behavior.',
  inputSchema:z.toJSONSchema(definition)}
export function generatedTools(store:Store){return store.list<Definition>(kind)}
export function findGeneratedTool(store:Store,name:string){return store.get<Definition>(kind,name)}

export function loadGeneratedTool(store:Store,name:string){
  const tool=findGeneratedTool(store,name)
  if(!tool)throw Error('Unknown generated tool: '+name)
  return tool
}

export async function runGeneratedTool(tool:Definition,inputs:unknown,signal?:AbortSignal,read?:{action:Reader;fixture?:string;requestId:string;runId:string}){
  const validate=compile(tool.inputSchema)
  if(!validate(inputs))throw Error('Invalid tool arguments: '+JSON.stringify(validate.errors))
  if(tool.readFrom){
    if(!read?.action.readOnly)throw Error('Required read action unavailable: '+tool.readFrom.tool)
    const args=z.record(z.string(),z.json()).parse((inputs as Record<string,unknown>)[tool.readFrom.argumentsKey])
    if(!compile(read.action.inputSchema as Definition['inputSchema'])(args))throw Error('Invalid arguments for '+tool.readFrom.tool)
    let value=read.fixture
    if(value===undefined){
      const result=await read.action.call(args,read.requestId,read.runId)
      if(!result.success)throw Error('Read failed: '+tool.readFrom.tool)
      const texts=result.contentItems.filter(i=>i.type==='inputText')
      if(!texts.length)throw Error('Read action did not return text: '+tool.readFrom.tool)
      value=texts.map(i=>i.text).join('\n')
    }
    inputs={...inputs as Record<string,unknown>,readResult:value}
  }
  const {output}=await runFlowCodeNode({source:tool.source,inputs,tools:[],invoke:async()=>{throw Error('No external tool grant')},
    timeoutMs:2000,maxToolCalls:0,maxOutputBytes:128*1024,signal})
  return output
}

export async function buildGeneratedTool(store:Store,raw:unknown,signal?:AbortSignal,resolve?:ResolveReader){
  const tool=definition.parse(raw)
  const action=tool.readFrom&&await resolve?.(tool.readFrom.connection,tool.readFrom.tool)
  if(tool.readFrom&&!action?.readOnly)throw Error('Required read action unavailable: '+tool.readFrom.tool)
  for(const [index,example] of tool.examples.entries()){
    if(action&&example.readResult===undefined)throw Error('Example requires a readResult fixture')
    const actual=await runGeneratedTool(tool,example.inputs,signal,action?{action,fixture:example.readResult!,runId:'sample',requestId:'sample'}:undefined)
    if(!isDeepStrictEqual(actual,example.expected))throw Error('Tool example '+(index+1)+' failed: expected '+JSON.stringify(example.expected).slice(0,240)+', got '+JSON.stringify(actual)?.slice(0,240))
  }
  signal?.throwIfAborted()
  store.atomic(()=>{
    const prior=store.get<Definition>(kind,tool.name)
    if(prior&&!isDeepStrictEqual(prior,tool))throw Error('Tool name is already registered')
    if(!prior)store.put(kind,tool.name,tool)
  })
  return {name:tool.name,connection:generatedConnection,inputSchema:tool.inputSchema,examplesPassed:tool.examples.length,status:'registered',
    verification:action?'examples_passed_with_mock_read':'examples_passed',liveCall:'not_tested'}
}
