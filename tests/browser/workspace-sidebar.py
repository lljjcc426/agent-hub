"""Exercise long conversation names on an isolated chat-acceptance.ts fixture.

PLAYWRIGHT_CHANNEL=msedge python tests/browser/workspace-sidebar.py <fixture> <evidence>
"""
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

root, out = map(Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
fixture = json.loads((root / 'browser.json').read_text())
base = fixture['base']
assert fixture['native'] is False and base.startswith('http://127.0.0.1:')
name, value = fixture['cookie'].split('=', 1)
long_name = 'ResearchAssistant' + 'SuperWideName' * 4
group_name = '数据分析与文献综述实验组' * 6


def create(path, data):
    response = page.request.post(base + '/api/chat/roppos' + path, data=data, headers={'origin': base})
    assert response.ok, response.status
    return response.json()


def fits(locator):
    assert locator.evaluate('el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth'), locator


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-CN')
    context.add_cookies([dict(name=name, value=value, url=base)])
    page = context.new_page()
    directory = page.request.get(base + '/api/chat/roppos').json()
    if not directory['conversationIds']:
        create('/assistants', dict(name='主助理', appearance='classic'))
    assistant = next((a for a in directory['assistants'] if a.get('agentName') == long_name), None)
    if not assistant:
        assistant = create('/assistants', dict(name=long_name, appearance='lagoon'))
    if not any(room['title'] == group_name for room in directory['rooms']):
        create('', dict(name=group_name, members=[assistant['id']], clientMessageId=str(uuid4())))

    page.goto(base + '/chat')
    sidebar = page.locator('.conversation-list')
    row = sidebar.locator('.conversation-row').filter(has_text=long_name)
    row.locator('.conversation-row__select').click()
    trigger = page.locator('[data-top-roppo-trigger]').filter(has_text=long_name)
    expect(trigger).to_be_visible()
    fits(trigger)
    assert trigger.evaluate('el => el.clientWidth <= 260')
    trigger.click()
    panel = page.locator('.roppo-appearance-panel')
    expect(panel).to_be_visible()
    fits(panel)
    page.keyboard.press('Escape')
    expect(panel).to_have_count(0)

    for theme, target_width in (('light', 196), ('dark', 340)):
        page.emulate_media(color_scheme=theme)
        expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
        danger = 'rgb(185, 28, 28)' if theme == 'light' else 'rgb(255, 146, 142)'
        for label in (long_name, group_name):
            item = sidebar.locator('.conversation-row').filter(has_text=label)
            title = item.locator('.conversation-row__title > span')
            actions = item.locator('.conversation-row__actions')
            delete = actions.get_by_title('删除', exact=False)
            expect(title).to_have_attribute('title', label)
            expect(title).to_have_css('text-overflow', 'ellipsis')
            page.mouse.move(500, 500)
            expect(actions).to_have_css('opacity', '0')
            fits(sidebar)
            fits(item)
            width = title.bounding_box()['width']
            item.hover()
            expect(actions).to_have_css('opacity', '1')
            assert title.bounding_box()['width'] == width
            assert 'linear-gradient' in actions.evaluate('el => getComputedStyle(el).backgroundImage')
            expect(delete).to_have_css('color', danger)
            delete.hover()
            expect(delete).to_have_css('color', danger)
            item.screenshot(path=out / f'{theme}-{"assistant" if label == long_name else "group"}.png')
        handle = page.get_by_role('separator', name='拖动调整左侧栏宽度')
        handle.hover()
        page.mouse.down()
        page.mouse.move(100 if target_width == 196 else 400, 400, steps=6)
        page.mouse.up()
        expect(page.locator('.conversation-sidebar')).to_have_css('width', f'{target_width}px')
        fits(sidebar)

    row.locator('.conversation-row__select').focus()
    page.keyboard.press('Tab')
    expect(row.get_by_title('重命名', exact=False)).to_be_focused()
    expect(row.locator('.conversation-row__actions')).to_have_css('opacity', '1')
    page.keyboard.press('Enter')
    expect(page.get_by_role('textbox', name='会话名称')).to_have_value(long_name)
    page.keyboard.press('Escape')
    row.hover()
    row.get_by_title('删除', exact=False).click()
    fits(page.locator('p').filter(has_text=long_name))
    page.get_by_role('button', name='取消', exact=True).click()
    expect(row).to_be_visible()
    browser.close()
