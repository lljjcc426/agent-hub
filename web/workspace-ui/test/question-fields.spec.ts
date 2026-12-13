import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { QuestionFields, updateDraft } from '../src/components/QuestionFields.tsx'
import type { FormView } from '../../../packages/harness/src/runtime/form.ts'

function render(form:FormView) {
  return renderToStaticMarkup(createElement(QuestionFields, {
    form, title:'如何交付？', onAnswer:async()=>{}, renderDetails:text=>text,
  }))
}

const options=[{id:'a',label:'PDF'},{id:'b',label:'网页'}]
const form:FormView={
  fields:[{id:'format',type:'single',label:'文件格式',options},
    {id:'extras',type:'multi',label:'附加材料',options:[{id:'source',label:'源文件'},{id:'chart',label:'图表'}]},
    {id:'count',type:'number',label:'份数'},
    {id:'note',type:'text',optional:true,label:'备注'}],
  submitLabel:'按此交付',
}

it('renders the supplied fields and no implicit report, version, workflow or preselected option',()=>{
  const html=render(form)
  expect(html).toContain('如何交付？')
  expect(html).toContain('按此交付')
  expect(html).toContain('type="number"')
  expect(html).toContain('<textarea')
  expect(html.match(/type="radio"/g)).toHaveLength(2)
  expect(html.match(/role="checkbox"/g)).toHaveLength(2)
  expect(html).not.toMatch(/aria-expanded|checked=""|SENSOR|选题|计划|修改意见|停止|实验|任务表/)
})

it('displays a collapsed disclosure and additional actions only when supplied',()=>{
  const html=render({...form,details:{title:'交付说明',text:'hello'},stopLabel:'放弃本次',unavailable:'选择已失效'})
  expect(html).toContain('aria-expanded="false"')
  expect(html).toContain('交付说明')
  expect(html).toContain('放弃本次')
  expect(html).toContain('选择已失效')
  expect(html).not.toContain('按此交付')
})

it('clears only choices invalidated by a changed dependency',()=>{
  const fields:FormView['fields']=[form.fields[0]!,{id:'quality',label:'清晰度',type:'single',options:[
    {id:'print',label:'印刷',requires:{field:'format',values:['a']}},
    {id:'screen',label:'屏幕'},
  ]}]
  expect(updateDraft(fields,{format:'a',quality:'print',note:'draft'},'format','b')).toEqual({format:'b',note:'draft'})
  expect(updateDraft(fields,{format:'a',quality:'screen'},'format','b').quality).toBe('screen')
})
