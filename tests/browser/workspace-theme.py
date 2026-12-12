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
    page.mouse.click(280, 230)
    page.locator('button[title="元素总览"]').click()
    gallery = page.locator('.roppo-gallery-controls')
    actions = gallery.locator('.roppo-actions button')
    expect(actions).to_have_count(8)
    readable('.roppo-gallery-controls .roppo-actions button')
    actions.last.click()
    expect(gallery.locator('.roppo-stage[role="button"]')).to_have_attribute('data-gesture', 'dance')
    assert not errors, errors
    browser.close()
