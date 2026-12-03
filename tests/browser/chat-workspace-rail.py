"""Check workspace navigation on an isolated examples/chat-acceptance.ts fixture.

Pass the fixture directory. Set CHROME_PATH to use an installed Chromium browser.
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

fixture = json.loads((Path(sys.argv[1]) / 'browser.json').read_text())
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    for width in (1365, 820, 390):
        mobile = width <= 800
        context = browser.new_context(viewport={'width': width, 'height': 844},
                                      has_touch=mobile, is_mobile=mobile)
        name, value = fixture['cookie'].split('=', 1)
        context.add_cookies([{'name': name, 'value': value, 'url': fixture['base']}])
        context.add_init_script("localStorage.setItem('agenthub.configuration.language','zh-CN')")
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(fixture['url'])
        rail = page.locator('#workspace-rail')
        expect(page.locator('.dh-topbar')).to_be_visible()
        expect(rail).to_have_count(0)
        panel = page.get_by_role('complementary',name='会话面板')

        def activate(element):
            if mobile:
                element.tap()
            else:
                element.click()

        def open_rail():
            if rail.evaluate('el => el.inert'):
                activate(page.locator('[aria-controls="workspace-rail"]'))
            expect(rail).to_be_visible()

        def open_threads():
            if not panel.is_visible():
                activate(page.get_by_role('button',name='线程',exact=True))
            else:
                activate(panel.get_by_role('tab',name='线程'))
            expect(panel).to_be_visible()

        def new_thread():
            old = page.url
            activate(page.locator('.dh-topbar').get_by_role('button', name='新线程', exact=True))
            page.wait_for_function("old => location.href !== old && location.hash.startsWith('#conversation/')", arg=old)
            return page.url

        first = new_thread()
        second = new_thread()
        editor = page.locator('.composer-input')
        editor.fill('second thread draft')
        shell = page.locator('.chat-shell').element_handle()
        open_threads()
        activate(panel.locator('.ws-thread-row').nth(1))
        page.wait_for_url(first)
        expect(editor).to_have_value('')
        editor.fill('first thread draft')
        page.go_back()
        page.wait_for_url(second)
        expect(editor).to_have_value('second thread draft')
        page.go_forward()
        page.wait_for_url(first)
        expect(editor).to_have_value('first thread draft')
        assert shell.evaluate("original => original === document.querySelector('.chat-shell')")

        editor.fill('/checkpoints')
        expect(page.get_by_role('option', name='检查点 /checkpoints')).to_be_visible()
        editor.press('Enter')
        workbench = page.locator('#chat-workbench')
        tab = workbench.get_by_role('tab', name='检查点', exact=True)
        close = workbench.get_by_role('button', name='关闭标签页 检查点', exact=True)
        expect(tab).to_be_focused()
        assert tab.evaluate("el => getComputedStyle(el).outlineStyle !== 'none'")
        assert 'inset' not in tab.evaluate("el => getComputedStyle(el).boxShadow")
        # Read both rectangles in one frame while the side panel is sliding in.
        assert tab.evaluate('''(tab, close) => {
            const t = tab.getBoundingClientRect(), c = close.getBoundingClientRect()
            return c.width > 0 && c.left >= t.left && c.right <= t.right
                && c.top >= t.top && c.bottom <= t.bottom
        }''', close.element_handle()), f'close target outside its tab at {width}px'
        tab.press('Tab')
        expect(close).to_be_focused()
        close.press('Enter')
        expect(workbench.get_by_role('tab', name='新标签页', exact=True)).to_be_focused()
        page.keyboard.press('Escape')
        expect(workbench).to_be_hidden()
        open_threads()
        activate(panel.get_by_role('link', name='定时任务'))
        schedules = page.get_by_role('dialog', name='定时任务')
        expect(schedules).to_be_visible()
        schedules.get_by_role('button', name='关闭', exact=True).click()
        page.wait_for_url(first)
        open_threads()
        activate(panel.get_by_role('button', name='个人助理'))
        expect(page.locator('.dh-topbar')).to_have_count(0)
        open_rail()
        activate(rail.locator('.ws-thread-row').first)
        expect(page.locator('.dh-topbar')).to_be_visible()
        open_threads()
        activate(panel.get_by_role('link', name='设置', exact=True))
        page.wait_for_url('**/configure#general')
        assert not errors, errors
        context.close()
    browser.close()

print("PASS: Direct uses a right sidebar and preserves thread history, drafts, checkpoints, schedules and the Roppo entry")
