import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { webEvidence } from '../src/direct-web-evidence.ts'
import type { Runtime } from '../src/runtime.ts'
import { Store } from '../src/store.ts'
import type { WorkItem } from '../src/work.ts'

it('keeps recent distinct paragraph references and filters stale grants, cleanup and withheld receipts',()=>{
  const root = mkdtempSync(join(tmpdir(),'web-handoff-'))
  const store = new Store(join(root,'state.sqlite'))
  try {
    const host = {store,memory:{cleanup:{blocked:(_kind:string,id:string)=>id==='removed'}}} as unknown as Runtime
    const grant = {connection:'web-search',tool:'web_read',revision:'current',arguments:'assistant' as const}
    const source = {ticketId:'ticket',id:'source',connectorReads:[grant]} as WorkItem
    const reader = {...source,id:'next'}
    const add = (id:string,version:string,p:number,extra={},result={})=>{
      const page={snapshot:'s_'+version.repeat(32),url:'https://example.org',title:'Title',paragraphs:[{p,text:'private text'}]}
      store.put('tool-receipt',id,{id,ticketId:'ticket',agentId:'source',connection:'web-search',tool:'web_read',
        revision:'current',state:'complete',result:{content:[{type:'text',text:JSON.stringify({pages:[page]})}],...result},...extra})
    }
    add('older','a',1)
    add('hit','b',4)
    add('dup','b',4)
    add('new','b',7)
    add('removed','c',5)
    add('wrong','d',6,{revision:'expired'})
    add('other','e',5,{agentId:'other'})
    add('hidden','f',9,{},{withheld:true})
    add('pending','c',1,{state:'running'})
    add('failed','d',2,{},{isError:true})
    expect(webEvidence(host,source,reader,()=>true)).toEqual({
      read:[{snapshot:'s_'+'b'.repeat(32),title:'Title',scope:'unknown',p:[7,4]}],
    })
    expect(webEvidence(host,source,reader,()=>false)).toBeUndefined()
    for (const override of [{revision:'old'},{arguments:{}},{tool:'web_search'}]) {
      expect(webEvidence(host,source,{...reader,connectorReads:[{...grant,...override}]},()=>true)).toBeUndefined()
    }
  } finally {
    store.close()
    rmSync(root,{recursive:true,force:true})
  }
})
