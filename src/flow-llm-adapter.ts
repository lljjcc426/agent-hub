import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import type {Model,ModelRequest} from './model.ts'
import {evaluateFlowAssertions} from './flow-assertions.ts'

export function extractStructuredJson(raw:string):unknown {
  const text=raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1').trim()
  try{return JSON.parse(text)}catch{
    const start=text.search(/[[{]/)
    let quoted=false,escaped=false,depth=0
    for(let i=start;i>=0 && i<text.length;i++){
      const c=text[i]
      if(quoted){
        if(escaped)escaped=false
        else if(c==='\\')escaped=true
        else if(c==='"')quoted=false
      }else if(c==='"')quoted=true
      else if(c==='[' || c==='{')depth++
      else if((c===']'||c==='}') && --depth===0){
        if(/[[{}\]]/.test(text.slice(i+1)))break
        return JSON.parse(text.slice(start,i+1))
      }
    }
    throw Error('Expected one complete JSON value')
  }
}
export function synthesizeSchemaHint(schema:Record<string,unknown>):unknown {
  if(schema.type!=='object')return schema.type??'JSON'
  return Object.fromEntries(Object.entries(schema.properties??{}).map(([key,field])=>[
    key,{type:synthesizeSchemaHint(field),required:Array.isArray(schema.required)&&schema.required.includes(key)},
  ]))
}
export class FlowLlmValidationError extends Error {}
interface FlowLlmRequest {
  inputImageUrls?:string[]
  workflowCachedSearch?:boolean
  principal?:ModelRequest['principal']
  model:Model;backendId?:string;modelName?:string;instructions:string;prompt:string
  managed?:boolean;useConnectionDefault?:boolean;messages?:ModelRequest['promptMessages'];promptOnlySchema?:boolean;outputSchema:Record<string,unknown>;assertions?:Parameters<typeof evaluateFlowAssertions>[0]
  repairMaxAttempts:number;runContext:{cwd:string};signal?:AbortSignal;onUsage?:ModelRequest['onUsage']
}
export async function executeFlowLlmNode(options:FlowLlmRequest){
  const {outputSchema:schema,runContext}=options
  const dialect=schema.$schema==='https://json-schema.org/draft/2020-12/schema'?Ajv2020:Ajv
  const validate=new dialect({allErrors:true}).compile(schema)
  const instructions=[options.instructions,'Return one JSON value matching this schema.',JSON.stringify(schema),
    'Field guide:',JSON.stringify(synthesizeSchemaHint(schema))].join('\n')
  let input=options.prompt
  for(let attempt=0;;attempt++){
    const result=await options.model.run({principal:options.principal,promptMessages:attempt===0?options.messages:undefined,cwd:runContext.cwd,instructions,input,schema:options.promptOnlySchema?{}:schema,signal:options.signal,
      backendId:options.backendId,model:options.modelName,useConnectionDefault:options.useConnectionDefault,role:'subagent',suppliedText:true,callerValidatesOutput:true,
      managed:options.managed,inputImageUrls:options.inputImageUrls,workflowCachedSearch:options.workflowCachedSearch,sandbox:'read-only',ephemeral:true,onUsage:options.onUsage})
    try{
      const output=extractStructuredJson(result.text)
      if(!validate(output))throw Error(validate.errors?.map(e=>(e.instancePath||'/')+': '+e.message+' '+JSON.stringify(e.params)).join('\n'))
      const assertions=evaluateFlowAssertions(options.assertions??[],{...runContext,outputs:output})
      if(!assertions.passed)throw Error(JSON.stringify(assertions.failures))
      return {output,repairRounds:attempt}
    }catch(error){
      if(attempt>=options.repairMaxAttempts)throw new FlowLlmValidationError(String(error))
      input=JSON.stringify({request:options.prompt,previousOutput:result.text.slice(0,2048),validationError:String(error)})
    }
  }
}
