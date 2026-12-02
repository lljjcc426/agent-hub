"""Run against a fresh CHAT_PRESENTATION_FIXTURE=1 examples/chat-space-browser.ts host.

Pass its CHAT_BROWSER_DIR as the argument. Set CHROME_PATH to use a system browser.
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

fixture = json.loads((Path(sys.argv[1]) / 'fixture.json').read_text())
base = fixture['url']
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    errors = []
    for width, motion in [(1365, 'no-preference'), (390, 'reduce')]:
        context = browser.new_context(viewport={'width': width, 'height': 850}, reduced_motion=motion,
                                      has_touch=width==390, is_mobile=width==390)
        context.grant_permissions(['clipboard-read','clipboard-write'],origin=base)
        name, value = fixture['cookie'].split('=', 1)
        context.add_cookies([{'name': name, 'value': value, 'url': base}])
        context.add_init_script("""
            localStorage.setItem('agenthub.configuration.language', 'zh-CN');
            window.cardArrivals = 0;
            document.addEventListener('animationstart', event => {
                if (event.animationName === 'chat-card-arrive') window.cardArrivals++;
            });
        """)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        for mode, answer in [('direct', '普通模式已列出目录。'), ('chat', '你好！')]:
            page.goto(base + '/chat#conversation/' + fixture[mode])
            page.locator('.transcript .user-message').first.wait_for()
            if mode == 'chat' and width == 1365:
                expect(page.get_by_text('已在执行前暂停', exact=True)).to_have_count(0)
                expect(page.get_by_text('已暂停', exact=True)).to_have_count(0)
                page.locator('.composer-plus').focus()
                page.keyboard.press('Enter')
                page.keyboard.press('End')
                resume = page.get_by_role('menuitem', name='继续任务', exact=True)
                expect(resume).to_be_focused()
                with page.expect_response(lambda response: response.url.endswith('/resume')) as result:
                    page.keyboard.press('Enter')
                assert result.value.ok
                page.get_by_role('button', name='团队概览').click()
                expect(page.locator('#session-panel')).to_be_visible()
                page.keyboard.press('Escape')

            expect(page.locator('.assistant-message').last).to_contain_text(answer, timeout=20000)
            expect(page.locator('.assistant-identity, .transcript .agent-portrait, .planning-status, '
                                '.transcript .run-status, .message-status')).to_have_count(0)
            mascot = page.locator('.chat-float-center .chat-companion')
            if mode == 'chat':
                expect(mascot.locator('.roppo-character')).to_be_visible()
                if width == 390:
                    mascot.tap()
                    expect(page.locator('#session-panel')).to_be_visible()
                    page.keyboard.press('Escape')
            else:
                expect(mascot).to_have_count(0)
            assert page.locator('.transcript .message').evaluate_all("""messages => messages.every(message =>
                message.querySelector('.message-time-trigger').getBoundingClientRect().top >=
                message.querySelector('.message-surface').getBoundingClientRect().bottom - 1
            )""")
            page.mouse.move(1, 1)
            expect(page.locator('.assistant-message .message-actions').last).to_have_css('opacity', '0')
            if width == 390:
                reply = page.locator('.assistant-message').last
                reply.locator('.message-surface').tap()
                expect(reply.locator('.message-actions')).to_have_css('opacity', '1')
                reply.get_by_role('button',name='引用回复').tap()
                expect(page.locator('.composer-quote')).to_contain_text(answer)
                page.get_by_role('button',name='取消引用').tap()
            if mode == 'direct':
                card = page.locator('.tool-record')
                expect(card).to_be_visible()
                if motion == 'no-preference':
                    page.wait_for_function('window.cardArrivals > 0')
                else:
                    assert page.evaluate('window.cardArrivals') == 0
                style = """e => [getComputedStyle(e).boxShadow, getComputedStyle(e, '::before').content, e.style.cssText]"""
                before = card.evaluate(style)
                card.hover()
                assert card.evaluate(style) == before and before[1] == 'none'
                row = card.locator('.rp-disclosure').filter(has_text='列出项目文件')
                expect(row.locator('summary')).to_be_visible()
                row.locator('summary').click()
                expect(row.locator('pre').first).to_have_text('direct_list')
                expect(row.locator('pre').last).to_contain_text('个文件路径')
                row.get_by_role('button',name='复制调用回执').click()
                expect(row.get_by_role('button',name='已复制')).to_be_visible()
                assert '个文件路径' in page.evaluate('navigator.clipboard.readText()')
                row.locator('summary').click()
                read = card.locator('.rp-disclosure').filter(has=page.locator('summary',has_text='读取 checklist.md'))
                read.locator('summary').click()
                expect(read.locator('pre').last).to_have_text('读取了 57 字节。')
                if width == 390:
                    read.get_by_role('button',name='复制调用回执').tap()
                    expect(read.get_by_role('button',name='已复制')).to_be_visible()
                    assert page.locator('.conversation-body').evaluate('node => node.scrollLeft === 0')
                    assert card.bounding_box()['x'] >= 0
                search = card.locator('.rp-disclosure').filter(has=page.locator('summary',has_text='搜索工作区'))
                search.locator('summary').click()
                expect(search.locator('pre').last).to_have_text('本页找到 1 个匹配位置。')
                card.locator('.tool-record-summary').click()
                expect(card.locator('.ah-fold')).to_have_attribute('inert', '')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if width==390:
            box=page.locator('.composer-input')
            box.fill('模拟连接中断')
            box.press('Enter')
            expect(page.get_by_role('alert')).to_contain_text('这次请求未能完成', timeout=20000)
            expect(box).to_be_enabled()
            assert context.request.get(base+'/api/chat/conversations/'+fixture['chat']).json()['run']['state']=='failed'
        context.close()
    browser.close()
    assert not errors, errors
