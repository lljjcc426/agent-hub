export * from './state.js'
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { decideTeam, emptyTeam, type TeamState, type TeamCommand, type TeamRole } from './state.js'

export type TeamScope = { principal:string; conversationId:string; runId:string; parentInstanceId:string; generation:number }
export type TeamChange = { commandId:string; expectedRevision:number; command:TeamCommand }
function digest(input: unknown):string {
  return createHash('sha256').update(JSON.stringify(input,(_key,v)=>
    v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest('hex')
}
// Optional local adapter. A savepoint participates in a caller's reservation transaction.
// Commands are host observations and must never be accepted from a model unverified.
export class SqliteTeamJournal {
  readonly capability='transactional' as const
  private readonly scope:string
  private readonly schema:string
  constructor(private db:DatabaseSync, scope:TeamScope, private roles:readonly TeamRole[]){
    if(!scope.principal || !scope.conversationId || !scope.runId || !scope.parentInstanceId ||
       !Number.isSafeInteger(scope.generation) || scope.generation<0) throw Error('Invalid team scope')
    this.scope=digest(scope)
    this.roles=structuredClone(roles)
    this.schema=digest(this.roles)
    db.exec(`CREATE TABLE IF NOT EXISTS team_state(scope TEXT PRIMARY KEY, schema_hash TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS team_change(scope TEXT, id TEXT, digest TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(scope,id), UNIQUE(scope,revision));`)
  }
  read():TeamState {
    const row=this.db.prepare('SELECT * FROM team_state WHERE scope=?').get(this.scope)
    if(!row)return emptyTeam()
    if(row.schema_hash!==this.schema)throw Error('Team definition changed')
    return JSON.parse(String(row.body))
  }
  apply({commandId,expectedRevision,command}:TeamChange){
    if(!commandId)throw Error('Missing team command ID')
    const key=digest(command)
    this.db.exec('SAVEPOINT team_change_write')
    try{
      const state=this.read()
      const prev=this.db.prepare('SELECT digest,revision FROM team_change WHERE scope=? AND id=?').get(this.scope,commandId)
      if(prev && prev.digest!==key)throw Error('Team command ID reused with different content')
      if(!prev){
        if(state.revision!==expectedRevision)throw Error('Stale team revision')
        const change=decideTeam(state,this.roles,command)
        this.db.prepare('INSERT INTO team_change VALUES (?,?,?,?)').run(this.scope,commandId,key,change.state.revision)
        this.db.prepare('INSERT OR REPLACE INTO team_state VALUES (?,?,?)').run(this.scope,this.schema,JSON.stringify(change.state))
      }
      this.db.exec('RELEASE team_change_write')
      return {commandId,revision:prev?Number(prev.revision):state.revision+1}
    }catch(error){
      this.db.exec('ROLLBACK TO team_change_write; RELEASE team_change_write')
      throw error
    }
  }
}
