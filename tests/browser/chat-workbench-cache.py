"""Validate document tab retention against CHAT_DOCUMENT_CACHE_FIXTURE=1."""
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

fixture = json.loads((Path(sys.argv[1]) / 'fixture.json').read_text())
base = fixture['url']
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    context = browser.new_context(viewport={'width': 1365, 'height': 850})
    name, value = fixture['cookie'].split('=', 1)
    context.add_cookies([{'name': name, 'value': value, 'url': base}])
    context.add_init_script("if (window===window.top) localStorage.setItem('agenthub.configuration.language','zh-CN')")
    page = context.new_page()
    documents, file_index, errors = [], [], []
    def observe_request(request):
        path = urlsplit(request.url).path
        if '/workbench/word/' in path and path.endswith('/document'):
            documents.append(request.url)
        elif path.endswith('/workbench/files'):
            file_index.append(path)
    page.on('request', observe_request)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + '/chat#conversation/' + fixture['direct'])
    expect(page.get_by_text('普通模式已列出目录。', exact=True)).to_be_visible(timeout=20000)

    def send(text):
        box = page.locator('.composer-input')
        box.fill(text)
        box.press('Enter')

    send('打开文档缓存检查')
    workbench = page.locator('#chat-workbench')
    expect(workbench).to_be_visible()
    first = workbench.get_by_role('tab', name='工作台甲.docx', exact=True)
    second = workbench.get_by_role('tab', name='工作台乙.docx', exact=True)
    def preview(name, version='第一版'):
        frame = workbench.locator(f'iframe[title="{name}"][data-visible="true"]')
        expect(frame.content_frame.get_by_role('heading',name=name+' '+version)).to_be_visible(timeout=15000)
        return frame.content_frame.locator('body')

    first.click()
    read_first = preview('工作台甲.docx')
    assert len(documents) == 1, documents
    read_first.evaluate('() => { window.keptPreview = true; window.scrollTo(0, 1200) }')
    assert read_first.evaluate('() => window.scrollY') == 1200
    second.click()
    preview('工作台乙.docx')
    assert len(documents) == 2, documents
    first.click()
    current = preview('工作台甲.docx')
    assert len(documents) == 2, documents
    assert current.evaluate('() => window.keptPreview && window.scrollY === 1200')
    assert first.get_attribute('aria-controls') != second.get_attribute('aria-controls')

    with page.expect_response(lambda response: response.url.endswith('/workbench/files')):
        workbench.get_by_role('button', name='新标签页', exact=True).click()
    workbench.get_by_role('button', name='文件管理器', exact=True).click()
    expect(workbench.get_by_role('tab', name='文件管理器')).to_be_visible()
    expect(workbench.get_by_role('button',name='checklist.md')).to_be_visible()
    first.click()
    expect(preview('工作台甲.docx')).to_be_visible()
    workbench.get_by_role('tab',name='文件管理器').click()
    expect(workbench.get_by_role('button',name='checklist.md')).to_be_visible()
    assert len(file_index) == 1, file_index
    with page.expect_response(lambda response: response.url.endswith('/workbench/files')):
        workbench.get_by_role('button',name='刷新文件').click()
    assert len(file_index) == 2, file_index

    first.click()
    workbench.get_by_role('button',name='关闭工作台').click()
    expect(workbench).to_have_attribute('data-open','false')
    page.get_by_role('button',name='工作区面板').click()
    assert preview('工作台甲.docx').evaluate('() => window.keptPreview && window.scrollY === 1200')
    assert len(documents) == 2, documents
    workbench.get_by_role('button',name='关闭标签页 工作台甲.docx').click()
    expect(workbench.locator('iframe[title="工作台甲.docx"]')).to_have_count(0)

    # Updating an open document loads the new revision and removes the previous frame.
    second.click()
    read_second = preview('工作台乙.docx')
    read_second.evaluate('() => window.scrollTo(0, 700)')
    send('更新文档缓存检查')
    assert preview('工作台乙.docx','第二版').evaluate('() => window.scrollY === 700')
    assert len(documents) == 3, documents
    assert not errors, errors
    browser.close()
print('PASS: reused document frames and file index, retained scroll, released closed tab and refreshed the revised document')
