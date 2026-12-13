import {it,expect,vi} from 'vitest'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as XLSX from 'xlsx'
import {runFlowCodeNode} from '../src/code-mode.ts'
import {evaluateFlowAssertions} from '../src/flow-assertions.ts'
const options={inputs:{value:4},tools:[],invoke:vi.fn(),maxToolCalls:10,timeoutMs:300,maxOutputBytes:1024}
it('reads frozen inputs and returns structured data',async()=>{
  expect((await runFlowCodeNode({...options,source:'return [inputs.value, Object.isFrozen(inputs)]'})).output).toEqual([4,true])
})
it('parses URLs and rewrites query entries inside workflow code',async()=>{
  const source=`const url=parseUrl(inputs.raw)
  if(!url || url.protocol!=='https:')return null
  return parseUrl(url.href,url.entries.filter(([key])=>!key.startsWith('utm_'))).href`
  expect((await runFlowCodeNode({...options,source,inputs:{raw:'https://example.org/?tag=a&utm_source=x&tag=b#top'}})).output)
    .toBe('https://example.org/?tag=a&tag=b#top')
  expect((await runFlowCodeNode({...options,source,inputs:{raw:'invalid URL'}})).output).toBeNull()
  await expect(runFlowCodeNode({...options,source:'throw new Error("missing field")'})).rejects.toThrow('missing field')
})
it('rejects undeclared calls without dispatch',async()=>{
  await expect(runFlowCodeNode({...options,source:'return await tools.github_write({})'})).rejects.toThrow()
  expect(options.invoke).not.toHaveBeenCalled()
})
it('interrupts compute loops',async()=>{
  await expect(runFlowCodeNode({...options,source:'while(true){}',timeoutMs:50})).rejects.toThrow()
})
it('checks predicates and workspace files',()=>{
  const result=evaluateFlowAssertions([{op:'lte',args:[{$ref:'$.outputs.score'},10]},{kind:'file_exists',path:'package.json'}],
    {outputs:{score:11},cwd:process.cwd()})
  expect(result.failures).toHaveLength(1)
  expect(result.passed).toBe(false)
})
it('checks spreadsheet evidence including the requested range total',()=>{
  const cwd=mkdtempSync(join(tmpdir(),'flow-sheet-'))
  try{
    const book=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[1],[2],[3]]),'Total')
    writeFileSync(join(cwd,'sales.xlsx'),XLSX.write(book,{type:'buffer',bookType:'xlsx'}))
    expect(evaluateFlowAssertions([{kind:'xlsx_cell_equals',path:'sales.xlsx',sheet:'Total',cell:'A3',
      expected:3,sumRange:'A1:A2'}],{cwd}).passed).toBe(true)
  }finally{rmSync(cwd,{recursive:true,force:true})}
})
it('admits independent reads concurrently and waits for them before a write',async()=>{
  const tools=['github_read','send'].map(name=>({type:'function' as const,name,description:name,inputSchema:{type:'object'}}))
  let active=0,peak=0
  const {receipts}=await runFlowCodeNode({...options,tools,maxToolCalls:11,timeoutMs:2000,
    source:'return (await Promise.all([...Array.from({length:10},()=>tools.github_read({})),tools.send({})])).length',
    invoke:async(name)=>{
      if(name==='github_read'){
        peak=Math.max(peak,++active)
        await new Promise(resolve=>setTimeout(resolve,5))
        active--
      }else expect(active).toBe(0)
      return {success:true,contentItems:[]}
    }})
  expect(peak).toBe(10)
  expect(receipts).toHaveLength(11)
})
