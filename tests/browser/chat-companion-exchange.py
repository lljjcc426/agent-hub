"""Run with tests/acceptance/chat-acceptance.ts exchange, its browser.json and an output directory."""
import json
import re
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

info = json.loads(Path(sys.argv[1]).read_text())
assert not info['native']
output = Path(sys.argv[2])
output.mkdir(parents=True, exist_ok=True)
draft = '草稿写的是 15:00，附件说明写的是 16:00，请确认活动开始时间。'

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width, chosen in [(1120, '16:00'), (320, '15:00')]:
        ctx = browser.new_context(viewport={'width': width, 'height': 800}, locale='zh-CN',
                                  reduced_motion='reduce' if width == 320 else 'no-preference')
        name, value = info['cookie'].split('=', 1)
        ctx.add_cookies([{'name': name, 'value': value, 'url': info['base']}])
        ctx.add_init_script("localStorage.setItem('roppo.configuration.language','zh-CN');localStorage.setItem('roppo.chat.surface','team')")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        fresh = ctx.request.post(info['base'] + '/api/chat/conversations', data={}, headers={'Origin': info['base']})
        assert fresh.ok, fresh.status
        conversation = fresh.json()['id']
        held_space = []
        if width == 1120:
            page.route('**/api/chat/space', lambda route: held_space.append(route) if route.request.method == 'GET' else route.continue_())
        page.goto(info['url'] + '#conversation/' + conversation)
        companion = page.locator('.chat-companion')
        capsule = page.locator('.chat-float-center')
        composer = page.locator('.composer-input')
        expect(composer).to_be_editable()
        data = page.evaluate_handle("""text => {
          const dt = new DataTransfer();
          dt.items.add(new File([text], '活动通知草稿.md', {type:'text/markdown'}));
          return dt;
        }""", draft)
        if width == 1120:
            expect(companion).to_be_visible()
            assert held_space, 'The workspace response should be held while model readiness is available'
            expect(companion).not_to_have_attribute('title', re.compile('可把文件拖给我'))
            companion.dispatch_event('dragenter', {'dataTransfer': data})
            expect(capsule).not_to_have_attribute('data-dragging', 'true')
            companion.dispatch_event('drop', {'dataTransfer': data})
            expect(page.locator('.draft-attachment')).to_have_count(0)
            for route in held_space:
                route.continue_()
            page.unroute('**/api/chat/space')
        expect(companion).to_have_attribute('title', re.compile('可把文件拖给我'))
        if width == 1120:
            composer.dispatch_event('dragover', {'dataTransfer': data, 'clientX': 250, 'clientY': 420})
            expect(capsule.get_by_text('把文件递给我')).to_be_visible()
            companion.dispatch_event('dragenter', {'dataTransfer': data})
            page.route('**/attachments/*?name=*', lambda route: route.fulfill(
                status=413, content_type='application/json', body='{"code":"attachment_too_large"}'))
            companion.dispatch_event('drop', {'dataTransfer': data})
            expect(capsule).to_have_attribute('data-receipt', 'failed')
            expect(page.locator('.draft-attachment')).to_contain_text('文件不能超过')
            page.unroute('**/attachments/*?name=*')
            page.locator('.draft-attachment button').click()
            expect(page.locator('.draft-attachment')).to_have_count(0)
        companion.dispatch_event('dragenter', {'dataTransfer': data})
        expect(capsule).to_have_attribute('data-dragging', 'true')
        expect(capsule.get_by_text('松手放入草稿')).to_be_visible()
        with page.expect_response(lambda r: '/conversations/' + conversation + '/attachments/' in r.url and r.request.method == 'POST') as upload:
            companion.dispatch_event('drop', {'dataTransfer': data})
        assert upload.value.ok, upload.value.status
        expect(capsule).to_have_attribute('data-receipt', 'received')
        expect(page.locator('.draft-attachment')).to_contain_text('活动通知草稿.md')
        expect(page.locator('.user-message')).to_have_count(0)
        composer.fill('请校对这份通知的时间，确认后给我定稿。')
        page.get_by_role('button', name='发送消息', exact=True).click()
        question = '通知里写了 15:00 和 16:00，活动几点开始？'
        offer_action = capsule.locator('.companion-offer-action')
        expect(companion).to_have_accessible_name('团队概览')
        expect(capsule.locator('.companion-activity')).to_have_count(0)
        expect(offer_action).to_have_accessible_name('回答问题 · ' + question, timeout=25000)
        offer_action.focus()
        offer_action.press('Enter')
        pocket = page.get_by_role('dialog', name=question)
        expect(pocket).to_be_focused()
        assert not page.locator('#pending-tray').is_visible()
        pop = pocket.bounding_box()
        assert pop['x'] >= 0 and pop['x'] + pop['width'] <= width
        if width == 320:
            assert capsule.locator('.companion-paper').evaluate('e => e.getAnimations().length') == 0
        pocket.get_by_role('radio', name=chosen).check()
        page.screenshot(path=str(output / f'question-{width}.png'))
        if width == 1120:
            pocket.press('Escape')
            expect(offer_action).to_be_focused()
            offer_action.click()
            pocket.get_by_role('radio', name=chosen).check()
        pocket.get_by_role('button', name='确认选择').click()
        expect(pocket).to_have_count(0)
        expect(offer_action).to_have_accessible_name('打开 活动通知.md', timeout=25000)
        capsule.get_by_role('button', name='团队概览').click()
        expect(page.locator('#session-panel')).to_be_visible()
        page.keyboard.press('Escape')
        expect(page.locator('#session-panel')).not_to_be_visible()
        expect(capsule.locator('.companion-paper')).to_be_visible()
        page.screenshot(path=str(output / f'offer-{width}.png'))
        offer_action.click()
        viewer = page.locator('dialog.team-file-dialog')
        expect(viewer).to_be_visible()
        expect(viewer).to_contain_text('活动于 ' + chosen + ' 开始')
        download = viewer.locator('a[download]')
        assert download.get_attribute('download') == '活动通知.md'
        content = ctx.request.get(info['base'] + download.get_attribute('href'))
        assert content.ok and content.body().decode() == '# 活动通知\n\n活动于 ' + chosen + ' 开始，请提前十分钟到场。\n'
        page.screenshot(path=str(output / f'file-{width}.png'))
        viewer.press('Escape')
        expect(offer_action).to_be_focused()
        assert not errors, errors
        print(f'{width}px: draft upload, question, answer {chosen}, preview and downloaded bytes verified', flush=True)
        if width == 1120:
            composer.fill('交付签到表和座位表')
            page.get_by_role('button', name='发送消息', exact=True).click()
            expect(offer_action).to_have_accessible_name('查看 2 份文件', timeout=25000)
            offer_action.click()
            files = page.get_by_role('dialog', name='交付文件')
            expect(files.get_by_role('button', name='签到表.md')).to_be_visible()
            files.get_by_role('button', name='座位表.md').click()
            expect(viewer).to_contain_text('第一排')
            expect(viewer).not_to_contain_text('姓名')
            viewer.press('Escape')
            expect(offer_action).to_be_focused()
            print('Failed upload, retry, multiple deliveries and focus restoration verified', flush=True)
        assert not errors, errors
        ctx.close()
    browser.close()
