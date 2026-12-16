"""Use a fresh chat-acceptance.ts workspace fixture. Never send to an external model."""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

info = json.loads((Path(sys.argv[1]) / 'browser.json').read_text())
assert info['workspaceFixture'] and info['base'].startswith('http://127.0.0.1:')


def check(browser, platform, modifier, label):
    context = browser.new_context(reduced_motion='reduce')
    name, value = info['cookie'].split('=', 1)
    context.add_cookies([dict(name=name, value=value, url=info['base'])])
    context.add_init_script(f"Object.defineProperty(navigator, 'platform', {{value: {json.dumps(platform)}}})")
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(info['url'], wait_until='networkidle')
    composer = page.locator('.chat-composer-input')
    send = page.get_by_role('button', name='发送消息', exact=True)
    composer.fill('Keep')
    composer.press('Shift+Enter')
    expect(composer).to_have_value('Keep\n')
    composer.fill('Keep going')
    composer.press('Enter')
    expect(page.get_by_text('Still here.', exact=True).last).to_be_visible()

    def settings():
        page.get_by_role('button', name='通用设置', exact=True).click()
        return page.get_by_role('group', name='发送消息快捷键')

    choice = settings().get_by_role('button', name=label, exact=True)
    choice.click()
    expect(choice).to_have_attribute('aria-pressed', 'true')
    page.keyboard.press('Escape')
    page.reload(wait_until='networkidle')
    expect(settings().get_by_role('button', name=label, exact=True)).to_have_attribute('aria-pressed', 'true')
    page.keyboard.press('Escape')
    composer.fill('Keep')
    composer.press('Enter')
    expect(composer).to_have_value('Keep\n')
    composer.fill('Keep going')
    composer.evaluate("""input => input.dispatchEvent(new KeyboardEvent('keydown',
        {key: 'Enter', ctrlKey: true, metaKey: true, isComposing: true, bubbles: true, cancelable: true}))""")
    expect(composer).to_have_value('Keep going')
    composer.press(modifier + '+Enter')
    expect(composer).to_have_value('')
    expect(page.get_by_text('Still here.', exact=True).last).to_be_visible()
    settings().get_by_role('button', name='Enter', exact=True).click()
    page.keyboard.press('Escape')
    composer.fill('Keep going')
    send.click()
    expect(composer).to_have_value('')
    assert not errors, errors
    context.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    check(browser, 'MacIntel', 'Meta', '⌘ + Enter')
    check(browser, 'Win32', 'Control', 'Ctrl + Enter')
    browser.close()
