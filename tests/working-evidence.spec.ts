import {expect,it} from 'vitest'
import {verificationSummary} from '#roppo-harness'
import {projectEvidence,archivedState} from '../src/backends/working-evidence.ts'
import {contextProjection} from '../src/backends/context.ts'
import {executionProfile} from '../src/execution-profile.ts'
import {delegateTool} from '../src/direct-assistant-tools.ts'

function fixture(){
  const messages:any[]=[{role:'user',content:'review'}],effects:Record<string,any>={},responseStarts:number[]=[]
  for(let i=0;i<10;i++){
    const call_id='r'+i
    responseStarts.push(messages.length)
    const image=i===0||i===9
    const output=image?[{type:'input_image',image_url:'data:image/png;base64,'+'A'.repeat(60000)}]:
      [{type:'input_text',text:(i===3?'changed':'constant').repeat(500)}]
    messages.push({type:'function_call',call_id,name:image?'view_image':'direct_read',arguments:'{"path":"a"}'},
      {type:'function_call_output',call_id,output})
    effects[call_id]={result:{success:i!==4,contentItems:[]}}
  }
  return {messages,effects,turns:[{wireStart:0,id:'t',responseStarts}]}
}
it('indexes equal content only, preserves failed calls, latest comparisons and full history',()=>{
  const h=fixture(),original=structuredClone(h.messages)
  const {messages,index}=projectEvidence(h.messages,h.effects,0,h.turns[0]!.responseStarts)
  expect(messages[2].output[0].text).toContain('backend_recall')
  expect(JSON.parse(messages[6].output[0].text).duplicateOf).toBe('r1')
  expect(messages[8]).toEqual(original[8])
  expect(messages[10]).toEqual(original[10])
  expect(messages.at(-1)).toEqual(original.at(-1))
  expect(index.get('r1')!.version).not.toBe(index.get('r3')!.version)
  expect(h.messages).toEqual(original)
  expect(contextProjection(h,192*1024,'','full',true).messages).toEqual(original)
  expect(archivedState(messages,index)[0]?.role).toBe('assistant')
})
it('retains task facts and paired batches without injecting tool text as developer instructions',()=>{
  const h=fixture()
  h.messages[1].name='todo_write'
  h.messages[1].arguments=JSON.stringify({updates:[{id:'review',status:'completed'}]})
  const view=contextProjection(h,8192,'','auto',true).messages
  expect(view.find(m=>m.role==='assistant')?.content).toContain('completed')
  expect(view.find(m=>m.role==='developer')?.content).not.toContain('completed')
  expect(view.filter(m=>m.type==='function_call').map(m=>m.call_id)).toEqual(
    view.filter(m=>m.type==='function_call_output').map(m=>m.call_id))
})
it('projects only allowlisted runtime fields, with provenance and no secret or script arguments',()=>{
  const user='Use PYTHONPATH=/opt/lib MPLCONFIGDIR="$PWD/.mpl" OMP_NUM_THREADS=2 TOKEN=secret /usr/bin/python3 -B test.py'
  const requested=executionProfile(user,'requested')
  expect(requested).toMatchObject({source:'requested',dependencies:{PYTHONPATH:'/opt/lib'},options:{MPLCONFIGDIR:'./.mpl',OMP_NUM_THREADS:'2'}})
  expect(JSON.stringify(requested)).not.toMatch(/secret|test.py/)
  expect(executionProfile('pwd; NODE_PATH=/opt/app /bin/node run.js && ls','observed')?.dependencies).toEqual({NODE_PATH:'/opt/app'})
  expect(executionProfile('PYTHONPATH=$(bad) /bin/python','requested')).toBeUndefined()
  expect(executionProfile('PYTHONPATH=/tmp/../bad /bin/python','requested')).toBeUndefined()
})
it('does not replace a failed check with a directory listing',()=>{
  const fail={jobId:'j1',target:'t',change:'a',command:'npm test',exit:1}
  const listing={...fail,command:'ls figures/',jobId:'j2',exit:0}
  expect(verificationSummary([fail,listing])).toMatchObject({unresolvedChecks:1,check:'file_inspection'})
  expect(verificationSummary([fail,listing,{...fail,jobId:'j3',exit:0}])).toMatchObject({unresolvedChecks:0})
})
it('advertises one project input list and does not expand a snapshot-only grant',()=>{
  const schema=(project:boolean)=>(delegateTool([],false,{project,localFileAccess:false,writable:true,
    commands:project,proposals:false,web:[]}).modelInputSchema as any).properties.tasks.items.properties
  expect(schema(true)).toHaveProperty('inputs')
  expect(schema(true)).not.toHaveProperty('files')
  expect(schema(true)).not.toHaveProperty('startingPaths')
  expect(schema(false)).not.toHaveProperty('inputs')
  expect(schema(false)).toHaveProperty('files')
})
it('keeps text around recent large images and never edits the returned original',()=>{
  const h=fixture()
  const image=h.messages.at(-1).output[0]
  image.image_url='data:image/png;base64,'+'x'.repeat(300000)
  const view=contextProjection(h,192*1024,'','auto',true).messages
  expect(view.filter(m=>m.type==='function_call')).toHaveLength(10)
  expect(view.at(-1).output[0].image_url).toEqual(image.image_url)
})

