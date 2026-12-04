import { Dialog, DisclosureRoot, DisclosureSummary } from '../ui/overlays.tsx'
import { Button as FormButton, CheckField, InputControl, SelectField } from '../ui/controls.tsx'
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import {
  Globe,
  Plus,
  X,
  ArrowLeft,
  ArrowRight,
  RotateCw,
  KeyRound,
  Settings2,
  Hand,
  Play,
  LoaderCircle,
  Trash2,
  Save,
  Power,
  Monitor,
} from "lucide-react";
import type { BrowserManager } from "../../src/browser-manager.ts";
import type { BrowserAction } from "../../src/browser-contract.ts";
import {BrowserViewport} from './browser-viewport.tsx';
import {BrowserPreview} from './browser-preview.tsx';
import {BrowserFiles} from './browser-files.tsx';
import {browserUrl} from './browser-url.ts';
import type {BrowserInput} from '../../src/browser-input.ts';
import type {DesktopAccess} from '../../src/desktop-runtime.ts';
import "./browser.css";

type State = ReturnType<BrowserManager["list"]>;
type Session = State["sessions"][number];
type BrowserOpen = Awaited<ReturnType<BrowserManager["openDefault"]>>;
const egoSetupSelection='ego-setup';
type L = (en: string, zh: string) => string;
// Stable while moving between conversations or reopening the panel; unique per document/window.
const browserClient = crypto.randomUUID();
async function request<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  const r = await fetch("/api/browser" + path, {
    credentials: "same-origin",
    keepalive,
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.code ?? "network_error");
  return data;
}
const messages: Record<string, [string, string]> = {
  ego_browser_unavailable: ["Ego Lite is not ready. Try connecting again.", "Ego Lite 尚未就绪，请重试连接。"],
  ego_browser_failed: ["Ego Lite could not complete this action. Inspect the current window before retrying.", "Ego Lite 未能完成操作。请先查看当前窗口，再重试。"],
  ego_select_space: ["Select the named Roppo Space in Ego Lite, then connect it here.", "请在 Ego Lite 打开指定的 Roppo 空间，再回来连接。"],
  ego_space_control: ["Take control in Ego Lite before connecting this Space.", "请先在 Ego Lite 接管这个空间，再回来连接。"],
  ego_space_missing: ["The Ego Lite Space is unavailable.", "这个 Ego Lite 空间已无法连接。"],
  ego_frame_unavailable: ["Wait for the current Ego Lite window frame.", "请等待 Ego Lite 的当前窗口画面。"],
  ego_native_input: ["Continue this action in the original Ego Lite window.", "请到 Ego Lite 原窗口继续这一步。"],
  ego_workspace_busy: ["Ego Lite is connected to another Chat.", "Ego Lite 正在另一个 Chat 中使用。"],
  local_host_required: ["Open Roppo on the Mac running Ego Lite.", "请在运行 Ego Lite 的这台 Mac 上打开 Roppo。"],
  browser_tab_limit: ["This browser has reached its tab limit.", "浏览器标签页数量已达上限。"],
  browser_tab_missing: ["This page has already closed.", "此网页已经关闭。"],
  browser_worker_missing: ["A Worker is no longer available. Refresh browser settings and try again.", "有 Worker 已被移除。请刷新浏览器设置后重试。"],
  browser_workspace_offline: ["Connecting to workspace Chromium…","正在连接工作区 Chromium…"],
  browser_profile_in_use: ["This browser is open in another conversation. Create another browser, or close it there first.","此浏览器正在另一会话中使用。请创建另一个浏览器，或先在原会话中关闭。"],
  browser_control_busy: [
    "Another window controls this browser.",
    "另一个窗口正在控制此浏览器。",
  ],
  browser_control_required: ["Take control to interact.", "请先接管浏览器。"],
  browser_control_changed: [
    "Control changed. Refresh and try again.",
    "控制权已变更，请刷新后重试。",
  ],
  browser_stale_snapshot: [
    "The page changed. Refresh before continuing.",
    "页面已变化，请刷新后继续。",
  ],
  browser_command_failed: [
    "The browser action failed. Inspect the page before retrying.",
    "浏览器操作失败，请检查页面后再重试。",
  ],
  browser_uncertain: [
    "The result is uncertain. Check the page before repeating this action.",
    "操作结果未确认，请检查页面，避免重复提交。",
  ],
  browser_unavailable: [
    "Browser engine unavailable. Check the host installation.",
    "浏览器引擎不可用，请检查宿主安装。",
  ],
  browser_install_failed: ["Roppo could not prepare Chromium. Check the connection and try again.", "Roppo 未能准备浏览器引擎。请检查网络后重试。"],
  desktop_install_failed: ["Roppo could not prepare desktop control. Check the connection and try again.", "Roppo 未能准备桌面操作组件。请检查网络后重试。"],
  desktop_install_unavailable: ["Roppo cannot install desktop control on this host.", "Roppo 无法在当前宿主安装桌面操作组件。"],
  desktop_permission_guide: ["Could not open the macOS permission guide.", "未能打开 macOS 权限引导。"],
  browser_login_form: [
    "Could not identify the sign-in form. You can sign in manually.",
    "未能识别登录表单，可以手动登录。",
  ],
  browser_disabled: ["Browser access is disabled.", "浏览器访问已关闭。"],
  browser_capacity: [
    "Close an idle browser to continue.",
    "请关闭闲置浏览器后再继续。",
  ],
  browser_stream: ["Browser disconnected. Reconnect to continue.","浏览器已断开，请重新连接。"],
  attachment_too_large: ["File exceeds 100 MiB.","文件超过 100 MiB。"],
  browser_assignment_ended: ["The task has ended. Open its retained browser to continue manually.","任务已结束，可接管保留的页面继续操作。"],
  browser_missing: ["This browser has closed.", "此浏览器已关闭。"],
  browser_key_invalid: [
    "Saved accounts could not be unlocked.",
    "无法解锁已保存的账号。",
  ],
  validation_error: ["Check the entered fields.", "请检查填写内容。"],
};

  const Button = ({
    label,
    children,
    onClick,
    disabled = false,
  }: {
    label: string;
    children: React.ReactNode;
    onClick: () => void;
    disabled?: boolean;
  }) => (
    <button
      className="icon-button"
      title={label}
      aria-label={label}
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );

