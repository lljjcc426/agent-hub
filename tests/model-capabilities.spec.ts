import {afterEach, expect, it, vi} from 'vitest'
import {apiOptions, reasoningOverride} from '../src/agent-options.ts'
import {apiBackendDefinition, configuredContextWindow, type ApiDefinition} from '../src/backend-config.ts'
import {configSchema} from '../src/config.ts'
import {catalogReasoning, ModelCapabilityCatalog, openAiReasoningSpec, preferredTeamEffort} from '../src/model-capabilities.ts'
import type {Runtime} from '../src/runtime.ts'

afterEach(() => vi.unstubAllGlobals())

function host(backends: Record<string, unknown>, native?: unknown) {
  return {
    config: configSchema.parse({backends,sources:[{id:'local',kind:'local',cwd:'.',allowedActors:['operator']}]}),
    model: {catalog: async () => native},
  } as Runtime
}

it.each(['openai-chat','openai-responses','gemini','anthropic'])('reads explicit windows for %s without inferring them from a name, URL or output budget',kind=>{
  const model='muse-ember-1.1'
  const connection=apiBackendDefinition.parse({kind,baseUrl:'https://api.meta.ai/v1/',model})
  expect(configuredContextWindow({model},connection)).toBeNull()
  expect(configuredContextWindow({model:'muse-ember-1.0'},connection)).toBeNull()
  expect(configuredContextWindow({model,contextWindowTokens:8192},connection)).toBe(8192)
  const custom=apiBackendDefinition.parse({...connection,compaction:{models:{[model]:{context:65536,output:1024}}}})
  expect(configuredContextWindow({model},custom)).toBe(65536)
  expect(configuredContextWindow({model,contextWindowTokens:32768},custom)).toBe(32768)
  expect(configuredContextWindow({model:'other'},custom)).toBeNull()
  for(const value of [0,-4,1.2,Infinity,Number.MAX_SAFE_INTEGER+1,'65536',false]){
    expect(configuredContextWindow({model,contextWindowTokens:value},connection)).toBeNull()
    expect(configuredContextWindow({model,contextWindowTokens:value},custom)).toBe(65536)
  }
})

it('keeps native configuration separate from generic executor metadata',()=>{
  const sent={parameters:{config:{model_context_window:98765}}}
  expect(configuredContextWindow(sent,{kind:'codex'})).toBe(98765)
  expect(configuredContextWindow(sent)).toBeNull()
  expect(configuredContextWindow({contextWindowTokens:41000})).toBe(41000)
})

it('applies role preferences only for explicitly supported reasoning levels and endpoints',()=>{
  const muse=apiBackendDefinition.parse({kind:'openai-responses',baseUrl:'https://api.meta.ai/v1',model:'muse-ember-1.1'})
  expect(preferredTeamEffort(muse,undefined,'medium')).toBe('medium')
  expect(preferredTeamEffort(muse,muse.model,'high')).toBe('high')
  expect(preferredTeamEffort(muse,muse.model,'ultra')).toBeUndefined()
  expect(preferredTeamEffort(muse,'other','high')).toBeUndefined()
  expect(preferredTeamEffort({...muse,baseUrl:'https://example.org/v1'},muse.model,'high')).toBeUndefined()
  expect(preferredTeamEffort({...muse,parameters:{reasoning:{effort:'low'}}},undefined,'high')).toBeUndefined()
  expect(preferredTeamEffort({...muse,kind:'gemini'},undefined,'high')).toBeUndefined()
})

