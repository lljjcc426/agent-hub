"""Check the single workspace and retired bookmarks using tests/acceptance/chat-acceptance.ts fixture."""
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

root, out = map(Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
info = json.loads((root / 'browser.json').read_text())
assert not info['native']
base = info['base']
retired = (
    '/configure', '/configure/', '/configure#models', '/configure#invite=example',
    '/configure#advanced/memory', '/usage', '/account', '/router-management', '/router-proactive',
    '/memory-workbench', '/webhook-workbench?skill=sample', '/api-usage/view',
    '/chat?view=classic', '/?view=classic', '/chat-assets/index.js',
)
groups = ('通用', '模型与推理', '安全与边界', 'Git 与交付', '记忆与规则', '连接器', '设备连接', 'MCP 服务', '用量', '账号与数据')

with sync_playwright() as p:
    browser = p.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    context = browser.new_context(viewport={'width': 1440, 'height': 960}, reduced_motion='reduce')
    page = context.new_page()
    page.set_default_timeout(8000)
    errors, popups, documents = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('popup', lambda tab: popups.append(tab.url))
    page.on('request', lambda req: documents.append(req.url) if req.resource_type == 'document' else None)

    for signed_in in (False, True):
        if signed_in:
            name, value = info['cookie'].split('=', 1)
            context.add_cookies([{'name': name, 'value': value, 'url': base}])
        for path in retired:
            # Two bookmarks may differ only in their fragment. Test each as a new visit.
            page.goto('about:blank')
            response = page.goto(base + path)
            assert response.status == 404 and response.request.redirected_from is None, path
            assert 'location' not in response.headers and response.json() == {'code': 'not_found'}, path
            assert page.url == base + path, path

    for path in ('/', '/chat'):
        response = page.goto(base + path)
        assert response.status == 200 and response.request.redirected_from is None
        expect(page.locator('.conversation-sidebar')).to_be_visible()
        assert urlsplit(page.url).path == path
        documents.clear()
        page.get_by_role('button', name='通用设置', exact=True).click()
        settings = page.locator('.settings-dialog')
        initial = page.url
        for width in (1440, 390):
            page.set_viewport_size({'width': width, 'height': 960})
            for title in groups:
                settings.locator('.settings-nav').get_by_role('button', name=title, exact=True).click()
                expect(settings.locator('.settings-detail-header h2')).to_have_text(title)
                expect(settings.locator('.settings-nav [aria-current]')).to_have_text(title)
                assert page.url == initial and not popups and not documents, title
            settings.screenshot(path=out / f'account-{width}.png')
        page.keyboard.press('Escape')
        expect(settings).to_have_count(0)
        page.set_viewport_size({'width': 1440, 'height': 960})
        page.reload()
        expect(page.locator('.conversation-sidebar')).to_be_visible()
    assert not errors, errors
    browser.close()

result = {'passed': True, 'retiredBookmarks': len(retired), 'settings': len(groups), 'widths': [1440, 390]}
(out / 'result.json').write_text(json.dumps(result, indent=2))
print(json.dumps(result))
