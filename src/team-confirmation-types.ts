import type { FormAnswers, FormView } from '#roppo-harness'

type Choice = {id:string; label:string; detail:string}
export type Machine = Choice & {workspace?:string}
export type Budget = Choice & {amount:number; tasks:string[]; devices?:string[]}
export type BudgetLimit = {amount:number; unit:string}
export type ExecutionScope = {device:Machine; budget:Budget; unit:string}
export type StagePrompt = {
  question: string
  form: FormView
  // Bindings stay on the host. Only the resolved fields are sent to the browser.
  grant?: { devices:Machine[]; budgets:Budget[]; unit:string }
}
export type StageSelection = {
  jobId: string
  summary: string
  answers: FormAnswers
  execution?: ExecutionScope
}
