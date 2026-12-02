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
        assert rail.evaluate('el => el.inert') == mobile

        def activate(element):
            if mobile:
                element.tap()
            else:
                element.click()

        def open_rail():
            if rail.evaluate('el => el.inert'):
                activate(page.locator('[aria-controls="workspace-rail"]'))
            expect(rail).to_be_visible()

        def new_thread():
            open_rail()
            old = page.url
            activate(rail.get_by_role('button', name='新线程', exact=True).first)
            page.wait_for_function("old => location.href !== old && location.hash.startsWith('#conversation/')", arg=old)
            return page.url

        first = new_thread()
        second = new_thread()
        editor = page.locator('.composer-input')
        editor.fill('second thread draft')
        shell = page.locator('.chat-shell').element_handle()
        open_rail()
        activate(rail.locator('.ws-thread-row').nth(1))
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
        open_rail()
        activate(rail.get_by_role('link', name='定时任务'))
        schedules = page.get_by_role('dialog', name='定时任务')
        expect(schedules).to_be_visible()
        schedules.get_by_role('button', name='关闭', exact=True).click()
        page.wait_for_url(first)
        open_rail()
        activate(rail.get_by_role('button', name='个人助理'))
        expect(page.locator('.dh-topbar')).to_have_count(0)
        open_rail()
        activate(rail.locator('.ws-thread-row').first)
        expect(page.locator('.dh-topbar')).to_be_visible()
        open_rail()
        activate(rail.get_by_role('link', name='设置', exact=True))
        page.wait_for_url('**/configure#general')
        assert not errors, errors
        context.close()
    browser.close()
