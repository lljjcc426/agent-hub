import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SqliteTeamJournal, decideTeam, emptyTeam, recoverTeam } from '../dist/team/index.js'

const scope={principal:'p',conversationId:'c',runId:'r',parentInstanceId:'lead',generation:1}
const roles=[{role:'writer'},{role:'reviewer',after:['writer'],requireApproval:true},{role:'independent'}]
const version={digest:'v1',length:5}
test('SQLite restart, duplicate command delivery, lost update, host rollback and scope separation',()=>{
  const root=mkdtempSync(join(tmpdir(),'sdk-team-')), file=join(root,'state.db')
  let db=new DatabaseSync(file)
  try{
    let journal=new SqliteTeamJournal(db,scope,roles)
    const command={type:'start',id:'a',role:'writer'}
    const first={commandId:'one',expectedRevision:0,command}
    db.exec('BEGIN IMMEDIATE')
    const receipt=journal.apply(first)
    db.exec('ROLLBACK')
    assert.equal(journal.read().revision,0)
    assert.deepEqual(journal.apply(first),receipt)
    const page={type:'read',id:'a',offset:3,size:2,version}
    journal.apply({commandId:'two',expectedRevision:1,command:page})
    db.close()
    db=new DatabaseSync(file)
    journal=new SqliteTeamJournal(db,scope,roles)
    assert.deepEqual(journal.apply(first),receipt)
    assert.throws(()=>journal.apply({...first,command:{...command,id:'b'}}),/reused/)
    assert.throws(()=>journal.apply({...first,commandId:'three'}),/Stale/)
    for(const field of Object.keys(scope)){
      const other={...scope,[field]:field==='generation'?2:'another'}
      assert.deepEqual(new SqliteTeamJournal(db,other,roles).read(),emptyTeam())
    }
    assert.throws(()=>new SqliteTeamJournal(db,scope,[]).read(),/definition/)
    const apply=(command)=>journal.apply({commandId:String(journal.read().revision),expectedRevision:journal.read().revision,command})
    const accept={type:'review',review:{id:'a',decision:'accept'},version}
    assert.throws(()=>apply(accept),/offset 0/)
    assert.throws(()=>apply({...page,version:{...version,digest:'v2'}}),/version/)
    apply({...page,offset:0,size:3})
    apply(accept)
    assert.equal(recoverTeam(journal.read(),roles)[0].decision,'accept')
    apply({type:'start',role:'reviewer',id:'b'})
    apply({...page,id:'b',offset:0,size:5})
    const approve={...accept,review:{id:'b',decision:'accept'}}
    assert.throws(()=>apply(approve),/APPROVE/)
    apply({...approve,approved:true})
    apply({type:'start',role:'independent',id:'c'})
    apply({...command,id:'d'})
    assert.deepEqual(recoverTeam(journal.read(),roles).map(s=>s.id),['d',undefined,'c'])
  }finally{db.close();rmSync(root,{force:true,recursive:true})}
})
test('no planner or implicit roles, pure changes and no task launch on inspection',()=>{
  const state=emptyTeam()
  assert.deepEqual(recoverTeam(state,[]),[])
  const {state:next}=decideTeam(state,roles,{type:'start',role:'independent',id:'a'})
  assert.deepEqual(state,emptyTeam())
  assert.equal(next.entries.length,1)
  assert.throws(()=>decideTeam(next,roles,{type:'start',role:'reviewer',id:'b'}),/accept writer/)
  const stopped=decideTeam(next,roles,{type:'stop',id:'a'}).state
  assert.throws(()=>decideTeam(stopped,roles,{type:'start',role:'writer',id:'b'}),/stopped/)
})

test('independent review checks the stable assistant identity even under another job ID',()=>{
  const spec=[roles[0],{...roles[1],independentReview:true}]
  let state=emptyTeam()
  const apply=command=>{state=decideTeam(state,spec,command).state}
  const start=(role,id,actor)=>{
    apply({type:'start',role,id,actor})
    apply({type:'read',id,version,offset:0,size:5})
  }
  const accept=id=>apply({type:'review',review:{id,decision:'accept'},version,approved:true})
  start('writer','w1','A')
  accept('w1')
  start('reviewer','r1','A')
  assert.throws(()=>accept('r1'),/independent reviewer/)
  start('reviewer','r2','B')
  accept('r2')
  assert.equal(recoverTeam(state,spec)[1].decision,'accept')
})
