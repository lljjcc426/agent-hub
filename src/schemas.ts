import {chatUploadLimits} from './execution-limits.ts'
import {decisionTermsSchema} from './business-decisions.ts'
import { z } from 'zod'
export const direction = z.object({
  implementation_requested:z.boolean(),
  target_basis:z.enum(['specified','existing-standard','undetermined']),
  requires_design_decision:z.boolean(),
  evidence:z.string().min(1).max(700),
}).strict()
export const assessment = z.object({
  action: z.enum(['accept', 'ignore','attach','stop']), title: z.string(), scope: z.string(), reason: z.string(),
  rules: z.array(z.string()),
  targetTicketId:z.string().nullable().optional(),
  ruleAssessments:z.array(z.object({id:z.string(),matched:z.boolean(),reason:z.string().min(1)}).strict()).optional(),
  direction:direction.optional(),
  intent_evidence:z.string().max(2000).optional(),
}).strict()
export type Assessment = z.infer<typeof assessment>
/** A rule match alone is not implementation intent. Missing legacy evidence fails closed. */
export function implementationAllowed(decision:Assessment){
 const d=decision.direction
 return !!(d?.implementation_requested&&d.target_basis!=='undetermined'&&!d.requires_design_decision&&decision.intent_evidence?.trim())
}
export function validateRuleAssessment(decision:Assessment,rules:readonly {id:string}[]){
 const assessments=decision.ruleAssessments??[],ids=assessments.map(a=>a.id)
 if(ids.length!==rules.length||new Set(ids).size!==ids.length||rules.some(r=>!ids.includes(r.id)))throw Error('Assessment must cover each enabled rule exactly once')
 const matched=assessments.filter(a=>a.matched).map(a=>a.id).sort()
 if(JSON.stringify(matched)!==JSON.stringify([...decision.rules].sort()))throw Error('Matched rule IDs do not agree with assessments')
}
export const assessmentSchema = {
  type: 'object', additionalProperties: false,
  properties: { action: { type: 'string', enum: ['accept', 'ignore','attach','stop'] }, title: { type: 'string' }, scope: { type: 'string' }, reason: { type: 'string' }, rules: { type: 'array', items: { type: 'string' } },targetTicketId:{type:['string','null']},ruleAssessments:{type:'array',items:{type:'object',additionalProperties:false,properties:{id:{type:'string'},matched:{type:'boolean'},reason:{type:'string'}},required:['id','matched','reason']}} },
  required: ['action', 'title', 'scope', 'reason', 'rules','targetTicketId','ruleAssessments'],
}
export const proactiveAssessmentSchema={...assessmentSchema,properties:{...assessmentSchema.properties,direction:z.toJSONSchema(direction,{target:'draft-7'}),intent_evidence:{type:'string'}},required:[...assessmentSchema.required,'direction','intent_evidence']}
export const report = z.object({
  state: z.enum(['ready', 'waiting', 'blocked', 'failed', 'dropped']),
  summary: z.string(), reply: z.string(), question: z.string().nullable(),
  askedBy: z.string().nullable().optional(),
  decision:decisionTermsSchema.nullable().optional(),
  handbacks: z.array(z.object({ triggerId: z.string(), reason: z.string() }).strict()),
}).strict()
export const reportSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    state: { type: 'string', enum: ['ready', 'waiting', 'blocked', 'failed', 'dropped'] },
    summary: { type: 'string' }, reply: { type: 'string' }, question: { type: ['string', 'null'] }, askedBy: { type: ['string', 'null'] },
    decision:z.toJSONSchema(decisionTermsSchema.nullable(),{target:'draft-7'}),
    handbacks: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { triggerId: { type: 'string' }, reason: { type: 'string' } }, required: ['triggerId', 'reason'] } },
  }, required: ['state', 'summary', 'reply', 'question', 'askedBy', 'handbacks', 'decision'],
}

const inquiryReplies=z.array(z.object({inquiryId:z.string().min(1),text:z.string().min(1)}).strict()).max(64)
export const chatReport=report.extend({appliedChatInputs:z.array(z.string().min(1)).max(128).optional(),inquiryReplies:inquiryReplies.optional().catch([]),files:z.array(z.string().min(1).max(1800)).max(chatUploadLimits.maxFiles).optional()})
export const chatReportSchema={...reportSchema,properties:{...reportSchema.properties,files:{type:'array',maxItems:chatUploadLimits.maxFiles,items:{type:'string'},description:'Final files for the Chat user, as paths relative to the task workspace. Use an empty array when there is no file to deliver.'}},required:[...reportSchema.required,'files']}

export const inquiryChatReportSchema={
  ...chatReportSchema,
  properties:{...chatReportSchema.properties,inquiryReplies:{
    ...z.toJSONSchema(inquiryReplies,{target:'draft-7'}),
    description:'For each inquiryId in inputs or unansweredInquiries, give the user-facing answer for that question using verified progress. The task may still be waiting. Use an empty list when there is no verified answer.',
  }},
  required:[...chatReportSchema.required,'inquiryReplies'],
}