const activePage = (session: Session) => session.tabs.find(tab => tab.active) ?? session.tabs[0];
const browserPageId = (viewportId: string, tab?: string) => tab === undefined ? undefined : viewportId + '-' + tab;

function DesktopControlSettings({L}:{L:L}) {
  const [access,setAccess]=useState<DesktopAccess>()
  const [busy,setBusy]=useState(false)
  const [watch,setWatch]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true, timer:ReturnType<typeof setTimeout>|undefined
    const deadline=Date.now()+120_000
    const refresh=async()=>{
      try{
        const current=await request<DesktopAccess>('/desktop-access')
        if(!active)return
        setAccess(current)
        if(current.state==='ready'||current.state==='unavailable')return
      }catch(e){if(active&&!watch)setError((e as Error).message)}
      if(active&&watch&&Date.now()<deadline)timer=setTimeout(refresh,2000)
    }
    void refresh()
    return ()=>{active=false;clearTimeout(timer)}
  },[watch])

  const enable=async()=>{
    setBusy(true)
    setError('')
    try{
      const current=await request<DesktopAccess>('/desktop-access',{})
      setAccess(current)
      setWatch(current.state==='permission_required'||current.state==='preparing')
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  const state=access?.state
  const status=busy||state==='preparing'?L('Preparing desktop control…','正在准备桌面操作…')
    :state==='ready'?L('Desktop control is ready.','桌面操作已就绪。')
    :state==='permission_required'?L('In macOS System Settings, allow Accessibility and Screen Recording.','请在 macOS 系统设置中允许辅助功能和屏幕录制。')
    :state==='unavailable'?L('Available on a host with a signed-in desktop session.','需要在有登录桌面会话的宿主上使用。')
    :state==='missing'?L('Use native apps and capture the desktop.','可操作桌面应用，并截取或录制桌面。'):L('Checking desktop access…','正在检查桌面权限…')
  return <section className="browser-desktop-setting">
    <Monitor size={18} aria-hidden="true" />
    <div className="browser-desktop-details">
      <h2>{L('Desktop control','桌面操作')}</h2>
      <p role="status">{status}</p>
      {error&&<p role="alert">{messages[error]?L(...messages[error]):L('Could not check desktop access.','未能检查桌面权限。')}</p>}
    </div>
    {(state==='missing'||state==='permission_required'||state==='preparing')&&<FormButton tone="quiet" disabled={busy} onClick={()=>void enable()}>
      {state==='permission_required'?L('Grant access','授权'):L('Enable','开启')}
    </FormButton>}
  </section>
}

function BrowserPageTabs({session, viewportId, editable, operation, L}: {
  session: Session;
  viewportId: string;
  editable: boolean;
  operation: (operation: Partial<BrowserAction>) => Promise<void>;
  L: L;
}) {
  const selected = activePage(session);
  const selectedId = browserPageId(viewportId, selected?.id);
  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView({block:'nearest', inline:'nearest'});
  }, [selectedId]);
  return (
    <div className="browser-page-bar">
      <div className="browser-page-tabs" role="tablist" aria-label={L("Browser tabs", "网页标签页")}
        onKeyDown={event => {
          if (!editable || !selected || (event.target as HTMLElement).role !== 'tab') return;
          const tabs = session.tabs;
          const index = tabs.findIndex(tab => tab.id === selected.id);
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
            : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
          if (next < 0) return;
          event.preventDefault();
          const target = tabs[next]!;
          void operation({action:'select_tab',tab:target.id}).then(() => {
            document.getElementById(browserPageId(viewportId, target.id)!)?.focus({preventScroll:true});
          });
        }}>
        {session.tabs.map(tab => {
          const label = tab.url === 'about:blank' ? L('Blank page','空白页') : tab.title || tab.url;
          const current = tab.id === selected?.id;
          return <div className="browser-page-tab" data-active={current || undefined} key={tab.id}>
            <button type="button" role="tab" id={browserPageId(viewportId, tab.id)} aria-selected={current}
              aria-controls={viewportId} tabIndex={current ? 0 : -1} title={label}
              disabled={!current && !editable} onClick={() => {
                if (!current) void operation({action:'select_tab',tab:tab.id});
              }}>
              <Globe size={15} aria-hidden="true" /><span>{label}</span>
            </button>
            {session.tabs.length > 1 && <Button label={L('Close tab ','关闭标签页 ')+label} disabled={!editable}
              onClick={() => void operation({action:'close_tab',tab:tab.id})}><X size={14} /></Button>}
          </div>;
        })}
      </div>
      <Button label={L('New webpage','新建网页')} disabled={!editable}
        onClick={() => void operation({action:'new_tab',url:'about:blank'})}><Plus size={18} /></Button>
    </div>
  );
}

export type BrowserOpenRequest = {id?: string; takeover?: boolean; url?: string; newPage?:boolean; initialUrl?:string};
export type BrowserPageStrip = {id:string;pages:Session['tabs'];editable:boolean;busy:boolean;nativeWindow?:boolean};
export type BrowserPageControls = {select:(tab:string)=>void;close:(tab:string)=>void};
type BrowserPanelProps = {
  L: L;
  conversationId?: string;
  routerLabel?: string;
  requestedSession?: BrowserOpenRequest;
  initialSession?: string;
  onRequestHandled?: () => void;
  createConversation?: () => Promise<void>;
  settingsOnly?: boolean;
  embedded?: boolean;
  visible?: boolean;
  pageControls?:Ref<BrowserPageControls>;
  onPages?:(strip:BrowserPageStrip)=>void;
  onLastPageClosed?:()=>void;
  openInWorkbench?: (request:BrowserOpenRequest)=>void;
  profileDialogTarget?: HTMLElement | null;
};

