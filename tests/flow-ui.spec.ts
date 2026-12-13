import {afterEach, expect, it} from 'vitest'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configSchema} from '../src/config.ts'
import {parseNodeEdit, readFlowDocument, sealFlowDocument} from '../src/flow-contract.ts'
import {astToCanvasGraph} from '../src/flow-graph-shared.ts'
import {Runtime} from '../src/runtime.ts'
import {serve} from '../src/server.ts'
import {
  canMoveStepInGraph,
  createBlankWorkflow,
  editedFlow,
  fieldsToSchema,
  getHandleLabels,
  initialGraph,
  insertBlockIntoGraph,
  layoutGraphWithDagre,
  moveStepInGraph,
  newBlock,
  removeNodeFromGraph,
  replaceBlockInGraph,
  safeJsonParse,
  schemaToFields,
} from '../web/chat/workflows/editor.ts'

const roots: string[] = []
const servers: Awaited<ReturnType<typeof serve>>[] = []

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!
    s.server.closeAllConnections()
    await new Promise<void>((resolve) => s.server.close(() => resolve()))
    await s.closeRuntime()
  }
  for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true})
})

it('keeps layout changes verified, downgrades semantic edits and locates invalid edges', () => {
  const doc = sealFlowDocument(
    {
      format: 'roppo-workflow',
      apiVersion: 1,
      id: 'example',
      version: '1.0.0',
      name: 'Example',
      description: '',
      inputs: {type: 'object'},
      outputs: {type: 'integer'},
      requirements: {modelSlots: {}, toolSlots: {}, connectorSlots: {}},
      fixtures: {samples: []},
      execution: {
        limits: {maxWallMs: 1000, maxTotalIterations: 1, maxToolCalls: 0},
        root: {type: 'code', id: 'leaf', source: 'return 1', outputSchema: {type: 'integer'}, usesTools: [], inputBindings: {}},
      },
    },
    true,
  )
  const {nodes, edges} = astToCanvasGraph(doc.execution.root)
  nodes[0]!.position = {x: 40, y: 10}
  const moved = editedFlow(doc, nodes, edges)
  expect(moved.document?.status).toBe('verified')
  expect(moved.layoutChanged).toBe(true)
  expect(moved.semanticChanged).toBe(false)
  expect(Object.keys(moved.document!.meta!.layout!.nodes!)).toEqual(['leaf'])
  expect(readFlowDocument(JSON.stringify(moved.document)).status).toBe('verified')

  const sequence = sealFlowDocument({...doc,execution:{...doc.execution,
    root:{id:'main',type:'sequence',steps:[doc.execution.root]}}},true)
  const initial = initialGraph(sequence)
  expect(editedFlow(sequence, initial.nodes, initial.edges).document?.status).toBe('verified')

  const block = nodes[0]!.data.block!
  if (block.type !== 'code') throw Error('fixture')
  const changed = editedFlow(doc, replaceBlockInGraph(nodes, {...block, source: 'return 2'}), edges)
  expect(changed.document?.status).toBe('draft')
  expect(changed.semanticChanged).toBe(true)

  expect(editedFlow(doc, nodes, [{id: 'cycle', source: 'leaf', target: 'leaf'}]).diagnostics[0]?.edgeId).toBe('cycle')
})

it('opens a blank workflow with no example steps or fixtures and accepts the first step', () => {
  const doc = createBlankWorkflow('blank', '日报')
  expect(doc.execution.root).toEqual({type:'sequence', id:'main', steps:[]})
  expect(doc.fixtures.samples).toEqual([])
  const graph = initialGraph(doc)
  const added = newBlock('code', doc, graph.nodes)
  const next = insertBlockIntoGraph(graph.nodes, graph.edges, added, {})
  expect(editedFlow(doc, next.nodes, next.edges).document?.execution.root).toMatchObject({steps:[{id:added.id}]})
})

