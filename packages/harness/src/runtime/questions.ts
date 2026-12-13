import { questionForm, validateFields, type QuestionForm } from './form.js'
import { z } from 'zod'
import { ToolArgumentError } from '../contracts/errors.js'
import type { JsonObject, ToolDefinition } from '../contracts/index.js'

const optionId = z.string().trim().min(1).max(64)
const option = z.strictObject({
  id: optionId,
  label: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(300).optional(),
})
const ask = z.strictObject({
  question: z.string().trim().min(1).max(500),
  options: z.array(option).max(10).optional(),
  allowCustom: z.boolean().optional(),
  form: questionForm.optional().describe('Optional grouped inputs instead of options/allowCustom. Give single and multi fields choices with IDs. Use text or number for a typed answer.'),
})

export type QuestionOption = z.infer<typeof option>
export type AskUserArgs = z.infer<typeof ask>

/** An ordinary single question or a form with related fields. */
export interface UserQuestion {
  question: string
  options: QuestionOption[]
  allowCustom: boolean
  form?: QuestionForm
}

function schema(input: z.ZodType): JsonObject {
  const { $schema, ...rest } = z.toJSONSchema(input, { target: 'draft-7', io: 'input' })
  return rest as JsonObject
}

export const questionTools: ToolDefinition[] = [
  {
    name: 'ask_user',
    description:
      'Ask the user one question when their choice blocks the work. Offer up to 10 options with short labels and one-line details; ' +
      'set allowCustom false only when no free-text answer makes sense. ' +
      'Prefer options for a bounded choice; use a free-text question when the answer cannot be listed. ' +
      'Use form for several related inputs, multiple selection or optional details. Omit top-level options and allowCustom with form. Results use field IDs and selected option IDs. ' +
      'Do not ask for secrets, credentials or anything the user already answered.',
    inputSchema: schema(ask),
  },
]

export function questionGuidance() {
  return 'When a decision needs the user, call ask_user with a question and optional choices, or use form for related fields. Wait for its answer before continuing that step.'
}

export function parseAskUser(args: unknown): UserQuestion {
  const result = ask.safeParse(args)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw new ToolArgumentError('Invalid ask_user ' + (issue.path.join('.') || 'arguments') + ': ' + issue.message)
  }
  if (result.data.form) {
    if (result.data.options || result.data.allowCustom !== undefined)
      throw new ToolArgumentError('Use form without options or allowCustom')
    try { validateFields(result.data.form.fields) }
    catch (error) { throw new ToolArgumentError(String(error)) }
    return { question: result.data.question, options: [], allowCustom: false, form: result.data.form }
  }
  const options = result.data.options ?? []
  const allowCustom = result.data.allowCustom ?? true
  if (!options.length && !allowCustom)
    throw new ToolArgumentError('ask_user needs options or a custom answer')
  return { question: result.data.question, options, allowCustom }
}
