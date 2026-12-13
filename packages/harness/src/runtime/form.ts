import { formAnswers } from './form-values.js'
import { z } from 'zod'

const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/)
const label = z.string().trim().min(1).max(300)
export const formOption = z.strictObject({
  id: key, label, detail: z.string().trim().max(600).optional(),
})
const field = z.strictObject({
  id: key,
  label,
  type: z.enum(['single','multi','text','number']),
  options: z.array(formOption).min(1).max(20).optional(),
  optional: z.boolean().optional(),
  placeholder: label.optional(),
})
export const questionForm = z.strictObject({
  fields: z.array(field).min(1).max(12),
  description: z.string().trim().min(1).max(1800).optional(),
  details: z.strictObject({ title: label, text: z.string().trim().min(1).max(16000) }).optional(),
  submitLabel: label.optional(),
})

export type QuestionForm = z.infer<typeof questionForm>
type Field = QuestionForm['fields'][number]
export type FormValue = string | string[] | number
export type FormAnswers = Record<string, FormValue>

// Visibility constraints and numeric limits are issued by the host, never by an answer.
export type FormField = Omit<Field,'options'> & {
  options?: (Omit<z.infer<typeof formOption>,'id'> & {
    id: string
    requires?: {field:string; values:string[]}
  })[]
  min?: number
  max?: number
}
export type FormView = Omit<QuestionForm,'fields'> & {
  fields: FormField[]
  secondary?: {label:string; fields:FormField[]; submitLabel:string}
  stopLabel?: string
  unavailable?: string
}

export function validateFields(fields: FormField[]) {
  const ids = new Set<string>()
  for (const item of fields) {
    if (ids.has(item.id) || item.id in Object.prototype) throw Error('Use distinct field IDs')
    ids.add(item.id)
    const choices = item.type === 'single' || item.type === 'multi'
    if (choices !== !!item.options?.length) throw Error('Only single and multi fields require options')
    if (item.options && (new Set(item.options.map(o=>o.id)).size !== item.options.length ||
        new Set(item.options.map(o=>o.label)).size !== item.options.length))
      throw Error('Supply distinct option IDs and labels per field')
  }
}

export function checkQuestionAnswer(request: {options?: unknown; allowCustom?: unknown; form?: unknown}, answer: string) {
  if (request.form) {
    const form = questionForm.parse(request.form)
    const data = z.strictObject({action:z.literal('submit'), values:z.unknown()}).parse(JSON.parse(answer))
    return formAnswers(form.fields,data.values)
  }
  if (Array.isArray(request.options) && request.options.length && request.allowCustom === false &&
      !request.options.some(o => o.label === answer)) throw Error('Answer is not one of the offered options')
}
