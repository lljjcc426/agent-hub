import {expect, it} from 'vitest'
import {computeFlowExecutionDigest, readFlowDocument, sealFlowDocument} from '../src/flow-contract.ts'

const body = {
  apiVersion: 1, format: 'roppo-workflow', id: 'summarize', version: '1.0.0',
  name: 'Summary', description: 'Produce a local summary',
  requirements: {modelSlots: {}, toolSlots: {}, connectorSlots: {}},
  inputs: {type: 'object'}, outputs: {type: 'object'},
  execution: {
    limits: {maxWallMs: 500, maxTotalIterations: 5, maxToolCalls: 0},
    root: {type: 'code', id: 'report', source: 'return inputs', usesTools: [], inputBindings: {}, outputSchema: {type: 'object'}},
  },
  fixtures: {samples: []},
}

it('seals execution independently of layout', () => {
  const doc = sealFlowDocument(body, true)
  const moved = {...doc, meta: {layout: {nodes: {report: {x: 5, y: -3}}}}}
  expect(computeFlowExecutionDigest(moved)).toBe(doc.executionDigest)
  expect(readFlowDocument(JSON.stringify(moved))).toEqual(moved)
  const raw = JSON.stringify(doc).replace('return inputs', 'return {}')
  expect(() => readFlowDocument(raw)).toThrow(/digest/i)
})

it.each([
  [' '.repeat(512001), /size/i],
  ['['.repeat(25) + ']'.repeat(25), /depth/i],
  ['{"a":1,"a":2}', /duplicate/i],
  ['{/* comment */}', /json/i],
  ['{"a":1,}', /json/i],
])('rejects malformed input %#', (raw, error) => {
  expect(() => readFlowDocument(raw)).toThrow(error as RegExp)
})

it.each(['sk-', 'ghp_'])('scans decoded credential prefixes %s', prefix => {
  const raw = JSON.stringify(sealFlowDocument(body, true))
    .replace('Produce a local summary', '\\u00' + prefix.charCodeAt(0).toString(16) + prefix.slice(1) + 'a'.repeat(32))
  expect(() => readFlowDocument(raw)).toThrow(/secret/i)
})

it.each([{workerId: 'local'}, {type: 'unbounded'}])('rejects unknown node fields and kinds', change => {
  const doc = sealFlowDocument(body, false)
  expect(() => readFlowDocument(JSON.stringify({...doc, execution: {
    ...doc.execution, root: {...doc.execution.root, ...change},
  }}))).toThrow()
})
