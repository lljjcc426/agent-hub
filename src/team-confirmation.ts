import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { reviewInput } from './direct-team-stages.ts'
import type { ReportBinding } from './team-checks.ts'
import { formAnswers, validateFields, type FormAnswers, type FormField, type FormView } from '#roppo-harness'
import type { Budget, BudgetLimit, ExecutionScope, Machine, StagePrompt, StageSelection } from './team-confirmation-types.ts'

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

type Ask = NonNullable<z.infer<typeof reviewInput>['ask']>

// The agent names the choices and their endpoints. Never accept client-supplied task lists,
// workspace paths or costs. Prefixes include all dependencies of every selected task.
function executionOptions(request: NonNullable<Ask['execution']>, binding: ReportBinding | undefined,
  machines: Machine[], limit?: BudgetLimit) {
  if (!binding) throw Error('Execution requires a validated task-plan.')
  const {unit,total,plan:{tasks,reserve}}=binding
  if (limit && (unit!==limit.unit || total>limit.amount || binding.budget>limit.amount))
    throw Error('The user set a budget cap of '+limit.amount+' '+limit.unit+'. Return a revised plan with this unit and cap.')
  const order=['prepare','smoke','run','verify','package']
  const phases=tasks.map(t=>order.indexOf(t.phase ?? ''))
  if (!tasks.some(t=>t.phase==='smoke') || phases.some((n,i)=>n<0 || (i>0 && n<phases[i-1]!)))
    throw Error('Declare phase for every logged task in order, including a smoke check.')
  const devices=machines.filter(m=>!request.devices || request.devices.includes(m.id))
  const budgets: Budget[]=[]
  const notes: string[]=[]
  const endpoints = new Set<string>()
  validateFields([{id:'scope', type:'single', label:request.scopeLabel, options:request.choices}])
  for (const choice of request.choices) {
    const end=tasks.findIndex(t=>t.id===choice.through)
    if (end<0 || endpoints.has(choice.through)) throw Error('Use distinct task IDs from the reviewed plan for through.')
    endpoints.add(choice.through)
    const scope=tasks.slice(0,end+1)
    const missing=scope.some(t=>['smoke','run','verify'].includes(t.phase ?? '') && !t.logPath)
    const eligible=devices.filter(d=>d.id!=='local' || !missing)
    if (eligible.length!==devices.length) notes.push(choice.label+' 缺少命令日志路径，本机不可用。')
    if (!eligible.length) continue
    const complete=scope.length===tasks.length
    const amount=complete ? total : Number(scope.reduce((a,t)=>a+t.cost,0).toPrecision(12))
    const cost=amount+' '+unit+(complete && reserve ? '（含预留 '+reserve+' '+unit+'）' : '')
    budgets.push({id:choice.id,label:choice.label,amount,tasks:scope.map(t=>t.id),
      detail:[cost,choice.detail].filter(Boolean).join(' · '),devices:eligible.map(d=>d.id)})
  }
  const allowed=devices.filter(device=>budgets.some(b=>b.devices?.includes(device.id)))
  const deviceLabel = (id:string,label:string) => allowed.some(d=>d.id!==id && d.label===label)
    ? label+' ('+id+')' : label
  const fields: FormField[]=[
    {id:'scope',type:'single',label:request.scopeLabel,options:budgets.map(({id,label,detail})=>({id,label,detail}))},
    {id:'device',type:'single',label:request.deviceLabel,options:allowed.map(({id,label,detail})=>({
      id,label:deviceLabel(id,label),detail,requires:{field:'scope',values:budgets.filter(b=>b.devices?.includes(id)).map(b=>b.id)},
    }))},
  ]
  if (limit) notes.push('当前上限为 '+limit.amount+' '+limit.unit+'。')
  return {grant:{unit,devices:allowed,budgets}, fields, notes}
}

