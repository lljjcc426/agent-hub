import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { reviewInput } from './direct-team-stages.ts'
import type { ReportBinding } from './team-checks.ts'
import type { Budget, BudgetLimit, Machine, StagePrompt, StageSelection } from './team-confirmation-types.ts'

// Only unambiguous wall-clock units can be enforced by the local runner.
export function experimentTimeMs(amount:number,unit:string) {
  const normalized=unit.trim().toLowerCase()
  let factor:number
  if(['毫秒','ms','millisecond','milliseconds'].includes(normalized))factor=1
  else if(['秒','s','sec','secs','second','seconds'].includes(normalized))factor=1000
  else if(['分钟','min','mins','minute','minutes'].includes(normalized))factor=60_000
  else if(['小时','h','hr','hrs','hour','hours'].includes(normalized))factor=3_600_000
  else return
  return Math.floor(amount*factor)
}

export function experimentMachines(local:boolean,remote:readonly {
  access:string; connection:string; name:string; purpose?:string; workspace?:string
}[]):Machine[] {
  const devices:Machine[]=local ? [{id:'local',label:'本机 CPU',detail:'当前会话工作区'}] : []
  for (const machine of remote) {
    if (machine.access!=='command' && machine.access!=='workspace-shell') continue
    devices.push({id:machine.connection,label:machine.name,workspace:machine.workspace,
      detail:[machine.purpose,machine.connection,'执行前检查连接'].filter(Boolean).join(' · ')})
  }
  return devices
}

// The model may narrow the eligible machines. Only the host supplies identities,
// task sets and amounts. An alternative cap always needs a revised plan.
export function stagePrompt(kind:StagePrompt['kind'],report:string,input:z.infer<typeof reviewInput>,
  binding:ReportBinding|undefined,machines:Machine[],limit?:BudgetLimit):StagePrompt {
  const summary=input.summary
  if (kind==='topic') {
    if (!input.topics?.length || new Set(input.topics.map(t=>t.label)).size!==input.topics.length)
      throw Error('Supply distinct topics: [{label,detail}] from the report for the user to choose.')
    return {kind,report,summary,topics:input.topics.map((t,i)=>({...t,id:String(i+1)}))}
  }
  if (!binding) throw Error('Experiment review requires a validated task-plan.')
  const {unit,total,plan:{tasks,reserve}}=binding
  const devices=machines.filter(m=>!input.devices || input.devices.includes(m.id))
  const notes=[input.blocked]
  const budgets:Budget[]=[]
  if (!devices.length) notes.push('没有符合本方案要求且有执行权限的设备。请修改方案或在设置中检查设备权限。')
  else {
    if (limit && (unit!==limit.unit || total>limit.amount || binding.budget>limit.amount))
      throw Error('The user set a budget cap of '+limit.amount+' '+limit.unit+'. Return a revised plan with this unit and cap.')
    const order=['prepare','smoke','run','verify','package']
    const phases=tasks.map(t=>order.indexOf(t.phase ?? ''))
    const end=tasks.findLastIndex(t=>t.phase==='smoke')
    const pilot=tasks.slice(0,end+1)
    if (end<0 || phases.some((n,i)=>n<0 || (i>0 && n<phases[i-1]!)))
      throw Error('Declare phase for every task in order, including a smoke test. For other choices use ask_user.')
    // A missing log for a later task affects only local execution of that scope.
    const offer=(scope:typeof tasks,choice:Omit<Budget,'tasks'>)=>{
      const missing=scope.some(t=>['smoke','run','verify'].includes(t.phase ?? '') && !t.logPath)
      const eligible=devices.filter(d=>d.id!=='local' || !missing)
      if (eligible.length!==devices.length) notes.push(choice.label+'缺少本机日志路径。')
      if (eligible.length) budgets.push({...choice,tasks:scope.map(t=>t.id),
        ...(eligible.length!==devices.length && {devices:eligible.map(d=>d.id)})})
    }
    const amount=Number(pilot.reduce((a,t)=>a+t.cost,0).toPrecision(12))
    offer(pilot,{id:'smoke',label:'只跑冒烟',amount,
      detail:'计划用量 '+amount+' '+unit+' · 只用小样验证，完成后停止'})
    if (tasks.some(t=>t.phase==='run')) offer(tasks,{id:'full',label:'完整实验',amount:total,
      detail:'计划用量 '+total+' '+unit+(reserve?' · 含预留 '+reserve+' '+unit:'')+' · 冒烟通过后再正式运行'})
  }
  const blocked=notes.filter(Boolean).join('\n') || undefined
  return {kind,summary,report,plan:binding.plan_id+' / '+binding.version,unit,devices,budgets,blocked,...(limit && {limit})}
}

