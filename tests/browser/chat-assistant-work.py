"""Run with the CHAT_PRESENTATION_FIXTURE=1 examples/chat-space-browser.ts fixture.

The real workspace, conversation and focus handling are exercised in Chromium.
Intercept experience data to force conflicts, long code, empty states and many rows.
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(browser, fixture, width):
    mobile = width <= 700
    ctx = browser.new_context(
        viewport={'width': width, 'height': 700},
        color_scheme='dark' if mobile else 'light',
        is_mobile=mobile, has_touch=mobile,
        reduced_motion='reduce' if mobile else 'no-preference',
    )
    base = fixture['url']
    name, value = fixture['cookie'].split('=', 1)
    ctx.add_cookies([{'name': name, 'value': value, 'url': base}])
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + '/chat#conversation/' + fixture['direct'])
    expect(page.locator('main')).to_be_visible()
    if mobile:
        page.get_by_role('button', name='展开左侧栏').click()

    library = {'version': 'one', 'learning': True, 'applying': False, 'items': [
        dict(id=str(index), method=f'核对第 {index} 份周报', when='复核项目清单', exception='紧急项目',
             at=1797000000000, program='return "' + 'x' * 1400 + '";', versioned=True,
             evidence={'from': 'past_request', 'excerpt': '对照周报与交付记录'},
             choices=[], trials=[], offered=0, inspected=0, executions=0, paused=False, locked=False)
        for index in range(18)
    ]}
    writes = []

    def experience(route):
        if route.request.method == 'PATCH':
            writes.append(route.request.post_data_json)
            library['version'] = 'two'
            library['items'][0]['locked'] = True
            route.fulfill(status=409, json={'code': 'experience_changed'})
        else:
            route.fulfill(json={'library': library})

    # Direct assistants can save the next check as a goal without a scheduler record.
    checks = [dict(goalId='one', revision=1, objective='跟进例行检查', progress='已接单', state='waiting'),
              dict(goalId='two', revision=2, objective='核对周五报告', progress='等候周五',
                   state='scheduled', wakeAt='2035-12-07T10:00:00Z')]
    page.route('**/goals', lambda route: route.fulfill(json={
        'goals': checks, 'observations': {'enabled': True, 'version': 0},
    }))
    page.route('**/experience', experience)
    trigger = page.get_by_title('长期委托、定时任务与工作经验')
    trigger.click()
    dialog = page.locator('dialog.work-dialog')
    panel = dialog.get_by_role('tabpanel')
    dialog.get_by_role('tab', name='长期委托').focus()
    page.keyboard.press('ArrowRight')
    task = panel.get_by_label('任务内容')
    task.fill('整理本周会议纪要')
    panel.get_by_label('执行时间').fill('每周五')
    panel.get_by_role('button', name='查看委托').click()
    expect(panel.get_by_role('heading', name='核对周五报告')).to_be_visible()
    expect(panel.locator('.work-article')).to_contain_text('下次检查')
    dialog.get_by_role('tab', name='工作经验').click()
    entries = panel.locator('.work-entry')
    expect(entries).to_have_count(18)
    query = panel.get_by_role('textbox', name='搜索内容')
    query.fill('不存在的资料')
    expect(entries).to_have_count(0)
    query.fill('第 9 份')
    expect(entries).to_have_count(1)
    query.fill('')
    expect(entries).to_have_count(18)
    entries.last.click()
    expect(panel.get_by_role('heading', name='核对第 17 份周报')).to_be_visible()
    scroll = panel.locator('.work-entries').evaluate('element => element.scrollTop')
    assert scroll > 0
    panel.get_by_role('button', name='查看程序').click()
    code = panel.locator('pre')
    expect(code).to_be_visible()
    assert code.evaluate('el => el.scrollWidth <= el.clientWidth')
    expect(panel.get_by_role('button', name='锁定')).to_be_in_viewport()
    if mobile:
        page.keyboard.press('Escape')
        expect(entries.last).to_be_focused()
        assert panel.locator('.work-entries').evaluate('element => element.scrollTop') == scroll

    entries.first.click()
    panel.get_by_role('button', name='锁定', exact=True).click()
    expect(panel.get_by_role('alert')).to_contain_text('未能确认更改')
    expect(panel.get_by_role('button', name='解锁')).to_be_visible()
    assert writes == [{'action': 'lock', 'id': '0', 'version': 'one'}]
    panel.get_by_role('button', name='重试').click()
    expect(panel.get_by_role('alert')).to_have_count(0)
    if mobile:
        page.keyboard.press('Escape')
    panel.get_by_role('button', name='清空工作经验').click()
    confirm = page.locator('dialog.work-confirm')
    expect(confirm).to_be_visible()
    page.keyboard.press('Escape')
    expect(confirm).to_have_count(0)
    assert len(writes) == 1
    dialog.get_by_role('tab', name='定时任务').click()
    expect(task).to_have_value('整理本周会议纪要')
    page.route('**/messages', lambda route: route.fulfill(status=409, json={'error': 'busy'}))
    panel.get_by_role('button', name='发送请求').click()
    expect(panel.get_by_role('alert')).to_contain_text('未能确认操作结果')
    expect(task).to_have_value('整理本周会议纪要')
    expect(panel.get_by_label('执行时间')).to_have_value('每周五')
    dialog.get_by_role('tab', name='工作经验').click()
    library['items'].clear()
    panel.get_by_role('button', name='刷新').click()
    expect(panel.get_by_text('还没有工作经验')).to_be_visible()
    expect(panel.get_by_role('switch', name='学习新经验')).to_be_checked()
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(trigger).to_be_focused()
    assert not errors, errors
    ctx.close()


with sync_playwright() as playwright:
    fixture = json.loads((Path(sys.argv[1]) / 'fixture.json').read_text())
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    for width in (1364, 320):
        exercise(browser, fixture, width)
        print(f'Assistant work passed at {width}px')
    browser.close()