it('reads native, DeepSeek and Claude levels and distinguishes missing metadata from explicit lack of support', () => {
  expect(catalogReasoning({supportedReasoningEfforts: [
    {reasoningEffort: 'low'}, {reasoningEffort: 'ultra'}, {reasoningEffort: 'private'},
  ], defaultReasoningEffort: 'low'})).toEqual({efforts: ['low','ultra'], defaultEffort: 'low', source: 'catalog'})
  expect(catalogReasoning({effort: {supported_levels: ['low','high','max'], default_level: 'high'}}))
    .toEqual({efforts: ['low','high','max'], defaultEffort: 'high', source: 'catalog'})
  expect(catalogReasoning({capabilities: {effort: {supported: true, low: {supported: true}, max: {supported: false}}}}))
    .toEqual({efforts: ['low'], source: 'catalog'})
  expect(catalogReasoning({capabilities: {effort: {supported: false}}})).toEqual({efforts: [], source: 'catalog'})
  expect(catalogReasoning({supported_parameters: ['reasoning_effort']})).toBeUndefined()
})

it('uses one authenticated catalog per connection and selects by exact model', async () => {
  const config = {kind:'openai-chat', model:'first', headers:{'X-Project':'fixture'}}
  const runtime = host({one:{...config, baseUrl:'https://one.example/v1'}, two:{...config, baseUrl:'https://two.example/v1'}})
  const fetchCatalog = vi.fn(async (url: string) => Response.json({data: [
    {id:'first', supported_reasoning_efforts: url.includes('one.example') ? ['low','max'] : ['medium']},
    {id:'second', supported_reasoning_efforts: ['none']},
    {id:'third'},
    {id:'hidden', hidden:true},
  ]}))
  vi.stubGlobal('fetch', fetchCatalog)
  const service = new ModelCapabilityCatalog()
  const [first, second, third, other] = await Promise.all([
    service.read(runtime,'one','first'), service.read(runtime,'one','second'),
    service.read(runtime,'one','third'), service.read(runtime,'two','first'),
  ])
  expect(fetchCatalog).toHaveBeenCalledTimes(2)
  expect(fetchCatalog).toHaveBeenCalledWith('https://one.example/v1/models', expect.objectContaining({
    headers: expect.objectContaining({'X-Project':'fixture'}), redirect:'error',
  }))
  expect(first).toMatchObject({model:'first',models:['first','second','third'],reasoning:{efforts:['low','max']}})
  expect(second.reasoning.efforts).toEqual(['none'])
  expect(third.reasoning).toEqual({efforts:[],source:'unknown'})
  expect(other.reasoning.efforts).toEqual(['medium'])
})

it('refreshes on demand, shares the refresh and retains the last catalog through a provider failure', async () => {
  const runtime = host({one:{kind:'openai-responses',baseUrl:'https://one.example/v1',model:'first'}})
  const fetchCatalog = vi.fn()
    .mockResolvedValueOnce(Response.json({data:[{id:'first',supported_reasoning_efforts:['low']},{id:'second'}]}))
    .mockResolvedValueOnce(Response.json({data:[{id:'first',supported_reasoning_efforts:['high']},{id:'third'}]}))
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline after connection change'))
  vi.stubGlobal('fetch',fetchCatalog)
  const service = new ModelCapabilityCatalog()
  expect((await service.read(runtime,'one')).models).toEqual(['first','second'])
  const [fresh, shared] = await Promise.all([
    service.read(runtime,'one','first',false,true),service.read(runtime,'one','third',false,true),
  ])
  expect(fresh).toMatchObject({models:['first','third'],reasoning:{efforts:['high']}})
  expect(shared.models).toEqual(fresh.models)
  expect(fetchCatalog).toHaveBeenCalledTimes(2)
  expect(await service.read(runtime,'one',undefined,false,true)).toEqual(fresh)
  const connection = runtime.config.backends.one!
  if (connection.kind !== 'openai-responses') throw Error('Invalid test connection')
  connection.baseUrl = 'https://another.example/v1'
  expect(await service.read(runtime,'one',undefined,false,true)).toMatchObject({
    models:['first'], reasoning:{source:'unknown'}, catalogUnavailable:true,
  })
  expect(fetchCatalog).toHaveBeenCalledTimes(4)
})

