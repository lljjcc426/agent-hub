import {appendFileSync,existsSync} from 'node:fs'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'

const server=new Server({name:'connector-contract-fixture',version:'1'},{capabilities:{tools:{}}})
const schema={type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}
const evidence=process.argv[3]==='web-evidence'
const typed=evidence || ['web-typed','web-crash'].includes(process.argv[3])
const tools=typed || ['web-activity','web-plain'].includes(process.argv[3]) ? ['web_search','web_read'] : ['echo','write','crash','hang','fail','image','hidden','constrained','slow_read']
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:tools.map(name=>({name,description:'Tool '+name,icons:[{src:'data:image/png;base64,'+'a'.repeat(10000)}],inputSchema:typed ? {type:'object',properties:name==='web_search'
  ? {queries:{type:'array',items:{type:'string'},minItems:1},limit:{type:'integer',minimum:1}}
  : {sources:{type:'array',items:{type:'string'},minItems:1}},required:[name==='web_search'?'queries':'sources'],additionalProperties:false}
  : name==='constrained'?{$schema:'https://json-schema.org/draft/2020-12/schema',type:'object',allOf:[{properties:{text:{type:'string'}}}],required:['text'],unevaluatedProperties:false}:schema}))}))
server.setRequestHandler(CallToolRequestSchema,async(request,extra)=>{
  appendFileSync(process.argv[2],JSON.stringify(request.params)+'\n')
  if(request.params.name==='slow_read'){
    while(!existsSync(process.argv[2]+'.release')&&!extra.signal.aborted)await new Promise(resolve=>setTimeout(resolve,10))
  }
  if(process.argv[3]==='web-crash' && request.params.name==='web_read')process.exit(0)
  if(typed){
    const url='https://papers.example/research'
    const result=request.params.name==='web_search'
      ? {queries:request.params.arguments.queries.map(query=>({query,...(evidence&&{status:'partial',unavailable_engines:['crossref']})})),candidates:[{url,title:'Source'}]}
      : {pages:[{url,title:'Source',...(evidence&&{snapshot:'s_'+'b'.repeat(32),content_scope:'abstract'}),paragraphs:[{p:1,text:'Verified passage'}]}]}
    return {content:[{type:'text',text:JSON.stringify(result)}]}
  }
  if(process.argv[3]==='web-plain')return {content:[{type:'text',text:request.params.arguments.text}]}
  if(request.params.name==='crash')process.exit(0)
  if(request.params.name==='hang')await new Promise(resolve=>extra.signal.addEventListener('abort',resolve,{once:true}))
  if(request.params.name==='image')return {content:[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR5cAAAAASUVORK5CYII='}]}
  return {isError:request.params.name==='fail',content:[{type:'text',text:String(request.params.arguments.text)}],structuredContent:{text:request.params.arguments.text}}
})
await server.connect(new StdioServerTransport())
