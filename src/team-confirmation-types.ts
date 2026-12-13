type Choice = {id:string; label:string; detail:string}
export type Machine = Choice & {workspace?:string}
export type Budget = Choice & {amount:number; tasks:string[]; devices?:string[]}
export type BudgetLimit = {amount:number; unit:string}
export type StagePrompt = {
  summary:string
  report:string
} & (
  | {kind:'topic'; topics:Choice[]}
  | {kind:'experiment'; plan:string; unit:string; limit?:BudgetLimit; budgets:Budget[]; devices:Machine[]; blocked?:string}
)

export type StageSelection = {jobId:string; summary:string} & (
  | {kind:'topic'; topic:Choice}
  | {kind:'experiment'; device:Machine; budget:Budget; unit:string; plan:string}
)