export function stagePrompt(ask:Ask, report:string, binding:ReportBinding|undefined,
  machines:Machine[],limit?:BudgetLimit):StagePrompt {
  if (ask.reportLabel && ask.details) throw Error('Choose either details or reportLabel.')
  const fields: FormField[]=[...(ask.fields ?? [])]
  const secondary: FormField[]=[]
  const scope=ask.execution && executionOptions(ask.execution,binding,machines,limit)
  if (scope) {
    if (fields.some(f=>f.id==='scope' || f.id==='device')) throw Error('Execution supplies scope and device fields.')
    if (scope.grant.budgets.length) fields.push(...scope.fields)
    if (ask.execution?.limitLabel) secondary.push({
      id:'limit',type:'number',optional:true,min:0,max:1e9,label:ask.execution.limitLabel+'（'+scope.grant.unit+'）',
    })
  } else if (!fields.length) throw Error('Provide fields or execution when asking the user.')
  validateFields(fields)
  secondary.push({id:'feedback',type:'text',label:'修改意见',optional:secondary.length>0})
  const description=[ask.description,...(scope?.notes ?? [])].filter(Boolean).join('\n')
  const details=ask.reportLabel ? {title:ask.reportLabel,text:report} : ask.details
  const form: FormView={
    fields,
    ...(description && {description}),
    ...(details && {details}),
    ...(scope && !scope.grant.budgets.length && {unavailable:'没有符合所选范围和权限的设备，可以退回修改。'}),
    submitLabel:ask.submitLabel ?? (scope ? '确认执行' : '提交选择'),
    stopLabel:ask.stopLabel ?? '停止',
    secondary:{label:ask.reviseLabel ?? '退回修改',fields:secondary,submitLabel:'提交修改意见'},
  }
  return {question:ask.question,form,...(scope && {grant:scope.grant})}
}

// A task identifier is host metadata. Never send it to an SSH provider.
export function executionRestriction(approved:ExecutionScope,name:string,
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
  z.strictObject({action:z.literal('revise'),values:z.record(z.string(),z.unknown())}),
  z.strictObject({action:z.literal('submit'),values:z.record(z.string(),z.unknown())}),
])
export type Outcome = {action:'stop'} | {action:'revise'; feedback:string; limit?:BudgetLimit} | {action:'accept'; selection:StageSelection}

function summarize(fields: FormField[], values: FormAnswers) {
  return fields.flatMap(field=>{
    const value=values[field.id]
    if (value===undefined) return []
    const labels=(Array.isArray(value)?value:[value]).map(v=>field.options?.find(o=>o.id===v)?.label ?? String(v))
    return [field.label+'：'+labels.join('、')]
  }).join('\n')
}

function resolveAnswer(jobId:string,prompt:StagePrompt,value:string):Outcome {
  if (value.length>8000) throw Error('Answer too long.')
  const reply=answer.parse(JSON.parse(value))
  const {form,grant}=prompt
  if (reply.action==='stop') return reply
  if (reply.action==='revise') {
    if (!form.secondary) throw Error('This question does not offer revision.')
    const values=formAnswers(form.secondary.fields,reply.values)
    const limit=grant && typeof values.limit==='number' ? {amount:values.limit,unit:grant.unit} : undefined
    const feedback=[limit && '请按新预算上限 '+limit.amount+' '+limit.unit+' 重新制定方案。',values.feedback]
      .filter(Boolean).join('\n')
    return {action:'revise',feedback,...(limit && {limit})}
  }
  if (form.unavailable) throw Error('No execution scope is available.')
  const answers=formAnswers(form.fields,reply.values)
  const selection: StageSelection={jobId,answers,summary:summarize(form.fields,answers)}
  if (grant) {
    const device=grant.devices.find(d=>d.id===answers.device)
    const budget=grant.budgets.find(b=>b.id===answers.scope)
    if (!budget || !device || !budget.devices?.includes(device.id)) throw Error('Unavailable execution grant.')
    selection.execution={device,budget,unit:grant.unit}
    selection.summary+='\n上限：'+budget.amount+' '+grant.unit
  }
  return {action:'accept',selection}
}

// Live, owner-scoped question. It cannot be answered by a model tool, auto-approval,
// a previous run, or the ordinary question timeout. Cancellation removes it.
export class StageQuestion {
  readonly id=randomBytes(32).toString('hex')
  private finish?: (value:Outcome)=>void
  constructor(readonly jobId:string,readonly prompt:StagePrompt,
    private readonly persist?:(answer:Outcome)=>void) {}
  card(runId:string) {
    return {kind:'question' as const,id:this.id,runId,answered:false,
      request:{question:this.prompt.question,form:this.prompt.form,allowCustom:false}}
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
    const answer=resolveAnswer(this.jobId,this.prompt,value)
    this.persist?.(answer)
    this.finish(answer)
  }
}
