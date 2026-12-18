// The caller supplies verified report versions. No planner, tools or task assignment here.
export type TeamRole = { role: string; after?: readonly string[]; requireApproval?: boolean; independentReview?: boolean }
export type TeamReview = { id: string; decision: 'accept' | 'revise' }
export type ReportVersion = { digest: string; length: number }
export type ReadSpan = [start: number, end: number] // UTF-16, half open
export type TeamEntry<R extends TeamReview, S> = {
  id: string
  actor?: string
  predecessor?: string
  read: ReadSpan[]
  inputs: [string, ReadSpan[]][]
  version?: ReportVersion
  review?: R
  selection?: S
}
export type TeamState<R extends TeamReview = TeamReview, S = unknown> = {
  revision: number
  started: boolean
  stopped: boolean
  entries: [string, TeamEntry<R,S>][]
  last: [string, string][]
}
export function emptyTeam<R extends TeamReview = TeamReview,S = unknown>(started = false): TeamState<R,S> {
  return {revision:0, started, stopped:false, entries:[], last:[]}
}
export type TeamCommand<R extends TeamReview = TeamReview,S = unknown> =
  | { type:'start'; role:string; id:string; actor?:string }
  | { type:'read'; id:string; offset:number; size:number; reader?:string; version:ReportVersion }
  | { type:'review'; review:R; selection?:S; version:ReportVersion; approved?:boolean; userRevision?:boolean }
  | { type:'reopen'; ids:string[] }
  | { type:'stop'; id:string }
export type TeamMark = 'pending' | 'accept' | 'revise' | 'superseded' | 'stopped'

export function readCursor(spans: readonly ReadSpan[]) {
  return spans[0]?.[0] === 0 ? spans[0][1] : 0
}
function include(spans: ReadSpan[], offset:number, size:number, length:number) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset<0 || size<1 || offset+size>length)
    throw Error('Page is outside the reported version')
  const out: ReadSpan[] = []
  const next: ReadSpan = [offset,offset+size]
  for (const [a,b] of [...spans,next].sort((x,y)=>x[0]-y[0])) {
    const tail=out.at(-1)
    if (tail && tail[1]>=a) tail[1]=Math.max(tail[1],b)
    else out.push([a,b])
  }
  return out
}
export function assertTeamReady(state:TeamState, role:TeamRole) {
  if (state.stopped) throw Error('The user stopped this assignment.')
  const entries=new Map(state.entries)
  for (const id of role.after ?? []) {
    if (entries.get(id)?.review?.decision!=='accept')
      throw Error('Before assigning '+role.role+', read and accept '+id+' with team_review.')
  }
}
export function recoverTeam(state:TeamState, roles:readonly TeamRole[]) {
  const entries=new Map(state.entries)
  return roles.map(({role,after})=>{
    const entry=entries.get(role)
    const waitingFor=after?.filter(id=>entries.get(id)?.review?.decision!=='accept')
    return {role, id:entry?.id, decision:entry?.review?.decision, waitingFor, offset:readCursor(entry?.read??[])}
  })
}

// This reducer deliberately has no implicit binding between checklists and roles.
// The host owns authority, validation, report content and live job checks.
export function decideTeam<R extends TeamReview,S>(
  state:TeamState<R,S>, roles:readonly TeamRole[], command:TeamCommand<R,S>,
): {state:TeamState<R,S>; marks:[string,TeamMark][]} {
  const jobs=new Map(state.entries), last=new Map(state.last)
  const marks:[string,TeamMark][]=[]
  const next={...state,revision:state.revision+1}
  const find=(id:string)=>{
    const row=state.entries.find(([,e])=>e.id===id)
    if(!row)throw Error('Review the latest job ID of a direct required stage.')
    return row
  }
  if(state.stopped) throw Error('The user stopped this assignment.')
  if(command.type==='start'){
    const {role,id}=command
    const stage=roles.find(s=>s.role===role)
    if(!stage || !id || [...last.values()].includes(id)) throw Error('Missing role or duplicate job ID')
    assertTeamReady(state,stage)
    next.started=true
    const old=jobs.get(role)
    if(old) marks.push([old.id,'superseded'])
    jobs.set(role,{id,actor:command.actor,read:[],inputs:[],predecessor:last.get(role)})
    last.set(role,id)
    marks.push([id,'pending'])
    const changed=new Set([role])
    // Work for arbitrary declaration orders without imposing a global sequence.
    for (const name of changed) for (const stage of roles) {
      if(changed.has(stage.role) || !stage.after?.includes(name)) continue
      changed.add(stage.role)
      const stale=jobs.get(stage.role)
      if(stale)marks.push([stale.id,'superseded'])
      jobs.delete(stage.role)
    }
  }else if(command.type==='stop'){
    find(command.id)
    next.stopped=true
    marks.push([command.id,'stopped'])
  }else if(command.type==='reopen'){
    for (const id of command.ids) {
      const [role,entry]=find(id)
      jobs.set(role,{...entry,read:[],review:undefined,selection:undefined})
      marks.push([id,'pending'])
    }
  }else{
    const id=command.type==='review'?command.review.id:command.id
    const [role,entry]=find(id)
    const version=command.version
    if(!version.digest || !Number.isSafeInteger(version.length) || version.length<0 ||
        entry.version && (entry.version.digest!==version.digest || entry.version.length!==version.length))
      throw Error('Report version changed. Check the latest job.')
    const stage=roles.find(s=>s.role===role)
    if(!stage)throw Error('Unknown team role')
    if(command.type==='read'){
      const add=(read:ReadSpan[])=>include(read,command.offset,command.size,version.length)
      if(command.reader){
        const [reader,recipient]=find(command.reader)
        if(entry.review?.decision!=='accept' || !roles.find(s=>s.role===reader)?.after?.includes(role))
          throw Error('Unavailable predecessor')
        const inputs=new Map(recipient.inputs)
        inputs.set(id,add(inputs.get(id)??[]))
        jobs.set(reader,{...recipient,inputs:[...inputs]})
      }else jobs.set(role,{...entry,version,read:add(entry.read)})
    }else{
      const review=command.review
      if(review.decision==='accept'){
        assertTeamReady(state,stage)
        if(stage.independentReview && (!entry.actor || !stage.after?.length || stage.after.some(role=>{
          const author=jobs.get(role)?.actor
          return !author || author===entry.actor
        })))throw Error('An independent reviewer must be distinct from each source author.')
        if(stage.requireApproval && !command.approved)throw Error('Explicit APPROVE is missing.')
        const offset=readCursor(entry.read)
        if(!version.length || offset<version.length)throw Error('Read resource_read job/'+id+'/report from offset '+offset+' before acceptance.')
      }
      if(entry.review && entry.review.decision!==review.decision && !(command.userRevision && review.decision==='revise'))
        throw Error('Request a new revision before changing this decision.')
      jobs.set(role,{...entry,version,review,selection:command.userRevision?undefined:command.selection??entry.selection})
      marks.push([id,review.decision])
    }
  }
  return {state:{...next,entries:[...jobs],last:[...last]},marks}
}
