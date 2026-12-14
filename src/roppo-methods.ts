import { z } from 'zod'
import { runToolProgram, type Json } from '#roppo-harness'
import { spec } from './direct-assistant-tools.ts'
import { shareable } from './roppo-learning.ts'
import { stableDigest } from './sources.ts'

const text=z.string().trim().min(1).max(500).refine(shareable)
const code=z.string().trim().min(1).max(8000).refine(shareable)
const payload=z.string().max(16000)
const schema=z.strictObject({
  action:z.enum(['list','inspect','create','fork','run']),
  id:z.string().optional(),when:text.optional(),method:text.optional(),exception:text.optional(),
  program:code.optional(),input:payload.optional(),expected:payload.optional(),
  offset:z.number().int().nonnegative().optional(),
})
export const methodTool=spec('roppo_method',
  'Your private methods. list(offset), inspect(id), create(when,method,exception), fork(id, optional changes) from any version. Optionally add program: pure JavaScript body returning a JSON value using variable value. No file, network or host access. New code requires one input and expected, both encoded as JSON strings. Test via run(id,input). New versions are provisional until the host confirms saving after this turn. Do not claim they were saved in advance. Never changes external automation or permissions.',schema)
export type Method={id:string;parent?:string;when:string;method:string;exception:string;program?:string;testHash?:string}
export type MethodRun={id:string;inputHash:string;outputHash:string}
type Draft={add?:Method;executed?:MethodRun;inspected?:string;response:unknown}

async function execute(program:string,value:Json,signal:AbortSignal){
  return runToolProgram('const value=await tools.input({});return await(async()=>{\n'+program+'\n})();',{
    names:['input'],outputBytes:16000,signal:AbortSignal.any([signal,AbortSignal.timeout(2000)]),
    async invoke(){return value},
  })
}

// Version IDs can appear in an assistant's reply. Keep the original digest when
// possible and avoid IDs that the existing memory policy considers sensitive.
// Only new versions pass here. Never change a stored ID or relax reply checks.
function versionId(runId:string,content:Omit<Method,'id'>){
  for(let attempt=0;attempt<16;attempt++){
    const id=stableDigest(attempt?[runId,content,attempt]:[runId,content]).slice(0,24)
    if(shareable(id))return id
  }
  throw Error('Could not allocate a private method identifier')
}

export async function operate(versions:Method[],input:unknown,runId:string,signal:AbortSignal):Promise<Draft>{
  const x=schema.parse(input)
  if(x.action==='list'){
    const start=x.offset??0
    return {response:{items:versions.slice(start,start+10).map(v=>({id:v.id,parent:v.parent,when:v.when,program:!!v.program})),total:versions.length}}
  }
  const parent=x.id?versions.find(v=>v.id===x.id):undefined
  if(x.action!=='create'&&!parent)throw Error('No such available version in this private workspace')
  if(x.action==='inspect')return {response:parent,inspected:parent!.id}
  if(x.action==='run'){
    if(!parent?.program||x.input===undefined)throw Error('Use an executable version with a JSON input')
    const value=JSON.parse(x.input) as Json
    const output=await execute(parent.program,value,signal)
    return {response:{id:parent.id,output},executed:{id:parent.id,inputHash:stableDigest(value),outputHash:stableDigest(output)}}
  }
  if(x.action==='create'&&x.id)throw Error('Use fork to derive a new version')
  const when=x.when??parent?.when,method=x.method??parent?.method,exception=x.exception??parent?.exception
  if(!when||!method||!exception)throw Error('Supply applicability, method and an exception')
  const program=x.program??parent?.program
  let testHash=parent?.testHash
  if(x.program||x.input!==undefined||x.expected!==undefined){
    if(!program||x.input===undefined||x.expected===undefined)throw Error('Provide a program and a complete test pair')
    const sample=JSON.parse(x.input) as Json
    const actual=await execute(program,sample,signal)
    const expected=JSON.parse(x.expected) as Json
    if(stableDigest(actual)!==stableDigest(expected))throw Error('Proposed example did not match. No version created.')
    testHash=stableDigest([sample,expected])
  }
  const content={when,method,exception,program,testHash,parent:parent?.id}
  const id=versionId(runId,content)
  const response={id,parent:parent?.id,status:'staged',evidence:program?'self_test_only':'untested'}
  if(versions.some(v=>v.id===id))return {response}
  return {add:{id,...content},response}
}
