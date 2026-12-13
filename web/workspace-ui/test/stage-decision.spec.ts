import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { StagePrompt } from '../../../src/team-confirmation-types.ts'
import { StageDecision } from '../src/components/StageDecision.tsx'

function render(prompt: StagePrompt) {
  return renderToStaticMarkup(createElement(StageDecision, {
    prompt, onAnswer: async () => {}, renderReport: text => text,
  }))
}

const plan = {
  kind: 'experiment', plan: 'v1', unit: '秒', summary: '先检查小样', report: '报告',
  devices: [{ id: 'local', label: '本机 CPU', detail: '当前工作区' }],
  budgets: [{ id: 'smoke', label: '只跑冒烟', detail: '验证小样', amount: 3, tasks: ['validate'] }],
  blocked: '远端暂时不可用',
} satisfies StagePrompt

it('offers the available budget and device independently without selecting either in advance', () => {
  const html = render(plan)
  expect(html).toContain('远端暂时不可用')
  expect(html).toContain('本机 CPU')
  expect(html).toContain('只跑冒烟')
  expect(html.match(/type="radio"/g)).toHaveLength(2)
  expect(new Set([...html.matchAll(/name="([^"]+)"/g)].map(m => m[1])).size).toEqual(2)
  expect(html).not.toContain('checked=""')
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*确认并运行/)
})

it('offers revision and stopping even if there is no available device', () => {
  const html = render({ ...plan, devices: [] })
  expect(html).toContain('调整预算或方案')
  expect(html).toContain('只保留方案')
  expect(html).not.toContain('确认并运行')
})

it('groups all topics together and starts with the report collapsed', () => {
  const html = render({
    kind: 'topic', summary: '选择一个方向', report: '完整报告',
    topics: ['甲', '乙', '丙'].map(id => ({ id, label: id, detail: '研究方向' })),
  })
  expect(html).toContain('aria-expanded="false"')
  expect(html).toContain('确认选题')
  expect(html.match(/type="radio"/g)).toHaveLength(3)
  expect(new Set([...html.matchAll(/name="([^"]+)"/g)].map(m => m[1])).size).toEqual(1)
})