export function BrowserPanel({L, conversationId='', routerLabel, requestedSession, initialSession, onRequestHandled, createConversation,
  settingsOnly=false, embedded=false, visible=true, pageControls,onPages,onLastPageClosed,openInWorkbench, profileDialogTarget}: BrowserPanelProps) {
  const client = browserClient;
  const [popupOpen, setPopupOpen] = useState(embedded),
    [popupContent, setPopupContent] = useState(embedded),
    [data, setData] = useState<State | null>(null),
    [selected, setSelected] = useState(()=>{try{return initialSession||sessionStorage.getItem('roppo.browser.selected.'+conversationId)||''}catch{return initialSession||''}}),
    [connected, setConnected] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [address, setAddress] = useState(""),
    [dialog, setDialog] = useState<"profile" | "accounts" | null>(null);
  const [profileId, setProfileId] = useState(""),
    [profileName, setProfileName] = useState(""),
    [shareWithWorkers, setShareWithWorkers] = useState<boolean>();
  const profileFormId = useId();
  const sharingHelpId = useId();
  const addressInput=useRef<HTMLInputElement>(null);
  const focusBlankAddress=useRef(false);
  const pendingPage=useRef<{session:string;url:string;newPage:boolean}>(undefined);
  const editedProfile = data?.profiles.find(p => p.id === profileId);
  const sharing = shareWithWorkers ?? editedProfile?.shareWithWorkers;
  const hasLegacyGrants = sharing === undefined &&
    editedProfile?.allowedWorkers.some(id => data?.workers.some(w => w.id === id));
  const [accountId, setAccountId] = useState(""),
    [accountProfile, setAccountProfile] = useState(""),
    [label, setLabel] = useState(""),
    [loginUrl, setLoginUrl] = useState(""),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState("");
  useEffect(()=>{if(selected)try{sessionStorage.setItem('roppo.browser.selected.'+conversationId,selected)}catch{}},[selected,conversationId]);
  const active = useRef(true), acting = useRef(false),
    sessionRef = useRef<Session | undefined>(undefined),
    loading = useRef(false),
    viewportDrain = useRef<()=>Promise<unknown>>(async()=>{}),
    dialogRef = useRef<HTMLDialogElement>(null),
    triggerRef = useRef<HTMLElement | null>(null);
  const session = data?.sessions.find((s) => s.id === selected),
    controlled = !!session?.controlledByYou && connected;
  const egoWindow=session?.provider==='ego-lite';
  const selectedPage=session&&activePage(session);
  const popupOpenRef = useRef(false);
  const viewLease = useRef<Session | undefined>(undefined);
  const returning = useRef<{id:string;epoch:number;done:Promise<void>}|undefined>(undefined);
  popupOpenRef.current = popupOpen;
  sessionRef.current = session;
  if (popupContent && session?.controlledByYou) viewLease.current = session;
  const fail = (e: unknown) => {
    if (active.current)
      setError(e instanceof Error ? e.message : "network_error");
  };
  const refresh = async () => {
    if ((!conversationId && !settingsOnly) || loading.current) return;
    loading.current = true;
    try {
      const next = await request<State>("?client=" + client + (conversationId ? "&conversation=" + conversationId : ""));
      if (active.current) {
        setData(old=>old?{...next,sessions:next.sessions.map(item=>{
          const prior=old.sessions.find(s=>s.id===item.id)
          return prior&&(prior.epoch>item.epoch||(prior.epoch===item.epoch&&prior.revision>item.revision))?prior:item
        })}:next);
        if (next.sessions.some(s=>s.workspace))
          setError(previous=>["browser_workspace_offline","browser_missing"].includes(previous) ? "" : previous);
      }
    } catch (e) {
      fail(e);
    } finally {
      loading.current = false;
    }
  };
  const update = (value: Session) => {
    if (active.current)
      setData((old) =>
        old
          ? {
              ...old,
              sessions: old.sessions.some((s) => s.id === value.id)
                ? old.sessions.map((s) => (s.id === value.id && (value.epoch>s.epoch||(value.epoch===s.epoch&&value.revision>=s.revision)) ? value : s))
                : [...old.sessions, value],
            }
          : old,
      );
  };
  const returnControl = (held: Session | undefined, flushInput = true) => {
    if (!held?.controlledByYou) return viewportDrain.current().then(() => {});
    const pending = returning.current;
    if (pending?.id === held.id && pending.epoch === held.epoch) return pending.done;
    const done = (async () => {
      if (flushInput) await viewportDrain.current().catch(fail);
      try {
        update(await request<Session>("/sessions/" + held.id + "/release", {
          client, epoch: held.epoch,
        }, true));
      } catch (error) {
        if (!(error instanceof Error && ["browser_control_required", "browser_control_changed", "browser_missing"].includes(error.message)))
          throw error;
      }
      if (viewLease.current?.id === held.id && viewLease.current.epoch === held.epoch)
        viewLease.current = undefined;
    })();
    returning.current = {id: held.id, epoch: held.epoch, done};
    const forget = () => { if (returning.current?.done === done) returning.current = undefined; };
    void done.then(forget, forget);
    return done;
  };
  const receiveControl = (value: Session) => {
    update(value);
    if (!value.controlledByYou) return;
    viewLease.current = value;
    if (!active.current || !popupOpenRef.current) void returnControl(value).catch(fail);
  };
  const act = async (fn: () => Promise<unknown>) => {
    if(acting.current)return;
    acting.current=true;
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      acting.current=false;
      if (active.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    const canList = settingsOnly || !!conversationId;
    if (canList) void refresh();
    const timer = canList ? setInterval(() => void refresh(), 2000) : undefined;
    return () => {
      active.current = false;
      clearInterval(timer);
    };
  }, [conversationId, settingsOnly]);
  useEffect(() => {
    const leave = () => {
      popupOpenRef.current = false;
      if (viewLease.current) void returnControl(viewLease.current, false).catch(fail);
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);
  useEffect(() => {
    if (!data || selected===egoSetupSelection&&data.egoLite || data.sessions.some(s=>s.id===selected)) return;
    if (embedded && initialSession && selected===initialSession) return;
    setSelected(data.egoLite ? data.sessions.find(s=>s.provider==='ego-lite')?.id??egoSetupSelection : data.sessions[0]?.id??'');
  }, [data, selected, embedded, initialSession]);
  useEffect(() => {
    setAddress(session?.url === "about:blank" ? "" : (session?.url ?? ""));
  }, [session?.url, selected, selectedPage?.id]);
  useEffect(()=>{
    if(!visible||pendingPage.current?.session!==selected)pendingPage.current=undefined;
  },[visible,selected]);
  useEffect(()=>{
    if(!embedded||!visible||!focusBlankAddress.current||!controlled||busy)return;
    focusBlankAddress.current=false;
    if(session?.url==='about:blank')addressInput.current?.focus();
  },[embedded,visible,controlled,busy,session?.url]);
  useEffect(() => {
    setConnected(false);
    if (!popupOpen || !visible || !selected || settingsOnly) return;
    let current=true;
    let inspecting = false;
    const inspect = async () => {
      if (inspecting) return;
      inspecting = true;
      try {
        {
          const value = await request<Session>(
            "/sessions/" + selected + "?client=" + client,
          );
          if (current) update(value);
        }
      } catch (e) {
        fail(e);
      } finally {
        inspecting = false;
      }
    };
    void inspect();
    const timer = setInterval(() => void inspect(), embedded?1500:5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [selected, settingsOnly, popupOpen,visible,embedded]);
  useEffect(() => {
    if (!popupOpen || !session?.controlledByYou) return;
    const timer = setInterval(
      () =>
        void request<Session>("/sessions/" + session.id + "/renew", {
          client,
          epoch: session.epoch,
        })
          .then(update)
          .catch(fail),
      20000,
    );
    return () => clearInterval(timer);
  }, [popupOpen, session?.id, session?.epoch, session?.controlledByYou]);
  useEffect(() => {
    if (dialog !== "accounts") return;
    triggerRef.current = document.activeElement as HTMLElement;
    dialogRef.current?.showModal();
    return () => triggerRef.current?.focus();
  }, [dialog]);
  const sendAction=(s:Session,operation:Partial<BrowserAction>)=>request<Session>("/sessions/"+s.id+"/action",{
    client,epoch:s.epoch,operation,
  });
  const operation = (operation: Partial<BrowserAction>) =>
    act(async () => {
      const s = sessionRef.current;
      if (!s) return;
      await viewportDrain.current();
      if (s.id !== sessionRef.current?.id || s.epoch !== sessionRef.current.epoch)
        throw Error('browser_control_changed');
      update(await sendAction(s,{
        ...operation,
        ...(["click", "fill", "press"].includes(operation.action ?? "") ? {revision:s.revision} : {}),
      }));
    });
  const input = (event: BrowserInput) => {
    const captured=session;
    if(!captured?.controlledByYou)return Promise.resolve();
    return request('/sessions/'+captured.id+'/input',{client,epoch:captured.epoch,event});
  };
  useEffect(()=>{
    if(session&&onPages)onPages({id:session.id,pages:egoWindow?[{id:'ego',index:0,title:'Ego Lite',url:'about:blank',active:true}]:session.tabs,
      nativeWindow:egoWindow,editable:!egoWindow&&session.controlledByYou&&!busy,busy});
  },[session?.id,session?.tabs,session?.controlledByYou,egoWindow,busy,onPages]);
  const lastPageClosed=useRef(onLastPageClosed);
  lastPageClosed.current=onLastPageClosed;
  useImperativeHandle(pageControls,()=>({
    select(tab){if(session?.controlledByYou&&!busy)void operation({action:'select_tab',tab})},
    close(tab){
      if(!session||busy)return;
      if(egoWindow){
        void act(async()=>{
          await returnControl(session);
          if(active.current)lastPageClosed.current?.();
        });
        return;
      }
      if(!session.controlledByYou){if(session.tabs.length===1)lastPageClosed.current?.();return}
      void act(async()=>{
        await viewportDrain.current();
        const current=await request<Session>('/sessions/'+session.id+'?client='+client);
        if(current.epoch!==session.epoch||!current.controlledByYou)throw Error('browser_control_changed');
        if(!current.tabs.some(page=>page.id===tab)){update(current);return}
        const last=current.tabs.length===1;
        // A shared workspace always keeps a live page. Retire the closing document and its history.
        const blank=last&&current.workspace?activePage(await sendAction(current,{action:'new_tab',url:'about:blank'}))?.id:undefined;
        let remaining=await sendAction(current,{action:'close_tab',tab});
        // A native popup can open between the last inspection and the close.
        if(blank&&remaining.tabs.length>1&&remaining.tabs.some(p=>p.id===blank&&p.url==='about:blank'))
          remaining=await sendAction(current,{action:'close_tab',tab:blank});
        update(remaining);
        if(!last||remaining.tabs.length!==1||remaining.url!=='about:blank'||(blank&&remaining.tabs[0]?.id!==blank))return;
        await returnControl(remaining);
        if(active.current)lastPageClosed.current?.();
      });
    },
  }));
  const receiveEgo = (value:{name?:string;needsSetup?:boolean;session?:Session}) => {
    if(!active.current)return;
    if(value.name)setData(old=>old&&{...old,egoSpace:value.name,egoNeedsSetup:!!value.needsSetup});
    if(value.session){receiveControl(value.session);setSelected(value.session.id);}
    else if(value.name)setSelected(egoSetupSelection);
  };
  const openDefault=(url?:string,newPage=false,initialUrl?:string)=>act(async()=>{
    await returning.current?.done;
    const current=newPage?sessionRef.current:undefined;
    if(!current && viewLease.current && !viewLease.current.workspace)await returnControl(viewLease.current);
    await viewportDrain.current();
    const value=current&&current.provider!=='ego-lite'?current:await request<BrowserOpen>('/open',{client,conversationId,
      ...(url||newPage?{location:{url:url??'about:blank',newPage}}:{})});
    if('ego' in value){
      if(viewLease.current?.provider!=='ego-lite')await returnControl(viewLease.current);
      receiveEgo(value.ego);
      return;
    }
    receiveControl(value);setSelected(value.id);
    if(!active.current)return;
    if(value.provider==='ego-lite')return;
    const blank=value.tabs.length===1&&value.tabs[0]?.url==='about:blank';
    const target=url??(!newPage&&blank?initialUrl:undefined);
    if(!newPage&&!target)return;
    if(!value.controlledByYou){
      if(newPage||url){
        pendingPage.current={session:value.id,url:target??'about:blank',newPage:newPage||!blank};
        throw Error('browser_control_required');
      }
      return;
    }
    const opened=await sendAction(value,{action:newPage||!blank?'new_tab':'navigate',url:target??'about:blank'});
    focusBlankAddress.current=newPage&&opened.url==='about:blank';
    update(opened);
  });
  const openEgo=(action:'prepare'|'connect'|'original')=>act(async()=>{
    await viewportDrain.current();
    const value=await request<{name?:string;needsSetup?:boolean;session?:Session}>('/ego',{client,conversationId,action});
    receiveEgo(value);
  });
  const egoSetup=data?.egoLite&&!egoWindow&&conversationId ? <div className="browser-ego-setup">
    {data.egoSpace ? <>
      <span>{data.egoNeedsSetup?L('Ego Lite is not ready. Try connecting again.','Ego Lite 尚未就绪，请重试连接。'):<>{L('Open this Space in Ego Lite','在 Ego Lite 中打开此空间')} <strong>{data.egoSpace}</strong></>}</span>
      <button type="button" className="browser-primary" disabled={busy} onClick={()=>void openEgo('connect')}>{L('Connect','连接')}</button>
      <Button label={L('Open Ego Lite','打开 Ego Lite')} disabled={busy} onClick={()=>void openEgo('original')}><Globe size={16}/></Button>
    </> : <button type="button" className="browser-primary" disabled={busy} onClick={()=>void openDefault()}>{L('Open Ego Lite','打开 Ego Lite')}</button>}
  </div> : null;
  const takeControl=()=>act(async()=>{
    if(!session)return;
    const held=await request<Session>('/sessions/'+session.id+'/takeover',{client,force:session.control==='human'});
    receiveControl(held);
    const pending=pendingPage.current;
    pendingPage.current=undefined;
    if(!active.current||!popupOpenRef.current||pending?.session!==held.id)return;
    // Recheck after handoff. Another window may have navigated the original blank page.
    const fresh=await request<Session>('/sessions/'+held.id+'?client='+client);
    const add=pending.newPage||fresh.tabs.length!==1||fresh.url!=='about:blank';
    const opened=await sendAction(held,{action:add?'new_tab':'navigate',url:pending.url});
    focusBlankAddress.current=opened.url==='about:blank';
    update(opened);
  });
  const showBrowser = () => {
    popupOpenRef.current = true;
    setPopupContent(true);
    setPopupOpen(true);
  };
  const openFromGallery = () => {
    if(openInWorkbench){openInWorkbench({});return}
    if (!conversationId) {
      if (createConversation) void act(createConversation);
      return;
    }
    showBrowser();
    void openDefault();
  };
  const handledSession=useRef<BrowserOpenRequest>(undefined);
  useEffect(()=>{
    if(busy||!requestedSession||!data||!conversationId||handledSession.current===requestedSession)return;
    handledSession.current=requestedSession;
    onRequestHandled?.();
    if (!requestedSession.id) {
      showBrowser();
      void openDefault(requestedSession.url,requestedSession.newPage,requestedSession.initialUrl);
      return;
    }
    const id = requestedSession.id;
    void act(async()=>{
      if(viewLease.current?.id!==id)await returnControl(viewLease.current);
      await viewportDrain.current();
      const value=data.sessions.find(s=>s.id===id)??await request<Session>('/sessions/'+id+'?client='+client);
      if (!active.current) return;
      if(value.connectRequired){setSelected(egoSetupSelection);showBrowser();return;}
      update(value);
      setSelected(id);
      showBrowser();
      if(requestedSession.takeover)receiveControl(await request<Session>('/sessions/'+id+'/takeover',{client}));
    });
  },[requestedSession,data,busy,conversationId]);

  const newProfile = () => {
    setProfileId("");
    setProfileName(L("Personal browser", "个人浏览器"));
    setShareWithWorkers(undefined);
    setError("");
    setDialog("profile");
  };
  const editProfile = (profile: State["profiles"][number]) => {
    setProfileId(profile.id);
    setProfileName(profile.name);
    setShareWithWorkers(undefined);
    setError("");
    setDialog("profile");
  };
  const accounts = () => {
    setAccountId("");
    setAccountProfile(session?.profileId ?? data?.profiles[0]?.id ?? "");
    setLabel("");
    setLoginUrl(session?.url === "about:blank" ? "" : (session?.url ?? ""));
    setUsername("");
    setPassword("");
    setDialog("accounts");
  };
  const closeDialog = () => {
    setPassword("");
    setDialog(null);
  };
  const labelFor = (s: Session) =>
    s.workspace ? L('Workspace browser','工作区浏览器') : s.personal
      ? (data?.profiles.find((p) => p.id === s.profileId)?.name ??
        L("My browser", "我的浏览器"))
      : (s.workerId ? data?.workers.find((w) => w.id === s.workerId)?.label ?? s.workerId
        : routerLabel ?? L("Assistant", "助手")) +
        " · " +
        (s.title || L("Browser", "浏览器"));
  const viewportId = useId();
  const errorNotice = error && !dialog && <div className="browser-error" role="alert">
    <span>{messages[error] ? L(...messages[error]!) : L("Unable to complete this operation.", "未能完成此操作。")}</span>
    <Button label={L("Dismiss error", "关闭提示")} onClick={() => {pendingPage.current=undefined;setError("")}}><X size={14} /></Button>
  </div>;
  const profileEditor = (
    <Dialog
      open={dialog === "profile"}
      placement="side"
      className="roppo-ui browser-profile-dialog"
      title={L("Browser profile", "浏览器资料")}
      closeLabel={L("Close", "关闭")}
      onClose={closeDialog}
      footer={<>
        <FormButton onClick={closeDialog}>{L("Cancel", "取消")}</FormButton>
        <FormButton tone="primary" type="submit" form={profileFormId} busy={busy}>
          {L("Save", "保存")}
        </FormButton>
      </>}
    >
      <form
        id={profileFormId}
        className="browser-profile-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const p = await request<State["profiles"][number]>(
              "/profiles" + (profileId ? "/" + profileId : ""),
              { name: profileName, shareWithWorkers },
            );
            closeDialog();
            if (settingsOnly) {
              await refresh();
              return;
            }
            const s = await request<Session>(
              "/profiles/" + p.id + "/open",
              { client, conversationId },
            );
            update(s);
            setSelected(s.id);
          });
        }}
      >
        {error && (
          <div className="browser-error" role="alert">
            {messages[error] ? L(...messages[error]!) : L("Unable to complete this operation.", "未能完成此操作。")}
          </div>
        )}
        <label className="browser-profile-field">
          {L("Name", "名称")}
          <InputControl
            required
            maxLength={80}
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
          />
        </label>
        <div className="browser-profile-sharing">
          <CheckField
            appearance="switch"
            label={L("Share with workspace Workers", "允许工作区 Worker 使用")}
            aria-describedby={sharingHelpId}
            checked={sharing === true}
            disabled={busy}
            onChange={e => setShareWithWorkers(e.target.checked)}
          />
          <p id={sharingHelpId} className="browser-profile-help">
          {L("When enabled, current and future Workers can use these saved sign-ins.", "开启后，现有和新建 Worker 均可使用登录资料。")}
          </p>
          {hasLegacyGrants && <div className="browser-profile-legacy">
            <p className="browser-profile-help">{L("Previously selected Workers still have access.", "以前选中的 Worker 仍有使用权限。")}</p>
            <FormButton tone="quiet" disabled={busy} onClick={() => setShareWithWorkers(false)}>
              {L("Remove previous access", "移除旧授权")}
            </FormButton>
          </div>}
        </div>
      </form>
    </Dialog>
  );
  const browserTabs = session && popupContent && !embedded && !egoWindow ? <>
    <BrowserPageTabs session={session} viewportId={viewportId} L={L}
      editable={!!session.controlledByYou && !busy && popupOpen} operation={operation}/>
    <SelectField aria-label={L('Browser session','浏览器会话')} value={selected} disabled={busy} onChange={e=>{
      const id=e.target.value;
      void act(async()=>{
        await returnControl(viewLease.current);
        if(id.startsWith('profile:')){
          const value=await request<Session>('/profiles/'+id.slice(8)+'/open',{client,conversationId});
          receiveControl(value);setSelected(value.id);
        }else setSelected(id);
      });
    }}>
      {data?.sessions.map(s=><option key={s.id} value={s.id}>{labelFor(s)}</option>)}
      {data?.profiles.filter(p=>!data.sessions.some(s=>s.personal&&s.profileId===p.id)).map(p=><option key={p.id} value={'profile:'+p.id}>{p.name}</option>)}
    </SelectField>
  </> : undefined;
  const content = (
    <aside
      className={'browser-panel'+(settingsOnly?' browser-settings':'')} aria-label={L("Browser", "浏览器")} id="browser-panel">
      {settingsOnly && <div className="browser-select">
        <h2>{L('Saved browsers','已保存的浏览器')}</h2>
        <Button label={L('New browser','新建浏览器')} onClick={newProfile} disabled={busy}><Plus size={17}/></Button>
        <Button label={L('Saved accounts','已保存账号')} onClick={accounts} disabled={!data?.profiles.length}><KeyRound size={17}/></Button>
      </div>}
      {settingsOnly?<div className="browser-profile-list">{data?.profiles.length===0 && <div className="settings-empty"><Globe size={24}/><span>{L('No browsers yet','还没有浏览器')}</span></div>}{data?.profiles.map(p=><button key={p.id} onClick={()=>editProfile(p)}><Globe size={18}/><span>{p.name}</span><Settings2 size={16}/></button>)}</div>:null}
      {settingsOnly && <DesktopControlSettings L={L}/>}
      {errorNotice}
      {!settingsOnly && (session ? (
        <>
          {egoSetup}
          <div className="browser-toolbar">
            {!egoWindow&&<form
              className="browser-address"
              onSubmit={(e) => {
                e.preventDefault();
                if (address.trim())
                  void operation({
                    action: "navigate",
                    url: browserUrl(address) ?? "https://www.google.com/search?q=" + encodeURIComponent(address.trim()),
                  });
              }}
            >
              <Button
                label={L("Back", "后退")}
                onClick={() => void operation({ action: "back" })}
                disabled={!controlled || busy}
              >
                <ArrowLeft size={15} />
              </Button>
              <Button
                label={L("Forward", "前进")}
                onClick={() => void operation({ action: "forward" })}
                disabled={!controlled || busy}
              >
                <ArrowRight size={15} />
              </Button>
              <Button
                label={L("Reload", "重新加载")}
                onClick={() => void operation({ action: "reload" })}
                disabled={!controlled || busy}
              >
                <RotateCw size={15} />
              </Button>
              <InputControl
                ref={addressInput}
                aria-label={L("Website address", "网站地址")}
                placeholder={L("Enter a website", "输入网址")}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                disabled={!controlled || busy}
              />
              {!embedded && !session.workspace && <Button
                label={L("Close this browser", "关闭此浏览器")}
                onClick={() =>
                  void act(async () => {
                    await request("/sessions/" + session.id + "/close", {
                      client,
                      epoch: session.epoch,
                    });
                    setSelected("");
                  })
                }
                disabled={
                  busy ||
                  (session.control === "human" && !session.controlledByYou)
                }
              >
                <Power size={15} />
              </Button>}
            </form>}
            <div className="browser-control">
              {egoWindow&&<>
                <span>Ego Lite</span>
                <Button label={L('Open Ego Lite','打开 Ego Lite')} onClick={()=>void openEgo('original')} disabled={busy}><Globe size={16}/></Button>
                {!connected&&session.controlledByYou&&<button type="button" disabled={busy} onClick={()=>void openEgo('connect')}>{L('Reconnect','重新连接')}</button>}
              </>}
              {!embedded&&!egoWindow&&<>
              <Button label={data?.workspace ? L('Workspace browser','工作区浏览器') : L('Personal browser','个人浏览器')} onClick={()=>void openDefault()} disabled={busy}><Globe size={16}/></Button>
              <a className="icon-button" href="/configure#advanced/browser" aria-label={L('Browser settings','浏览器设置')} title={L('Browser settings','浏览器设置')}><Settings2 size={16}/></a>
              {(!session.workspace || session.profileId) && <BrowserFiles key={session.id} id={session.id} client={client} epoch={session.epoch} controlled={controlled} L={L} onError={fail} onUploaded={()=>void refresh()}/>}
              {controlled&&data?.credentials.some(a=>a.profileId===session.profileId)?<DisclosureRoot className="browser-logins"><DisclosureSummary className="icon-button" aria-label={L('Saved sign-ins','已保存登录')} title={L('Saved sign-ins','已保存登录')}><KeyRound size={16}/></DisclosureSummary><div>{data.credentials.filter(a=>a.profileId===session.profileId).map(a=><button key={a.id} onClick={e=>{e.currentTarget.closest('details')!.open=false;void operation({action:'login',credentialId:a.id})}}>{a.label}</button>)}</div></DisclosureRoot>:null}
              <span>
                {busy ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <span
                    className={
                      "browser-status-dot" + (connected ? " connected" : "")
                    }
                  />
                )}{" "}
                {session.controlledByYou
                  ? L("You have control", "由你控制")
                  : session.control === "router" ? L("Your assistant has control","助手正在操作") : session.control === "worker"
                    ? L("Worker has control", "由 Worker 控制")
                    : session.control === "handoff"
                      ? L("Handing over…", "正在交接…")
                      : session.ended
                        ? L("Task ended", "任务已结束")
                        : L("Waiting for takeover", "等待接管")}
              </span></>}
              {session.controlledByYou ? (
                <button
                  className="browser-primary"
                  disabled={busy}
                  onClick={() => void act(() => returnControl(session))}
                >
                  <Play size={14} />
                  {embedded||session.workspace ? L("Return to assistant","交还助手") : session.personal || session.ended
                    ? L("Release control", "结束操作")
                    : L("Continue task", "继续任务")}
                </button>
              ) : (
                <button
                  className="browser-primary"
                  disabled={busy || session.control === "handoff"}
                  onClick={()=>void takeControl()}
                  title={session.control==='human'?L('Take over in this window','转移控制到此窗口'):undefined}
                >
                  <Hand size={14} />
                  {!embedded&&session.control === "human"
                    ? L("Take over here", "转移控制到此窗口")
                    : L("Take control", "接管")}
                </button>
              )}
            </div>
          </div>
          {egoWindow&&visible&&!connected&&<p className="browser-ego-window-hint">
            {L('Keep the Ego Lite window open. With Stage Manager, group the Roppo and Ego Lite windows.','请保持 Ego Lite 原窗口展开。使用台前调度时，将 Roppo 与 Ego Lite 的窗口放在同一组。')}
          </p>}
          {visible&&<BrowserViewport key={session.id} panelId={viewportId} tabId={embedded?undefined:browserPageId(viewportId,selectedPage?.id)}
            id={session.id} pageId={egoWindow?undefined:selectedPage?.id} epoch={session.epoch} controlled={!!session.controlledByYou} nativeWindow={egoWindow}
            agentControlled={session.control==="router" || session.control==="worker"}
            displayClient={embedded?client:undefined}
            resize={!egoWindow&&embedded&&(session.controlledByYou||session.displayOwnedByYou)?(width,height)=>request('/sessions/'+session.id+'/viewport',{client,epoch:session.epoch,width,height}):undefined}
            accepting={popupOpen && !busy} input={input} drainRef={viewportDrain}
            selection={()=>request<{text:string}>('/sessions/'+session.id+'/selection',{client,epoch:session.epoch})}
            onConnected={setConnected} onError={fail} L={L}/>}
        </>
      ) : (
        <div className="browser-empty">
          <Globe size={34} />
          <h2>{L("Browser", "浏览器")}</h2>
          {!data?.egoLite&&<button
            className="browser-primary"
            disabled={busy || data?.enabled === false}
            onClick={()=>void openDefault()}
          >
            <Plus size={16} />
            {!embedded&&data?.workspace ? L("Open workspace browser","打开工作区浏览器") : L("Open browser", "打开浏览器")}
          </button>}
          {egoSetup}
          {!data && <LoaderCircle size={18} className="spin" />}
        </div>
      ))}
      {profileDialogTarget ? createPortal(profileEditor, profileDialogTarget) : profileEditor}
      {dialog === "accounts" && (
        <dialog
          ref={dialogRef}
          className="browser-dialog"
          onCancel={closeDialog}
          onKeyDown={e=>e.stopPropagation()}
          aria-labelledby="browser-dialog-title"
        >
          <header>
            <h2 id="browser-dialog-title">
              {L("Saved accounts", "已保存账号")}
            </h2>
            <Button label={L("Close", "关闭")} onClick={closeDialog}>
              <X size={18} />
            </Button>
          </header>
          {error && (
            <div className="browser-error" role="alert">
              {messages[error]
                ? L(...messages[error]!)
                : L("Unable to complete this operation.", "未能完成此操作。")}
            </div>
          )}
              <div className="browser-account-list">
                {data?.credentials.map((a) => (
                  <div key={a.id}>
                    <button
                      onClick={() => {
                        setAccountId(a.id);
                        setAccountProfile(a.profileId);
                        setLabel(a.label);
                        setLoginUrl(a.url);
                        setUsername(a.username);
                        setPassword("");
                      }}
                    >
                      <strong>{a.label}</strong>
                      <span>{a.username}</span>
                    </button>
                    {session?.profileId === a.profileId && (
                      <button
                        disabled={!controlled || busy}
                        onClick={() => {
                          closeDialog();
                          void operation({
                            action: "login",
                            credentialId: a.id,
                          });
                        }}
                      >
                        {L("Fill", "填入")}
                      </button>
                    )}
                    <Button
                      label={
                        L("Delete saved account", "删除已保存账号") +
                        " " +
                        a.label
                      }
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await request("/accounts/" + a.id + "/remove", {});
                          if (accountId === a.id) {
                            setAccountId("");
                            setPassword("");
                          }
                        })
                      }
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(async () => {
                    await request(
                      "/accounts" + (accountId ? "/" + accountId : ""),
                      {
                        profileId: accountProfile,
                        label,
                        url: loginUrl,
                        username,
                        password,
                      },
                    );
                    setPassword("");
                    setAccountId("");
                    setLabel("");
                    setUsername("");
                  });
                }}
              >
                <label>
                  {L("Browser profile", "浏览器资料")}
                  <SelectField
                    required
                    value={accountProfile}
                    onChange={(e) => setAccountProfile(e.target.value)}
                  >
                    {data?.profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </SelectField>
                </label>
                <label>
                  {L("Account name", "账号名称")}
                  <InputControl
                    required
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <label>
                  {L("Sign-in URL", "登录网址")}
                  <InputControl
                    required
                    type="url"
                    value={loginUrl}
                    onChange={(e) => setLoginUrl(e.target.value)}
                  />
                </label>
                <label>
                  {L("Username", "用户名")}
                  <InputControl
                    required
                    autoComplete="off"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </label>
                <label>
                  {accountId
                    ? L("New password", "新密码")
                    : L("Password", "密码")}
                  <InputControl
                    required
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                <div className="browser-dialog-actions">
                  {accountId && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountId("");
                        setLabel("");
                        setUsername("");
                        setPassword("");
                      }}
                    >
                      {L("Add another", "添加其他账号")}
                    </button>
                  )}
                  <button className="browser-primary" disabled={busy}>
                    <Save size={14} />
                    {accountId
                      ? L("Update account", "更新账号")
                      : L("Save account", "保存账号")}
                  </button>
                </div>
              </form>
        </dialog>
      )}
    </aside>
  );
  if (settingsOnly) return content;
  if (embedded) return <div className="bench-browser roppo-ui">{content}</div>;
  return (
    <section className="team-browsers" aria-label={L("Browsers", "浏览器")}>
      <div className="team-browser-heading">
        <h3>{L("Browsers", "浏览器")}</h3>
        <button type="button" className="team-browser-open" aria-haspopup="dialog"
          disabled={busy || (!!conversationId && (!data || !data.enabled))}
          onClick={openFromGallery}>
          <Plus size={15} aria-hidden="true" />
          {L("Open browser", "打开浏览器")}
        </button>
      </div>
      {!popupContent && errorNotice}
      {data?.sessions.map(s => <BrowserPreview key={s.id} id={s.id} title={labelFor(s)} revision={s.revision}
        label={L('View browser', '查看浏览器') + ' · ' + labelFor(s)} enabled={!popupContent}
        open={() => {if(openInWorkbench){openInWorkbench({id:s.id});return} setError(''); setSelected(s.id); showBrowser(); }}/>)}
      <Dialog open={popupOpen} className={"roppo-ui browser-fullscreen"+(browserTabs?" has-browser-page":"")}
        title={L("Browser", "浏览器")} headerContent={browserTabs}
        closeLabel={L("Close browser view", "关闭浏览器视图")} onClose={() => {
          popupOpenRef.current=false;
          setPopupOpen(false);
        }}
        onAfterClose={() => {
          if(popupOpenRef.current)return;
          void returnControl(viewLease.current).catch(fail).finally(() => {
            if (active.current && !popupOpenRef.current) setPopupContent(false);
          });
        }}>
        {popupContent && content}
      </Dialog>
    </section>
  );
}
