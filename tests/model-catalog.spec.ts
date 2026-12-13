import {afterEach, expect, it, vi} from 'vitest'
import {apiModelCatalog,catalogModelImages,catalogModelWindow, selectableModelIds, subscriptionModelMetadata} from '../src/backends/model-catalog.ts'
import {catalogReasoning} from '../src/model-capabilities.ts'

afterEach(() => vi.unstubAllGlobals())

it('enables compaction only for the selected model with valid token limits',()=>{
 const rows=[{id:'router',context_length:8192,top_provider:{max_completion_tokens:1024}},{id:'worker',limit:{context:32768,output:4096}},
  {id:'unknown',context_window:65536},{id:'invalid',context_window:1024,max_output_tokens:2048}]
 expect(catalogModelWindow(rows,'router')).toEqual({context:8192,output:1024})
 expect(catalogModelWindow(rows,'worker')).toEqual({context:32768,output:4096})
 for(const id of ['unknown','invalid','other'])expect(catalogModelWindow(rows,id)).toBeUndefined()
})

it('reads a context-only catalog entry for display without fabricating output limits',()=>{
 const rows=[{id:'chat',context_window:100000,max_context_window:500000},{model:'proxy',context_length:96000},
  {name:'models/text',inputTokenLimit:24576},{slug:'custom',limit:{context:33000}},
  {id:'maximum',max_context_window:123456},{id:'invalid',context_window:64,max_output_tokens:100},
  {id:'fraction',context_window:4.2}]
 for(const [model,value] of Object.entries({chat:100000,proxy:96000,text:24576,custom:33000})){
   expect(catalogModelWindow(rows,model,{allowContextOnly:true})?.context).toBe(value)
   expect(catalogModelWindow(rows,model)).toBeUndefined()
 }
 for(const model of ['unknown','maximum','invalid','fraction'])expect(catalogModelWindow(rows,model,{allowContextOnly:true})?.context).toBeUndefined()
})

it('checks image input on the selected model only and treats missing or malformed metadata as unknown',()=>{
 const rows=[
  {model:'one',inference_metadata:{request_modality:['Text','Image']}},
  {id:'two',architecture:{input_modalities:['text'],output_modalities:['image']}},
  {slug:'three',input_modalities:['IMAGE']},{id:'four',input_modalities:[]},
  {id:'five',input_modalities:['text',null]},{id:'six',input_modalities:['']},
 ]
 for(const id of ['one','three'])expect(catalogModelImages(rows,id)).toBe(true)
 expect(catalogModelImages(rows,'two')).toBe(false)
 for(const id of ['four','five','six','unknown'])expect(catalogModelImages(rows,id)).toBeUndefined()
})

it('reads default windows and image input for each subscription model independently',()=>{
 const rows=[{slug:'sol',context_window:500000,max_context_window:872000,input_modalities:['text','image']},
  {id:'other',context_window:32000,input_modalities:['text']},
  {slug:'no-default',max_context_window:1000000,input_modalities:['image']},
  {slug:'invalid',context_window:-1,input_modalities:['image',null]}]
 expect(subscriptionModelMetadata(rows,'sol')).toEqual({context:500000,images:true})
 expect(subscriptionModelMetadata(rows,'other')).toEqual({context:32000,images:false})
 expect(subscriptionModelMetadata(rows,'no-default')).toEqual({context:undefined,images:true})
 expect(catalogModelWindow(rows,'sol')).toBeUndefined()
 for(const id of ['invalid','unknown'])expect(subscriptionModelMetadata(rows,id)).toEqual({context:undefined,images:undefined})
})