import { ReadAnchors } from '../src/read-anchors.ts'
import { shellPreview } from '../src/shell-preview.ts'
import { fileDigest, validateEdit } from '../src/direct-files.ts'
import { planTextReplacements } from '#roppo-harness'

it('keeps the active long document verbatim until a real archive boundary',()=>{
  const h=fixture()
  const value=JSON.stringify({path:'x',text:'line '.repeat(3000),revision:'a'.repeat(64)})
  h.messages[4].output[0].text=value
  const view=contextProjection(h,192*1024,'','auto',true)
  expect(view.messages[4].output[0].text).toBe(value)
})
it('resolves a read into complete lines only and rejects a stale batch before writing',()=>{
  const refs=new ReadAnchors()
  const text='zero\r\n你好 🛠\r\ntwo\r\nthree'
  const revision=fileDigest(text)
  const page=refs.remember('worker',{path:'x',revision,text:'你好 🛠\r\ntwo\r\nthr',nextOffset:24,startLine:2},0) as any
  expect(page.lastLine).toBe(3)
  const args={sourceRef:page.sourceRef,path:'x',edits:[{startLine:2,endLine:3,newText:'changed'}]}
  const edit=refs.resolve('worker',args)
  expect(validateEdit(edit,{revision,text})).toBe('zero\r\nchanged\r\nthree')
  expect(()=>refs.resolve('sibling',args)).toThrow(/expired/)
  expect(()=>refs.resolve('worker',{...args,path:'another'})).toThrow(/expired/)
  expect(()=>refs.resolve('worker',{...args,edits:[{startLine:4,newText:'a'}]})).toThrow(/complete lines/)
  expect(()=>validateEdit(edit,{text,revision:fileDigest('new')})).toThrow(/Revision conflict/)
})
it('reports all missing anchors and collisions in the same original',()=>{
  const text='one two three'
  expect(()=>planTextReplacements(text,['ONE','two','two three','THREE'].map(oldText=>({oldText,newText:'x'})),fileDigest(text)))
    .toThrow(expect.objectContaining({details:expect.objectContaining({conflicts:expect.arrayContaining(
      [0,2,3].map(editIndex=>expect.objectContaining({editIndex})))})}))
})
it('previews large command results without discarding failure state, diagnostics or paging',()=>{
  const preview=shellPreview({success:false,contentItems:[{type:'inputText',text:JSON.stringify({
    state:'failed',exitCode:1,nextOffset:40000,output:'header\n'+'长'.repeat(5000)+'\nERROR: invalid\n'+'z'.repeat(9000)+'tail'
  })}]},8192)!.present('receipt','reader')!
  expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThanOrEqual(8192)
  expect(preview.success).toBe(false)
  expect(JSON.parse(preview.contentItems[0]!.text)).toMatchObject({exitCode:1,nextOffset:40000,resource:'receipt',
    head:expect.stringContaining('header'),tail:expect.stringContaining('tail'),diagnostic:['ERROR: invalid']})
})

it('keeps a stable archived prefix across small appends and preserves the canonical turn',()=>{
  const h=fixture()
  const starts=h.turns[0]!.responseStarts
  for(let j=0;j<18;j++){
    const id='doc-'+j
    starts.push(h.messages.length)
    h.messages.push({type:'function_call',call_id:id,name:'direct_read',arguments:JSON.stringify({path:id})},
      {type:'function_call_output',call_id:id,output:[{type:'input_text',text:id+'x'.repeat(16000)}]})
    h.effects[id]={result:{success:true,contentItems:[]}}
  }
  const p=contextProjection(h,192*1024,'','auto',true)
  expect(p.messages.some(m=>m.role==='developer')).toBe(true)
  starts.push(h.messages.length)
  h.messages.push({role:'assistant',content:'new'})
  const q=contextProjection(h,192*1024,'','auto',true)
  expect(q.messages.slice(0,-1)).toEqual(p.messages)
  expect(h.messages[4].output[0].text.length).toBeGreaterThan(1000)
})