function doubleExample(id = 'custom-workflow', name = 'Custom workflow'): ReturnType<typeof createBlankWorkflow> {
  return {
    apiVersion: 1,
    format: 'roppo-workflow',
    id,
    version: '1.0.0',
    name,
    description: 'Editable deterministic workflow.',
    status: 'draft',
    executionDigest: '0'.repeat(64),
    requirements: {modelSlots: {}, toolSlots: {}, connectorSlots: {}},
    inputs: {type: 'object', properties: {value: {type: 'number'}}, required: ['value'], additionalProperties: false},
    outputs: {type: 'object', properties: {result: {type: 'number'}}, required: ['result'], additionalProperties: false},
    execution: {
      limits: {maxWallMs: 30_000, maxTotalIterations: 50, maxToolCalls: 20},
      root: {
        id: 'main',
        type: 'sequence',
        steps: [
          {
            id: 'compute',
            type: 'code',
            source: 'return { result: Number(inputs.value ?? 0) * 2 }',
            usesTools: [],
            inputBindings: {value: {$ref: '$.inputs.value'}},
            outputSchema: {
              type: 'object',
              properties: {result: {type: 'number'}},
              required: ['result'],
              additionalProperties: false,
            },
          },
        ],
      },
    },
    fixtures: {
      samples: [
        {
          id: 'sample_1',
          name: 'Default double sample',
          inputs: {value: 7},
          mockWriteReceipts: {},
          expectedOutputs: {result: 14},
          expectedAssertionsPass: true,
        },
      ],
    },
    provenance: {distilledFrom: 'manual'},
    meta: {},
  }
}

it('splices and removes blocks cleanly while bridging sequential chains and protecting the root node', () => {
  const doc = doubleExample('sample-flow', 'Sample Flow')
  const graph = initialGraph(doc)
  expect(graph.nodes.every((n) => typeof n.position.x === 'number' && typeof n.position.y === 'number')).toBe(true)

  const added = newBlock('code', doc, graph.nodes)
  const inserted = insertBlockIntoGraph(graph.nodes, graph.edges, added, {afterNodeId: 'compute'})
  const afterInsert = editedFlow(doc, inserted.nodes, inserted.edges)
  expect(afterInsert.diagnostics).toEqual([])
  expect(afterInsert.document?.execution.root.type).toBe('sequence')
  if (afterInsert.document?.execution.root.type === 'sequence') {
    expect(afterInsert.document.execution.root.steps.map((s) => s.id)).toEqual(['compute', added.id])
  }

  // Root sequence deletion must be blocked safely.
  const blockRoot = removeNodeFromGraph(inserted.nodes, inserted.edges, 'main')
  expect(blockRoot.removed).toBe(false)

  // Intermediate step removal bridges neighbors back cleanly.
  const removedStep = removeNodeFromGraph(inserted.nodes, inserted.edges, added.id)
  expect(removedStep.removed).toBe(true)
  const afterRemove = editedFlow(doc, removedStep.nodes, removedStep.edges)
  expect(afterRemove.diagnostics).toEqual([])
  if (afterRemove.document?.execution.root.type === 'sequence') {
    expect(afterRemove.document.execution.root.steps.map((s) => s.id)).toEqual(['compute'])
  }

  // Inserting and removing a compound branch region cleans up both its child leaves and its :exit node.
  const branch = newBlock('branch', doc, removedStep.nodes)
  const withBranch = insertBlockIntoGraph(removedStep.nodes, removedStep.edges, branch, {afterNodeId: 'compute'})
  expect(withBranch.nodes.some((n) => n.id === `${branch.id}:exit`)).toBe(true)
  const compiledWithBranch = editedFlow(doc, withBranch.nodes, withBranch.edges)
  expect(compiledWithBranch.diagnostics).toEqual([])
  const strippedBranch = removeNodeFromGraph(withBranch.nodes, withBranch.edges, branch.id)
  expect(strippedBranch.nodes.some((n) => n.id === `${branch.id}:exit`)).toBe(false)
  expect(editedFlow(doc, strippedBranch.nodes, strippedBranch.edges).diagnostics).toEqual([])

  // Reordering steps swaps adjacent blocks cleanly while protecting compound container boundaries.
  const second = newBlock('code', doc, strippedBranch.nodes)
  const twoSteps = insertBlockIntoGraph(strippedBranch.nodes, strippedBranch.edges, second, {afterNodeId: 'compute'})
  expect(canMoveStepInGraph(twoSteps.nodes, twoSteps.edges, second.id, 'up')).toBe(true)
  expect(canMoveStepInGraph(twoSteps.nodes, twoSteps.edges, 'compute', 'up')).toBe(false)
  const movedUp = moveStepInGraph(twoSteps.nodes, twoSteps.edges, second.id, 'up')
  expect(movedUp.moved).toBe(true)
  const reorderedDoc = editedFlow(doc, movedUp.nodes, movedUp.edges)
  expect(reorderedDoc.diagnostics).toEqual([])
  if (reorderedDoc.document?.execution.root.type === 'sequence') {
    expect(reorderedDoc.document.execution.root.steps.map((s) => s.id)).toEqual([second.id, 'compute'])
  }
})

