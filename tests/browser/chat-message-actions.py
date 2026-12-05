"""Exercise inline message actions against a fresh examples/chat-space-browser.ts fixture."""
import json
import os
import re
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

out = Path(sys.argv[1])
fixture = json.loads((out / 'fixture.json').read_text())
base = fixture['url']
source = '请**核对摘要**截断规则，再请开发同事验证。'
plain = '请核对摘要截断规则，再请开发同事验证。'
name, value = fixture['cookie'].split('=', 1)
errors = []


def open_chat(browser, width, touch=False, dark=False):
    ctx = browser.new_context(viewport={'width': width, 'height': 900}, has_touch=touch,
                              is_mobile=touch, reduced_motion='reduce', timezone_id='Asia/Shanghai')
    ctx.add_cookies([{'name': name, 'value': value, 'url': base}])
    ctx.add_init_script("localStorage.setItem('agenthub.configuration.language','zh-CN')")
    if dark:
        ctx.add_init_script("localStorage.setItem('agenthub.configuration.theme','dark')")
    page = ctx.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + '/chat', wait_until='networkidle')
    return ctx, page


def assert_footer(message):
    surface, actions, stamp = message.evaluate("""message => ['.message-surface', '.message-footer > .message-actions',
        '.message-footer .message-time-trigger'].map(selector => message.querySelector(selector).getBoundingClientRect().toJSON())""")
    assert actions['top'] >= surface['bottom'] - 1, (surface, actions)
    assert abs(actions['top'] + actions['height'] / 2 - stamp['top'] - stamp['height'] / 2) <= 1
    assert 0 <= stamp['left'] - actions['right'] <= 8, (actions, stamp)


def check_slash_height(page):
    menu = page.locator('.composer-palette:popover-open')
    limit = page.evaluate("((window.visualViewport?.height ?? window.innerHeight) / 4) + 'px'")
    expect(menu).to_have_css('height', limit)
    assert menu.evaluate('menu => menu.scrollHeight > menu.clientHeight')
    return menu


