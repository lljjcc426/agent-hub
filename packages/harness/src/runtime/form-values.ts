import type { FormField, FormValue, FormAnswers } from './form.js'

// Validate against the exact pending request. Reject unknown fields and options rather than dropping them.
export function formAnswers(fields: FormField[], input: unknown): FormAnswers {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a form response')
  const values = input as Record<string,unknown>
  if (Object.keys(values).some(key => !fields.some(field => field.id === key))) throw Error('Unknown field')
  const entries = fields.flatMap<[string,FormValue]>(field => {
    const value = values[field.id]
    if (field.optional && value === undefined) return []
    const allowed = (id: unknown): id is string => typeof id === 'string' && !!field.options?.some(({id: key, requires}) =>
      key === id && (!requires || requires.values.some(v => v === values[requires.field])))
    if (field.type === 'single' && allowed(value)) return [[field.id,value]]
    if (field.type === 'multi' && Array.isArray(value) && value.length &&
        new Set(value).size === value.length && value.every(allowed)) return [[field.id,value]]
    if (field.type === 'text' && typeof value === 'string' && value.trim() && value.length <= 4000)
      return [[field.id,value.trim()]]
    if (field.type === 'number' && typeof value === 'number' && Number.isFinite(value) &&
        (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max))
      return [[field.id,value]]
    throw Error('Invalid or missing answer for ' + field.id)
  })
  if (!entries.length) throw Error('Supply at least one answer')
  return Object.fromEntries(entries)
}
