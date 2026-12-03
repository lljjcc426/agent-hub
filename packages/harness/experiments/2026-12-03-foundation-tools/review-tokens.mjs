// Fixed review operation: identify both proposed values in each of two assistant proposals.
// Give the baseline the exact second-edit offset, avoiding an artificial sequential file scan.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const [before, after, endpoint, output] = process.argv.slice(2)
const hash = text => createHash('sha256').update(text).digest('hex')
const cases = ['cache','queue'].map((name,i) => {
  const middle=Array.from({length:100},(_,j)=>'unchanged_setting_'+j+' = default').join('\n')
  const original='first = old_'+i+'\n'+middle+'\nlast = old_'+i+'\n'
  const text=original.replace('first = old_'+i,'first = proposed_'+name).replace('last = old_'+i,'last = accepted_'+name)
  return { id:name, original, text, path:name+'.conf' }
})
async function count(content) {
  const res=await fetch(new URL('/tokenize',endpoint),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({content,add_special:false})})
  if(!res.ok)throw Error('Tokenizer request failed: '+res.status)
  return (await res.json()).tokens.length
}
const results={}
for(const [arm,dist] of [['before',before],['after',after]]) {
  const {createArtifactReader,reviewProposal}=await import(pathToFileURL(resolve(dist,'index.js')).href)
  const reader=createArtifactReader(/^(cache|queue)$/,'')
  const calls=[]
  async function read(args) {
    const receipt=reader.read(reader.parse(args),(id,options)=>{
      const f=cases.find(c=>c.id===id)
      return reviewProposal({id,path:f.path,revision:hash(f.text),baseRevision:hash(f.original),text:f.text},options,
        ()=>({text:f.original,revision:hash(f.original)}))
    })
    calls.push({args,receipt,argument_tokens:await count(JSON.stringify(args)),receipt_tokens:await count(JSON.stringify(receipt))})
  }
  await read({ids:cases.map(f=>f.id)})
  const first = JSON.stringify(calls[0].receipt)
  if (!cases.every(f=>first.includes('accepted_'+f.id))) {
    const offset=cases[0].text.lastIndexOf('last = ')
    await read({ids:cases.map(f=>f.id),view:'file',offset,limit:28})
  }
  const visible = calls.map(call=>JSON.stringify(call.receipt)).join('\n')
  if(!cases.every(f=>visible.includes('proposed_'+f.id) && visible.includes('accepted_'+f.id)))throw Error('Incomplete review')
  results[arm]={calls,token_sum:calls.reduce((n,c)=>n+c.argument_tokens+c.receipt_tokens,0)}
}
writeFileSync(output,JSON.stringify({fixture:'two files, two distant edits each',metric:'Qwen GGUF tokens in separate argument and receipt JSON values',...results},null,2)+'\n')
