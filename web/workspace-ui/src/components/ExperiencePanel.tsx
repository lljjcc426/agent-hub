import { useEffect, useState } from 'react';
import { command, request, threadPath } from '../live/api';

type Item = {
  id:string; parent?:string; when:string; method:string; exception:string; program?:string;
  versioned?:boolean; supersedes?:string[]; inspected:number; paused:boolean; locked:boolean; offered:number; executions:number; choices:string[]; trials:string[];
  at:number; evidence:{from:string;excerpt:string};
};
type Library = {version:string; learning:boolean; applying:boolean; items:Item[]};

const verdict:Record<string,string>={untested:'未设参考答案',both:'两边都匹配',neither:'两边都不匹配',with:'只在提供建议时匹配',without:'只在隐藏建议时匹配'};

function VersionDetails({item,items}:{item:Item;items:Item[]}) {
  const parent=items.find(v=>v.id===item.parent);
  const replaced=items.filter(v=>item.supersedes?.includes(v.id));
  return <>
    {replaced.map(v=><p key={v.id}>曾提出停用 · {v.method}</p>)}
    {item.versioned && <p>版本 {item.id.slice(0,8)}{item.parent?' · 源自 '+item.parent.slice(0,8):''}{item.program?' · 仅通过自测':''}</p>}
    {item.program && <pre>{item.program}</pre>}
    {parent && <>
      {parent.when!==item.when && <p>原适用条件 · {parent.when}</p>}
      {parent.method!==item.method && <p>原方法 · {parent.method}</p>}
      {parent.exception!==item.exception && <p>原例外 · {parent.exception}</p>}
      {parent.program!==item.program && <p>{parent.program?'原程序':'本版新增可执行程序'}</p>}
      {parent.program && parent.program!==item.program && <pre>{parent.program}</pre>}
    </>}
    {item.trials.length>0 && <p>模拟结果 · {verdict[item.trials.at(-1)!]}。按助理提供的答案比较，未经独立验证。</p>}
  </>;
}

export function ExperiencePanel({ conversationId, version }:{conversationId:string; version:string}) {
  const path = threadPath(conversationId, '/experience');
  const [library,setLibrary] = useState<Library>();
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState(false);
  const [refresh,reload] = useState(0);
  useEffect(()=>{
    if (!open || busy) return;
    const abort = new AbortController();
    request<{library?:Library}>(path,{signal:abort.signal}).then(data=>{
      if (!abort.signal.aborted) setLibrary(data.library);
    }).catch(()=>{
      if (!abort.signal.aborted) setError('未能读取工作经验，请刷新。');
    });
    return ()=>abort.abort();
  },[open,busy,version,path,refresh]);
  async function change(action:string,id?:string,enabled?:boolean) {
    if (!library || busy) return;
    setBusy(true);
    setError('');
    try {
      const result=await command<{library:Library}>(path,{action,id,enabled,version:library.version},'PATCH');
      setLibrary(result.library);
    } catch {
      setError('设置未生效。请核对最新版本后重试。');
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return <div className="experience-panel">
    <button type="button" className="experience-panel__toggle" aria-expanded={open}
      onClick={()=>{setOpen(!open);setConfirm(false);setError('');}}>工作经验与方法<span aria-hidden>{open?'−':'+'}</span></button>
    {open && <div>
      {error && <p role="alert">{error}</p>}
      {library ? <>
        <div className="experience-panel__options">
          <label><input type="checkbox" checked={library.learning} disabled={busy}
            onChange={()=>void change('learning',undefined,!library.learning)} /> 学习新经验</label>
          <label><input type="checkbox" checked={library.applying} disabled={busy}
            onChange={()=>void change('applying',undefined,!library.applying)} /> 参考已有经验</label>
        </div>
        <p>只供这位助理私下使用。锁定可防止自动停用。删除来源后，相关经验仍会失效。</p>
        {!library.items.length && <p>还没有可用的经验或方法。</p>}
        {library.items.map(item=><details key={item.id}>
          <summary><span>{item.paused?'已停用':item.locked?'已锁定':item.program?'工具':item.versioned?'方法':'建议'}</span><span className="experience-panel__title">{item.method}</span></summary>
          <div className="experience-panel__body">
            <p>适用条件 · {item.when}</p>
            <p>例外情况 · {item.exception}</p>
            <p>{new Date(item.at).toLocaleDateString('zh-CN')} · {item.evidence.from==='past_request'?'当时的请求':'助理记录，未经独立核实'}</p>
            <blockquote>{item.evidence.excerpt}</blockquote>
            <VersionDetails item={item} items={library.items} />
            <p>曾提供 {item.offered} 次 · 查看 {item.inspected} 次 · 主动采用 {item.choices.filter(c=>c==='use').length} 次 · 拒绝 {item.choices.filter(c=>c==='reject').length} 次 · 试验 {item.trials.length} 次 · 运行 {item.executions} 次</p>
            <div className="personal-goals__actions">
              {item.paused?<button disabled={busy} onClick={()=>void change('restore',item.id)}>恢复并锁定</button>:<>
                <button disabled={busy} onClick={()=>void change(item.locked?'unlock':'lock',item.id)}>{item.locked?'解锁':'锁定'}</button>
                <button disabled={busy} onClick={()=>void change('pause',item.id)}>停用</button>
              </>}
            </div>
          </div>
        </details>)}
        {confirm && <p>清空后无法恢复本助理的工作经验、试验记录和自建方法。原始对话仍会保留。</p>}
        <div className="personal-goals__actions">
          {confirm?<><button disabled={busy} onClick={()=>setConfirm(false)}>取消</button>
            <button disabled={busy} onClick={()=>void change('clear')}>确认清空</button></>:
            <button disabled={busy} onClick={()=>setConfirm(true)}>清空工作经验</button>}
        </div>
      </>:<p>工作经验仅供启用了个人学习的具名助理使用。</p>}
      <button className="experience-panel__refresh" disabled={busy} onClick={()=>{setError('');reload(n=>n+1);}}>刷新经验</button>
    </div>}
  </div>;
}
