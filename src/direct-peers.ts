import { PeerTeam, peerBoard, type PeerState, type PeerMember } from '#roppo-harness'
import type { Store } from './store.ts'
import { assistantIdentity } from './direct-assistant-sessions.ts'
import { stableDigest } from './sources.ts'
import type { WorkItem } from './work.ts'
import type { PinnedRead } from './connector-read-grants.ts'
import type { AssistantPeerEvent } from './assistant-timeline.ts'

type BoardMember = ReturnType<typeof peerBoard>['members'][number]
interface TeamTimeline {
  members: Map<string, BoardMember & {activation: string}>
  events: AssistantPeerEvent[]
}

interface PeerGrant {
  binding?:string
  project?:boolean
  checkpointId?:string
  localFileAccess?:boolean
  commands?:boolean
  forkThread?:string
  sharedWord?:string
  materials:{path:string;revision:string}[]
  connectorReads?:PinnedRead[]
  upstream?:{taskId:string}[]
  toolLimit?:string[]
}
export function assertPeerGrants(sender:WorkItem,recipient:WorkItem) {
  const a:PeerGrant=JSON.parse(sender.executionPrompt??sender.prompt!)
  const b:PeerGrant=JSON.parse(recipient.executionPrompt??recipient.prompt!)
  const contains=<T>(available:readonly T[]|undefined,required:readonly T[]|undefined)=>{
    const allowed=new Set((available??[]).map(v=>stableDigest(v)))
    return (required??[]).every(v=>allowed.has(stableDigest(v)))
  }
  const sameProject=b.project && !!a.checkpointId && a.checkpointId===b.checkpointId
  if(!a.binding || a.binding!==b.binding || a.project && !sameProject ||
    a.forkThread && (a.forkThread!==b.forkThread || !sender.creationGroup || sender.creationGroup!==recipient.creationGroup) || a.sharedWord && a.sharedWord!==b.sharedWord ||
    a.localFileAccess && !b.localFileAccess || a.commands && !b.commands ||
    b.toolLimit && !b.toolLimit.includes('assistant_message') ||
    a.materials.some(f=>!b.materials.some(g=>g.path===f.path && g.revision===f.revision)) ||
    !contains(b.connectorReads,a.connectorReads) || !contains(b.upstream?.map(x=>x.taskId),a.upstream?.map(x=>x.taskId)) ||
    !contains(recipient.appEvidence,sender.appEvidence))
    throw Error('Peer does not share the required source grants')
}

/** Team records are scoped to the originating run. Chat history cleanup follows runId automatically. */
export class DirectPeers {
  private readonly active=new Map<string,PeerTeam>()
  constructor(private readonly store:Store,private readonly notify:(run:string)=>void){}
  scope(runId:string){return this.store.get<{peerTeamId?:string}>('chat-run',runId)?.peerTeamId??runId}
  room(runId:string) {
    const scope=this.scope(runId)
    const live=this.active.get(scope)
    if(live)return live
    return new PeerTeam({
      read:()=>this.store.get<{runId:string;team:PeerState}>('direct-team',scope)?.team,
      write:team=>{this.store.put('direct-team',scope,{runId:scope,team,board:peerBoard(team)});this.notify(runId)},
      atomic:fn=>this.store.atomic(fn),
    })
  }
  timelines(runIds: string[]) {
    const timelines = new Map<string, TeamTimeline>()
    if (!runIds.length) return timelines
    const runs = JSON.stringify(runIds)
    const teams = `WITH teams AS (
      SELECT r.id AS run, t.body AS team FROM records r JOIN records t ON t.kind='direct-team'
        AND t.id=coalesce(json_extract(r.body,'$.peerTeamId'),r.id)
      WHERE r.kind='chat-run' AND r.id IN (SELECT value FROM json_each(?))
    )`
    const members = this.store.db.prepare(teams + `
      SELECT run, team ->> '$.board.members' AS board,
        (SELECT json_group_object(m.key,m.value ->> '$.activation') FROM json_each(team,'$.team.members') m) AS activations
      FROM teams
    `).all(runs)
    for (const row of members) {
      const activations = JSON.parse(String(row.activations)) as Record<string, string>
      const board: BoardMember[] = JSON.parse(String(row.board ?? '[]'))
      timelines.set(String(row.run), {
        members: new Map(board.map(member => [member.id, {...member, activation: activations[member.id]!}])),
        events: [],
      })
    }
    // Project only addressing, timing and delivery metadata into chat snapshots.
    const letters = this.store.db.prepare(teams + `
      SELECT run, l.key AS sequence, l.value ->> '$.id' AS id, l.value ->> '$.from' AS sender,
        coalesce(l.value ->> '$.sourceActivation', l.value ->> '$.from') AS sourceActivation,
        l.value ->> '$.to' AS recipient, l.value ->> '$.targetActivation' AS target,
        l.value ->> '$.sentAt' AS sentAt, l.value ->> '$.deliveredAt' AS deliveredAt,
        CASE WHEN l.value ->> '$.replyTo' IS NOT NULL THEN 'reply' WHEN l.value ->> '$.question' THEN 'question' ELSE 'message' END AS kind,
        l.value ->> '$.state' AS state
      FROM teams, json_each(team,'$.team.letters') l ORDER BY run, l.key
    `).all(runs)
    for (const row of letters) {
      const team = timelines.get(String(row.run))!
      const to = String(row.recipient), recipientName = team.members.get(to)?.name
      const senderName = team.members.get(String(row.sender))?.name
      team.events.push({id: String(row.id), sequence: Number(row.sequence), sourceActivation: String(row.sourceActivation), to,
        ...(senderName && {senderName}), ...(recipientName && {recipientName}),
        ...(typeof row.target === 'string' && {targetActivation: row.target}),
        ...(typeof row.sentAt === 'number' && {sentAt: row.sentAt}),
        ...(typeof row.deliveredAt === 'number' && {deliveredAt: row.deliveredAt}),
        kind: row.kind as AssistantPeerEvent['kind'], state: row.state as AssistantPeerEvent['state']})
    }
    return timelines
  }
  attach(runId:string){const team=this.room(runId);this.active.set(this.scope(runId),team);return team}
  detach(runId:string){this.active.delete(this.scope(runId))}
  changed(item:WorkItem) {
    const team=this.room(item.assignmentId)
    const id=assistantIdentity(item),previous=team.member(id)
    const stage=item.timelineStages?.at(-1), parent=item.agentId && this.store.get<WorkItem>('work',item.agentId)
    const safePhase=!item.appEvidence?.length && !item.connectorReads?.length
    const result=item.result as {workspace?:{changeSetId?:string};artifacts?:{id:string}[];attention?:string}|undefined
    const member:PeerMember={id,parent:item.assistantParentId??(parent ? assistantIdentity(parent):this.scope(item.assignmentId)),activation:item.id,
      name:item.timelineTitle??previous?.name,state:item.userStopped?'stopped':item.state,
      ...(stage && {phase:'title' in stage ? safePhase?stage.title:undefined : stage.activity}),
      ...((item.state==='running' && stage && 'blocked' in stage && stage.blocked || result?.attention) && {blocked:true}),
      ...(item.dependencies?.length && {dependencies:item.dependencies}),
      ...(result?.workspace?.changeSetId || result?.artifacts?.length ? {artifact:result.workspace?.changeSetId??result.artifacts![0]!.id}:{}),
    }
    team.record(member)
    if(item.state==='interrupted')team.transition(team.entering(id).map(l=>l.id),'entering','held')
    if(item.userStopped||item.state==='cancelled')team.cancel(id)
  }
}
