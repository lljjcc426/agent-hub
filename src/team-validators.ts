import { z } from 'zod'
import type { ToolResult } from './chat-permissions.ts'
import { checkPlanHeader, checkTaskPlan, checkDecisionTable, checkExamples, SourcePages, taskBinding, resolveTaskPlan, type PlanBase, type ReportBinding } from './team-checks.ts'

// Teams opt into data-only, host-supplied checks. A template cannot load a module or execute code.
const validators = {
  'task-plan': checkTaskPlan,
  'plan-summary': (data: unknown, _pages: SourcePages, attached: ReportBinding[], requireCapacity:boolean) => checkPlanHeader(data,attached,requireCapacity),
  'decision-table': checkDecisionTable,
  'permutation-examples': checkExamples,
  'source-table': (data: unknown, pages: SourcePages) => pages.check(data),
}
export const validatorName = z.enum(Object.keys(validators) as [keyof typeof validators,...(keyof typeof validators)[]])
type Validator = z.infer<typeof validatorName>

export function teamValidator(name: Validator, requireCapacity=false) {
  const pages = new SourcePages()
  return {
    observe(read: ToolResult) {
      if (name === 'source-table' && read.success) pages.observe(read.contentItems[0]?.text)
    },
    check(report: string, attached: ReportBinding[] = [], base?: PlanBase) {
      try {
        const blocks = [...report.matchAll(/^`{3}json[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gmi)]
        if (blocks.length !== 1) throw Error('Supply exactly one fenced json block.')
        const block = blocks[0]!
        const raw = JSON.parse(block[1]!)
        const data = name==='task-plan' ? resolveTaskPlan(raw,base) : raw
        const result = validators[name](data, pages, attached,requireCapacity)
        const text = report.replace(block[0], () => result)
        if (!text.trim()) throw Error('Include the substantive report with the examples.')
        return {text, binding: name === 'task-plan' ? taskBinding(data) : undefined}
      } catch (error) {
        const detail = error instanceof z.ZodError
          ? error.issues.slice(0,5).map(issue => issue.path.join('.') + ' ' + issue.message).join(', ')
          : error instanceof Error ? error.message : 'Invalid report'
        return {error: name + ' — ' + detail.slice(0,900)}
      }
    },
  }
}
