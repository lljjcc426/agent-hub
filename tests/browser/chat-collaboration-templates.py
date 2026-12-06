"""Run against CHAT_PRESENTATION_FIXTURE=1 examples/chat-space-browser.ts."""
import json
import os
import re
import sys
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

root = Path(sys.argv[1])
fixture = json.loads((root / 'fixture.json').read_text())
base = fixture['url']
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    ctx = browser.new_context(viewport={'width': 1280, 'height': 820}, reduced_motion='reduce')
    name, value = fixture['cookie'].split('=', 1)
    ctx.add_cookies([{'name': name, 'value': value, 'url': base}])
    ctx.add_init_script("localStorage.setItem('agenthub.configuration.language','zh-CN')")
    headers = {'Origin': base}
    def new_chat():
        response = ctx.request.post(base+'/api/chat/conversations?mode=direct', headers=headers, data={})
        assert response.ok
        return response.json()['id']
    cid, other = new_chat(), new_chat()
    def binding(chat):
        response = ctx.request.get(base+'/api/chat/conversations/'+chat+'/collaboration-template')
        assert response.ok
        return response.json()
    def library():
        return ctx.request.get(base+'/api/chat/collaboration-templates').json()['templates']
    original = next(t for t in library() if t['id'] == 'research' and t['version']=='3.0.0')
    assert all('tools' not in role for role in original['roles'])
    page = ctx.new_page()
    errors = []
    messages = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: messages.append(req.url) if req.method=='POST' and req.url.endswith('/messages') else None)
    page.goto(base+'/chat#conversation/'+cid)
    editor = page.locator('.composer-input')
    expect(editor).to_be_visible()
    editor.fill('保留这条草稿')
    page.get_by_role('button', name='对话操作').click()
    page.get_by_role('menuitem', name='加载模板').click()
    modal = page.get_by_role('dialog', name='协作模板')
    expect(modal.get_by_text('5 个子角色')).to_be_visible()
    expect(modal.get_by_text('运行中的 Agent', exact=False)).to_be_visible()
    def more(action):
        modal.get_by_role('button', name='更多操作').click()
        modal.get_by_role('button', name=action, exact=True).click()
    chooser = modal.get_by_role('combobox',name='选择模板')
    chooser.click()
    modal.get_by_role('option',name=re.compile('v1.0.0')).click()
    expect(modal.get_by_text('6 个子角色')).to_be_visible()
    chooser.press('ArrowUp')
    chooser.press('ArrowUp')
    chooser.press('Enter')
    expect(modal.get_by_text('5 个子角色')).to_be_visible()
    modal.locator('summary').filter(has_text='共同协议 5').click()
    expect(modal.locator('details[open] p')).to_contain_text('开题')
    modal.get_by_role('button',name='研究执行与分析',exact=True).click()
    expect(modal.get_by_text('沿用已授权工具')).to_be_visible()
    modal.get_by_role('button',name='工具建议').click()
    expect(modal.get_by_text('其他已授权工具',exact=False)).to_be_visible()
    modal.get_by_role('button',name='编辑',exact=True).click()
    execution = modal.locator('.collab-fields:visible')
    expect(execution.get_by_label('限定可用工具')).not_to_be_checked()
    expect(execution.get_by_label('工具建议')).to_have_value(re.compile('direct_delegate'))
    modal.get_by_role('button',name='预览修改').click()
    with page.expect_download() as download:
        more('导出 JSON')
    exported=root/'v3-unchanged.json'
    download.value.save_as(exported)
    assert json.loads(exported.read_text()) == original
    modal.locator('input[type=file]').set_input_files({'name':'invalid.json','mimeType':'application/json','buffer':b'{}'})
    expect(modal.get_by_role('alert')).to_contain_text('模板字段无效')
    modal.locator('input[type=file]').set_input_files(exported)
    expect(modal.get_by_role('alert')).to_have_count(0)
    modal.get_by_role('button', name='加载到当前会话').click()
    badge = page.locator('.composer-collaboration button').first
    expect(badge).to_contain_text(original['name'])
    expect(editor).to_have_value('保留这条草稿')
    expect(editor).to_be_focused()
    assert binding(cid)['template'] == original and binding(other)['template'] is None
    page.reload()
    expect(badge).to_contain_text('v'+original['version'])
    badge.click()
    modal.get_by_role('button', name='编辑', exact=True).click()
    role = original['roles'][0]
    form = modal.locator('form')
    modal.get_by_role('button', name=role['name'], exact=True).click()
    row = form.locator('.collab-fields:visible')
    row.get_by_label('角色名称', exact=True).fill('文献核查')
    row.get_by_role('textbox',name='角色指令',exact=True).fill('先核对 DOI 与原始材料。')
    row.get_by_label('模型', exact=True).fill('fixture-model')
    row.get_by_label('限定可用工具').check()
    row.get_by_label('工具 ID').fill('direct_read')
    row.get_by_label('Skills').fill('release-review')
    modal.get_by_role('button',name='论文写作',exact=True).click()
    row.get_by_label('工具建议').fill('建议先查看文献索引。')
    modal.get_by_role('button',name=role['name'],exact=True).click()
    expect(row.get_by_label('角色名称',exact=True)).to_have_value('文献核查')
    modal.get_by_role('button', name='预览修改').click()
    modal.get_by_role('button', name='应用到当前会话').click()
    expect(modal).to_have_count(0)
    changed = binding(cid)['template']
    assert changed['roles'][0]['skills'] == ['release-review'] and changed['roles'][0]['tools'] == ['direct_read']
    assert changed['roles'][0]['model']=='fixture-model' and changed['roles'][0]['name']=='文献核查'
    assert 'tools' not in changed['roles'][-1] and changed['roles'][-1]['instructions'].endswith('建议先查看文献索引。')
    assert next(t for t in library() if t['id']==original['id']) == original
    badge.click()
    with page.expect_download() as downloaded:
        more('导出 JSON')
    path = root/'exported-collaboration-template.json'
    downloaded.value.save_as(path)
    assert json.loads(path.read_text()) == changed
    more('另存为…')
    copy_id='browser-'+uuid4().hex[:8]
    modal.get_by_label('模板 ID').fill(copy_id)
    modal.get_by_label('名称', exact=True).fill('文献实验')
    modal.get_by_role('button', name='保存副本').click()
    expect(modal.get_by_role('status')).to_have_text('已保存到你的模板库。')
    assert binding(cid)['template'] == changed
    modal.get_by_role('button', name='应用到当前会话').click()
    expect(badge).to_contain_text('文献实验')
    badge.click()
    modal.get_by_role('button', name='编辑', exact=True).click()
    modal.get_by_role('textbox', name='模板名称', exact=True).fill('文献实验二')
    modal.get_by_role('button', name='预览修改').click()
    more('保存模板')
    expect(modal.get_by_role('status')).to_have_text('已保存到你的模板库。')
    assert binding(cid)['template']['name']=='文献实验'
    assert next(t for t in library() if t['id']==copy_id)['name']=='文献实验二'
    modal.locator('input[type=file]').set_input_files(path)
    expect(modal.locator('.collab-preview h3')).to_contain_text(original['name'])
    modal.get_by_role('button', name='应用到当前会话').click()
    expect(modal).to_have_count(0)
    assert binding(cid)['template'] == changed
    assert not messages, 'Configuration actions unexpectedly sent a user turn'
    editor.fill('记录科研协作验收')
    page.get_by_role('button', name='发送消息', exact=True).click()
    todo = page.locator('.composer-collaboration').get_by_role('button', name=re.compile('共享 Todo'))
    expect(todo).to_contain_text('0/1', timeout=30000)
    todo.click()
    expect(modal.get_by_text('检查文献', exact=True)).to_be_visible()
    expect(modal.get_by_text('核对原始引用')).to_be_visible()
    modal.get_by_text('成果引用',exact=False).click()
    expect(modal.get_by_text('refs.bib')).to_be_visible()
    modal.get_by_role('button',name='模板概览',exact=True).click()
    modal.get_by_role('button',name='卸载模板').click()
    expect(modal).to_have_count(0)
    page.set_viewport_size({'width':390,'height':844})
    page.reload()
    expect(todo).to_be_visible()
    assert binding(cid)['template'] is None and binding(cid)['todo']['version']==1
    assert binding(other)['todo']['version']==0
    todo.click()
    expect(modal.get_by_text('检查文献',exact=True)).to_be_visible()
    modal.get_by_role('combobox',name='模板内容').click()
    modal.get_by_role('option',name='研究规划',exact=True).click()
    modal.get_by_text('角色定位',exact=True).click()
    expect(modal.locator('details[open] p')).to_contain_text('research_proposal.md')
    expect(modal.get_by_role('button',name='加载到当前会话')).to_be_in_viewport()
    assert modal.locator('.collab-detail').evaluate('(el) => el.scrollWidth <= el.clientWidth')
    assert modal.evaluate('(el) => el.scrollWidth <= el.clientWidth')
    expect(modal.get_by_role('button',name='关闭')).to_be_visible()
    assert len(messages)==1 and not errors, (messages, errors)
    browser.close()
    print('Direct UI passed: browse/load, draft retention, role edits, library isolation, save and save as, import/export, switch/unload, model tool Todo, mobile refresh, no extra runs.')
