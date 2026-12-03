"""Exercise Direct workbench tabs with the real chat API and a gated model fixture."""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

root = Path(sys.argv[1])
fixture = json.loads((root / 'fixture.json').read_text())
base = fixture['url']
workspace = root/'workspace'
commit = 'docs: verify the Direct commit trail'
subprocess.run(['git','init','--quiet','--initial-branch=main',str(workspace)],check=True)
subprocess.run(['git','-C',str(workspace),'add','checklist.md'],check=True)
subprocess.run(['git','-C',str(workspace),'-c','user.name=Browser QA','-c','user.email=qa@example.invalid',
                '-c','commit.gpgsign=false','commit','--quiet','--allow-empty','-m',commit],check=True)
screenshots = Path(os.environ['CHAT_SCREENSHOTS']) if 'CHAT_SCREENSHOTS' in os.environ else None

def snapshot(page, name):
    if screenshots:
        page.evaluate("() => Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished))")
        page.screenshot(path=screenshots / (name + '.png'))

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_PATH'))
    for width in (1365, 390):
        mobile = width <= 600
        ctx = browser.new_context(viewport={'width': width, 'height': 880}, color_scheme='dark' if mobile else 'light',
                                  is_mobile=mobile, has_touch=mobile, reduced_motion='reduce' if mobile else 'no-preference')
        name, value = fixture['cookie'].split('=', 1)
        ctx.add_cookies([{'name': name, 'value': value, 'url': base}])
        ctx.add_init_script("localStorage.setItem('agenthub.configuration.language','zh-CN')")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        created = ctx.request.post(base+'/api/chat/conversations?mode=direct', headers={'Origin':base}, data={})
        assert created.ok
        cid = created.json()['id']
        page.goto(base+'/chat#conversation/'+cid)
        editor = page.locator('.composer-input')
        expect(editor).to_be_visible()
        rail = page.locator('#workspace-rail')
        expect(rail).to_have_count(1)
        assert rail.evaluate('el=>el.inert')==mobile
        expect(page.locator('.dh-topbar-actions button')).to_have_count(3)

        # Restore the original dial with real catalog capabilities and persist the selection on this thread.
        page.get_by_role('button',name=re.compile('模型连接 ·')).click()
        choice = page.get_by_role('dialog',name='对话模型')
        slider = choice.get_by_role('slider',name='思考强度')
        expect(slider).to_be_visible()
        if slider.get_attribute('aria-valuetext')!='模型默认':
            with page.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/'+cid+'/model')) as reset:
                slider.press('Home')
            assert reset.value.ok and reset.value.json()['effort'] is None
        expect(slider).to_have_attribute('aria-valuetext','模型默认')
        choice.get_by_role('button',name=re.compile('模型连接 ·')).click()
        expect(choice.get_by_role('menuitemradio',checked=True)).to_contain_text('fixture-direct')
        page.keyboard.press('Escape')
        slider = choice.get_by_role('slider',name='思考强度')
        with page.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/'+cid+'/model')) as saved:
            slider.press('End')
        assert saved.value.ok and saved.value.json()['effort']=='high'
        snapshot(page, f'direct-model-{width}')
        page.keyboard.press('Escape')
        editor.fill('显示一次用量')
        editor.press('Enter')
        expect(page.locator('.assistant-message').last).to_contain_text('普通模式已列出目录。',timeout=20000)

        # Add the tools to the existing launcher and keep each as its own workbench tab.
        page.get_by_role('button',name='工作区面板',exact=True).click()
        workbench = page.locator('#chat-workbench')
        home = workbench.get_by_role('tabpanel',name='新标签页')
        launchers = home.locator('.ah-launcher-tile')
        expect(launchers).to_have_text(['文件管理器','终端','文件改动','内置浏览器','检查点','上下文用量','提交轨迹'])
        workbench.evaluate("el => Promise.allSettled(el.getAnimations().map(a=>a.finished))")
        snapshot(page, f'direct-workbench-{width}')
        home.get_by_role('button',name='上下文用量',exact=True).click()
        context_tab = workbench.get_by_role('tab',name='上下文用量',exact=True)
        expect(context_tab).to_be_focused()
        usage = workbench.get_by_role('tabpanel',name='上下文用量').get_by_role('region',name='上下文用量')
        expect(usage.locator('.ah-ctx-cap')).to_have_text('3.1K / 8.2K')
        expect(usage.locator('.ah-ctx-bar-track')).to_have_count(1)
        expect(usage.locator('.ah-ctx-bar-track')).to_have_css('height','12px')
        expect(usage.locator('.ah-ctx-row-card')).to_have_count(8)
        expect(usage.locator('.ah-ctx-bar-track')).to_have_attribute('aria-label','对话输入构成')
        expect(usage.locator('.ah-ctx-bar-parts')).to_have_attribute('style','width: 37.5%;')
        assert usage.locator('.ah-ctx-body').evaluate("el=>[...el.children].map(child=>child.className)") == [
            'ah-ctx-summary','ah-ctx-bar-wrap','ah-ctx-rows'
        ]
        workbench.get_by_role('button',name='新标签页',exact=True).click()
        home.get_by_role('button',name='提交轨迹',exact=True).click()
        commit_tab = workbench.get_by_role('tab',name='提交轨迹',exact=True)
        expect(commit_tab).to_be_focused()
        commit_pane=workbench.get_by_role('tabpanel',name='提交轨迹')
        expect(commit_pane.get_by_text(commit,exact=True).first).to_be_visible()
        snapshot(page, f'commit-tab-{width}')
        context_tab.click()
        expect(usage).to_be_visible()
        snapshot(page, f'context-tab-{width}')
        if mobile:
            workbench.get_by_role('button',name='关闭工作台').click()

        suffix=f'{width}-{cid[-8:]}'
        editor.fill(f'检查用量增长 {suffix}')
        if mobile:
            editor.press('Enter')
            # The mobile workbench overlays the editor. The existing usage ring leads back to the tab.
            page.locator('.composer-context').click()
            page.get_by_role('button',name='查看用量明细').click()
            expect(context_tab).to_be_focused()
        else:
            # Keep the already visible inspector mounted across the entire turn.
            page.evaluate("""() => {
              window.readings=[];
              const sample=()=> {
                const out=document.querySelector('.ah-ctx-cap');
                window.readings.push(out?.textContent ?? null);
                if(window.recordUsage)requestAnimationFrame(sample);
              };
              window.recordUsage=true; requestAnimationFrame(sample);
            }""")
            editor.press('Enter')
        deadline=time.monotonic()+9
        while not (root/f'waiting-{suffix}').exists() and time.monotonic()<deadline:
            time.sleep(.05)
        assert (root/f'waiting-{suffix}').read_text()=='high'
        expect(usage.locator('.ah-ctx-cap')).to_have_text('3.1K / 8.2K')
        live = ctx.request.get(base+'/api/chat/conversations/'+cid+'/context').json()
        assert live['inputTokens']==3072 and live['previous'] is True
        (root/f'report-{suffix}').touch()
        expect(usage.locator('.ah-ctx-cap')).to_have_text('4.6K / 8.2K',timeout=9000)
        expect(usage.locator('.ah-ctx-cache-pill')).to_contain_text('44.4%')
        if not mobile:
            readings = page.evaluate("() => {window.recordUsage=false; return window.readings}")
            assert all(value is not None and re.fullmatch(r'\d+\.\dK / 8\.2K',value) for value in readings)
            numbers = [float(v.split('K',1)[0]) for v in readings]
            assert numbers == sorted(numbers) and any(3.1 < n < 4.6 for n in numbers), numbers
        else:
            assert not usage.locator('.ah-ctx-growth').evaluate_all("els => els.some(el=>el.getAnimations().length)")
        workbench.get_by_role('button',name='关闭工作台').click()
        expect(workbench).to_be_hidden()

        last_trace = page.locator('.ah-thinking-compact').last
        expect(last_trace).to_be_visible()
        assert last_trace.evaluate("""el => Math.abs(el.getBoundingClientRect().width -
          el.closest('.workflow-block').getBoundingClientRect().width) <= 1""")
        if not mobile:
            for trial_width in (1365, 1728, 982):
                page.set_viewport_size({'width':trial_width,'height':880})
                for trigger, target in [('待处理事项', '#pending-tray'), ('提交轨迹','#activity-tray')]:
                    page.locator('.dh-topbar').get_by_role('button',name=trigger,exact=True).click()
                    tray=page.locator(target)
                    expect(tray).to_be_visible()
                    assert tray.evaluate("""tray => {
                      const edge=document.querySelector('.transcript-inner').getBoundingClientRect().right;
                      const bounds=tray.getBoundingClientRect();
                      return Math.abs(bounds.width-Math.max(260,innerWidth-edge-12))<=2 &&
                        Math.abs(innerWidth-bounds.right-12)<=2;
                    }"""), f'{target} misaligned at {trial_width}px'
                    if target=='#activity-tray':
                        expect(tray.get_by_text(commit,exact=True).first).to_be_visible()
                    if trial_width==1728:
                        snapshot(page, target.lstrip('#')+'-desktop')
                    page.keyboard.press('Escape')
                    expect(tray).to_be_hidden()
        else:
            for trigger, target in [('待处理事项', '#pending-tray'), ('提交轨迹','#activity-tray')]:
                page.locator('.dh-topbar').get_by_role('button',name=trigger,exact=True).click()
                tray=page.locator(target)
                expect(tray).to_be_visible()
                assert round(tray.bounding_box()['width'])==width
                page.keyboard.press('Escape')
                expect(tray).to_be_hidden()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if mobile:
            page.set_viewport_size({'width':320,'height':730})
            page.get_by_role('button',name='工作区面板',exact=True).click()
            expect(usage.locator('.ah-ctx-cap')).to_contain_text('4.6K')
            expect(workbench.get_by_role('tab',name='提交轨迹')).to_have_count(1)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors, errors
        ctx.close()
    browser.close()

print('PASS: stable usage before provider reports, incremental animation, existing right workbench tabs, effort dial, adaptive trays and trace width')