it.each([
  ['openai-responses','https://api.openai.com/v1','https://api.openai.com/v1/models','authorization','Bearer fixture-key'],
  ['openai-chat','https://api.deepseek.com','https://api.deepseek.com/models','authorization','Bearer fixture-key'],
  ['anthropic','https://api.deepseek.com/anthropic','https://api.deepseek.com/models','authorization','Bearer fixture-key'],
  ['anthropic','https://api.anthropic.com/v1','https://api.anthropic.com/v1/models?limit=1000','x-api-key','fixture-key'],
  ['openai-chat','https://generativelanguage.googleapis.com/v1beta/openai/','https://generativelanguage.googleapis.com/v1beta/openai/models','authorization','Bearer fixture-key'],
  ['openai-chat','https://api.moonshot.cn/v1','https://api.moonshot.cn/v1/models','authorization','Bearer fixture-key'],
  ['openai-chat','https://api.groq.com/openai/v1','https://api.groq.com/openai/v1/models','authorization','Bearer fixture-key'],
  ['openai-chat','https://openrouter.ai/api/v1','https://openrouter.ai/api/v1/models/user','authorization','Bearer fixture-key'],
  ['openai-chat','https://api.x.ai/v1','https://api.x.ai/v1/language-models','authorization','Bearer fixture-key'],
] as const)('reads %s models from the documented catalog on %s', async (kind, baseUrl, url, header, value) => {
  const rows=[{id:'test-text'}], fetchModelList=vi.fn(async () => Response.json({data:rows}))
  vi.stubGlobal('fetch',fetchModelList)
  await expect(apiModelCatalog({kind,baseUrl},'fixture-key')).resolves.toEqual(rows)
  expect(fetchModelList).toHaveBeenCalledExactlyOnceWith(url,expect.objectContaining({
    headers:expect.objectContaining({[header]:value,...(url.includes('api.anthropic.com')?{'anthropic-version':'2023-06-01'}:{})}),
    redirect:'error',
  }))
})

it('pages the native Gemini catalog and selects text generation models with their advertised limits',async()=>{
 const endpoint={kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta'} as const
 const reader=vi.fn(async(input:string)=>{
  const url=new URL(input)
  expect(url.searchParams.get('pageSize')).toBe('1000')
  return Response.json(url.searchParams.get('pageToken')==='second'
   ?{models:[{name:'models/text',inputTokenLimit:8192,outputTokenLimit:1024,supportedGenerationMethods:['generateContent']}]}
   :{models:[{name:'models/vectors',supportedGenerationMethods:['embedContent']}],nextPageToken:'second'})
 })
 vi.stubGlobal('fetch',reader)
 const rows=await apiModelCatalog(endpoint,'fixture')
 expect(reader).toHaveBeenCalledTimes(2)
 expect(selectableModelIds(rows,endpoint)).toEqual(['text'])
 expect(catalogModelWindow(rows,'text')).toEqual({context:8192,output:1024})
})

it('reads text-generation pages from the Bailian workspace for the same credential', async () => {
  const base='https://workspace.cn-beijing.maas.aliyuncs.com'
  const fetchModelList=vi.fn(async (input:string) => {
    const request=new URL(input), page=Number(request.searchParams.get('page_no'))
    expect(request.origin).toBe(base)
    expect(request.pathname).toBe('/api/v1/models')
    expect(request.searchParams.get('capabilities')).toBe('TG')
    const inference_metadata={request_modality:['Text','Image'],response_modality:['Text']}
    return Response.json({output:{models:[{model:'qwen-fixture-'+page,inference_metadata}],total:101,page_size:100}})
  })
  vi.stubGlobal('fetch',fetchModelList)
  const endpoint={kind:'anthropic',baseUrl:base+'/apps/anthropic'} as const
  expect(selectableModelIds(await apiModelCatalog(endpoint,'fixture-key'),endpoint)).toEqual(['qwen-fixture-1','qwen-fixture-2'])
  expect(fetchModelList).toHaveBeenCalledTimes(2)
  expect(fetchModelList).toHaveBeenCalledWith(expect.stringContaining('page_no=2'),expect.objectContaining({
    headers:expect.objectContaining({authorization:'Bearer fixture-key'}),
  }))
})

it('filters models that are known to be incompatible and retains unclassified custom models', () => {
  const rows=[
    {id:'work'}, {id:'work'}, {id:'quiet',hidden:true}, {id:'inactive',active:false},
    {id:'imagine',architecture:{input_modalities:['text'],output_modalities:['image']}},
    {id:'embed',capabilities:{completion_chat:false}},
    {id:'audio',input_modalities:['audio']},
    {id:'responses-only',supported_endpoints:['responses']},
    {id:'gpt-image-fixture'}, {id:'text-embedding-fixture'}, {id:'whisper-fixture'},
  ]
  expect(selectableModelIds(rows,{kind:'openai-chat',baseUrl:'https://api.openai.com/v1'})).toEqual(['work'])
  expect(selectableModelIds(rows,{kind:'openai-chat',baseUrl:'https://custom.example/v1'})).toEqual([
    'work','gpt-image-fixture','text-embedding-fixture','whisper-fixture',
  ])
  expect(catalogReasoning({capabilities:{reasoning_effort:['low','high'],default_reasoning_effort:'high'}}))
    .toEqual({source:'catalog',efforts:['low','high'],defaultEffort:'high'})
})