// A task identifier is host metadata. Never send it to an SSH provider.
export function executionRestriction(approved:Extract<StageSelection,{kind:'experiment'}>,name:string,
  input:Record<string,unknown>|undefined) {
  const {device,budget}=approved
  if (name==='workspace_shell') {
    if (device.id!=='local') return 'Local execution is not the approved device.'
  } else if (name==='connector_tool_call') {
    if (device.id==='local' || !input?.connection ||
        (input.connection!==device.id && input.connection!==device.workspace))
      return 'Use only the confirmed device for this experiment.'
    if (input.connection===device.id && input.tool==='ssh_check') return
  } else if (['direct_edit','file_patch','file_change','direct_deliver'].includes(name)) return
  else return 'Use only the confirmed device and experiment tools for this assignment.'
  if (typeof input?.taskId!=='string' || !budget.tasks.includes(input.taskId))
    return 'Task outside the user-confirmed budget. Allowed task IDs: '+budget.tasks.join(', ')
}

const answer=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('stop')}),
  z.strictObject({action:z.literal('revise'),feedback:z.string().trim().max(1800),limit:z.number().min(0).max(1e9).optional()}),
  z.strictObject({action:z.literal('topic'),topic:z.string()}),
  z.strictObject({action:z.literal('experiment'),device:z.string(),budget:z.string()}),
])
type Outcome = {action:'stop'} | {action:'revise'; feedback:string; limit?:BudgetLimit} | {action:'accept'; selection:StageSelection}

function resolveAnswer(jobId:string,prompt:StagePrompt,value:string):Outcome {
  const reply=answer.parse(JSON.parse(value))
  if (reply.action==='stop') return reply
  if (reply.action==='revise') {
    if (reply.limit!==undefined && prompt.kind==='experiment') {
      const unit=prompt.limit?.unit ?? prompt.unit
      const feedback=['请按新预算上限 '+reply.limit+' '+unit+' 重新制定方案。',reply.feedback].filter(Boolean).join('\n')
      return {action:'revise',feedback,limit:{amount:reply.limit,unit}}
    }
    if (!reply.feedback || reply.limit!==undefined) throw Error('Missing or invalid revision instructions.')
    return {action:'revise',feedback:reply.feedback}
  }
  if (prompt.kind==='topic' && reply.action==='topic') {
    const topic=prompt.topics.find(t=>t.id===reply.topic)
    if (topic) return {action:'accept',selection:{jobId,kind:'topic',topic,summary:'用户选定方向：'+topic.label+'\n'+topic.detail}}
  }
  if (prompt.kind==='experiment' && reply.action==='experiment') {
    const device=prompt.devices.find(d=>d.id===reply.device)
    const budget=prompt.budgets.find(b=>b.id===reply.budget)
    if (budget && device && (!budget.devices || budget.devices.includes(device.id))) return {action:'accept',selection:{jobId,kind:'experiment',device,budget,
      plan:prompt.plan,unit:prompt.unit,summary:'用户确认 '+prompt.plan+' · '+device.label+' · '+budget.label+' · 上限 '+budget.amount+' '+prompt.unit}}
  }
  throw Error('Invalid or unavailable stage choice.')
}

// Live, owner-scoped question. It cannot be answered by a model tool, auto-approval,
// a previous run, or the ordinary question timeout. Cancellation removes it.
export class StageQuestion {
  readonly id=randomBytes(32).toString('hex')
  private finish?: (value:Outcome)=>void
  constructor(readonly jobId:string,readonly prompt:StagePrompt) {}
  card(runId:string) {
    return {kind:'question' as const,id:this.id,runId,answered:false,
      request:{question:this.prompt.kind==='topic'?'确认研究选题':'确认实验计划',stageReview:this.prompt,allowCustom:false}}
  }
  wait(signal:AbortSignal) {
    signal.throwIfAborted()
    return new Promise<Outcome>((resolve,reject)=>{
      const abort=()=>{this.finish=undefined;reject(signal.reason)}
      signal.addEventListener('abort',abort,{once:true})
      this.finish=value=>{
        signal.removeEventListener('abort',abort)
        this.finish=undefined
        resolve(value)
      }
    })
  }
  answer(value:string) {
    if (!this.finish) throw Error('This review is no longer pending.')
    this.finish(resolveAnswer(this.jobId,this.prompt,value))
  }
}
