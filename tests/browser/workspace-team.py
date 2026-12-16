"""Use a fresh chat-acceptance.ts workspace fixture and its deterministic model."""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

info = json.loads((Path(sys.argv[1]) / 'browser.json').read_text())
assert info['workspaceFixture'] and info['base'].startswith('http://127.0.0.1:')
assert info['url'] == info['base'] + '/chat'
template = Path(__file__).resolve().parents[2] / 'examples/teams/research-experiment-team.yaml'

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    page = browser.new_page(viewport={'width': 1440, 'height': 960}, reduced_motion='reduce')
    key, value = info['cookie'].split('=', 1)
    page.context.add_cookies([dict(name=key, value=value, url=info['base'])])
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(info['url'], wait_until='networkidle')

    # Only inspect the empty state. Do not launch a desktop browser or navigate.
    page.get_by_role('button', name='内置浏览器', exact=True).first.click()
    field = page.get_by_label('浏览器地址', exact=True)
    expect(field).to_have_value('')
    expect(page.get_by_role('button', name='引用页面', exact=True)).to_be_disabled()
    field.fill('example.org')
    expect(field).to_have_value('example.org')

    page.get_by_label('选择团队模板', exact=True).set_input_files(template)
    expect(page.get_by_text('团队 · ' + template.name, exact=True)).to_be_visible()
    page.locator('.chat-composer-input').fill('Keep going')
    page.get_by_role('button', name='发送消息', exact=True).click()
    reply = page.get_by_text('Still here.', exact=True).last
    expect(reply).to_be_visible(timeout=15000)
    page.reload(wait_until='networkidle')
    expect(reply).to_be_visible()
    assert not errors, errors
    browser.close()