it('provides human-readable port labels, auto-layout, safe JSON parsing, and rejects malformed node edits', () => {
  const doc = doubleExample()
  expect(getHandleLabels(newBlock('tryCatch', doc))).toEqual(['Try', 'Catch'])
  expect(getHandleLabels(newBlock('branch', doc))).toEqual(['Case 1', 'Default'])
  expect(getHandleLabels(newBlock('forEach', doc))).toEqual(['Body'])
  expect(getHandleLabels(newBlock('parallel', doc))).toEqual(['Branch 1', 'Branch 2'])
  expect(safeJsonParse('{bad').ok).toBe(false)
  expect(safeJsonParse('{"a":1}')).toEqual({ok: true, value: {a: 1}})

  const {nodes, edges} = astToCanvasGraph(doc.execution.root)
  const auto = layoutGraphWithDagre(nodes, edges, {nodes: {compute: {x: 999, y: 888}}}, false)
  expect(auto.find((n) => n.id === 'compute')?.position).toEqual({x: 999, y: 888})
  const forced = layoutGraphWithDagre(nodes, edges, {nodes: {compute: {x: 999, y: 888}}}, true)
  expect(forced.find((n) => n.id === 'compute')?.position).not.toEqual({x: 999, y: 888})

  const branch = astToCanvasGraph(newBlock('branch', doc))
  const outputs = branch.edges.filter(edge => edge.source === branch.nodes[0]!.id)
  const arranged = layoutGraphWithDagre(branch.nodes, [...branch.edges].reverse(), undefined, true)
  const y = (port:string) => arranged.find(node => node.id === outputs.find(e => e.sourceHandle === port)!.target)!.position.y
  expect(y('0')).toBeLessThan(y('1'))

  const block = {id: 'calc', type: 'code', source: 'return 1', usesTools: [], inputBindings: {}, outputSchema: {}} as const
  expect(() => parseNodeEdit('calc', 'code', {...block, usesTools: null})).toThrow()
  expect(() => parseNodeEdit('calc', 'code', {...block, id: 'other'})).toThrow()
  const parsedFields = schemaToFields(doc.inputs)
  expect(parsedFields.simple).toBe(true)
  expect(parsedFields.fields).toEqual([{name: 'value', type: 'number', required: true, description: undefined}])
  const rebuilt = fieldsToSchema([...parsedFields.fields, {name: 'note', type: 'string', required: false}])
  expect((rebuilt.properties as Record<string, unknown>).note).toEqual({type: 'string'})
  expect(rebuilt.required).toEqual(['value'])
})