it('uses the default model advertised by Codex when no model was configured', async () => {
  const runtime = host({}, {data:[
    {id:'alpha', supportedReasoningEfforts:[{reasoningEffort:'low'}]},
    {id:'native-default', isDefault:true, supportedReasoningEfforts:[{reasoningEffort:'ultra'}]},
  ]})
  runtime.config.model = undefined
  await expect(new ModelCapabilityCatalog().read(runtime,'codex')).resolves.toMatchObject({
    model:'native-default', reasoning:{efforts:['ultra'],source:'catalog'},
  })
})

it('falls back only for the official endpoint and respects an explicit empty catalog declaration', async () => {
  const config = {kind:'openai-responses',model:'gpt-6.1-terra'}
  const runtime = host({
    direct:{...config,baseUrl:'https://api.openai.com/v1'},
    proxy:{...config,baseUrl:'https://compat.example/v1'},
  })
  const fetchCatalog = vi.fn(async () => Response.json({data:[
    {id:'gpt-6.1-terra'},
    {id:'gpt-5.4', supported_reasoning_efforts:[]},
  ]}))
  vi.stubGlobal('fetch', fetchCatalog)
  const service = new ModelCapabilityCatalog()
  await expect(service.read(runtime,'direct')).resolves.toMatchObject({
    reasoning:{efforts:['none','low','medium','high','xhigh','max'],source:'official'},
  })
  await expect(service.read(runtime,'proxy')).resolves.toMatchObject({reasoning:{efforts:[],source:'unknown'}})
  await expect(service.read(runtime,'direct','gpt-5.4')).resolves.toMatchObject({reasoning:{efforts:[],source:'catalog'}})
  expect(fetchCatalog).toHaveBeenCalledTimes(2)
})

it.each(['openai-responses','openai-chat'] as const)('offers the documented GPT-6.2 Sol levels for official %s', async kind => {
  const runtime = host({
    direct:{kind,model:'gpt-6.2-sol',baseUrl:'https://api.openai.com/v1'},
    proxy:{kind,model:'gpt-6.2-sol',baseUrl:'https://custom.example/v1'},
  })
  vi.stubGlobal('fetch',vi.fn(async () => Response.json({data:[{id:'gpt-6.2-sol'}]})))
  const service = new ModelCapabilityCatalog()
  await expect(service.read(runtime,'direct')).resolves.toMatchObject({
    reasoning:{efforts:['low','medium','high','xhigh','max'],source:'official'},
  })
  await expect(service.read(runtime,'proxy')).resolves.toMatchObject({reasoning:{efforts:[],source:'unknown'}})
})

it.each(['openai-responses','openai-chat'] as const)('offers Muse Ember 1.1 levels on Meta’s official %s API', async kind => {
  const model = 'muse-ember-1.1'
  const runtime = host({
    direct:{kind,model,baseUrl:'https://api.meta.ai/v1'},
    proxy:{kind,model,baseUrl:'https://proxy.example/v1'},
  })
  const fetchCatalog = vi.fn(async () => Response.json({data:[{id:model},{id:'unlisted-muse-model'}]}))
  vi.stubGlobal('fetch',fetchCatalog)
  const service = new ModelCapabilityCatalog()
  await expect(service.read(runtime,'direct')).resolves.toMatchObject({
    reasoning:{efforts:['minimal','low','medium','high','xhigh','max'],defaultEffort:'max',source:'official'},
  })
  await expect(service.read(runtime,'direct','unlisted-muse-model')).resolves.toMatchObject({
    reasoning:{efforts:[],source:'unknown'},
  })
  await expect(service.read(runtime,'proxy')).resolves.toMatchObject({
    reasoning:{efforts:[],source:'unknown'},
  })
  fetchCatalog.mockResolvedValueOnce(Response.json({
    data:[{id:model,supported_reasoning_efforts:['medium'],default_reasoning_effort:'medium'}],
  }))
  await expect(service.read(runtime,'direct',model,false,true)).resolves.toMatchObject({
    reasoning:{efforts:['medium'],defaultEffort:'medium',source:'catalog'},
  })
})

