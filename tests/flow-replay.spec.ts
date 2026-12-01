import {expect,it,vi} from 'vitest'
import {runShadowReplay} from '../src/flow-replay.ts'
import {sealFlowDocument} from '../src/flow-contract.ts'
import {normalizeTrialTrace} from '../src/flow-trace-extractor.ts'
import type {ToolConnections} from '../src/tool-connections.ts'
const args={recipient:'team'},result={sent:true}
const trace=normalizeTrialTrace({accepted:true,inputs:{},outputs:result,events:[{name:'send',args,result,success:true}]})
it.each([true,false])('intercepts writes and checks original arguments (match %s)',async match=>{
  const call=vi.fn(),runtime={toolConnections:{permission:async()=>({readOnly:false}),call} as unknown as ToolConnections}
  const document=sealFlowDocument({apiVersion:1,format:'roppo-workflow',id:'notify',version:'1.0.0',name:'Notify',description:'',
    inputs:{type:'object'},outputs:{type:'object'},requirements:{toolSlots:{mail:{kind:'connector',tools:['send'],mode:'write'}},modelSlots:{},connectorSlots:{}},
    execution:{limits:{maxWallMs:5000,maxTotalIterations:1,maxToolCalls:1},root:{type:'tool',id:'send',toolSlot:'mail',toolName:'send',
      inputBindings:match?args:{recipient:'elsewhere'},outputSchema:{type:'object'}}},
    fixtures:{samples:[{id:'trial',name:'Trial',inputs:{},mockWriteReceipts:{send:{toolName:'send',args,requestDigest:trace.steps[0]!.requestDigest,mockResult:result}},
      expectedOutputs:result,expectedAssertionsPass:true}]}},false)
  const replay=await runShadowReplay({runtime,document,trace,originalInputs:{},bindings:{modelBindings:{},toolBindings:{mail:{connection:'test'}}},
    owner:{ticketId:'trial',assignmentId:'trial',cwd:process.cwd(),sandbox:'read-only',depth:0}})
  expect(call).not.toHaveBeenCalled()
  expect(replay.verified).toBe(match)
  if(match)expect(replay.sealedDocument?.status).toBe('verified')
  else expect(replay.diffs[0]?.nodeId).toBe('send')
})
