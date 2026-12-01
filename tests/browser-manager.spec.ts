import { afterEach, beforeEach, it, expect,vi } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Runtime } from "../src/runtime.ts";
import { configSchema } from "../src/config.ts";
import { BrowserVault } from "../src/browser-vault.ts";
import { stateForOrigin } from "../src/browser-manager.ts";
import { BrowserError, type BrowserFrame } from "../src/browser-contract.ts";
import type { BrowserDriver, DriverSession } from "../src/browser-driver.ts";
import type { WorkOwner } from "../src/work.ts";
import type { Model } from "../src/model.ts";
import { serve } from "../src/server.ts";
import type {BrowserInput} from '../src/browser-input.ts';
import type { Server } from "node:http";
import {EgoWorkspaceBrowser} from '../src/ego-workspace-browser.ts';

beforeEach(()=>{vi.spyOn(EgoWorkspaceBrowser.prototype,'available').mockReturnValue(false);});

const screenshotBytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQ0AAAAASUVORK5CYII=","base64");

class Driver implements BrowserDriver {
  inputs: BrowserInput[]=[];
  async input(_:DriverSession,event:BrowserInput){this.inputs.push(event)}
  tabs = new Map<string, any[]>();
  calls: { id: string; args: string[] }[] = [];
  closed: string[] = [];
  loaded: any[] = [];
  scripts: string[] = [];
  gate?: () => Promise<void>;
  openGate?: () => Promise<void>;
  screenshotGate?: () => Promise<void>;
  fail = false;
  point?: {x:number;y:number};
  snapshotText = '- button "Continue" [ref=e1]';
  async version() {
    return "fixture";
  }
  async run(s: DriverSession, args: string[], signal?: AbortSignal) {
    this.calls.push({ id: s.id, args });
    signal?.throwIfAborted();
    if (args[0] === "click") {
      if (this.gate) await this.gate();
      if (this.fail) throw new BrowserError("browser_uncertain", "Lost result");
      if (this.point) return {point:this.point};
    }
    if (args[0] === "open" && this.openGate) {
      const gate = this.openGate;
      this.openGate = undefined;
      await gate();
      signal?.throwIfAborted();
    }
    if (args[0] === "open")
      this.tabs.set(s.id, [
        { tabId: "t1", index: 0, url: args[1], title: "Page", active: true },
      ]);
    if (args[0] === "tab" && args[1] === "new")
      this.tabs
        .get(s.id)!
        .push({ tabId: "t2", index: 1, url: args[2], title: "Second" });
    if (args[0] === "tab" && args[1] === "list")
      return { tabs: this.tabs.get(s.id) ?? [] };
    if (args[0] === "get" && args[1] === "title") return {title:"Actual page title"};
    if (args[0] === "snapshot") return { snapshot: this.snapshotText };
    if (args[0] === "screenshot") {
      await this.screenshotGate?.();
      writeFileSync(args[1]!,screenshotBytes);
    }
    return {};
  }
  async evaluate(_: DriverSession, expression: string) {
    this.scripts.push(expression);
    return { filled: true };
  }
  async state() {
    return {
      cookies: [
        { domain: "example.com", name: "session", value: "known-login" },
      ],
      origins: [{ origin: "https://example.com", localStorage: [] }],
    };
  }
  async load(_: DriverSession, value: any) {
    this.loaded.push(value);
  }
  async frames(
    _: DriverSession,
    callback: (f: BrowserFrame) => void,
    status?: (c: boolean) => void,
  ) {
    callback({
      data: "frame",
      width: 1280,
      height: 720,
      seq: 1,
      at: Date.now(),
    });
    status?.(true);
    return () => status?.(false);
  }
  async close(s: DriverSession) {
    this.closed.push(s.id);
  }
}
const roots: string[] = [],
  hosts: Runtime[] = [],
  servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const h of hosts.splice(0)) await h.close();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
const model: Model = {
  async run(r) {
    return {
      threadId: "fixture",
      turnId: randomUUID(),
      text: JSON.stringify(
        r.ephemeral
          ? {
              action: "accept",
              title: "Browser work",
              scope: "Use browser",
              reason: "requested",
              rules: [],
            }
          : {
              state: "waiting",
              summary: "Waiting",
              reply: "",
              question: null,
              handbacks: [],
            },
      ),
    };
  },
};
async function fixture(testModel:Model=model) {
  const root = mkdtempSync(join(tmpdir(), "roppo-browser-"));
  roots.push(root);
  const driver = new Driver();
  const config = configSchema.parse({
    stateDir: join(root, "state"),
    port: 0,
    work: { sandboxDriver: "disabled" },
    execution: {
      workers: [
        { id: "one", backend: "codex" },
        { id: "two", backend: "codex" },
      ],
    },
    sources: [
      {
        id: "local",
        kind: "local",
        cwd: root,
        allowedActors: ["alice"],
        workspace: { mode: "source" },
      },
    ],
  });
  const host = new Runtime(config, { model:testModel, browserDriver: driver });
  hosts.push(host);
  host.receive("local", "alice", {
    id: "one",
    thread: "topic",
    text: "Use browser",
    addressed: true,
  });
  for (let i = 0; i < 200; i++) {
    await host.tick();
    await new Promise((r) => setTimeout(r, 2));
    if (host.status().tickets[0]?.run?.phase === "idle") break;
  }
  const ticket = host.store.tickets.list()[0]!,
    owner: WorkOwner = {
      ticketId: ticket.id,
      assignmentId: ticket.assignments.at(-1)!.id,
      cwd: root,
      sandbox: "read-only",
      depth: 0,
    };
  const run = host.store.get<any>("run", owner.ticketId);
  host.store.put("run", owner.ticketId, { ...run, workerId: "one" });
  // Bind this synthetic assignment to a real conversation owner for profile-grant tests.
  host.store.put("worker-assignment", owner.ticketId, {
    ticketId: owner.ticketId,
    parentTrigger: "browser-chat-run",
    workerId: "one",
  });
  host.store.put("chat-run", "browser-chat-run", {
    conversationId: "browser-conversation",
  });
  host.store.put("chat-conversation", "browser-conversation", {
    id: "browser-conversation",
    owner: "alice",
  });
  return { host, root, driver, owner, config };
}