it('reads an official Markdown declaration for the exact model and checks Chat Completions compatibility', () => {
  const docs = 'Model ID: `sample-model`\n\nReasoning.effort supports: none (default), low, medium, high and xhigh.\n\nSupported endpoints: responses'
  expect(openAiReasoningSpec(docs,'sample-model')).toEqual({efforts:['none','low','medium','high','xhigh'],defaultEffort:'none',source:'official'})
  expect(openAiReasoningSpec(docs,'sample-model',true)).toBeUndefined()
  expect(openAiReasoningSpec(docs.replace('endpoints: responses','endpoints: responses, chat_completions'),'sample-model',true))
    .toMatchObject({defaultEffort:'none'})
  expect(openAiReasoningSpec(docs,'another-model')).toBeUndefined()
})

it.each([
  ['openai-chat', {reasoning_effort:'high'}, {}],
  ['openai-responses', {reasoning:{effort:'high',summary:'auto'}}, {reasoning:{summary:'auto'}}],
  ['anthropic', {output_config:{effort:'high'}}, {}],
] as const)('omits an inherited %s effort when following the model default', (kind, parameter, remaining) => {
  const definition: ApiDefinition = apiBackendDefinition.parse({kind,baseUrl:'https://fixture.example/v1',model:'sample',parameters:parameter})
  expect(apiOptions(definition,{effort:null}).parameters).toEqual(remaining)
  const override = reasoningOverride(kind,{},'max')
  expect(apiOptions(definition,override).parameters).toMatchObject(override.parameters!)
  expect(apiOptions(definition,{}).parameters).toEqual(parameter)
})

it.each(['openai-chat','openai-responses'] as const)('uses OpenRouter catalog controls and a single nested reasoning parameter on %s', async kind=>{
  const data=[
    {id:'switch',reasoning:{mandatory:false}},
    {id:'required',reasoning:{mandatory:true,supported_efforts:['max','high','low','none'],default_effort:'high'}},
    {id:'budget',reasoning:{mandatory:false,supported_efforts:['high','medium','none'],supports_max_tokens:true}},
    {id:'all',reasoning:{mandatory:true,supported_efforts:null}},
    {id:'plain',supported_parameters:['reasoning']},
  ]
  const fetch=vi.fn(async()=>Response.json({data}))
  vi.stubGlobal('fetch',fetch)
  const baseUrl='https://openrouter.ai/api/v1/',model='switch'
  const runtime=host({router:{kind,baseUrl,model},other:{kind,model,baseUrl:'https://example.com/api/v1'}})
  const catalog=new ModelCapabilityCatalog()
  const options=async(name:string,backend='router')=>(await catalog.read(runtime,backend,name)).reasoning
  expect(await options('switch')).toMatchObject({toggle:true,efforts:['none']})
  expect(await options('required')).toMatchObject({mandatory:true,efforts:['low','high','max'],defaultEffort:'high'})
  expect(await options('budget')).toMatchObject({efforts:['none','medium','high'],supportsMaxTokens:true})
  expect((await options('all')).efforts).toEqual(['minimal','low','medium','high','xhigh','max'])
  expect((await options('plain')).efforts).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect((await options('switch','other')).toggle).toBeUndefined()
  const definition=apiBackendDefinition.parse({kind,baseUrl,model,maxOutputTokens:2048,
    parameters:{reasoning:{max_tokens:128,exclude:true},reasoning_effort:'high'}})
  for(const [selection,expected] of [
    [{effort:null},{}],[{effort:'none'},{enabled:false}],[{effort:'max'},{effort:'max'}],
    [{effort:null,reasoningControl:true},{enabled:true}],[{effort:null,reasoningControl:512},{max_tokens:512}],
  ] as const)expect(apiOptions(definition,selection).parameters).toEqual({reasoning:{exclude:true,...expected}})
  expect(()=>apiOptions(definition,{effort:'high',reasoningControl:512})).toThrow()
  expect(()=>apiOptions(definition,{reasoningControl:2048})).toThrow()
  expect(definition.parameters.reasoning).toMatchObject({max_tokens:128})
})
