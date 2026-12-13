import { expect, it } from 'vitest'
import { workspaceLayout } from '../src/workspace-layout.ts'

const defaults = {
  desktopLeft: true, desktopRight: true, rightMaximized: false, drawer: null, leftWidth: 272,
}

it('leaves the chat mounted full width and opens only the requested drawer on a narrow screen', () => {
  for (const viewportWidth of [320, 390, 768, 955]) {
    for (const drawer of [null, 'left', 'right'] as const) {
      const layout = workspaceLayout({ ...defaults, viewportWidth, drawer, rightMaximized: true, rightWidth: 800 })
      expect(layout).toMatchObject({
        compact: true,
        chatHidden: false,
        leftSidebarOpen: drawer === 'left',
        inspectorOpen: drawer === 'right',
      })
      expect(Math.max(layout.effectiveLeftWidth, layout.effectiveRightWidth)).toBeLessThanOrEqual(viewportWidth - 48)
    }
  }
})

it('reserves enough space for chat at the three-column breakpoint, including saved widths', () => {
  for (const viewportWidth of [956, 1024, 1180, 1440]) {
    for (const rightWidth of [undefined, 900]) {
      const layout = workspaceLayout({ ...defaults, viewportWidth, leftWidth: 490, rightWidth })
      expect(layout.compact).toBe(false)
      expect(layout.effectiveLeftWidth).toBeGreaterThanOrEqual(196)
      expect(layout.effectiveRightWidth).toBeGreaterThanOrEqual(300)
      expect(viewportWidth - layout.effectiveLeftWidth - layout.effectiveRightWidth).toBeGreaterThanOrEqual(460)
    }
  }
})

it('restores desktop panel preferences independently of any open drawer', () => {
  expect(workspaceLayout({ ...defaults, drawer: 'left', viewportWidth: 1440 })).toMatchObject({
    effectiveLeftWidth: 272, effectiveRightWidth: 584, chatHidden: false, inspectorOpen: true,
  })
  expect(workspaceLayout({ ...defaults, drawer: 'right', desktopRight: false, viewportWidth: 1440 }).inspectorOpen).toBe(false)
  expect(workspaceLayout({ ...defaults, rightMaximized: true, viewportWidth: 1440 }).chatHidden).toBe(true)
})
