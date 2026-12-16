"""Run with the CHAT_PRESENTATION_FIXTURE=1 tests/fixtures/chat-space-browser.ts fixture.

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
    # Simulate an eligible assistant, then revoke access on the next page load.
    revision = 'available'

    def snapshot(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), 'experienceRevision': revision})

    page.route('**/conversations/' + fixture['direct'] + '?*', snapshot)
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
    reads = []

    def experience(route):
        if route.request.method == 'PATCH':
            writes.append(route.request.post_data_json)
            library['version'] = 'two'
            library['items'][0]['locked'] = True
            route.fulfill(status=409, json={'code': 'experience_changed'})
        else:
            reads.append(route.request.url)
            route.fulfill(json={'library': library})

    # Direct assistants can save the next check as a goal without a scheduler record.
    checks = [dict(goalId='one', revision=1, objective='跟进例行检查', progress='已接单', state='waiting',
                   watches=[{'path': 'inbox'}]),
              dict(goalId='two', revision=2, objective='核对周五报告', progress='等候周五',
                   state='scheduled', wakeAt='2035-12-07T10:00:00Z')]
    page.route('**/goals', lambda route: route.fulfill(json={
        'goals': checks, 'observations': {'enabled': True, 'version': 0},
    }))
    page.route('**/experience', experience)
    trigger = page.get_by_title('助理工作', exact=True)
    trigger.click()
    dialog = page.locator('dialog.work-dialog')
    panel = dialog.get_by_role('tabpanel')
    settings = dialog.get_by_title('助理设置', exact=True)
    prefs = dialog.locator('dialog.work-preferences')
    confirm = dialog.locator('dialog.work-confirm')
    expect(panel.locator('.work-entry')).to_have_count(2)
    expect(panel.get_by_role('switch')).to_have_count(0)
    expect(panel.get_by_role('button', name='刷新')).to_have_count(0)
    assert not reads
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
    expect(panel.get_by_role('switch')).to_have_count(0)
    expect(panel.get_by_role('button', name='参考已有经验已关闭')).to_be_visible()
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
    details = panel.get_by_role('button', name='更多详情')
    lock = panel.get_by_role('switch', name='锁定这条经验')
    expect(lock).to_have_count(0)
    details.click()
    code = panel.locator('pre')
    expect(code).to_be_visible()
    assert code.evaluate('el => el.scrollWidth <= el.clientWidth')
    expect(lock).to_be_visible()
    expect(panel.locator('.work-metrics')).to_have_count(0)
    if mobile:
        page.keyboard.press('Escape')
        expect(entries.last).to_be_focused()
        assert panel.locator('.work-entries').evaluate('element => element.scrollTop') == scroll

    entries.first.click()
    details.click()
    lock.click()
    expect(panel.get_by_role('alert')).to_contain_text('未能确认更改')
    expect(lock).to_be_checked()
    assert writes == [{'action': 'lock', 'id': '0', 'version': 'one'}]
    panel.get_by_role('button', name='重试').click()
    expect(panel.get_by_role('alert')).to_have_count(0)
    if mobile:
        page.keyboard.press('Escape')
    panel.get_by_role('button', name='参考已有经验已关闭').click()
    expect(prefs.get_by_role('switch')).to_have_count(3)
    watch = prefs.get_by_role('switch', name='持续关注')
    prefs.get_by_text('持续关注', exact=True).click()
    expect(confirm).to_contain_text('现有关注会被移除')
    page.keyboard.press('Escape')
    expect(watch).to_be_checked()
    expect(watch).to_be_focused()
    clear = prefs.get_by_role('button', name='清空工作经验')
    clear.click()
    expect(confirm).to_be_visible()
    page.keyboard.press('Escape')
    expect(confirm).to_have_count(0)
    expect(clear).to_be_focused()
    page.keyboard.press('Escape')
    expect(prefs).to_have_count(0)
    expect(panel.get_by_role('button', name='参考已有经验已关闭')).to_be_focused()
    assert len(writes) == 1
    dialog.get_by_role('tab', name='定时任务').click()
    expect(task).to_have_value('整理本周会议纪要')
    page.route('**/messages', lambda route: route.fulfill(status=409, json={'error': 'busy'}))
    panel.get_by_role('button', name='发送请求').click()
    expect(panel.get_by_role('alert')).to_contain_text('未能确认操作结果')
    expect(task).to_have_value('整理本周会议纪要')
    expect(panel.get_by_label('执行时间')).to_have_value('每周五')
    library['items'].clear()
    dialog.get_by_role('tab', name='工作经验').click()
    expect(panel.get_by_text('还没有工作经验')).to_be_visible()
    expect(panel.get_by_role('switch')).to_have_count(0)
    settings.click()
    expect(prefs.get_by_role('switch', name='学习新经验')).to_be_checked()
    expect(clear).to_have_count(0)
    page.keyboard.press('Escape')
    expect(settings).to_be_focused()
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(trigger).to_be_focused()
    count = len(reads)
    revision = None
    page.reload()
    if mobile:
        page.get_by_role('button', name='展开左侧栏').click()
    trigger.click()
    expect(dialog.get_by_role('tab')).to_have_count(2)
    expect(dialog.get_by_role('tab', name='工作经验')).to_have_count(0)
    settings.click()
    expect(watch).to_be_visible()
    expect(prefs.get_by_role('switch')).to_have_count(1)
    assert len(reads) == count
    assert not errors, errors
    ctx.close()


with sync_playwright() as playwright:
    fixture = json.loads((Path(sys.argv[1]) / 'fixture.json').read_text())
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    for width in (1364, 320):
        exercise(browser, fixture, width)
        print(f'Assistant work passed at {width}px')
    browser.close()
