/** Keep previous failed checks visible even when a different command succeeds.
 * A successful command says nothing about the quality of checks not performed. */
export interface VerificationAttempt {
  jobId:string
  target:string
  change?:string
  command:string
  exit:number
  passed?:boolean
  profile?:string
  output?:string
}

export function verificationSummary(attempts:readonly VerificationAttempt[]){
  const last=attempts.at(-1)
  if(!last)return
  const failed=new Set<string>()
  for(const item of attempts){
    const sameCheck=JSON.stringify([item.target,item.change,item.profile,item.command])
    if(item.passed ?? item.exit===0)failed.delete(sameCheck)
    else failed.add(sameCheck)
  }
  const listing=/^\s*(?:ls|dir|stat|find)(?:\s|$)/.test(last.command)
  return {attempts:attempts.length,jobId:last.jobId,exit:last.exit,
    check:listing?'file_inspection':'command',passed:last.passed ?? last.exit===0,
    unresolvedChecks:failed.size,
    ...(failed.size && {warning:'Earlier checks failed. A different check does not resolve them.'})}
}