it('keeps the connected Ego Lite Space scoped to this Chat across human and Agent control', async()=>{
  const {host,driver}=await fixture();
  Object.assign(driver,{provider:'roppo'});
  const conversation={id:randomUUID()},other={id:randomUUID()},client=randomUUID();
  const mocks=[
    vi.spyOn(EgoWorkspaceBrowser.prototype,'available').mockImplementation(user=>user==='alice'),
    vi.spyOn(EgoWorkspaceBrowser.prototype,'prepare').mockImplementation(async (ego,human)=>({ego:{...ego,spaceId:43},paused:!!human})),
    vi.spyOn(EgoWorkspaceBrowser.prototype,'bind').mockImplementation(async ego=>({...ego,window:{pid:76321,windowId:11}})),
    vi.spyOn(EgoWorkspaceBrowser.prototype,'handoff').mockResolvedValue(undefined),
    vi.spyOn(EgoWorkspaceBrowser.prototype,'release').mockResolvedValue(undefined),
  ];
  const invoke=vi.spyOn(EgoWorkspaceBrowser.prototype,'run').mockImplementation(async (s,args)=>{
    expect(s.ego).toMatchObject({conversationId:conversation.id,spaceId:43,window:{pid:76321,windowId:11}});
    return args[0]==='snapshot'?{snapshot:'Task page from Ego Lite'}:{tabs:[{tabId:'t1',title:'Ego Lite task',url:'http://127.0.0.1/example',active:true}]};
  });
  try{
    const opened=await host.browser.openDefault('alice',client,conversation.id);
    expect('ego' in opened).toBe(true);
    if(!('ego' in opened))throw Error('Expected default Ego Lite workspace');
    const prepared=opened.ego;
    expect(prepared).toMatchObject({name:expect.stringMatching(/^Roppo /),needsSetup:false});
    expect(prepared.session).toBeUndefined();
    const attached=(await host.browser.openEgo('alice',conversation.id,client,true)).session!;
    expect(attached).toMatchObject({provider:'ego-lite',control:'human',conversationId:conversation.id});
    expect(host.browser.list('alice',client,other.id).sessions.some(s=>s.id===attached.id)).toBe(false);
    expect(host.browser.list('bob',client,conversation.id).sessions.some(s=>s.id===attached.id)).toBe(false);
    await expect(host.browser.routerAction('alice',conversation.id,'turn',{action:'snapshot'},()=>{})).rejects.toMatchObject({code:'browser_control_required'});
    expect(invoke).not.toHaveBeenCalled();
    await host.browser.release('alice',attached.id,client,attached.epoch);
    const read=await host.browser.routerAction('alice',conversation.id,'turn',{action:'snapshot'},()=>{});
    expect(JSON.stringify(read)).toContain('Task page from Ego Lite');
    expect(mocks[1]).toHaveBeenCalledOnce();
    expect(mocks[2]).toHaveBeenCalledOnce();
    expect(mocks[4]).toHaveBeenCalledOnce();
    await expect(host.browser.openEgo('alice',other.id,client,true)).rejects.toMatchObject({code:'ego_workspace_busy'});
  }finally{invoke.mockRestore();for(const mock of mocks)mock.mockRestore()}
});
it('opens the default Ego Lite Space for the assistant before a human connects the window',async()=>{
  const {host}=await fixture();
  const conversation=randomUUID(),client=randomUUID();
  const available=vi.spyOn(EgoWorkspaceBrowser.prototype,'available').mockReturnValue(true);
  const prepare=vi.spyOn(EgoWorkspaceBrowser.prototype,'prepare').mockImplementation(async (ego,human)=>{
    expect(human).toBe(false);
    return {ego:{...ego,spaceId:44},paused:false};
  });
  const invoke=vi.spyOn(EgoWorkspaceBrowser.prototype,'run').mockImplementation(async (s,args)=>{
    expect(s.ego).toMatchObject({conversationId:conversation,spaceId:44});
    expect(s.ego?.window).toBeUndefined();
    return args[0]==='snapshot'?{snapshot:'Ego Lite page before connection'}:{tabs:[]};
  });
  try{
    const page=await host.browser.routerAction('alice',conversation,'turn',{action:'snapshot'},()=>{});
    expect(page).toMatchObject({provider:'ego-lite',control:'router',connectRequired:true,snapshot:'Ego Lite page before connection'});
    host.browser.endRouterTurn('turn');
    expect(await host.browser.openDefault('alice',client,conversation)).toMatchObject({ego:{name:expect.stringMatching(/^Roppo /),needsSetup:false}});
    expect(prepare).toHaveBeenCalledOnce();
    expect(host.browser.list('alice',client,conversation).sessions).toEqual([]);
  }finally{invoke.mockRestore();prepare.mockRestore();available.mockRestore();}
});
const open = (h: Runtime, o: WorkOwner, profileId?: string) =>
  h.browser.tool(o, {
    action: "open",
    url: "https://example.com",
    profileId,
    requestId: randomUUID(),
  }) as Promise<any>;

