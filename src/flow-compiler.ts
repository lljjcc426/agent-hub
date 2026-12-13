import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import {getQuickJS} from 'quickjs-emscripten'
import type {FlowBlock,FlowDocument} from './flow-contract.ts'
import {childLists,validateGraphSemantics} from './flow-graph-shared.ts'
export async function checkFlowSource(source:string){
  const vm=(await getQuickJS()).newContext()
  try{
    const result=vm.evalCode('(async (inputs, tools) => {\n'+source+'\n})','flow.js',{compileOnly:true})
    if(result.error){
      const error=vm.dump(result.error)
      result.error.dispose()
      const match=/flow\.js:(\d+)/.exec(String(error.stack))
      return {message:String(error.message),line:Math.max(1,Math.min(source.split('\n').length,Number(match?.[1]??2)-1))}
    }
    result.value.dispose()
  }finally{vm.dispose()}
}

export async function compileFlowDocument(doc:FlowDocument){
  const {diagnostics,nodeIds}=validateGraphSemantics(doc)
  const options={strict:true,allErrors:true,addUsedSchema:false}
  const draft7=new Ajv(options),draft2020=new Ajv2020(options)
  function validate(schema:FlowDocument['inputs'],field:string,nodeId?:string){
    try{
      const validator=schema.$schema==='https://json-schema.org/draft/2020-12/schema'?draft2020:draft7
      validator.compile(schema)
    }catch(error){diagnostics.push({code:'invalid_schema',field,nodeId,message:String(error)})}
  }
  validate(doc.inputs,'inputs')
  validate(doc.outputs,'outputs')
  async function visit(b:FlowBlock){
    if('outputSchema' in b && b.outputSchema)validate(b.outputSchema,'outputSchema',b.id)
    if(b.type==='code'){
      if(b.inputSchema)validate(b.inputSchema,'inputSchema',b.id)
      const error=b.variant==='template'||b.language==='python3'?undefined:await checkFlowSource(b.source)
      if(error)diagnostics.push({code:'invalid_script',nodeId:b.id,field:'source',...error})
    }
    for(const list of childLists(b))for(const child of list)await visit(child)
  }
  await visit(doc.execution.root)
  return {ok:diagnostics.length===0,diagnostics,nodeIds}
}
