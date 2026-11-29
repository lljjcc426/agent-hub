/** Fixed program for the installed Ego Lite CLI. Only the serialized request varies. */
export const egoSpaceScript=String.raw`
const result = value => console.log('ROPPO_EGO ' + JSON.stringify(value));
try {
  const {name, id, operation, args, profile, expected} = request;
  const matches = (await listTaskSpaces()).filter(space => space.name === name);
  if (matches.length > 1 || id !== undefined && matches[0]?.id !== id) throw Error('ego_space_missing');
  const existing = matches[0];
  if (operation === 'status') {
    if (!existing) throw Error('ego_space_missing');
    result({ok:true, value:{id:existing.id, ownership:existing.ownership}});
    return;
  }
  if (operation === 'prepare') {
    if (existing?.ownership === 'agentDelegatedToUser') {
      result({ok:true, value:{id:existing.id,delegated:true}});
      return;
    }
    if (existing && existing.ownership !== 'agent') throw Error('ego_space_control');
    const task = existing ? await taskSpace(existing.id) : await taskSpace(name, profile ? {profileId:profile} : undefined);
    const tabs = existing ? await task.tabs() : [];
    const page = existing
      ? (tabs.find(tab=>tab.active && tab.label) ?? tabs.find(tab=>tab.label))?.page ?? await task.newPage()
      : task.page('p1');
    if (!existing || await page.url() === 'about:blank') {
      const html = '<title>' + name + '</title><meta charset=utf-8><p>Ego Lite · Roppo</p>';
      await page.goto('data:text/html,' + encodeURIComponent(html));
    }
    if (args[0]) {
      await page.cdp('Page.bringToFront');
      await task.handOff();
    }
    result({ok:true, value:{id:task.spaceId,delegated:!!args[0]}});
    return;
  }
  if (!existing) throw Error('ego_space_missing');
  if (operation === 'open_for_user') {
    const delegated = existing.ownership === 'agentDelegatedToUser';
    if (!delegated && existing.ownership !== 'agent') throw Error('ego_space_control');
    const task = delegated ? await takeOverTaskSpace(existing.id) : await taskSpace(existing.id);
    try {
      const tabs = await task.tabs();
      const first = tabs[0];
      const blank = tabs.length === 1 && (first.url === 'about:blank' || (first.title === name && first.url.startsWith('data:text/html,')));
      const page = !args[1] && blank && first.label ? first.page : await task.newPage();
      await page.goto(args[0], {waitUntil:'domcontentloaded'});
      await page.cdp('Page.bringToFront');
    } finally {
      if (delegated) await task.handOff();
    }
    result({ok:true});
    return;
  }
  if (operation === 'handoff' && existing.ownership === 'agentDelegatedToUser') {
    result({ok:true});
    return;
  }
  let task;
  if (operation === 'return' && existing.ownership === 'agentDelegatedToUser') {
    task = await takeOverTaskSpace(existing.id);
    const active = (await task.tabs()).find(tab => tab.active);
    if (active && !active.label) await task.adopt(active.page);
  } else {
    if (existing.ownership !== 'agent') throw Error('ego_space_control');
    task = await taskSpace(existing.id);
  }
  if (operation === 'handoff') {
    await task.handOff();
    result({ok:true});
    return;
  }
  const tabs = (await task.tabs()).filter(tab => tab.label);
  const selected = tabs.find(tab => tab.active) ?? tabs[0];
  if (operation === 'list' || operation === 'return') {
    result({ok:true,value:{tabs:tabs.map((tab,index)=>({tabId:'t'+tab.label.slice(1),index,active:tab===selected,url:tab.url,title:tab.title}))}});
    return;
  }
  if (operation === 'new_tab') {
    const next = await task.newPage();
    if (args[0] !== 'about:blank') await next.goto(args[0], {waitUntil:'domcontentloaded'});
    await next.cdp('Page.bringToFront');
    result({ok:true});
    return;
  }
  if (!selected) throw Error('ego_space_no_tab');
  const page = selected.page;
  let value;
  switch(operation) {
    case 'open': await page.goto(args[0], {waitUntil:'domcontentloaded'}); break;
    case 'snapshot': {
      const snapshot = await page.snapshot({scope:'full_page'});
      const {createHash} = await import('node:crypto');
      value = {snapshot:snapshot.replace(/(\[ref=)(\d+)(?=[,\]])/g,'$1e$2'),
        check:{target:page.targetId,digest:createHash('sha256').update(snapshot).digest('hex')}};
      break;
    }
    case 'click': case 'fill': case 'press': {
      const snapshot = await page.snapshot({scope:'full_page'});
      const {createHash} = await import('node:crypto');
      if (!expected || expected.target !== page.targetId || expected.digest !== createHash('sha256').update(snapshot).digest('hex')) throw Error('browser_stale_snapshot');
      if (operation === 'press') {
        await page.keyboard.press(args[0]);
        break;
      }
      const ref = /^@?e(\d+)$/.exec(args[0]);
      if (!ref) throw Error('browser_stale_snapshot');
      const target = '@'+ref[1];
      if (operation === 'click') await page.click(target);
      else await page.fill(target,args[1]);
      break;
    }
    case 'scroll': {
      const amount = Number(args[1]);
      const delta = {up:[0,-amount],down:[0,amount],left:[-amount,0],right:[amount,0]}[args[0]];
      await page.evaluate(([x,y])=>window.scrollBy(x,y),delta);
      break;
    }
    case 'select_tab': case 'close_tab': {
      const tab = tabs.find(tab=>'t'+tab.label.slice(1) === args[0]);
      if (!tab) throw Error('browser_tab_missing');
      if (operation === 'select_tab') await tab.page.cdp('Page.bringToFront');
      else {
        if (tab.openedBy !== 'agent' || tabs.length <= 1) throw Error('ego_user_tab');
        await tab.page.close();
      }
      break;
    }
    case 'back': case 'forward': {
      const history = await page.cdp('Page.getNavigationHistory');
      const entry = history.entries[history.currentIndex + (operation === 'back' ? -1 : 1)];
      if (entry) await page.cdp('Page.navigateToHistoryEntry',{entryId:entry.id});
      break;
    }
    case 'reload': await page.reload({waitUntil:'domcontentloaded'}); break;
    default: throw Error('ego_action_unavailable');
  }
  result({ok:true,value});
} catch(error) {
  const code = String(error?.code ?? error?.message ?? '');
  result({ok:false,code:/^(?:EGO_[A-Z_]+|ego_[a-z_]+|browser_[a-z_]+)$/.test(code) ? code : 'ego_browser_failed'});
}
`