it('completes the full Flows UI HTTP lifecycle: save, export, import unbound, fixture dry-run, bind, debug step and edit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roppo-flow-ui-http-'))
  roots.push(root)
  const cfg = configSchema.parse({
    stateDir: join(root, 'state'),
    port: 0,
    acceptMode: 'auto',
    work: {sandboxDriver: 'disabled', autoRecover: false},
    execution: {router: {mode: 'host'}},
    sources: [{id: 'local', kind: 'local', cwd: root, allowedActors: ['alice']}],
  })
  const host = await serve(new Runtime(cfg))
  servers.push(host)
  const headers = {
    authorization: 'Bearer ' + readFileSync(host.tokenPath, 'utf8').trim(),
    'content-type': 'application/json',
  }
  const req = async <T,>(path: string, body?: unknown): Promise<{status: number; data: T}> => {
    const res = await fetch(host.url + '/api/flows' + path, {
      headers,
      ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}),
    })
    return {status: res.status, data: (await res.json()) as T}
  }

  const readRevision = async () => (await req<{revision: number}>('/revision')).data.revision
  const revision = await readRevision()
  const blank = doubleExample('ui-e2e', 'UI E2E Flow')
  const saved = await req<typeof blank>('/save', {raw: JSON.stringify(blank)})
  expect(saved.status).toBe(200)
  expect(saved.data.status).toBe('draft')
  expect(await readRevision()).toBeGreaterThan(revision)

  const trial = structuredClone(blank)
  const trialRoot = trial.execution.root
  if (trialRoot.type !== 'sequence' || trialRoot.steps[0]?.type !== 'code') throw Error('fixture')
  trialRoot.steps[0].source = 'return {result: 21}'
  const previewRun = await req<{run:{output:unknown}}>('/ui-e2e/verify', {inputs:{value:7},draft:JSON.stringify(trial)})
  expect(previewRun.data.run.output).toEqual({result:21})
  expect((await req<typeof blank>('/ui-e2e')).data).toEqual(saved.data)

  const srcBad = await req<{error?: {line: number; message: string}}>('/validate/source', {source: 'return ('})
  expect(srcBad.data.error?.line).toBe(1)

  const exported = await req<string>('/ui-e2e/export')
  expect(exported.status).toBe(200)
  const preview = await req<{document: typeof blank; risks: string[]}>('/import/preview', {raw: exported.data})
  expect(preview.data.risks).toContain('unverified_draft')

  const imported = await req<{bindingState: string}>('/import', {raw: exported.data, requestId: 'imp-1'})
  expect(imported.data.bindingState).toBe('unbound')

  const blockedLive = await req<{code: string}>('/ui-e2e/run', {inputs: {value: 7}})
  expect(blockedLive.status).toBe(403)
  expect(blockedLive.data.code).toBe('binding_required')

  const dryRun = await req<{state: string; output: unknown}>('/ui-e2e/dry-run', {})
  expect(dryRun.data.state).toBe('passed')
  expect(dryRun.data.output).toEqual({result: 14})

  const bound = await req<{bindingState: string}>('/ui-e2e/bind', {
    requestId: 'bind-1',
    bindings: {modelBindings: {}, toolBindings: {}, connectorBindings: {}},
  })
  expect(bound.data.bindingState).toBe('active')

  const debugRun = await req<{runId: string; state: string}>('/ui-e2e/run', {inputs: {value: 7}, debug: true})
  expect(debugRun.data.state).toBe('paused')

  const resumed = await req<{state: string; output: unknown}>(`/runs/${debugRun.data.runId}/resume`, {})
  expect(resumed.data.state).toBe('passed')
  expect(resumed.data.output).toEqual({result: 14})

  const validatedNode = await req('/validate/node', {
    nodeId: 'compute',
    nodeType: 'code',
    value: {
      id: 'compute',
      type: 'code',
      source: 'return { result: Number(inputs.value ?? 0) * 3 }',
      usesTools: [],
      inputBindings: {value: {$ref: '$.inputs.value'}},
      outputSchema: {
        type: 'object',
        properties: {result: {type: 'number'}},
        required: ['result'],
        additionalProperties: false,
      },
    },
  })
  expect(validatedNode.status).toBe(200)
  const verified = await req<{verified: boolean; document: typeof blank; run: {state: string; output: unknown}}>('/ui-e2e/verify', {
    inputs: {value: 7},
  })
  expect(verified.status).toBe(200)
  expect(verified.data.verified).toBe(true)
  expect(verified.data.document.status).toBe('verified')
  expect(verified.data.run.output).toEqual({result: 14})

  const renamed = await req<typeof blank>('/ui-e2e/rename', {name: 'Renamed'})
  expect(renamed.data.name).toBe('Renamed')
  expect(renamed.data.status).toBe('verified')
  expect(renamed.data.executionDigest).toBe(saved.data.executionDigest)
  const beforeDelete = await readRevision()
  expect((await req('/ui-e2e/delete', {})).status).toBe(200)
  expect(await readRevision()).toBeGreaterThan(beforeDelete)
  expect((await req<{id:string}[]>('')).data.some(item=>item.id==='ui-e2e')).toBe(false)

})

it('preserves canvas notes without changing execution identity', () => {
  const doc = sealFlowDocument(createBlankWorkflow(), true)
  const note = {x:120, y:80, text:'Confirm the input first'}
  const annotated = readFlowDocument(JSON.stringify({...doc, meta:{notes:{note_a:note}}}))
  expect(annotated.meta?.notes?.note_a).toEqual(note)
  expect(annotated.executionDigest).toBe(doc.executionDigest)
})

it('executes canvas transformation presets in the workflow sandbox', async () => {
  const {runFlowCodeNode} = await import('../src/code-mode.ts')
  const doc = createBlankWorkflow()
  const cases = [
    {kind: 'list', inputs: {items: [7,3,9,2], filter: 2, operator: 'gt', nth: 2, order: 'descending', limit: 1}, expected: {result:[3],first_record:3,last_record:3}},
    {kind: 'list', inputs: {items: [], order:'descending'}, expected: {result:[],first_record:null,last_record:null}},
    {kind: 'aggregate', inputs: {groups:{left:[null,false,true],right:[null,0,1]}}, expected:{left:false,right:0}},
    {kind: 'text', inputs: {value: ' a ', operation: 'trim'}, expected: 'a'},
    {kind: 'extract', inputs: {value: {rows: [{count: 3}]}, path: 'rows.0.count'}, expected: 3},
  ] as const
  for (const item of cases) {
    const block = newBlock(item.kind, doc)
    if (block.type !== 'code') throw Error('Expected a sandboxed step')
    const result = await runFlowCodeNode({
      source: block.source, inputs: item.inputs, tools: [], invoke: async () => { throw Error('Unexpected tool call') },
      maxToolCalls: 0, timeoutMs: 1000, maxOutputBytes: 1024,
    })
    expect(result.output).toEqual(item.expected)
  }
})
