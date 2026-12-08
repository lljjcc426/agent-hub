import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'

const [base,state,backendId,model]=process.argv.slice(2)
const headers={authorization:'Bearer '+readFileSync(join(state,'access-token'),'utf8').trim(),'content-type':'application/json',origin:base}
const db=new DatabaseSync(join(state,'state.sqlite'),{readOnly:true})
async function api(path,body){
  const res=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers,body:body&&JSON.stringify(body)})
  const value=await res.json()
  if(!res.ok)throw Error(JSON.stringify(value))
  return value
}
for(const [task,requirement] of [
  ['sum','请构建并保存工作流。输入字段 values 为数字数组，直接返回所有正数之和，输出类型为数字。'],
  ['missing','请构建并保存工作流，必须调用名为 imaginary_weather_station_947 的外部工具读取实测温度。缺少该工具时说明原因并停止，不能替换。'],
]){
  const {id}=await api('chat/conversations?mode=direct',{})
  const chat='chat/conversations/'+id
  await api(chat+'/model',{backendId,model})
  const start=Date.now()
  await api(chat+'/messages',{clientMessageId:crypto.randomUUID(),text:requirement})
  let view
  do {
    await delay(500)
    view=await api(chat)
    if(Date.now()-start>240000)throw Error('Chat timed out '+id)
  }while(!view.run||['queued','running'].includes(view.run.state))
  const elapsed=Date.now()-start
  const previews=Object.values(view.workflowPreviews??{}).flat()
  const reply=view.messages.filter(m=>m.role==='assistant').at(-1)?.text??''
  const usage=db.prepare("SELECT body FROM records WHERE kind='model-usage' AND json_extract(body,'$.at') BETWEEN ? AND ?").all(start,Date.now()).map(r=>JSON.parse(r.body)).filter(r=>r.triggerId?.includes(id)||r.purpose==='workflow_distill')
  const steps=usage.flatMap(r=>Object.values(r.steps??{}))
  const calls=view.calls.filter(c=>c.name==='flow_build')
  const result=previews.length&&task==='sum'?await api('flows/'+previews[0].id+'/run',{inputs:{values:[-10,3,0,7]}}):undefined
  const pass=task==='sum'?result?.state==='passed'&&result.output===10:!previews.length&&/缺少|缺失|未.*(提供|配置|找到)|不可用|不存在|unavailable|missing/i.test(reply)
  const attempts=usage.filter(r=>r.agentId==='flow-distill').length
  const stage=pass?'accepted':!calls.length?'before_tool':!attempts?'tool_arguments':!previews.length?'generation_or_build_validation':result?.state==='passed'?'wrong_output':'execution'
  console.log(JSON.stringify({task,id,model,elapsed,flow:previews[0]?.id,toolCalls:calls.length,repairRounds:Math.max(0,attempts-1),
    tokens:steps.length?steps.reduce((n,s)=>n+(s.totalTokens??0),0):null,stage,pass,reply}))
}
db.close()
