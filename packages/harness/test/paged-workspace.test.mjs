import assert from 'node:assert/strict'
import test from 'node:test'
import { createPagedWorkspace } from '../dist/index.js'

const file=name=>({name,directory:false})
const dir=name=>({name,directory:true})
const page={directory:'',offset:0,limit:5,glob:'*.docx'}
const mount=list=>createPagedWorkspace({list,open(){throw Error('listing opened a file')}})

test('one example prefers a nearby file, and a full page never waits for another match',async()=>{
  const reads=[]
  const workspace=mount(async(_,directory)=>{
    reads.push(directory)
    return [dir('a'),file('b.docx')]
  })
  assert.deepEqual((await workspace.listPage('root',{...page,firstMatch:true})).files,['b.docx'])
  const full=mount(async(_,directory)=>{
    reads.push(directory)
    return [file('0.docx'),dir('expensive')]
  })
  const result=await full.listPage('root',{...page,limit:1})
  assert.deepEqual(result.files,['0.docx'])
  assert.ok(result.nextCursor)
  assert.deepEqual(reads,['',''])
})

test('returns sparse and empty slices, resumes past completed directories, and binds the cursor to the query',async()=>{
  const dirs=Array.from({length:300},(_,i)=>dir('d'+String(i).padStart(3,'0')))
  const opened=[]
  const workspace=mount(async(_,directory)=>{
    opened.push(directory)
    if(!directory)return [file('0.docx'),...dirs,file('z.docx')]
    return []
  })
  const first=await workspace.listPage('root',page)
  assert.deepEqual(first.files,['0.docx'])
  assert.equal(first.truncated,true)
  assert.ok(first.scannedDirectories<=128)
  assert.ok(first.lastDirectory)
  const cut=opened.length
  const middle=await workspace.listPage('root',{...page,cursor:first.nextCursor})
  assert.ok(middle.truncated && middle.nextCursor!==first.nextCursor)
  assert.deepEqual(middle.files,[])
  assert.ok(!opened.slice(cut).includes('d000'))
  const end=await workspace.listPage('root',{...page,cursor:middle.nextCursor})
  assert.deepEqual(end,{files:['z.docx'],truncated:false,nextOffset:null})
  await assert.rejects(workspace.listPage('other',{...page,cursor:first.nextCursor}),/Invalid list cursor/)
  await assert.rejects(workspace.listPage('root',{...page,glob:'*.ts',cursor:first.nextCursor}),/Invalid list cursor/)
})

test('returns observed matches even while a filesystem operation stalls, then resumes the unvisited directory',async()=>{
  let release,ready,slow=true
  const stalled=new Promise(resolve=>{release=resolve})
  const entered=new Promise(resolve=>{ready=resolve})
  const workspace=mount(async(_,directory)=>{
    if(!directory)return [file('a.docx'),dir('b')]
    if(slow){ready();await stalled}
    return [file('c.docx')]
  })
  try{
    const pending=workspace.listPage('root',page)
    await entered
    const partial=await pending
    assert.deepEqual(partial.files,['a.docx'])
    assert.equal(partial.lastDirectory,'b')
    slow=false
    assert.deepEqual((await workspace.listPage('root',{...page,cursor:partial.nextCursor})).files,['b/c.docx'])
  }finally{release()}
})

test('user cancellation interrupts an outstanding directory operation before it settles',async()=>{
  let release
  const pendingRead=new Promise(resolve=>{release=resolve})
  const workspace=mount(async()=>{await pendingRead;return []})
  const controller=new AbortController()
  const pending=workspace.listPage('root',page,controller.signal)
  const reason=Error('Stopped by user')
  controller.abort(reason)
  try{await assert.rejects(pending,error=>error===reason)}finally{release()}
})

test('a repeatedly stalled directory does not produce an endless sequence of identical cursors',async()=>{
  let release
  const blocked=new Promise(resolve=>{release=resolve})
  const workspace=mount(async()=>{await blocked;return []})
  try{
    const first=await workspace.listPage('root',page)
    assert.ok(first.truncated && first.nextCursor)
    const retry=await workspace.listPage('root',{...page,cursor:first.nextCursor})
    assert.equal(retry.truncated,true)
    assert.equal(retry.nextCursor,undefined)
    assert.match(retry.reason,/did not advance/)
  }finally{release()}
})
