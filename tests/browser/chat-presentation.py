"""Run against a fresh CHAT_PRESENTATION_FIXTURE=1 examples/chat-space-browser.ts host.

Pass its CHAT_BROWSER_DIR as the argument. Set CHROME_PATH to use a system browser.
"""
import re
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
            window.processArrivals = [];
            window.processFolds = [];
            document.addEventListener('animationstart', event => {
                if (event.animationName === 'roppo-process-step-in')
                    processArrivals.push(event.target.textContent);
            });
            document.addEventListener('transitionend', event => {
                if (event.propertyName === 'grid-template-rows' && event.target.matches('.process-fold'))
                    processFolds.push({overview:event.target.matches('.process-overview'), open:event.target.dataset.open});
            });
        """)
        page = context.new_page()
        job_queries = []
        page.on('request',lambda request: job_queries.append(request.url) if '/workbench/jobs' in request.url else None)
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

            expect(page.locator('.assistant-message').filter(has_text=answer).first).to_be_visible(timeout=20000)
            print('Checking',mode,width,flush=True)
            expect(page.locator('.assistant-identity, .transcript .message .agent-portrait, .planning-status, '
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
                reply = page.locator('.assistant-message').filter(has_text=answer).first
                reply.locator('.message-surface').tap()
                expect(reply.locator('.message-actions')).to_have_css('opacity', '1')
                reply.get_by_role('button',name='引用回复').tap()
                expect(page.locator('.composer-quote')).to_contain_text(answer)
                page.get_by_role('button',name='取消引用').tap()
            if mode == 'direct':
                card = page.locator('.turn-process').first
                heading = card.locator('.process-heading')
                expect(heading).to_have_attribute('aria-expanded','false')
                heading.click()
                expect(card).to_have_css('border-top-width','0px')
                expect(card).to_have_css('background-color','rgba(0, 0, 0, 0)')
                row = card.locator('.ah-rv-row-wrap').filter(has=page.locator('.ah-rv-row',has_text='列出项目文件'))
                button = row.locator('.ah-rv-row')
                expect(button).to_have_css('font-size','13px')
                expect(button).to_have_css('background-color','rgba(0, 0, 0, 0)')
                expect(button).to_have_css('min-height','44px' if width==390 else '30px')
                button.click()
                expect(row.locator('dd')).to_have_text(['direct_list'])
                expect(row.locator('.process-detail')).to_have_css('font-size','12px')
                row.get_by_role('button',name='复制工具').click()
                expect(row.get_by_role('button',name='已复制')).to_be_visible()
                assert page.evaluate('navigator.clipboard.readText()') == 'direct_list'
                if motion == 'no-preference':
                    page.wait_for_function("() => window.processFolds.some(f=>!f.overview && f.open==='true')")
                read = card.locator('.ah-rv-row-wrap').filter(has=page.locator('.ah-rv-row',has_text='读取 checklist.md'))
                read.locator('.ah-rv-row').click()
                expect(button).to_have_attribute('aria-expanded','false')
                expect(read.locator('dd')).to_have_text(['direct_read','checklist.md'])
                if width==390:
                    assert page.locator('.conversation-body').evaluate('node => node.scrollLeft === 0')
                search = card.locator('.ah-rv-row-wrap').filter(has=page.locator('.ah-rv-row',has_text='搜索'))
                search.locator('.ah-rv-row').click()
                expect(search.locator('dd')).to_have_text(['direct_search'])
                heading.click()
                expect(card.locator('.process-overview')).to_have_attribute('inert','')
                assert page.evaluate('() => window.processArrivals.length') == 0
                if motion == 'reduce':
                    assert page.evaluate('() => window.processFolds.length') == 0
                if width==1365:
                    box=page.locator('.composer-input')
                    box.fill('验证过程与正文')
                    box.press('Enter')
                    thinking=page.get_by_text('正在思考',exact=True)
                    expect(thinking).to_be_visible(timeout=15000)
                    expect(thinking).to_have_css('animation-name','roppo-process-sheen')
                    (Path(sys.argv[1])/'release-thinking').touch()
                    search=page.get_by_role('button',name=re.compile('正在搜索 docs.docker.com'))
                    expect(search.locator('.process-label')).to_have_css('animation-name','roppo-process-sheen')
                    page.wait_for_function("""() => ['先检查项目目录','列出项目文件','目录已确认','正在搜索 docs.docker.com']
                        .every(text=>window.processArrivals.some(row=>row.includes(text)))""")
                    images=search.locator('.process-sites img')
                    expect(images).to_have_count(2)
                    page.wait_for_function("() => Array.from(document.querySelectorAll('.process-sites img')).every(n=>n.complete && n.naturalWidth>0)")
                    left,right=images.evaluate_all('nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON())')
                    assert left['y']==right['y'] and left['x']<right['x']<left['right']
                    (Path(sys.argv[1])/'release-search').touch()
                    report=page.locator('.assistant-message').filter(has_text='完整核查报告')
                    expect(report.locator('table')).to_have_count(5,timeout=20000)
                    latest=page.locator('.turn-process').last
                    expect(latest.locator('.process-heading')).to_have_attribute('aria-expanded','true')
                    entries=latest.locator('.process-list > li')
                    expect(entries).to_have_text(['先检查项目目录。',re.compile('.*列出项目文件.*'),'目录已确认，接着交叉核查。',re.compile('.*docs.docker.com.*docs.gitlab.com.*'),re.compile('.*已运行 git status --short.*'),re.compile('.*青禾、星野.*智能体已创建')])
                    command=latest.get_by_role('button',name='已运行 git status --short')
                    command.click()
                    expect(latest.locator('.process-fold[data-open="true"] dd')).to_have_text(['workspace_shell','git status --short'])
                    expect(latest.get_by_text(re.compile('调用回执|输出首页|退出码|抓取结果'))).to_have_count(0)
                    assert not job_queries, job_queries
                    marks=latest.locator('.process-created .process-marks > *')
                    expect(marks).to_have_count(2)
                    assert marks.evaluate_all('nodes => new Set(nodes.map(n=>n.currentSrc)).size===2 && nodes.every(n=>getComputedStyle(n).filter==="none")')
                    a,b=marks.evaluate_all('nodes => nodes.map(n => n.getBoundingClientRect().toJSON())')
                    assert a['y']==b['y'] and a['x']<b['x']<a['right']
                    (Path(sys.argv[1])/'release-children').touch()
                    expect(page.locator('.assistant-message').last).to_contain_text('后台核查已完成。',timeout=20000)
                    expect(latest.locator('.process-heading')).to_have_attribute('aria-expanded','false')
                    page.reload()
                    expect(report.locator('table')).to_have_count(5)
                    expect(latest.locator('.process-overview')).to_have_attribute('inert','')
                    latest.locator('.process-heading').press('Enter')
                    expect(latest.get_by_text('先检查项目目录。')).to_be_visible()
                    assert page.evaluate('() => window.processArrivals.length') == 0
                    expect(page.locator('.transcript').get_by_text('内部调查结果')).to_have_count(0)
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