def show_timestamp(message):
    button = message.get_by_role('button', name=re.compile('查看日期和时间')).first
    details = message.locator('.message-time-detail').first
    button.click()
    expect(details).to_be_visible()
    expect(details).to_have_text(re.compile(r'\d{4}年\d{1,2}月\d{1,2}日\s*\d{2}:\d{2}:\d{2}'))
    assert button.locator('time').get_attribute('datetime') == details.locator('time').get_attribute('datetime')
    return button, details


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    ctx, page = open_chat(browser, 1440)
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base)
    box = page.locator('.composer-input')
    box.fill(source)
    box.press('Enter')
    final = page.locator('.assistant-message').filter(has_text='回归验证通过。')
    expect(final).to_be_visible(timeout=20000)
    expect(page.locator('.transcript .message-status.completed, .transcript .run-status.completed, .message .more-action')).to_have_count(0)
    page.mouse.move(10, 200)
    latest = final.locator('.message-actions')
    expect(latest).to_have_css('opacity', '1')
    assert_footer(final)
    assert float(final.evaluate("el => parseFloat(getComputedStyle(el).marginBottom)")) <= 14
    user = page.locator('.user-message').filter(has_text=plain).first
    line = user.locator('.message-line')
    assert_footer(user)
    expect(line.locator('.message-actions')).to_have_css('opacity', '0')
    bubble = user.locator('.user-bubble')
    expect(bubble).to_have_css('background-color', 'rgb(235, 235, 235)')
    expect(final.locator('.message-surface')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    trigger, details = show_timestamp(user)
    trigger.press('Escape')
    expect(details).to_be_hidden()
    _, details = show_timestamp(final)
    box.click()
    expect(details).to_be_hidden()
    before = bubble.bounding_box()
    bubble.hover()
    actions = line.locator('.message-actions')
    expect(actions).to_have_css('opacity', '1')
    assert bubble.bounding_box() == before
    actions.get_by_role('button', name='复制消息', exact=True).click()
    assert page.evaluate('navigator.clipboard.readText()') == plain
    actions.get_by_role('button', name='复制 Markdown', exact=True).click()
    assert page.evaluate('navigator.clipboard.readText()') == source
    page.mouse.move(10, 200)
    expect(actions).to_have_css('opacity', '0')

    final.locator('.message-surface').hover()
    latest.get_by_role('button', name='引用回复').click()
    expect(page.locator('.composer-quote')).to_contain_text('回归验证通过。')
    page.get_by_role('button', name='取消引用').click()
    final.locator('.message-surface').hover()
    reaction = latest.get_by_role('button', name='表情回应')
    reaction.click()
    dialog = page.get_by_role('dialog', name='选择表情')
    expect(dialog).to_be_visible()
    dialog.get_by_role('button', name='更多表情').click()
    dialog.get_by_role('textbox').fill('sparkles')
    dialog.get_by_role('button', name='✨').click()
    expect(final.locator('.reaction-pill')).to_contain_text('✨')
    page.mouse.move(10, 200)
    box.focus()
    page.screenshot(path=str(out / 'compact-chat.png'))
    final.locator('.message-surface').hover()
    expect(latest).to_have_css('opacity', '1')
    page.screenshot(path=str(out / 'compact-chat-hover.png'))
    page.mouse.move(10, 200)
    latest.get_by_role('button', name='引用回复').focus()
    page.keyboard.press('Tab')
    expect(reaction).to_be_focused()
    expect(latest).to_have_css('opacity', '1')
    page.keyboard.press('Enter')
    expect(dialog).to_be_visible()
    page.keyboard.press('Escape')
    expect(reaction).to_be_focused()

    box.fill('/')
    commands = page.get_by_role('listbox', name='Chat 命令')
    skill = commands.get_by_role('option', name='/release-review', exact=True)
    expect(skill).to_be_visible()
    menu = check_slash_height(page)
    page.set_viewport_size({'width': 1440, 'height': 720})
    check_slash_height(page)
    box.press('ArrowUp')
    selected = commands.get_by_role('option', selected=True)
    expect(selected).to_be_in_viewport(ratio=0.99)
    assert menu.evaluate('menu => menu.scrollTop > 0')
    box.fill('/release-rev')
    expect(skill).to_be_visible()
    expect(menu).not_to_have_css('height', '180px')
    assert menu.bounding_box()['height'] < 180
    page.set_viewport_size({'width': 1440, 'height': 900})
    box.press('Enter')
    expect(page.locator('.composer-skill')).to_have_text('/release-review')
    expect(box).to_have_value('')
    box.fill('请核对上次发布。')
    page.reload(wait_until='networkidle')
    expect(page.locator('.composer-skill')).to_have_text('/release-review')
    expect(box).to_have_value('请核对上次发布。')
    box.press('Enter')
    expect(page.locator('.user-bubble .message-skill')).to_have_text('/release-review')
    skill_reply = page.locator('.assistant-message').filter(has_text='待确认：复核时间。')
    expect(skill_reply).to_be_visible()
    assert_footer(skill_reply)
    expect(page.locator('.composer-skill')).to_have_count(0)

    touch_ctx, mobile = open_chat(browser, 320, touch=True, dark=True)
    mobile_line = mobile.locator('.user-message .message-line').first
    expect(mobile_line.locator('.user-bubble')).to_have_css('background-color', 'rgb(48, 48, 48)')
    expect(mobile.locator('.assistant-message .message-surface').first).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    _, date = show_timestamp(mobile.locator('.user-message').first)
    rect = date.bounding_box()
    assert rect['x'] >= 0 and rect['x'] + rect['width'] <= 320
    mobile.locator('.composer-input').tap()
    expect(date).to_be_hidden()
    mobile_actions = mobile_line.locator('.message-actions')
    expect(mobile_actions).to_have_css('opacity', '0')
    mobile_line.locator('.user-bubble').tap()
    expect(mobile_actions).to_have_css('opacity', '1')
    assert_footer(mobile.locator('.user-message').first)
    for rect in [mobile_actions.bounding_box(), mobile_line.locator('.message-surface').bounding_box()]:
        assert rect['x'] >= 0 and rect['x'] + rect['width'] <= 320
    mobile_actions.get_by_role('button', name='引用回复').tap()
    expect(mobile.locator('.composer-quote')).to_contain_text(plain)
    mobile.locator('.composer-input').tap()
    expect(mobile_actions).to_have_css('opacity', '0')
    mobile.get_by_role('button', name='取消引用').tap()
    long_text = '请核对以下清单。' * 12 + '\n\n| 文件 | 状态 |\n| --- | --- |\n| ' + 'archive_' * 20 + ' | 完成 |'
    mobile.locator('.composer-input').fill(long_text)
    mobile.get_by_role('button', name='发送消息', exact=True).tap()
    long_line = mobile.locator('.user-message .message-line').filter(has_text='请核对以下清单。')
    expect(long_line.locator('table')).to_be_visible()
    long_bubble = long_line.locator('.user-bubble')
    before_width = long_bubble.bounding_box()['width']
    long_bubble.locator('p').tap()
    expect(long_line.locator('.message-actions')).to_have_css('opacity', '1')
    assert long_bubble.bounding_box()['width'] == before_width
    assert long_bubble.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    assert_footer(mobile.locator('.user-message').filter(has_text='请核对以下清单。'))
    mobile.set_viewport_size({'width': 320, 'height': 640})
    mobile.locator('.composer-input').fill('/')
    expect(mobile.get_by_role('option', name='/release-review', exact=True)).to_be_visible()
    check_slash_height(mobile)
    assert not errors, errors
    print('Passed slash height, resize, keyboard scrolling, skill selection, draft reload, timestamps, bubble colors, action placement, clipboard, quote and reactions.')
    browser.close()
