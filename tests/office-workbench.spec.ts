import { createToolSchemaCompiler, type JsonObject } from '#roppo-harness'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { officeContract, officeKinds } from '../src/connected-apps/office-operations.ts'
import { staticWordHtml } from '../src/connected-apps/word-preview.ts'

it('publishes usable Office edit schemas for all three connectors', () => {
  const compile = createToolSchemaCompiler()
  const format = { font:'宋体', fontSize:18, color:'#22AaFF', bold:true }
  const inputs = {
    word: [
      { target:'/body/p[5]/r[1]', oldText:'before', newText:'after' },
      { target:'/body/p[7]/r[1]', kind:'format', format },
      { target:'/body/tbl[1]/tr[2]', kind:'delete_row' },
      { target:'/body/p[40]/r[1]/drawing[1]', kind:'delete_image' },
      { target:'/body/p[42]', kind:'insert_image', imagePath:'/tmp/workflow.png', description:'Workflow', widthMm:125 },
      { target:'/body/p[43]', kind:'insert_table', rows:[['Step','Owner'],['Review','Office']] },
    ],
    excel: [
      { target:'/预算/B3', kind:'set_value', value:42 },
      { target:'/预算/C3', kind:'set_formula', formula:'=B3*2' },
      { target:'/预算/D3', kind:'format', format:{ ...format, numberFormat:'0.00' } },
    ],
    powerpoint: [
      { target:'/slide[2]/shape[@id=2345]', kind:'replace_text', oldText:'before', newText:'after' },
      { target:'/slide[2]/picture[1]', kind:'delete_element' },
    ],
  }
  for (const kind of officeKinds) {
    const schema = officeContract(kind).edit
    const good = { attachmentId:crypto.randomUUID(), revision:'a'.repeat(64), edits:inputs[kind] }
    const accepts = compile(z.toJSONSchema(schema, { target:'draft-7', io:'input' }) as JsonObject)
    expect(accepts(good)).toBe(true)
    expect(schema.safeParse(good).success).toBe(true)
    expect(accepts({ ...good, edits:[{ ...inputs[kind][0], target:'../../unrelated' }] })).toBe(false)
  }
})

it('keeps OfficeCLI pagination and isolates preview scripts, links, and model text', () => {
  const marker = 'd'.repeat(32)
  const source = '<html><head><meta http-equiv="Content-Security-Policy" content="script-src \'nonce-' + marker + '\'">' +
    '</head><body><p onmouseover="injected()" data-path="/body/p[1]">old</p>' +
    '<script nonce="' + marker + '">function _wordInit(){const layoutMarker = true}</script>' +
    '<script>injected()</script><iframe src="https://example.invalid"></iframe>' +
    '<img src="https://example.invalid/test"><a href="https://example.invalid">link</a></body></html>'
  const { content, policy } = staticWordHtml(source, {
    key:'a'.repeat(64), attachmentId:crypto.randomUUID(), revision:'b'.repeat(64), startedAt:1,
    name:'report.docx', phase:'applying', edits:[
      { target:'/body/p[1]/r[1]', oldText:'old', newText:'</script><svg onload="injected()">' },
    ],
  }, true)
  expect(content).toContain('layoutMarker')
  expect(content).toContain('\\u003c/script\\u003e')
  expect(content).not.toContain('onmouseover=')
  expect(content).not.toContain('<iframe')
  expect(content).not.toContain('<script>injected()')
  expect(content).not.toContain('https://example.invalid')
  expect(content.match(/<script nonce=/g)).toHaveLength(2)
  expect(policy).toMatch(/default-src 'none'.*script-src 'nonce-[a-f0-9]{32}'/)
})
