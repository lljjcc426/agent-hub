import type {CatalogKind} from './node-catalog.ts'
import type {FlowBlock} from '../../../src/flow-contract.ts'

// These presets export as ordinary sandboxed code steps so imported files need no UI runtime.
export const transforms = {
  text: {
    en:'Text processing',zh:'文本处理',field:'text',initial:'',source:`const value = typeof inputs.value === 'string' ? inputs.value : JSON.stringify(inputs.value)
switch (inputs.operation) {
  case 'suffix': return value + inputs.text
  case 'trim': return value.trim()
  case 'upper': return value.toUpperCase()
  case 'lower': return value.toLowerCase()
  default: return inputs.text + value
}`,
  },
  template: {
    en:'Text template',zh:'文本模板',field:'template',initial:'{{input}}',source:`const value = typeof inputs.value === 'string' ? inputs.value : JSON.stringify(inputs.value)
return inputs.template.replaceAll('{{input}}', () => value)`,
  },
  extract: {
    en:'Field extraction',zh:'字段提取',field:'path',initial:'result',source:`let value = inputs.value
for (const key of inputs.path.split('.')) {
  if (value == null || !Object.hasOwn(value, key)) throw Error('Missing field: ' + key)
  value = value[key]
}
return value`,
  },
} as const
export type Transform = keyof typeof transforms
export type StepKind = FlowBlock['type'] | Transform | CatalogKind
export function transformKind(block:FlowBlock) {
  if(block.type === 'code') return (Object.keys(transforms) as Transform[]).find(kind => transforms[kind].source === block.source)
}
export function isTransform(kind:StepKind):kind is Transform { return Object.hasOwn(transforms,kind) }

export function nodeKind(block:FlowBlock):StepKind {
  if ('variant' in block && block.variant) return block.variant
  if (block.type === 'forEach' && block.until) return 'loop'
  return transformKind(block) ?? block.type
}
