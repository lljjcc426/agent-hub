"""Check the workspace against a signed-in chat fixture with an existing conversation.

python tests/browser/workspace-theme.py <fixture directory> <evidence directory>
Set PLAYWRIGHT_CHANNEL=msedge to exercise Edge. No model or device calls.
"""
import json
import os
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

root, out = map(Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
fixture = json.loads((root / 'browser.json').read_text())
base = fixture['base']
name, value = fixture['cookie'].split('=', 1)

# Measure the actual rendered foreground over all ancestor backgrounds, including
# the composer's focus state. The status and title use inherited colors.
contrast = r"""(elements, pseudo) => {
  const rgb = s => s.match(/[\d.]+/g).map(Number);
  const over = (fg, bg) => fg.slice(0, 3).map((v, i) =>
    v * (fg[3] ?? 1) + bg[i] * (1 - (fg[3] ?? 1)));
  const luminance = c => c.reduce((sum, value, i) => {
    const v = value / 255;
    const linear = v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][i];
  }, 0);
  return elements.map(el => {
    const ancestors = [];
    for (let n = el; n; n = n.parentElement) ancestors.unshift(n);
    const bg = ancestors.reduce((b, n) => over(rgb(getComputedStyle(n).backgroundColor), b), [255,255,255]);
    const fg = over(rgb(getComputedStyle(el, pseudo).color), bg);
    const a = luminance(fg), b = luminance(bg);
    return {ratio: (Math.max(a,b) + .05) / (Math.min(a,b) + .05), background: b};
  });
}"""


def readable(selector, pseudo=None):
    samples = page.locator(selector).evaluate_all(contrast, pseudo)
    assert samples and all(v['ratio'] >= 4.5 for v in samples), (selector, samples)
    if theme == 'dark':
        assert all(v['background'] < .18 for v in samples), (selector, samples)
    return round(min(v['ratio'] for v in samples), 2)


def conversation(route):
    response = route.fetch()
    data = response.json()
    steps = [dict(id=str(i), title='Task ' + str(i), state=state, after=[str(i - 1)] if i else [])
             for i, state in enumerate(states)]
    data.update(run=dict(id='turn', state='completed', createdAt=1, endedAt=5),
                publicPlans=[dict(id='plan', runId='turn', title='Plan', todo=True,
                                  live='running' in states, steps=steps)])
    route.fulfill(response=response, json=data)


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel=os.getenv('PLAYWRIGHT_CHANNEL'))
    context = browser.new_context(viewport={'width': 1560, 'height': 900}, locale='zh-CN',
                                  color_scheme='dark', reduced_motion='no-preference')
    context.add_cookies([dict(name=name, value=value, url=base)])
    page = context.new_page()
    page.route('**/api/chat/conversations/*?withPending=*', conversation)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    header = page.locator('.roppo-todo__header')
    frame = page.locator('.chat-composer-frame')
    for states in (['completed'] * 5, ['completed', 'running', 'blocked', 'pending', 'completed']):
        page.goto(base + '/chat')
        expect(header).to_be_visible()
        if header.get_attribute('aria-expanded') != 'true':
            header.click()
        expect(page.locator('.roppo-todo__task')).to_have_count(5)
        expect(page.locator('.roppo-todo__disclosure')).to_have_css('opacity', '1')
        page.mouse.move(10, 10)
        for theme in ('dark', 'light', 'dark'):
            page.emulate_media(color_scheme=theme)
            expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
            page.locator('.chat-composer-input').focus()
            title = readable('.roppo-todo__title')
            tasks = readable('.roppo-todo__task')
            status = readable('.roppo-todo__state')
            readable('.roppo-todo__count')
            print(theme, states[1], dict(title=title, tasks=tasks, status=status))
            if theme == 'dark':
                readable('.chat-composer-input', '::placeholder')
                # Wait for the focus transition before checking the frame and divider.
                for selector, edge in [('.chat-composer-frame', 'borderTopColor'), ('.roppo-todo', 'borderBottomColor')]:
                    page.wait_for_function(r"""([selector, edge]) => {
                      const el = document.querySelector(selector);
                      return !el.getAnimations().length &&
                        Math.max(...getComputedStyle(el)[edge].match(/\d+/g).slice(0,3)) < 150;
                    }""", arg=[selector, edge], timeout=3000)
        frame.screenshot(path=out / ('composer-' + states[1] + '.png'))
    page.locator('.chat-composer button[title^="模型连接"]').click()
    expect(page.locator('.roppo-model-picker')).to_be_visible()
    readable('.roppo-model-picker__identity strong')
    readable('.roppo-model-picker__configure')
    page.keyboard.press('Escape')
    page.locator('[data-top-roppo-trigger]').first.click()
    panel = page.locator('.roppo-appearance-panel')
    expect(panel.locator('.roppo-swatches button')).to_have_count(12)
    expect(panel.locator('.roppo-actions')).to_have_count(0)
    avatar = panel.locator('.roppo-stage[role="button"]')
    avatar.click()
    expect(avatar).to_have_attribute('data-gesture', 'wave')
    page.keyboard.press('Escape')
    expect(panel).to_have_count(0)
    expect(page.locator('.conversation-sidebar__dock button[title="元素总览"]')).to_have_count(0)
    expect(page.get_by_role('button', name='新建群聊', exact=True)).to_have_count(0)
    expect(page.get_by_role('button', name='新建助理', exact=True).first).to_be_visible()
    expect(page.locator('.conversation-sidebar .roppo-stage').first).to_have_css('width', '64px')
    page.keyboard.press('Control+Shift+n')
    expect(page.get_by_role('dialog', name='新建群聊')).to_have_count(0)
    page.locator('.conversation-sidebar__dock button[title="通用设置"]').click()
    settings = page.locator('.settings-dialog')
    settings.get_by_role('button', name='用量', exact=True).click()
    expect(settings.locator('[data-usage-level]').first).to_be_visible()
    for theme in ('dark', 'light', 'dark'):
        page.emulate_media(color_scheme=theme)
        expect(page.locator('html')).to_have_attribute('data-settings-theme', theme)
        title = readable('.usage-context > div > div:first-child > span:nth-child(2)')
        detail = readable('.usage-context > div > div:last-child')
        readable('.usage-summary > div > div')
        readable('.usage-months')
        palette = settings.locator('.settings-usage').evaluate(r"""root => {
          const bg = el => getComputedStyle(el).backgroundColor;
          const rgb = color => color.match(/\d+/g).slice(0, 3).map(Number);
          const legend = Array.from(root.querySelectorAll('[data-legend-level]'), bg);
          const divider = getComputedStyle(root.querySelector('.usage-summary > div + div'));
          return {
            matches: Array.from(root.querySelectorAll('[data-usage-level]'))
              .every(el => bg(el) === legend[el.dataset.usageLevel]),
            scale: legend.map(color => rgb(color).reduce((a, b) => a + b)),
            divider: rgb(divider.borderInlineStartColor)
          };
        }""")
        scale = palette['scale']
        assert palette['matches'] and len(scale) == len(set(scale)) == 5, palette
        assert scale == sorted(scale, reverse=theme == 'light'), palette
        if theme == 'dark':
            assert scale[0] < 240 and max(palette['divider']) < 150, palette
        print(theme, 'usage', dict(title=title, detail=detail))
    settings.locator('.settings-detail').screenshot(path=out / 'usage-dark.png')
    page.set_viewport_size({'width': 390, 'height': 844})
    assert settings.locator('.settings-usage').evaluate("""root => {
      const rows = new Set(Array.from(root.querySelectorAll('.usage-summary > div'), el => el.offsetTop));
      const months = root.querySelector('.usage-months');
      return rows.size === 2 && months.scrollWidth <= months.clientWidth && root.scrollWidth <= root.clientWidth;
    }""")
    page.set_viewport_size({'width': 1560, 'height': 900})

    # Exercise the unsaved draft only. Seek the transition to its midpoint so
    # the test does not depend on the machine's frame rate or timer precision.
    settings.get_by_role('button', name='设备连接', exact=True).click()
    settings.get_by_role('button', name='添加设备', exact=True).click()
    toggle = settings.get_by_role('switch', name='允许 AI 使用')
    expect(toggle).not_to_be_checked()
    move = """input => {
      const track = input.nextElementSibling;
      const x = () => new DOMMatrixReadOnly(getComputedStyle(track, '::before').transform).m41;
      const start = x();
      input.click();
      const slide = track.getAnimations({subtree: true}).find(a => a.transitionProperty === 'transform');
      if (!slide) return [start, x()];
      slide.pause();
      slide.currentTime = slide.effect.getComputedTiming().duration / 2;
      const mid = x();
      slide.finish();
      return [start, mid, x()];
    }"""
    start, mid, end = toggle.evaluate(move)
    assert start == 0 < mid < end, (start, mid, end)
    expect(toggle).to_be_checked()
    back, mid, off = toggle.evaluate(move)
    assert end == back > mid > off == 0, (back, mid, off)
    page.emulate_media(reduced_motion='reduce')
    assert toggle.evaluate(move) == [0, end]
    toggle.press('Space')
    expect(toggle).not_to_be_checked()
    settings.get_by_role('button', name='取消', exact=True).click()
    assert not errors, errors
    browser.close()
