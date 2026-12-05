import assert from 'node:assert/strict'
import test from 'node:test'
import { SqliteRunStore, runHarness } from '../dist/index.js'

for (const method of ['delegate','spawn_tasks']) {
  test('bounds SDK coordination and ad hoc descendants to the template allowlist: '+method, async t => {
    const store = new SqliteRunStore(':memory:')
    t.after(()=>store.close())
    const offered = new Map()
    const call = (name,args) => ({text:'',calls:[{id:name,name,arguments:JSON.stringify(args)}]})
    const provider = {id:'fixture',step({messages,tools}) {
      const prompt=messages.find(m=>m.role==='user').content
      const last=messages.at(-1)
      offered.set(prompt,tools.map(t=>t.name))
      if (prompt==='root' && last.role==='user') return call('delegate',{tasks:[{role:'experiment',prompt:'child',files:[]}]})
      if (prompt==='child'){
        assert.match(messages[0].content,/Unavailable tools for this task: absent_tool/)
        if (last.role==='user') return call('team_board',{})
        if (last.callId==='team_board'){
          assert.match(last.content,/not offered|not available/i)
          return call(method,{tasks:[{prompt:'auxiliary',files:[]}]})
        }
      }
      return {text:'done',calls:[]}
    }}
    const run=await runHarness({provider,store,scopeKey:'grant',principal:'test',requestId:'one',prompt:'root',
      allowDelegation:true,asyncTeam:true,codeMode:true,limits:{maxDepth:3},
      collaboration:{template:{id:'lab',version:'1.0.0',name:'Lab',description:'Tests',
        sharedInstructions:'Shared',mainInstructions:'Coordinate',todoMaintainer:'main',
        roles:[{id:'experiment',name:'Experiment',description:'Experiments',instructions:'Execute',tools:[method,'absent_tool']}]}}})
    assert.equal(run.status,'completed')
    assert.deepEqual(offered.get('child'),[method])
    assert.deepEqual(offered.get('auxiliary'),[method])
  })
}
