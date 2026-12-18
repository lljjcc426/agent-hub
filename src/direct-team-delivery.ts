import type { StageLedger } from './direct-team-stages.ts'

type Language='English'|'Chinese'
export interface ReplyRequirements {language?:Language; maxCharacters?:number}

// Only single-choice answers for the main reply count. An option ID, a free-text
// answer, a translated example or an attachment language is not a commitment.
export function replyRequirements(request:string,ledger?:StageLedger):ReplyRequirements {
  const languages=new Set<Language>()
  for(const [,entry] of ledger?.snapshot().state.entries??[]){
    if(entry.review?.decision!=='accept' || entry.selection?.jobId!==entry.id)continue
    for(const field of entry.review.ask?.fields??[]){
      if(field.type!=='single' || !/^(?:主回复|正文|回复|答复|回答)(?:的)?语言$|^(?:main |final )?(?:reply|response|answer) language$/i.test(field.label.trim()))continue
      const value=entry.selection.answers[field.id]
      const label=field.options?.find(o=>o.id===value)?.label.trim()
      if(label && /^(英文|英语|English)$/i.test(label))languages.add('English')
      if(label && /^(中文|汉语|Chinese)$/i.test(label))languages.add('Chinese')
    }
  }
  // Recognize a standalone, explicit limit only. Avoid quoted examples,
  // conditional instructions, word limits and limits on assistant reports.
  const limits=new Set<number>()
  if(!request.includes('```')){
    for(const sentence of request.split(/[。！？\n]/u)){
      const clause=sentence.trim()
      const match=/^(?:请)?(?:主回复|正文|最终回复|回复正文)\s*(?:控制在|限制在|不超过|最多)\s*([1-9]\d{0,5})\s*(?:字|个字符)(?:以内|内)?$/.exec(clause)
        ?? /^(?:keep (?:the )?)?(?:main|final) (?:reply|response|answer) (?:within |at most |to )([1-9]\d{0,5}) characters(?: or less)?\.?$/i.exec(clause)
      if(match)limits.add(Number(match[1]))
    }
  }
  return {language:languages.size===1?[...languages][0]:undefined,maxCharacters:limits.size===1?[...limits][0]:undefined}
}

export function replyMismatch(body:string,requirements:ReplyRequirements){
  const {language,maxCharacters}=requirements
  const length=maxCharacters && Array.from(body).length>maxCharacters
  if(!language || length)return !!length
  const prose=body.replace(/```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+/gu,' ')
  const han=prose.match(/\p{Script=Han}/gu)?.length??0
  const words=prose.match(/[a-z]{2,}/gi)?.length??0
  const wrongLanguage=language==='English' ? han>=8 && han>words*2 :
    language==='Chinese' && !han && words>=8
  return wrongLanguage
}

export function revisionTask({language,maxCharacters}:ReplyRequirements){
  const edit=language?'Rewrite in '+language+'. ':'Keep the draft language. '
  if(!maxCharacters)return edit+'Preserve the meaning.'
  const target=Math.max(1,Math.floor(maxCharacters*0.75))
  return edit+'Compress to about '+target+' characters including spaces. Give just the key findings. '+
    'Limit: '+maxCharacters+' characters. Include all listed values in their original context. Shorten prose and quotes. Omit filler.'
}

// Include file names and explicit relative paths in the editing brief. These
// often carry the answer itself, even when adjacent prose can be shortened.
export function revisionLiterals(text:string){
  const paths=text.match(/\.{1,2}\/[\w.@+/-]+|\b[\w-]+(?:\/[\w-]+)*(?:\.[\w-]+)*\.[a-zA-Z]{1,10}\b/g)??[]
  return [...new Set(paths.map(path=>path.replace(/\.$/,'')))]
}

export function numericFacts(text:string){
  return new Set(text.replace(/^\s*\d+[.)、]\s+/gm,'').match(/\d+(?:\.\d+)*/g))
}

// Reject a formatting pass that invents or drops numeric facts. List numbers
// are layout, not evidence. This check cannot certify semantic equivalence.
export function usableRevision(original:string,body:string,requirements:ReplyRequirements){
  if(!body.trim() || replyMismatch(body,requirements))return false
  const before=numericFacts(original),after=numericFacts(body)
  const literals=new Set(revisionLiterals(body))
  return before.size===after.size && [...before].every(n=>after.has(n)) &&
    revisionLiterals(original).every(literal=>literals.has(literal))
}
