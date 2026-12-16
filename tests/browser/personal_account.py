"""Real local account flow. Run against tests/fixtures/personal-account-preview.ts, never a user host.
Usage: .local/browser-venv/bin/python tests/browser/personal_account.py <fixture-root> <evidence-dir>
The fixture must have no owner on its first run. All credentials below are synthetic.
"""
import json, os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
root=Path(sys.argv[1]); evidence=Path(sys.argv[2]); evidence.mkdir(parents=True,exist_ok=True)
info=json.loads((root/'browser.json').read_text()); base=info['base']; errors=[]
username='roppo.'+'x'*34
password='test-only personal passphrase'; new_password='test-only changed passphrase'; recovered_password='test-only recovered passphrase'
with sync_playwright() as p:
    browser=p.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    context=browser.new_context(viewport={'width':1440,'height':960},device_scale_factor=1,color_scheme='dark')
    page=context.new_page();page.set_default_timeout(6500);page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base+'/auth');expect(page.get_by_role('heading',name='Open Roppo to get started.')).to_be_visible()
    assert page.locator('html').get_attribute('data-theme')=='dark', 'login must follow the system appearance'
    page.emulate_media(color_scheme='light')
    expect(page.locator('html')).to_have_attribute('data-theme','light')
    page.goto(info['url']);expect(page.get_by_role('heading',name='Create your account.')).to_be_visible()
    assert 'pair=' not in page.url
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'setup-desktop-light.png'),full_page=True)
    page.set_viewport_size({'width':390,'height':844});page.wait_for_timeout(250);page.screenshot(path=str(evidence/'setup-mobile-light.png'),full_page=True)
    page.set_viewport_size({'width':1440,'height':960})
    page.get_by_label('Your name',exact=True).fill('Alex')
    page.get_by_label('Username',exact=True).fill(username)
    page.get_by_label('Password',exact=True).fill(password)
    page.get_by_label('Confirm password',exact=True).fill('not the same passphrase')
    # Native HTML pattern uses Unicode sets (v mode). Exercise punctuation and reject before any POST.
    setup_posts=[]
    page.on('request',lambda request:setup_posts.append(request.url) if request.method=='POST' and request.url.endswith('/account/setup') else None)
    name=page.get_by_label('Username',exact=True)
    for value in ['roppo.test','roppo_test','roppo-test']:
        name.fill(value);assert name.evaluate('(el)=>el.checkValidity()'),value
    for value in ['a b','a@b','_abc','.abc']:
        name.fill(value);assert not name.evaluate('(el)=>el.checkValidity()'),value
        page.get_by_role('button',name='Create account',exact=True).click()
    assert not setup_posts
    name.fill(username)
    page.get_by_role('button',name='Create account',exact=True).click()
    expect(page.get_by_role('alert')).to_contain_text('passwords do not match')
    page.get_by_label('Confirm password',exact=True).fill(password)
    page.emulate_media(color_scheme='dark')
    assert page.get_by_label('Password',exact=True).input_value()==password
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'setup-desktop-dark.png'),full_page=True)
    page.emulate_media(color_scheme='light')
    page.get_by_role('button',name='Create account',exact=True).click()
    expect(page.get_by_role('heading',name='Keep a way back in.')).to_be_visible()
    code=page.get_by_label('Recovery code',exact=True).inner_text()
    assert len(code)>40
    expect(page.get_by_role('button',name='Enter workspace')).to_be_disabled()
    with page.expect_download() as download_info:page.get_by_role('button',name='Download',exact=True).click()
    assert download_info.value.suggested_filename=='roppo-recovery-code.txt'
    page.get_by_label('I saved my recovery code').check()
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'recovery-desktop-light.png'),full_page=True,mask=[page.get_by_label('Recovery code',exact=True)])
    page.get_by_role('button',name='Enter workspace').click()
    def workspace(pg):
        expect(pg.locator('.conversation-sidebar')).to_be_visible(timeout=15000)
        assert pg.url.startswith(base+'/chat')
    def account():
        page.get_by_role('button',name='通用设置',exact=True).click()
        page.get_by_role('button',name='账号与数据',exact=True).click()
        page.get_by_role('button',name='管理账号',exact=True).click()
    def logout():
        page.get_by_role('button',name='退出登录',exact=True).click()
    workspace(page)
    assert [tab for tab in context.pages if tab.url.startswith(base)]==[page]
    popups=[];page.on("popup",lambda tab:popups.append(tab))
    for path in ('/configure','/configure/','/usage','/account','/chat?view=classic','/memory-workbench','/webhook-workbench','/router-management','/router-proactive','/api-usage/view','/chat-assets/index.js'):
        response=page.request.get(base+path,max_redirects=0)
        assert response.status==404 and 'location' not in response.headers,path
    url=page.url
    page.locator('button[title^="模型连接 ·"]').first.click()
    page.get_by_role('button',name='模型连接设置',exact=True).click()
    expect(page.locator('.settings-nav [aria-current]')).to_have_text('模型与推理')
    assert page.url==url and not popups
    page.get_by_role('button',name='设备连接',exact=True).click()
    expect(page.locator('.settings-nav [aria-current]')).to_have_text('设备连接')
    page.get_by_role('button',name='关闭设置',exact=True).click()
    expect(page.locator('.settings-dialog')).to_have_count(0)
    page.get_by_role('button',name='连接与工具',exact=True).click()
    page.get_by_role('button',name='连接器设置',exact=True).click()
    expect(page.locator('.settings-nav [aria-current]')).to_have_text('连接器')
    assert page.url==url and not popups
    page.get_by_role('button',name='关闭设置',exact=True).click()
    expect(page.locator('.settings-dialog')).to_have_count(0)
    account()
    page.get_by_label('显示名称',exact=True).fill('Alex Local')
    page.get_by_role('button',name='保存',exact=True).click()
    expect(page.locator('.settings-rail-footer')).to_contain_text('Alex Local')
    page.screenshot(path=str(evidence/'account-desktop-light.png'))
    logout()
    expect(page.get_by_role('heading',name='Welcome back.')).to_be_visible()
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'login-desktop-light.png'),full_page=True)
    page.get_by_label('Username',exact=True).fill(username)
    page.get_by_label('Password',exact=True).fill('wrong password')
    page.get_by_role('button',name='Sign in',exact=True).click()
    expect(page.get_by_role('alert')).to_contain_text('username or password is incorrect')
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'login-error-desktop.png'),full_page=True)
    page.get_by_label('Password',exact=True).fill(password)
    page.get_by_role('button',name='Show password',exact=True).click()
    assert page.get_by_label('Password',exact=True).get_attribute('type')=='text'
    page.get_by_role('button',name='Hide password',exact=True).click()
    page.get_by_role('button',name='Sign in',exact=True).click()
    workspace(page)
    other=browser.new_context(); second=other.new_page();second.goto(base+'/auth')
    second.get_by_label('Username',exact=True).fill(username);second.get_by_label('Password',exact=True).fill(password);second.get_by_role('button',name='Sign in',exact=True).click()
    workspace(second)
    account()
    page.get_by_text('更改密码',exact=True).click()
    page.get_by_label('当前密码',exact=True).fill(password)
    page.get_by_label('新密码',exact=True).fill(new_password)
    page.get_by_label('确认新密码',exact=True).fill(new_password)
    page.get_by_role('button',name='保存密码',exact=True).click()
    expect(page.get_by_text('密码已更新',exact=True)).to_be_visible()
    second.reload();expect(second.get_by_role('heading',name='Welcome back.')).to_be_visible()
    logout()
    page.get_by_role('button',name='Forgot password?',exact=True).click()
    page.get_by_label('Username',exact=True).fill(username);page.get_by_label('Recovery code',exact=True).fill(code)
    page.get_by_label('Password',exact=True).fill(recovered_password);page.get_by_label('Confirm password',exact=True).fill(recovered_password)
    page.get_by_role('button',name='Reset password',exact=True).click()
    expect(page.get_by_role('heading',name='Keep a way back in.')).to_be_visible()
    assert page.get_by_label('Recovery code',exact=True).inner_text()!=code
    page.get_by_label('I saved my recovery code').check();page.get_by_role('button',name='Enter workspace').click()
    workspace(page)
    account()
    page.get_by_text('重新生成恢复码',exact=True).click()
    page.get_by_label('当前密码',exact=True).fill(recovered_password)
    page.get_by_role('button',name='生成新恢复码',exact=True).click()
    expect(page.locator('.settings-form [role="status"] code')).to_be_visible()
    assert page.locator('.settings-form [role="status"] code').inner_text()!=code
    # Browser restart / persistent cookie proof; host restart is covered by HTTP regression.
    storage=context.storage_state(); context.close()
    context=browser.new_context(storage_state=storage,viewport={'width':1440,'height':960});page=context.new_page();page.set_default_timeout(6500);page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base+'/chat')
    workspace(page)
    assert page.request.post(base+'/account/logout-all',data={},headers={'origin':base}).ok
    page.goto(base+'/chat')
    page.get_by_role('button',name='中文',exact=True).click()
    page.emulate_media(color_scheme='dark')
    page.set_viewport_size({'width':390,'height':844});page.emulate_media(reduced_motion='reduce')
    expect(page.get_by_role('heading',name='欢迎回来。')).to_be_visible()
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'login-mobile-dark-zh.png'),full_page=True)
    page.emulate_media(color_scheme='light')
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'login-mobile-light-zh.png'),full_page=True)
    page.get_by_role('button',name='忘记密码？',exact=True).click()
    page.wait_for_timeout(250);page.screenshot(path=str(evidence/'recover-mobile-light-zh.png'),full_page=True)
    for width in [320,760,1024,1440]:
        page.set_viewport_size({'width':width,'height':900})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
    page.set_viewport_size({'width':390,'height':844})
    page.get_by_role('button',name='返回登录').click()
    page.get_by_label('用户名',exact=True).focus();page.keyboard.press('Tab')
    assert page.locator(':focus').get_attribute('name')=='password'
    assert page.locator(':focus').evaluate('(el)=>getComputedStyle(el).outlineStyle')!='none'
    assert page.locator('.auth-content').evaluate('(el)=>getComputedStyle(el).animationName')=='none'
    assert page.evaluate("[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length).every(b=>b.getBoundingClientRect().height>=44)")
    page.get_by_label('用户名',exact=True).fill(username);page.get_by_label('密码',exact=True).fill(recovered_password)
    context.set_offline(True);page.get_by_role('button',name='登录',exact=True).click()
    expect(page.get_by_role('alert')).to_contain_text('无法连接 Roppo')
    expect(page.get_by_role('button',name='登录',exact=True)).to_be_enabled()
    assert page.get_by_label('用户名',exact=True).input_value()==username
    context.set_offline(False)
    assert not errors,errors
    (evidence/'result.json').write_text(json.dumps({'passed':True,'consoleErrors':errors,'checks':['bootstrap','password and recovery','profile and revocation','workspace-only navigation','model, device and connector settings','retired URLs return 404','offline and mobile login']},indent=2))
    browser.close()
print(json.dumps({'passed':True,'evidence':str(evidence)}))
