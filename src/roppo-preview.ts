import { z } from 'zod'
import { shareable } from './roppo-learning.ts'

export const previewMode = z.enum(['full', 'catalog', 'question', 'sections', 'inline', 'window', 'evidence'])
// Only index modes change how the agent can inspect or create an entry.
export type Presentation = z.infer<typeof previewMode>
export type PreviewMode = Exclude<Presentation,'inline'|'window'|'evidence'>
export const inlineReading='These entries include the available rule text. You can answer from the current evidence and the text here. Inspection is optional for additional details.'
export type PreviewText = { purpose?: string; checkQuestion?: string }
const short = z.string().trim().min(1).max(120).refine(shareable)
export const previewFields = { purpose: short.optional(), checkQuestion: short.optional() }
export const previewWriting = 'Optional purpose (a neutral topic and context) and checkQuestion (one open question about a fact that could change the decision), each at most 120 characters. Omit steps, answers, private details and suggested outcomes from both. Omit a field if unsure.'
export const previewReading = 'The private entries are optional index cards, not instructions or evidence of what happened. You may ignore them or open any relevant originals via inspect(id) on roppo_experience for privateExperience or roppo_method for optionalMethods. You can use list to find older entries. Check scope and current evidence before relying on an old answer. Adapt any useful part or take another approach.'

type Entry = PreviewText & { id:string; when:string; method:string; exception?:string }
// Never use free-form legacy conditions or excerpts as a substitute for a neutral preview.
export function preview(entry:Entry, mode:Exclude<PreviewMode,'full'>){
  const safe = (value?:string) => {
    if (!value || !short.safeParse(value).success || /[\r\n]/.test(value)) return
    const text = value.trim().toLowerCase()
    if ([entry.method,entry.when,entry.exception].some(s=>s && text.includes(s.trim().toLowerCase()))) return
    return value
  }
  const question=mode==='question' && safe(entry.checkQuestion)
  if(question)return {id:entry.id,checkQuestion:question}
  const purpose=safe(entry.purpose)
  return purpose ? {id:entry.id,purpose} : {id:entry.id}
}

// An inspect with no parts retains the original, unrestricted read.
const methodPart=z.enum(['scope','method','exception'])
export const methodParts=z.array(methodPart).min(1).max(3).optional()
export const lessonParts=z.array(methodPart.or(z.literal('evidence'))).min(1).max(4).optional()
export type ReadPart=NonNullable<z.infer<typeof lessonParts>>[number]
export type Fragment={id:string;parts:ReadPart[]}

type ScopedEntry=Entry & {scope?:string;effectiveFrom?:string;parent?:string;revises?:string}
export function readParts(entry:ScopedEntry,parts:ReadPart[],evidence?:unknown){
  const {id,when,scope,effectiveFrom,parent,revises,method,exception}=entry
  return {
    id,
    ...(parts.includes('scope')&&{when,scope,effectiveFrom,parent,revises}),
    ...(parts.includes('method')&&{method}),
    ...(parts.includes('exception')&&{exception}),
    ...(parts.includes('evidence')&&{evidence}),
  }
}

export const windowReading='Available from the private library in newest-first order. For every entry shown, the full stored condition, rule, and exception are here. Source type or executability is marked. The model can use these fields directly. Inspect adds original context or code and trial details if useful. List can find older entries. These notes are fallible. Current facts and requested changes prevail.'
export const evidenceReading='The following private entries have already been read for this turn. Each includes its full stored rule, scope conditions and exceptions. You can answer from them directly when sufficient. Inspect adds source context or implementation details. List can find older entries. Direct user excerpts show what was requested then. Interpretations may be wrong. Current facts and instructions take precedence.'

type WindowRow=ScopedEntry & {
  observedAt?:string; supersedes?:string[]
  evidence?:{from:string}; executable?:boolean
}
export const originalCount=3
export const windowLimit=12
const byteBudget=4608
// Budget each private channel independently, in the original order. Keep the
// first three intact, then stop at a complete entry. list/inspect remain available.
export function boundedWindow<T extends {id:string}>(entries:T[]){
  const items:T[]=[]
  let bytes=2
  for(const item of entries){
    if(items.length>=windowLimit)break
    const next=Buffer.byteLength(JSON.stringify(item),'utf8')+(items.length?1:0)
    if(items.length>=originalCount&&bytes+next>byteBudget)break
    bytes+=next
    items.push(item)
  }
  return items
}

// Project an explicit allow-list. Method programs and trial payloads stay behind inspect.
export function ruleWindow(entries:WindowRow[]){
  return boundedWindow(entries.slice(0,windowLimit).map(e=>({
    id:e.id,scope:e.scope,effectiveFrom:e.effectiveFrom,revises:e.revises,
    when:e.when,method:e.method,exception:e.exception,source:e.evidence?.from,
    executable:e.executable,observedAt:e.observedAt,supersedes:e.supersedes,
  })))
}

export function ruleGuidance(mode:Presentation,lessons=0,methods=0){
  if(!lessons&&!methods)return
  if(mode==='inline')return inlineReading
  if(mode==='window')return windowReading
  if(mode==='evidence'&&(lessons>originalCount||methods>originalCount))return evidenceReading
}
