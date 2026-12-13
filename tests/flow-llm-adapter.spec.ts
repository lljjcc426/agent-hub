import {it,expect} from 'vitest'
import {executeFlowLlmNode,extractStructuredJson} from '../src/flow-llm-adapter.ts'
import type {ModelRequest} from '../src/model.ts'
function setup(replies:string[]){
  const requests:ModelRequest[]=[]
  const options={model:{async run(req:ModelRequest){requests.push(req);return {threadId:'t',turnId:'r',text:replies.shift()!}}},
    instructions:'Score',prompt:'Evaluate',outputSchema:{type:'object',required:['score'],properties:{score:{type:'number'}}},
    repairMaxAttempts:1,runContext:{cwd:process.cwd()}}
  return {requests,options}
}
it('accepts wrapped JSON and leaves an incomplete outer object invalid',async()=>{
  const {options,requests}=setup(['```json\nHere is the JSON: {"score":9}\n```'])
  expect((await executeFlowLlmNode(options)).output).toEqual({score:9})
  expect(requests).toHaveLength(1)
  expect(()=>extractStructuredJson('{"broken":{"score":9}')).toThrow()
})
it('includes the instance pointer in a fresh tool-free repair',async()=>{
  const {options,requests}=setup(['{"score":"high"}','{"score":9}'])
  expect((await executeFlowLlmNode(options)).repairRounds).toBe(1)
  expect(requests[1]?.input).toContain('/score')
  expect(requests.every(r=>!r.tools && !r.threadId && r.ephemeral)).toBe(true)
})
it('sends ordered role messages on the first request and the validation feedback on repair',async()=>{
  const {options,requests}=setup(['{"score":"high"}','{"score":9}'])
  const messages=[{role:'user' as const,content:'First'},{role:'assistant' as const,content:'Example'},{role:'user' as const,content:'Second'}]
  await executeFlowLlmNode({...options,messages,prompt:JSON.stringify(messages)})
  expect(requests[0]?.promptMessages).toEqual(messages)
  expect(requests[1]?.promptMessages).toBeUndefined()
  expect(requests[1]?.input).toContain('Example')
})
it('stops on exhausted assertion repairs',async()=>{
  const {options,requests}=setup(['{"score":12}','{"score":13}'])
  await expect(executeFlowLlmNode({...options,assertions:[{op:'lte',args:[{$ref:'$.outputs.score'},10]}]})).rejects.toThrow(/lte/)
  expect(requests).toHaveLength(2)
})