it("exports an owned PNG attachment once and retains it when the browser closes",async()=>{
  const {host,owner,driver}=await fixture(),s=await open(host,owner);
  const input={action:"screenshot" as const,sessionId:s.id,requestId:"capture",fullPage:true};
  const result:any=await host.browser.tool(owner,input);
  expect(readFileSync(result.screenshot.path)).toEqual(screenshotBytes);
  expect(statSync(result.screenshot.path).mode&0o777).toBe(0o400);
  expect(host.store.get("asset",result.screenshot.id)).toEqual(result.screenshot);
  expect(result.screenshot.workspacePath).toBeUndefined();
  expect(result.screenshot).toMatchObject({ticketId:owner.ticketId,assignmentId:owner.assignmentId,mime:"image/png",sha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(await host.browser.tool(owner,input)).toEqual(result);
  expect(driver.calls.filter(c=>c.args[0]==="screenshot")).toHaveLength(1);
  expect(driver.calls.find(c=>c.args[0]==="screenshot")!.args).toEqual(["screenshot",result.screenshot.path,"--full"]);
  await expect(host.browser.tool({...owner,assignmentId:"old"},input)).rejects.toThrow("no longer");
  await host.browser.tool(owner,{action:"close",sessionId:s.id,requestId:"close"});
  expect(readFileSync(result.screenshot.path)).toEqual(screenshotBytes);
});

it("delivers a new screenshot directly into a writable task workspace",async()=>{
  const {host,owner,root}=await fixture(),writer={...owner,sandbox:"workspace-write" as const},s=await open(host,writer);
  const input={action:"screenshot" as const,sessionId:s.id,requestId:"workspace-capture"};
  const result:any=await host.browser.tool(writer,input);
  expect(host.store.list('browser-receipt')).toEqual(expect.arrayContaining([expect.objectContaining({ticketId:writer.ticketId,assignmentId:writer.assignmentId,action:'screenshot',state:'complete',result})]));
  expect(result.screenshot.workspacePath).toBe(join(realpathSync(root),'roppo-screenshot-'+result.screenshot.id+'.png'));
  expect(readFileSync(result.screenshot.workspacePath)).toEqual(screenshotBytes);
  expect(await host.browser.tool(writer,input)).toEqual(result);
});

it("does not publish a screenshot after browser control changes",async()=>{
  const {host,owner,driver}=await fixture(),s=await open(host,owner);
  let release!:()=>void,started!:()=>void;
  const begin=new Promise<void>(r=>{started=r});
  driver.screenshotGate=()=>{started();return new Promise<void>(r=>{release=r})};
  const captured=host.browser.tool(owner,{action:"screenshot",sessionId:s.id,requestId:"capture"}).catch(e=>e);
  await begin;
  const human=host.browser.takeover("alice",s.id,randomUUID());
  release();
  expect(await captured).toMatchObject({code:"browser_control_changed"});
  await human;
  expect(host.store.list("asset")).toHaveLength(0);
  const path=driver.calls.find(c=>c.args[0]==="screenshot")!.args[1]!;
  expect(()=>statSync(path)).toThrow();
  await expect(host.browser.tool(owner,{action:"screenshot",sessionId:s.id,requestId:"new-capture"})).rejects.toThrow("waiting for the user");
});

it("gives Workers separate real-driver sessions and fences cross-assignment and subagent IDs", async () => {
  const { host, owner, driver } = await fixture(),
    a = await open(host, owner),
    b = await open(host, owner);
  expect(a.id).not.toBe(b.id);
  expect(driver.tabs.size).toBe(2);
  await expect(
    host.browser.tool(
      { ...owner, assignmentId: "old" },
      { action: "snapshot", sessionId: a.id, requestId: "stale" },
    ),
  ).rejects.toThrow("no longer");
  await expect(
    host.browser.tool(
      { ...owner, agentId: "unowned" },
      { action: "snapshot", sessionId: a.id, requestId: "child" },
    ),
  ).rejects.toThrow("no longer");
  await expect(host.browser.inspect("other", a.id)).rejects.toThrow(
    "not found",
  );
  expect(host.browser.list("other").sessions).toHaveLength(0);
});

it("projects only the current user's browser control metadata without page or vault content", async () => {
  const {host,driver}=await fixture();
  const alice=host.browser.saveProfile('alice',{name:'Alice private profile',allowedWorkers:[]});
  const bob=host.browser.saveProfile('bob',{name:'Bob private profile',allowedWorkers:[]});
  const a=await host.browser.openPersonal('alice',alice.id,randomUUID());
  const b=await host.browser.openPersonal('bob',bob.id,randomUUID());
  const calls=driver.calls.length;
  expect(host.browser.controlSummary('alice')).toEqual({total:1,items:[{id:a.id,workerId:undefined,control:'human'}]});
  expect(host.browser.controlSummary('alice').items.some(s=>s.id===b.id)).toBe(false);
  expect(host.browser.controlSummary('other')).toEqual({total:0,items:[]});
  expect(JSON.stringify(host.browser.controlSummary('alice'))).not.toMatch(/url|title|profile|credential|cookie|known-login/);
  expect(driver.calls.length).toBe(calls);
});
it("rejects disabled browser grants at the common WorkerTools entry point", async () => {
  const { host, owner } = await fixture(),
    run = host.store.get<any>("run", owner.ticketId);
  host.store.put("run", owner.ticketId, {
    ...run,
    agentOptions: { browser: { enabled: false } },
  });
  await expect(
    host.workerTools.call(owner, "superagent_browser", {
      action: "profiles",
      requestId: "disabled",
    }),
  ).rejects.toThrow("disabled");
});
it("copies only authorized origin state and rechecks revoked profile grants", async () => {
  const { host, owner, driver } = await fixture(),
    profile = host.browser.saveProfile("alice", {
      name: "Work",
      allowedWorkers: [],
    });
  await expect(open(host, owner, profile.id)).rejects.toThrow("cannot use");
  host.browser.saveProfile(
    "alice",
    { name: "Work", allowedWorkers: ["one"] },
    profile.id,
  );
  const session = await open(host, owner, profile.id);
  expect(driver.loaded[0].cookies[0].value).toBe("known-login");
  host.browser.saveProfile(
    "alice",
    { name: "Work", allowedWorkers: [] },
    profile.id,
  );
  await expect(
    host.browser.tool(owner, {
      action: "snapshot",
      sessionId: session.id,
      requestId: "revoked",
    }),
  ).rejects.toThrow("cannot use");
  expect(
    stateForOrigin(
      {
        cookies: [
          { domain: ".example.com" },
          { domain: "notexample.com" },
          { domain: "evil.example.com" },
        ],
        origins: [
          { origin: "https://example.com" },
          { origin: "https://other.com" },
        ],
      },
      "https://example.com",
    ),
  ).toEqual({
    cookies: [{ domain: ".example.com" }],
    origins: [{ origin: "https://example.com" }],
  });
});
it("saves legacy browser profiles after a Worker in the allowlist is removed", async () => {
  const { host } = await fixture();
  const profile = host.browser.saveProfile("alice", { name: "Work", allowedWorkers: ["one"] });
  const old = {
    ...profile, allowedWorkers: ["one", "retired-worker"], tabs: ["https://example.com"], activeTab: 0,
  };
  host.store.put("browser-profile", profile.id, old);

  expect(() => host.browser.saveProfile("alice", { name: "Work", allowedWorkers: ["unknown"] }, profile.id))
    .toThrow("Worker is no longer available");
  const saved = host.browser.saveProfile("alice", { name: "Renamed", allowedWorkers: old.allowedWorkers }, profile.id);
  expect(saved).toMatchObject({
    id: profile.id, owner: "alice", name: "Renamed", allowedWorkers: ["one"], tabs: old.tabs, activeTab: 0,
  });
  expect(saved.shareWithWorkers).toBeUndefined();
  expect(host.browser.saveProfile("alice", { name: "Renamed again" }, profile.id).allowedWorkers).toEqual(["one"]);
});

it("shares a browser profile with a new Worker and rechecks ownership and revocation", async () => {
  const { host, owner, driver } = await fixture();
  const legacy = host.browser.saveProfile("alice", { name: "Selected Worker", allowedWorkers: ["one"] });
  const profile = host.browser.saveProfile("alice", { name: "Shared", shareWithWorkers: true });
  const otherOwner = host.browser.saveProfile("bob", { name: "Other workspace", shareWithWorkers: true });
  const renamed = host.browser.saveProfile("alice", { name: "Shared profile", allowedWorkers: [] }, profile.id);
  expect(renamed.shareWithWorkers).toBe(true);
  host.updateSettings(host.settings.current().revision, {
    execution: {
      ...host.config.execution,
      workers: [...host.config.execution.workers!, { id: "replacement", backend: "codex" }],
    },
  });
  const run = host.store.get<Record<string, unknown>>("run", owner.ticketId);
  host.store.put("run", owner.ticketId, { ...run, workerId: "replacement" });

  const profiles = () => host.browser.tool(owner, { action: "profiles", requestId: randomUUID() });
  expect(await profiles()).toEqual({ profiles: [{ id: profile.id, name: "Shared profile", accounts: [] }] });
  await expect(open(host, owner, legacy.id)).rejects.toThrow("cannot use");
  await expect(open(host, owner, otherOwner.id)).rejects.toThrow("profile not found");
  const session = await open(host, owner, profile.id);
  expect(driver.loaded[0].cookies[0].value).toBe("known-login");

  host.browser.saveProfile("alice", { name: "Shared profile", shareWithWorkers: false }, profile.id);
  expect(await profiles()).toEqual({ profiles: [] });
  await expect(host.browser.tool(owner, {
    action: "snapshot", sessionId: session.id, requestId: "sharing-revoked",
  })).rejects.toThrow("cannot use");
});

it("drains an executing command, rejects queued stale commands, and gives one human exclusive control", async () => {
  const { host, owner, driver } = await fixture(),
    s = await open(host, owner),
    client = randomUUID();
  let resolve!: () => void, started!: () => void;
  const begin = new Promise<void>((r) => (started = r));
  driver.gate = () => {
    started();
    return new Promise((r) => (resolve = r));
  };
  const running = host.browser.tool(owner, {
    action: "click",
    sessionId: s.id,
    ref: "@e1",
    revision: s.revision,
    requestId: "running",
  });
  await begin;
  const queued = host.browser
    .tool(owner, {
      action: "click",
      sessionId: s.id,
      ref: "@e1",
      revision: s.revision,
      requestId: "queued",
    })
    .catch((e) => e);
  const takeover = host.browser.takeover("alice", s.id, client);
  expect(host.browser.list("alice").sessions[0]?.control).toBe("handoff");
  resolve();
  await running;
  expect(await queued).toMatchObject({ code: "browser_control_changed" });
  const human = await takeover;
  await expect(
    host.browser.takeover("alice", s.id, randomUUID()),
  ).rejects.toThrow("another window");
  await expect(
    host.browser.tool(owner, {
      action: "snapshot",
      sessionId: s.id,
      requestId: "while-human",
    }),
  ).rejects.toThrow("waiting for the user");
  await expect(
    host.browser.input("alice", s.id, "other", human.epoch, {
      type: "text",
      text: "wrong",
    }),
  ).rejects.toThrow("Take control");
  await host.browser.input("alice", s.id, client, human.epoch, {
    type: "text",
    text: "human input",
  });
  await host.browser.release("alice", s.id, client, human.epoch);
  await expect(
    host.browser.tool(owner, {
      action: "click",
      sessionId: s.id,
      ref: "@e1",
      revision: s.revision,
      requestId: "old-ref",
    }),
  ).rejects.toThrow("fresh snapshot");
  expect(driver.calls.filter((c) => c.args[0] === "click")).toHaveLength(1);
});
it("expires a human lease into paused control, never automatically resuming Worker writes", async () => {
  const { host, owner } = await fixture(),
    s = await open(host, owner),
    client = randomUUID(),
    human = await host.browser.takeover("alice", s.id, client);
  const internal = (host.browser as any).sessions.get(s.id);
  internal.leaseUntil = Date.now() - 1;
  await expect(
    host.browser.input("alice", s.id, client, human.epoch, {
      type: "text",
      text: "late",
    }),
  ).rejects.toThrow("Take control");
  const next = await host.browser.takeover("alice", s.id, randomUUID());
  expect(next.epoch).toBeGreaterThan(human.epoch);
});
it("deduplicates simultaneous browser mutations and does not replay uncertain actions", async () => {
  const { host, owner, driver } = await fixture(),
    s = await open(host, owner),
    args = {
      action: "click" as const,
      sessionId: s.id,
      ref: "@e1",
      revision: s.revision,
      requestId: "once",
    };
  const [a, b] = await Promise.all([
    host.browser.tool(owner, args),
    host.browser.tool(owner, args),
  ]);
  expect(a).toEqual(b);
  expect(driver.calls.filter((c) => c.args[0] === "click")).toHaveLength(1);
  await expect(
    host.browser.tool(owner, { ...args, ref: "@e2" }),
  ).rejects.toThrow("reused");
  const fresh: any = await host.browser.tool(owner, {
    action: "snapshot",
    sessionId: s.id,
    requestId: "read",
  });
  driver.fail = true;
  const unknown = { ...args, revision: fresh.revision, requestId: "uncertain" };
  await expect(host.browser.tool(owner, unknown)).rejects.toThrow(
    "Lost result",
  );
  await expect(host.browser.tool(owner, unknown)).rejects.toThrow(
    "uncertain result",
  );
  expect(driver.calls.filter((c) => c.args[0] === "click")).toHaveLength(2);
});
it("keeps passwords encrypted, scopes them to profiles, and fills them only inside the driver", async () => {
  const { host, owner, driver, root } = await fixture(),
    p = host.browser.saveProfile("alice", {
      name: "Work",
      allowedWorkers: ["one"],
    }),
    s = await open(host, owner, p.id),
    password = "Synthetic-password-7!";
  const account = host.browser.saveCredential("alice", {
    profileId: p.id,
    label: "Demo",
    url: "https://example.com/login",
    username: "demo",
    password,
  });
  expect(JSON.stringify(account)).not.toContain(password);
  expect(
    readFileSync(join(root, "state/browser/vault/credentials.json"), "utf8"),
  ).not.toContain(password);
  expect(
    statSync(join(root, "state/browser/vault/vault.key")).mode & 0o077,
  ).toBe(0);
  const result = await host.browser.tool(owner, {
    action: "login",
    sessionId: s.id,
    credentialId: account.id,
    requestId: "login",
  });
  expect(driver.scripts[0]).toContain(password);
  expect(driver.calls.every((c) => !JSON.stringify(c).includes(password))).toBe(
    true,
  );
  expect(JSON.stringify(result)).not.toContain(password);
  expect(JSON.stringify(host.store.list("browser-receipt"))).not.toContain(
    password,
  );
  const other = host.browser.saveProfile("alice", {
      name: "Other",
      allowedWorkers: ["one"],
    }),
    another = await open(host, owner, other.id);
  await expect(
    host.browser.tool(owner, {
      action: "login",
      sessionId: another.id,
      credentialId: account.id,
      requestId: "wrong-account",
    }),
  ).rejects.toThrow("different browser profile");
  host.browser.removeCredential("alice", account.id);
  expect(host.browser.list("alice").credentials).toHaveLength(0);
});
it("vault survives restart and fails closed when its key is missing or changed", async () => {
  const root = mkdtempSync(join(tmpdir(), "roppo-vault-"));
  roots.push(root);
  const vault = new BrowserVault(root),
    input = {
      profileId: randomUUID(),
      label: "Site",
      url: "https://example.com",
      username: "demo",
      password: "PrivateSynthetic",
    };
  const meta = vault.save("alice", input),
    restored = new BrowserVault(root);
  expect(restored.read("alice", meta.id).password).toBe(input.password);
  expect(() => restored.read("bob", meta.id)).toThrow("not found");
  restored.save("alice", { ...input, password: "Replacement" }, meta.id);
  expect(new BrowserVault(root).read("alice", meta.id).password).toBe(
    "Replacement",
  );
  unlinkSync(join(root, "vault.key"));
  expect(() => new BrowserVault(root)).toThrow("original browser vault key");
});
it("revokes Worker authority while retaining the ended page for human inspection", async () => {
  const { host, owner, driver } = await fixture(),
    s = await open(host, owner),
    p = host.browser.saveProfile("alice", {
      name: "Personal",
      allowedWorkers: [],
    }),
    personal = await host.browser.openPersonal("alice", p.id, randomUUID());
  await host.stop(owner.ticketId);
  expect(driver.closed).not.toContain(s.id);
  expect(host.browser.list('alice').sessions.find(v=>v.id===s.id)?.ended).toBe(true);
  const client=randomUUID(),human=await host.browser.takeover('alice',s.id,client);
  const navigated=await host.browser.action('alice',s.id,client,human.epoch,{action:'navigate',url:'https://example.com/after-task'});
  expect(navigated.url).toBe('https://example.com/after-task');
  await host.browser.action('alice',s.id,client,human.epoch,{action:'new_tab',url:'https://example.com/new'});
  expect(driver.calls.some(c=>c.args[0]==='tab'&&c.args[1]==='new')).toBe(true);
  await host.browser.release('alice',s.id,client,human.epoch);
  expect(host.browser.list('alice').sessions.find(v=>v.id===s.id)?.control).toBe('ended');
  expect(driver.closed).not.toContain(personal.id);
  expect(
    host.browser.list("alice").sessions.some((v) => v.id === personal.id),
  ).toBe(true);
  await expect(
    host.browser.tool(owner, {
      action: "snapshot",
      sessionId: s.id,
      requestId: "late",
    }),
  ).rejects.toThrow();
  expect(personal.personal).toBe(true);
});
it('lets the returning window resize a displayed page until another window takes control', async()=>{
  const {host}=await fixture();
  const manager=host.browser, first=randomUUID(), second=randomUUID();
  const profile=manager.saveProfile('alice',{name:'Preview',allowedWorkers:[]});
  const held=await manager.openPersonal('alice',profile.id,first);
  const stopSecond=await manager.subscribe('alice',held.id,undefined,second);
  const stopFirst=await manager.subscribe('alice',held.id,undefined,first);
  const released=await manager.release('alice',held.id,first,held.epoch);
  expect(released.controlledByYou).toBe(false);
  expect(released.displayOwnedByYou).toBe(true);
  await manager.resize('alice',held.id,first,released.epoch,440,730);
  await expect(manager.resize('alice',held.id,first,held.epoch,440,730)).rejects.toThrow();
  await expect(manager.resize('alice',held.id,second,released.epoch,440,730)).rejects.toThrow();
  await expect(manager.action('alice',held.id,first,released.epoch,{action:'reload'})).rejects.toThrow();
  const next=await manager.takeover('alice',held.id,second);
  await expect(manager.resize('alice',held.id,first,next.epoch,440,730)).rejects.toThrow();
  const closed=await manager.release('alice',held.id,second,next.epoch);
  expect(closed.displayOwnedByYou).toBe(true);
  stopSecond();
  await expect(manager.resize('alice',held.id,second,closed.epoch,440,730)).rejects.toThrow();
  await manager.resize('alice',held.id,first,closed.epoch,440,730);
  stopFirst();
  await expect(manager.resize('alice',held.id,first,closed.epoch,440,730)).rejects.toThrow();
});
it("HTTP browser routes require authentication and same-origin writes; password responses are metadata only", async () => {
  const { host } = await fixture(),
    server = await serve(host);
  servers.push(server.server);
  const token = readFileSync(
      join(host.config.stateDir, "access-token"),
      "utf8",
    ).trim(),
    headers = {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    };
  expect((await fetch(server.url + "/api/browser")).status).toBe(401);
  const response = await fetch(server.url + "/api/browser/profiles", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Web", allowedWorkers: [] }),
  });
  expect(response.status).toBe(201);
  const p: any = await response.json();
  const client=randomUUID();
  const opened=await fetch(server.url+'/api/browser/profiles/'+p.id+'/open',{method:'POST',headers,body:JSON.stringify({client})});
  expect(opened.status).toBe(200);
  const browser:any=await opened.json();
  for(const [route,extra] of [['viewport',{width:900,height:600}],['selection',{}]] as const){
    const result=await fetch(server.url+'/api/browser/sessions/'+browser.id+'/'+route,{method:'POST',headers,body:JSON.stringify({client,epoch:browser.epoch,...extra})});
    expect(result.status).toBe(200);
    const invalid=await fetch(server.url+'/api/browser/sessions/'+browser.id+'/'+route,{method:'POST',headers,body:JSON.stringify({client:randomUUID(),epoch:browser.epoch,...extra})});
    expect(invalid.status).toBe(409);
  }

  const bad = await fetch(server.url + "/api/browser/profiles", {
    method: "POST",
    headers: { ...headers, origin: "https://elsewhere.example" },
    body: JSON.stringify({ name: "Bad" }),
  });
  expect(bad.status).toBe(403);
  const save = await fetch(server.url + "/api/browser/accounts", {
    method: "POST",
    headers,
    body: JSON.stringify({
      profileId: p.id,
      label: "Demo",
      url: "https://example.com/login",
      username: "alice",
      password: "SecretSynthetic",
    }),
  });
  expect(save.status).toBe(201);
  expect(await save.text()).not.toContain("SecretSynthetic");
  expect(
    await fetch(server.url + "/api/browser", { headers }).then((r) => r.text()),
  ).not.toContain("SecretSynthetic");
});

it("does not expose or operate a browser until initialization completes", async () => {
  const { host, owner, driver } = await fixture();
  let release!: () => void, started!: () => void;
  const began = new Promise<void>((r) => (started = r));
  driver.openGate = () => {
    started();
    return new Promise((r) => (release = r));
  };
  const pending = open(host, owner);
  await began;
  expect(host.browser.list("alice").sessions).toHaveLength(0);
  const internal = [...(host.browser as any).sessions.values()][0];
  await expect(host.browser.inspect("alice", internal.id)).rejects.toThrow(
    "closed",
  );
  release();
  const session = await pending;
  expect(host.browser.list("alice").sessions[0]?.id).toBe(session.id);
});
it("closing while a browser starts cancels initialization before the final driver close", async () => {
  const { host, owner, driver } = await fixture();
  let release!: () => void, started!: () => void;
  const began = new Promise<void>((r) => (started = r));
  driver.openGate = () => {
    started();
    return new Promise((r) => (release = r));
  };
  const pending = open(host, owner).catch((e) => e);
  await began;
  const closing = host.browser.close();
  release();
  await closing;
  expect(await pending).toBeInstanceOf(Error);
  expect(host.browser.list("alice").sessions).toHaveLength(0);
  expect(driver.closed).toHaveLength(1);
});
it("force transfer invalidates the previous window and preserves page coordinates", async () => {
  const { host, owner, driver } = await fixture(),
    s = await open(host, owner),
    a = randomUUID(),
    b = randomUUID(),
    first = await host.browser.takeover("alice", s.id, a),
    second = await host.browser.takeover("alice", s.id, b, true);
  expect(() => host.browser.renew("alice", s.id, a, first.epoch)).toThrow(
    "Take control",
  );
  await expect(
    host.browser.input("alice", s.id, a, first.epoch, {
      type: "text",
      text: "old",
    }),
  ).rejects.toThrow("Take control");
  await host.browser.input("alice", s.id, b, second.epoch, {
    type: "click",
    x: 100.4,
    y: 221.8,
  });
  expect(driver.inputs).toEqual([{type:'click',x:100.4,y:221.8}]);
});
it("redacts reflected saved passwords from snapshots and stored receipts", async () => {
  const { host, owner, driver } = await fixture(),
    p = host.browser.saveProfile("alice", {
      name: "Web",
      allowedWorkers: ["one"],
    }),
    s = await open(host, owner, p.id),
    password = 'quoted-"-secret';
  const a = host.browser.saveCredential("alice", {
    profileId: p.id,
    label: "Site",
    url: "https://example.com/login",
    username: "demo",
    password,
  });
  driver.snapshotText = "Page reflected " + password;
  const result = await host.browser.tool(owner, {
    action: "login",
    sessionId: s.id,
    credentialId: a.id,
    requestId: "reflected",
  });
  expect((result as any).snapshot).toContain("[hidden]");
  expect(JSON.stringify(host.store.list("browser-receipt"))).not.toContain(
    JSON.stringify(password).slice(1, -1),
  );
});
it("rejects modified vault keys without overwriting saved entries", () => {
  const root = mkdtempSync(join(tmpdir(), "roppo-vault-"));
  roots.push(root);
  const vault = new BrowserVault(root),
    entry = vault.save("alice", {
      profileId: randomUUID(),
      label: "Site",
      url: "https://example.com",
      username: "demo",
      password: "Secret",
    });
  const original = readFileSync(join(root, "credentials.json"));
  writeFileSync(join(root, "vault.key"), Buffer.alloc(32, 1));
  expect(() => new BrowserVault(root).read("alice", entry.id)).toThrow(
    "cannot be decrypted",
  );
  expect(readFileSync(join(root, "credentials.json"))).toEqual(original);
});
it("retains browser defaults when a Worker overrides only its tab limit", async () => {
  const { mergeOptions } = await import("../src/agent-options.ts");
  expect(
    mergeOptions(
      { browser: { enabled: false, maxTabs: 2 } },
      { browser: { maxTabs: 4 } },
    ).browser,
  ).toEqual({ enabled: false, maxTabs: 4 });
});

it("streams only while watched and reconnects with monotonically increasing frame sequence", async () => {
  const { host, owner } = await fixture(),
    s = await open(host, owner);
  expect(host.browser.streamStatus("alice", s.id)).toBe(false);
  const received: number[] = [];
  const stop = await host.browser.subscribe("alice", s.id, () => {
    received.push(host.browser.frame("alice", s.id)!.seq);
  });
  const first = host.browser.frame("alice", s.id)!.seq;
  expect(received).toEqual([first]);
  const secondWatcher = await host.browser.subscribe("alice", s.id);
  stop();
  expect(host.browser.streamStatus("alice", s.id)).toBe(true);
  secondWatcher();
  expect(host.browser.streamStatus("alice", s.id)).toBe(false);
  const resumed = await host.browser.subscribe("alice", s.id);
  expect(host.browser.frame("alice", s.id)!.seq).toBeGreaterThan(first);
  expect(received).toEqual([first]);
  resumed();
});
it("records bounded browser action metadata without account arguments", async () => {
  const { host, owner } = await fixture();
  await host.workerTools.call(owner, "superagent_browser", {
    action: "profiles",
    requestId: "catalog",
  });
  expect(
    host.activity.list().find((c) => c.name === "superagent_browser"),
  ).toMatchObject({ action: "browser:profiles", state: "completed" });
});
it("marks interrupted receipts uncertain on host recovery and never replays them", async () => {
  const { host, config, driver, owner } = await fixture(),
    s = await open(host, owner);
  const args = {
    action: "snapshot" as const,
    sessionId: s.id,
    requestId: "interrupted",
  };
  await host.browser.tool(owner, args);
  const receipt = host.store
    .list<any>("browser-receipt")
    .find((r) => r.result?.id === s.id && r.result.revision > s.revision)!;
  host.store.put("browser-receipt", receipt.id, {
    ...receipt,
    state: "running",
    result: undefined,
  });
  await host.close();
  hosts.splice(hosts.indexOf(host), 1);
  const restored = new Runtime(config, { model, browserDriver: driver });
  hosts.push(restored);
  expect(restored.store.get<any>("browser-receipt", receipt.id)?.state).toBe(
    "uncertain",
  );
  const count = driver.calls.length;
  await expect(restored.browser.tool(owner, args)).rejects.toThrow("uncertain");
  expect(driver.calls).toHaveLength(count);
});

it("uses stable engine tab IDs and rejects closed tab references", async () => {
  const { host, owner, driver } = await fixture(),
    s = await open(host, owner);
  const next: any = await host.browser.tool(owner, {
    action: "new_tab",
    sessionId: s.id,
    url: "https://example.com/other",
    requestId: "new-tab",
  });
  expect(next.tabs.map((t: any) => t.id)).toEqual(["t1", "t2"]);
  await host.browser.tool(owner, {
    action: "select_tab",
    sessionId: s.id,
    tab: "t2",
    requestId: "select",
  });
  expect(
    driver.calls.some(
      (c) => JSON.stringify(c.args) === JSON.stringify(["tab", "t2"]),
    ),
  ).toBe(true);
  await expect(
    host.browser.tool(owner, {
      action: "close_tab",
      sessionId: s.id,
      tab: "t99",
      requestId: "closed",
    }),
  ).rejects.toThrow("tab has closed");
});

it("keeps personal and Worker browser lists scoped to each conversation and refuses a shared writable profile", async () => {
  const { host, owner } = await fixture(),
    client = randomUUID(),
    profile = host.browser.saveProfile("alice", {
      name: "Personal",
      allowedWorkers: ["one"],
    });
  const a = await host.browser.openPersonal(
    "alice",
    profile.id,
    client,
    "conversation-a",
  );
  expect(
    host.browser
      .list("alice", client, "conversation-a")
      .sessions.map((s) => s.id),
  ).toEqual([a.id]);
  expect(host.browser.list("alice", client, "conversation-b").sessions).toEqual(
    [],
  );
  await expect(
    host.browser.openPersonal("alice", profile.id, client, "conversation-b"),
  ).rejects.toMatchObject({ code: "browser_profile_in_use" });
  const p2 = host.browser.saveProfile("alice", {
      name: "Second",
      allowedWorkers: [],
    }),
    b = await host.browser.openPersonal(
      "alice",
      p2.id,
      client,
      "conversation-b",
    );
  const worker = await open(host, owner, profile.id);
  expect(
    host.browser
      .list("alice", client, "browser-conversation")
      .sessions.map((s) => s.id),
  ).toEqual([worker.id]);
  expect(
    host.browser
      .list("alice", client, "conversation-b")
      .sessions.map((s) => s.id),
  ).toEqual([b.id]);
  await host.browser.closeOwned("alice", a.id, client, a.epoch);
  expect(
    (
      await host.browser.openPersonal(
        "alice",
        profile.id,
        client,
        "conversation-b",
      )
    ).conversationId,
  ).toBe("conversation-b");
});
it("atomically binds a newly opened profile when two conversations race", async () => {
  const { host } = await fixture(),
    p = host.browser.saveProfile("alice", { name: "Race", allowedWorkers: [] }),
    client = randomUUID();
  const results = await Promise.allSettled(
    ["a", "b"].map((id) =>
      host.browser.openPersonal("alice", p.id, client, id),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(host.browser.list("alice", client).sessions).toHaveLength(1);
});

it('checks conversation ownership before filtering or opening browser sessions over HTTP',async()=>{
  const {host}=await fixture();host.config.execution.router={mode:'host'}
  const c=host.chat.create('local-operator'),foreign=host.chat.create('someone-else'),server=await serve(host);servers.push(server.server)
  const headers={authorization:'Bearer '+readFileSync(join(host.config.stateDir,'access-token'),'utf8').trim(),'content-type':'application/json'},client=randomUUID()
  const profile=host.browser.saveProfile('local-operator',{name:'Scoped',allowedWorkers:[]})
  const call=(path:string,data?:unknown)=>fetch(server.url+'/api/browser'+path,{headers,...(data?{method:'POST',body:JSON.stringify(data)}:{})})
  expect((await call('?conversation='+foreign.id)).status).toBe(404)
  expect((await call('/profiles/'+profile.id+'/open',{client,conversationId:foreign.id})).status).toBe(404)
  expect(host.browser.list('local-operator').sessions).toHaveLength(0)
  expect((await call('/profiles/'+profile.id+'/open',{client,conversationId:c.id})).status).toBe(200)
  const listing:any=await (await call('?conversation='+c.id)).json();expect(listing.sessions).toHaveLength(1);expect(listing.sessions[0].conversationId).toBe(c.id)
})

it('resumes the same assignment after takeover with a new authorized note and fresh refs',async()=>{
 const {host,owner}=await fixture(),s=await open(host,owner),client=randomUUID();
 const waiting:any=await host.browser.tool(owner,{action:'request_takeover',sessionId:s.id,reason:'请登录',requestId:'login'});
 expect(waiting.instruction).toContain('same assignment');
 expect(host.browser.waiting(owner.ticketId,owner.assignmentId)?.handoffReason).toBe('请登录');
 const before=host.store.tickets.get(owner.ticketId)!.inputs.map(i=>i.id);
 const human=await host.browser.takeover('alice',s.id,client);
 await host.browser.release('alice',s.id,client,human.epoch);
 const ticket=host.store.tickets.get(owner.ticketId)!;
 expect(ticket.assignments.at(-1)!.id).toBe(owner.assignmentId);
 const note=ticket.inputs.find(i=>!before.includes(i.id))!;
 expect(note.kind).toBe('note');
 expect(host.browser.waiting(owner.ticketId,owner.assignmentId)).toBeUndefined();
 await expect(host.browser.tool(owner,{action:'click',sessionId:s.id,ref:'@e1',revision:s.revision,requestId:'stale'})).rejects.toThrow('fresh snapshot');
 const fresh:any=await host.browser.tool(owner,{action:'snapshot',sessionId:s.id,requestId:'fresh'});
 await expect(host.browser.tool(owner,{action:'click',sessionId:s.id,ref:'@e1',revision:fresh.revision,requestId:'continue'})).resolves.toBeTruthy();
});

it('does not run a CLI command or capture tabs for each human input',async()=>{
 const {host,owner,driver}=await fixture(),s=await open(host,owner),client=randomUUID();
 const human=await host.browser.takeover('alice',s.id,client),before=driver.calls.length;
 await host.browser.input('alice',s.id,client,human.epoch,{type:'pointer',phase:'move',x:80,y:90,button:'left',clickCount:0,modifiers:0});
 await host.browser.input('alice',s.id,client,human.epoch,{type:'text',text:'你好 😀'});
 expect(driver.calls).toHaveLength(before);expect(driver.inputs).toHaveLength(2);
});

it('opening a default browser reuses a personal profile without granting it to Workers',async()=>{
 const {host}=await fixture(),client=randomUUID();
 const first=await host.browser.openDefault('alice',client,'browser-conversation',false);
 const second=await host.browser.openDefault('alice',client,'browser-conversation',false);
 expect(second.id).toBe(first.id);
 expect(host.browser.list('alice').profiles).toHaveLength(1);
 expect(host.browser.list('alice').profiles[0]!.allowedWorkers).toEqual([]);
});

it('keeps a task open during takeover and completes the same assignment after release',async()=>{
 let ready=false;
 const {host,owner}=await fixture({async run(r){
   const result=await model.run(r);
   if(!r.ephemeral&&ready)result.text=JSON.stringify({state:'ready',summary:'Done',reply:'Done',question:null,handbacks:[]});
   return result;
 }});
 const s=await open(host,owner),client=randomUUID();
 await host.browser.tool(owner,{action:'request_takeover',sessionId:s.id,reason:'Sign in',requestId:'takeover'});
 ready=true;host.engine.note(owner.ticketId,'Check the pending task');
 for(let i=0;i<100;i++){await host.tick();await new Promise(r=>setTimeout(r,2));if(host.store.tickets.get(owner.ticketId)!.undelivered.length===0)break}
 expect(host.store.tickets.get(owner.ticketId)!.ended).toBeUndefined();
 expect(host.store.tickets.get(owner.ticketId)!.assignments.at(-1)!.report?.state).toBe('waiting');
 const human=await host.browser.takeover('alice',s.id,client);
 await host.browser.release('alice',s.id,client,human.epoch);
 for(let i=0;i<100;i++){await host.tick();await new Promise(r=>setTimeout(r,2));if(host.store.tickets.get(owner.ticketId)!.ended)break}
 const done=host.store.tickets.get(owner.ticketId)!;
 expect(done.ended).toBeTruthy();expect(done.assignments.at(-1)!.id).toBe(owner.assignmentId);
});

it('reclaims an unwatched finished browser at capacity without closing a watched page',async()=>{
 const {host,owner,driver}=await fixture();host.config.browser.maxSessions=1;
 const s=await open(host,owner),unsubscribe=await host.browser.subscribe('alice',s.id);
 host.browser.endAssignment(owner.ticketId,owner.assignmentId);
 await expect(open(host,owner)).rejects.toThrow('Close an idle');
 expect(driver.closed).not.toContain(s.id);
 unsubscribe();await open(host,owner);
 expect(driver.closed).toContain(s.id);expect(host.browser.list('alice').sessions).toHaveLength(1);
});

it('returns browser screenshots visually to the Worker and includes noninteractive page text',async()=>{
 const {host,owner,driver}=await fixture(),s=await open(host,owner);
 const output=await host.workerTools.call(owner,'superagent_browser',{action:'screenshot',sessionId:s.id,requestId:'visual-proof'});
 expect(output.success).toBe(true);
 expect(output.contentItems.map(i=>i.type)).toEqual(['inputText','inputImage']);
 expect(output.contentItems[1]).toMatchObject({imageUrl:'data:image/png;base64,'+screenshotBytes.toString('base64')});
 expect(driver.calls.filter(c=>c.args[0]==='snapshot').every(c=>!c.args.includes('-c')&&!c.args.includes('-i'))).toBe(true);
 const asset=JSON.parse(output.contentItems[0]!.text!).screenshot;
 expect(host.browser.screenshots('browser-conversation')[0]).toMatchObject({id:asset.id,previewUrl:'/api/browser/screenshots/'+asset.id+'?preview=1'});
 await expect(host.resources.read({resource:asset.resource},{...owner,ticketId:'foreign'})).rejects.toThrow();
});

it('authorizes browser file transfers over HTTP and preserves selected files until close',async()=>{
 const {host,driver}=await fixture(),server=await serve(host);servers.push(server.server);
 const headers={authorization:'Bearer '+readFileSync(join(host.config.stateDir,'access-token'),'utf8').trim()},client=randomUUID();
 const profile=host.browser.saveProfile('local-operator',{name:'Files',allowedWorkers:[]}),s=await host.browser.openPersonal('local-operator',profile.id,client);
 const base=server.url+'/api/browser/sessions/'+s.id;
 writeFileSync(join(host.config.stateDir,'browser','profiles',profile.id,'downloads','download.txt'),'downloaded 😀');
 expect(await fetch(base+'/downloads',{headers}).then(r=>r.json())).toEqual([{name:'download.txt'}]);
 const downloaded=await fetch(base+'/download?name=download.txt',{headers});expect(downloaded.status).toBe(200);expect(await downloaded.text()).toBe('downloaded 😀');
 expect((await fetch(base+'/download?name=..%2Fprivate',{headers})).status).toBe(400);
 const query=new URLSearchParams({client,epoch:String(s.epoch),target:randomUUID()+'-0',name:'upload.txt'});
 const uploaded=await fetch(base+'/upload?'+query,{method:'POST',headers,body:'selected 😀'});expect(uploaded.status).toBe(200);
 const path=driver.calls.find(c=>c.args[0]==='upload')!.args[2]!;expect(readFileSync(path,'utf8')).toBe('selected 😀');
 query.set('client',randomUUID());expect((await fetch(base+'/upload?'+query,{method:'POST',headers,body:'wrong window'})).status).toBe(409);
 await host.browser.closeOwned('local-operator',s.id,client,s.epoch);expect(()=>readFileSync(path)).toThrow();
});

it('ends the live browser frame stream with a reconnect event when the host shuts down',async()=>{
  const {host}=await fixture(),server=await serve(host)
  servers.push(server.server)
  const client=randomUUID()
  const headers={authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim()}
  const profile=host.browser.saveProfile('local-operator',{name:'Live view',allowedWorkers:[]})
  const session=await host.browser.openPersonal('local-operator',profile.id,client)
  const response=await fetch(server.url+'/api/browser/sessions/'+session.id+'/stream?client='+client,{headers,signal:AbortSignal.timeout(4000)})
  expect(response.status).toBe(200)
  const text=response.text()
  await server.shutdown()
  servers.splice(servers.indexOf(server.server),1)
  hosts.splice(hosts.indexOf(host),1)
  const events=await text
  expect(events).toContain('event: frame')
  expect(events).toContain('event: reconnect')
});

it('serves screenshot previews only to the owning Chat',async()=>{
 const {host,owner}=await fixture();host.config.execution.router={mode:'host'};
 const c=host.chat.create('local-operator');
 host.store.put('chat-run','browser-chat-run',{id:'browser-chat-run',triggerId:'browser-chat-run',conversationId:c.id,clientMessageId:randomUUID(),createdAt:Date.now()});
 const s=await open(host,owner),result:any=await host.browser.tool(owner,{action:'screenshot',sessionId:s.id,requestId:'chat-image'});
 const server=await serve(host);servers.push(server.server);
 const headers={authorization:'Bearer '+readFileSync(join(host.config.stateDir,'access-token'),'utf8').trim()},url=server.url+'/api/browser/screenshots/'+result.screenshot.id+'?preview=1';
 expect((await fetch(url)).status).toBe(401);
 const image=await fetch(url,{headers});expect(image.status,image.ok?'':await image.clone().text()).toBe(200);expect(image.headers.get('content-type')).toBe('image/png');expect(Buffer.from(await image.arrayBuffer())).toEqual(screenshotBytes);
 host.store.put('chat-conversation',c.id,{...host.store.get<any>('chat-conversation',c.id),owner:'someone-else'});
 expect((await fetch(url,{headers})).status).toBe(404);
});

it("attaches Router and account to one persistent browser, fencing the active controller", async () => {
  const {host, driver, config} = await fixture();
  const user = randomUUID(), client = randomUUID(), conversation = randomUUID();
  config.browser.workspace = {owner:user, cdpPort:9222};
  const action = (turn:string, input:unknown) => host.browser.routerAction(user,conversation,turn,input,()=>{});
  const first = await action("turn-a",{action:"snapshot"});
  const opened = driver.calls.filter(c=>c.id===first.id && c.args[0]==="open");
  expect(opened).toHaveLength(0);
  expect(first.workspace).toBe(true);
  await expect(action("turn-b",{action:"snapshot"})).rejects.toMatchObject({code:"browser_control_busy"});
  host.browser.endRouterTurn("turn-a");
  const human = await host.browser.openDefault(user,client,conversation,false);
  expect(human).toMatchObject({id:first.id,controlledByYou:true});
  await expect(action("turn-b",{action:"snapshot"})).rejects.toMatchObject({code:"browser_control_required"});
  expect(host.browser.list(randomUUID()).sessions.some(s=>s.id===first.id)).toBe(false);
  await host.browser.action(user,first.id,client,human.epoch,{action:"navigate",url:"https://example.com/"});
  await host.browser.release(user,first.id,client,human.epoch);
  const current = await action("turn-b",{action:"snapshot"});
  expect(current).toMatchObject({id:first.id,url:"https://example.com/",title:"Actual page title",control:"router"});
  await expect(action("turn-b",{action:"click",ref:"@e1",revision:first.revision})).rejects.toMatchObject({code:"browser_stale_snapshot"});
  await action("turn-b",{action:"click",ref:"@e1",revision:current.revision});
  expect(driver.calls.some(c=>c.id===first.id&&c.args[0]==="scrollintoview")).toBe(true);
});

it("lets a Router browser wait expire and fences a queued action until the active command settles", async () => {
  const {host, driver, config} = await fixture();
  const user = randomUUID(), conversation = randomUUID();
  config.browser.workspace = {owner:user, cdpPort:9222};
  const page = await host.browser.routerAction(user,conversation,"first",{action:"snapshot"},()=>{});
  let entered!:()=>void,release!:()=>void;
  const clicking = new Promise<void>(resolve=>{entered=resolve});
  driver.gate = () => {entered();return new Promise<void>(resolve=>{release=resolve});};
  const first = new AbortController(), queued = new AbortController();
  const click = {action:"click",ref:"@e1",revision:page.revision};
  const started = host.browser.routerAction(user,conversation,"first",click,()=>{},first.signal);
  await clicking;
  const waiting = host.browser.routerAction(user,conversation,"later",{action:"navigate",url:"https://example.com/"},()=>{},queued.signal);
  try{
    queued.abort(new Error("Queued browser action expired"));
    await expect(waiting).rejects.toThrow("Queued browser action expired");
    first.abort(new Error("Browser action deadline"));
    await expect(started).rejects.toThrow("Browser action deadline");
    host.browser.endRouterTurn("first");
  }finally{release();}
  const current = await host.browser.routerAction(user,conversation,"next",{action:"snapshot"},()=>{});
  expect(current.id).toBe(page.id);
  expect(driver.calls.filter(call=>call.id===page.id&&call.args[0]==="click")).toHaveLength(1);
  expect(driver.calls.some(call=>call.id===page.id&&call.args[0]==="open")).toBe(false);
});

it("delegates work in the actual shared Chat tab and resumes the same Worker after approval", async () => {
  const {host,driver,config}=await fixture({async run(request){
    if(request.ephemeral)return model.run(request);
    const threadId=request.threadId??randomUUID(),turnId=randomUUID();
    request.onThread?.(threadId);request.onTurn?.(turnId);
    const input=JSON.parse(request.input);
    const result=(value:unknown)=>({threadId,turnId,text:JSON.stringify(value)});
    const call=(name:string,args:unknown)=>request.onTool!(name,args,randomUUID());
    if(request.role==="router"){
      if(input.kind==="worker_result")return result({reply:input.messages?.some((message:{text:string})=>message.text.includes("Clicked."))?"Clicked.":""});
      expect(request.tools?.some(tool=>tool.name==="workspace_browser")).toBe(false);
      const unavailable=await call("workspace_browser",{action:"snapshot"});
      expect(JSON.parse(unavailable.contentItems[0]!.text!).code).toBe("worker_required");
      const assigned=await call("worker_manage",{action:"assign",id:"one",revision:0,requestId:"browser-click",text:"Click Continue in the current Chat tab"});
      expect(assigned.success).toBe(true);
      return result({reply:"I assigned the browser task."});
    }
    if(!request.tools?.some(tool=>tool.name==="workspace_browser"))return model.run(request);
    const report={summary:"Shared tab inspected",reply:"",question:null,askedBy:null,handbacks:[]};
    if(input.permissionReceipts?.length){
      expect(input.permissionReceipts[0].success).toBe(true);
      return result({...report,state:"ready",summary:"Clicked.",reply:"Clicked."});
    }
    const snapshot=await call("workspace_browser",{action:"snapshot"});
    expect(snapshot.success).toBe(true);
    const revision=JSON.parse(snapshot.contentItems[0]!.text!).revision;
    const click=await call("workspace_browser",{action:"click",ref:"@e1",revision});
    expect(click).toMatchObject({permission:"pending"});
    return result({...report,state:"waiting"});
  }});
  config.execution.router={mode:"host"};
  config.execution.management={enabled:true,maxWorkers:12};
  const user=randomUUID(),client=randomUUID(),chat=host.chat.create(user);
  config.browser.workspace={owner:user,cdpPort:9222};
  const tab=await host.browser.openDefault(user,client,chat.id,false);
  await host.browser.release(user,tab.id,client,tab.epoch);
  const tickUntil=async(done:()=>boolean)=>{
    for(let i=0;i<200;i++){await host.tick();if(done())return;await new Promise(resolve=>setTimeout(resolve,5));}
    throw new Error("Chat did not settle");
  };
  host.chat.send(chat.id,user,{clientMessageId:randomUUID(),text:"Click Continue in my current browser tab."});
  await tickUntil(()=>host.permissions.forChat(chat.id).some(action=>action.phase==="pending"));
  const permission=host.permissions.forChat(chat.id)[0]!;
  expect(permission.actor).toMatchObject({ticketId:expect.any(String),workerId:"one"});
  expect(driver.calls.some(call=>call.args[0]==="click")).toBe(false);
  host.chat.answerApproval(chat.id,user,permission.id,"accept");
  await tickUntil(()=>host.store.tickets.get(permission.actor.ticketId!)?.ended!==undefined);
  expect(host.permissions.get(permission.id)?.phase).toBe("complete");
  expect(driver.calls.filter(call=>call.args[0]==="click").map(call=>call.id)).toEqual([tab.id]);
  expect(driver.calls.some(call=>call.args[0]==="reload")).toBe(false);
});

it("preserves the inspected CDP page title in background tabs until the document URL changes", async () => {
  const {host, driver, config} = await fixture();
  const user = randomUUID(), client = randomUUID();
  config.browser.workspace = {owner:user, cdpPort:9222};
  const s = await host.browser.openDefault(user,client,randomUUID(),false);
  const run = (operation: Parameters<typeof host.browser.action>[4]) => host.browser.action(user,s.id,client,s.epoch,operation);
  await run({action:"navigate",url:"https://example.com/first"});
  const background = {tabId:"t1",url:"https://example.com/first",title:"example.com/first",active:false};
  driver.tabs.set(s.id,[background,{tabId:"t2",url:"https://example.com/next",title:"example.com/next",active:true}]);
  expect((await run({action:"reload"})).tabs[0]?.title).toBe("Actual page title");
  Object.assign(background,{url:"https://example.com/third",title:"example.com/third"});
  expect((await run({action:"reload"})).tabs[0]?.title).toBe("example.com/third");
});

it("projects a completed agent click only to the watching browser and withdraws it on takeover",async()=>{
  const {host,driver,config}=await fixture()
  const user=randomUUID(),conversation=randomUUID(),turn=randomUUID(),client=randomUUID()
  config.browser.workspace={owner:user,cdpPort:9222}
  const act=(operation:unknown)=>host.browser.routerAction(user,conversation,turn,operation,()=>{})
  const page=await act({action:'navigate',url:'https://example.com/'})
  expect(host.browser.activity(user,page.id)).toBeUndefined()
  const stop=await host.browser.subscribe(user,page.id)
  try{
    driver.point={x:.28,y:.61}
    await act({action:'click',ref:'@e1',revision:page.revision})
    const visible=host.browser.activity(user,page.id)
    expect(visible).toEqual({action:'click',tab:'t1',seq:1,at:expect.any(Number),point:driver.point})
    expect(()=>host.browser.activity(randomUUID(),page.id)).toThrow(BrowserError)
    await host.browser.takeover(user,page.id,client)
    expect(host.browser.activity(user,page.id)).toBeUndefined()
  }finally{stop()}
})
