import {expect,it} from 'vitest'
import {distillWorkflowFromTrial} from '../src/flow-distiller.ts'
import {registerTraceProvider} from '../src/flow-trace-extractor.ts'
import type {ModelRequest} from '../src/model.ts'
it('repairs compiler diagnostics without giving the model tools',async()=>{
  const prompts:string[]=[]
  const model={async run(r:ModelRequest){
    prompts.push(r.input)
    const repaired=prompts.length>1
    const code={id:'count',type:'code',usesTools:[],inputBindings:{items:{$ref:repaired?'$.inputs.items':'$.inputs.absent'}},
      outputSchema:{type:'integer'},source:repaired?'return inputs.items.length':'return ('}
    const text=JSON.stringify({id:'count',version:'1.0.0',name:'Count',description:'Count incoming items',
      requirements:{modelSlots:{},toolSlots:{},connectorSlots:{}},inputs:{type:'object',required:['items'],properties:{items:{type:'array'}}},
      outputs:{type:'integer'},execution:{limits:{maxWallMs:500,maxTotalIterations:10,maxToolCalls:0},root:code}})
    expect(r.tools).toBeUndefined()
    return {threadId:'t',turnId:'r',text:'```json\n'+text+'\n```'}
  }}
  const runtime={model}
  const remove=registerTraceProvider(runtime,{canExtract:()=>true,extract:async()=>({accepted:true,inputs:{items:[1,2]},outputs:2,
    events:[{name:'count',args:{items:[1,2]},result:2,success:true,annotations:{readOnlyHint:true}}]})})
  try{
    const result=await distillWorkflowFromTrial({runtime,source:{kind:'session',id:'example'},nlDescription:'Count the items'})
    expect(result.draft.status).toBe('draft')
    expect(result.report.repairRounds).toBe(1)
    expect(prompts[1]).toContain('invalid_script')
    expect(prompts[1]).toContain('unassigned_reference')
  }finally{remove()}
})
