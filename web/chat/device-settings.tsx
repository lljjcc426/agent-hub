import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, CircleAlert, Laptop, LoaderCircle, Monitor, MoveRight, Pencil, Plug, Plus, Search, Server, ShieldCheck, SquareTerminal, Trash2 } from 'lucide-react'
import type { Device, DeviceAuth, DeviceCheck, DeviceInput, DeviceView } from '../../src/device-contract.ts'
import './device-settings.css'

type Labels = (en: string, zh: string) => string
export type DeviceEditorHeader = { title: string; back: () => void; busy: boolean }
type Draft = Omit<DeviceInput, 'port' | 'tags'> & {
  port: string; tags: string; original?: Device; auth: DeviceAuth; credential: string
}
const endpoint = '/api/settings/devices'
// Colons cannot occur in host-managed or generated device IDs.
const draftKey = ':draft'
function newDraft(item?: Device): Draft {
  return {
    original: item, label: item?.label ?? '', purpose: item?.purpose ?? '', tags: item?.tags.join(', ') ?? '',
    hostAlias: item?.hostAlias ?? '', username: item?.username ?? '', port: item?.port?.toString() ?? '',
    directory: item?.directory ?? '', enabled: item?.enabled ?? false, checkOnly: item?.checkOnly ?? false,
    auth: item?.auth ?? 'key', credential: '',
  }
}
function authLabel(mode: DeviceAuth, L: Labels) {
  if (mode === 'keychain') return L('Mac Keychain', '本机钥匙串')
  return mode === 'onepassword' ? '1Password' : L('SSH key / agent', 'SSH 密钥或代理')
}
function keepCredential(draft: Draft) {
  const old = draft.original
  const ssh = address(draft)
  return old && draft.auth === old.auth && ssh.hostAlias === old.hostAlias && ssh.username === old.username && ssh.port === old.port
}
function authentication(draft: Draft) {
  const kind = draft.auth
  if (kind === 'keychain') return { kind, password: draft.credential || undefined }
  if (kind === 'onepassword') return { kind, reference: draft.credential.trim() || undefined }
  return { kind }
}
function address(draft: Draft) {
  return {
    hostAlias: draft.hostAlias.trim(), username: draft.username?.trim() || undefined,
    port: draft.port ? Number(draft.port) : undefined, directory: draft.directory.trim(),
  }
}
function destination(item: Device) {
  const host = item.hostAlias.includes(':') ? '[' + item.hostAlias + ']' : item.hostAlias
  return (item.username ? item.username + '@' : '') + host + (item.port ? ':' + item.port : '')
}
function access(item: Pick<Device, 'checkOnly' | 'workspace'>, L: Labels) {
  if (item.checkOnly) return L('Connection checks only', '仅检查连接')
  if (!item.workspace) return L('Remote commands', '远程命令')
  if (item.workspace.shell) return L('Workspace and commands', '工作区读写与命令')
  return item.workspace.write ? L('Workspace editing', '工作区读写') : L('Read-only workspace', '只读工作区')
}

async function request<T>(L: Labels, signal: AbortSignal, data?: object, check = false): Promise<T> {
  const response = await fetch(endpoint + (check ? '/check' : ''), {
    signal, cache: 'no-store',
    ...(data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const result = await response.json()
  if (response.ok) return result
  if (response.status === 403) throw Error(L('Manage devices in a signed-in browser on the Roppo host.', '请在运行 Roppo 的电脑上使用已登录的浏览器管理设备。'))
  if (response.status === 409) throw Error(L('Device settings changed in another window. Reload before saving.', '设备配置已在其他窗口更新，请重新读取后再保存。'))
  if (result.code === 'device_credential_required') throw Error(L('Enter the password or 1Password reference for this login.', '请重新填写该主机和账号对应的密码或 1Password 引用。'))
  if (result.code === 'device_keychain') throw Error(L('Unlock the Mac login keychain and retry.', '无法保存密码，请检查这台 Mac 的登录钥匙串是否已解锁。'))
  if (result.code === 'validation_error') {
    const key = result.issues?.[0]?.path?.at(-1)
    if (key === 'hostAlias') throw Error(L('Enter only an SSH alias, host name or IP address.', '主机只填写 SSH 别名、主机名或 IP 地址。'))
    if (key === 'username') throw Error(L('Check the SSH username. Omit @ and the host.', '请检查 SSH 用户名，不要包含 @ 和主机地址。'))
    if (key === 'port') throw Error(L('Use a port from 1 to 65535.', '端口范围是 1 到 65535。'))
    if (key === 'password') throw Error(L('Use a single-line password of up to 768 bytes.', '请输入单行密码，最长 768 字节。'))
    if (key === 'reference') throw Error(L('Enter a field reference such as op://Private/Server/password.', '请填写字段引用，例如 op://Private/Server/password。'))
    throw Error(L('Check the device name, tags and remote directory.', '请检查设备名称、标签和远程工作目录。'))
  }
  throw Error(result.error ?? L('Could not update devices.', '操作未完成。'))
}

function ProbeResult({ result, L }: { result: DeviceCheck; L: Labels }) {
  const messages = {
    'host-key': L('Verify the host fingerprint in OpenSSH on this computer first.', '请先在本机用 OpenSSH 核对远端主机指纹。'),
    auth: L('Authentication failed. Check the username, password or SSH key.', '认证失败，请检查用户名、密码或 SSH 密钥。'),
    keychain: L('Cannot read the password. Unlock the Mac login keychain or save the password again.', '无法读取密码，请解锁这台 Mac 的登录钥匙串，或重新保存密码。'),
    onepassword: L('Check the op CLI, unlock 1Password and verify the field reference.', '无法获取密码，请检查 op 命令行、解锁 1Password 并核对字段引用。'),
    resolve: L('Host not found. Check the address or SSH alias.', '找不到主机，请检查地址或 SSH 别名。'),
    directory: L('SSH responded but could not open the directory. Check its path and permissions.', '已连接，但无法进入工作目录，请检查路径和权限。'),
    connect: L('Connection failed. Check OpenSSH, the address, port and network.', '连接失败，请检查 OpenSSH、地址、端口和网络。'),
  }
  return <p className="device-result" role="status" data-ready={result.ready}>
    {result.ready ? <CheckCircle2 size={15}/> : <CircleAlert size={15}/>}
    {result.ready ? L('SSH and directory check passed', 'SSH 登录和目录检查通过') : messages[result.reason]}
  </p>
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled: boolean; onChange: (next: boolean) => void
}) {
  return <label className="device-toggle">
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)}/>
    <span aria-hidden="true"/>{label}
  </label>
}

function Authentication({ L, view, draft, onChange }: {
  L: Labels; view: DeviceView; draft: Draft; onChange: (mode: DeviceAuth) => void
}) {
  const group = useId()
  const options = [
    { mode: 'key', text: L('SSH key', 'SSH 密钥') },
    { mode: 'keychain', text: L('Password', '密码登录'), unavailable: !view.keychain && L('Requires macOS', '需要 macOS') },
    { mode: 'onepassword', text: '1Password', unavailable: !view.onePassword && draft.original?.auth !== 'onepassword' && L('Install the CLI', '需安装 CLI') },
  ] as const
  return <div className="device-field device-auth">
    <span id={group}>{L('Authentication', '认证方式')}</span>
    <div role="radiogroup" aria-labelledby={group} className="device-methods">
      {options.map(option => {
        const reason = 'unavailable' in option && option.unavailable
        return <label key={option.mode} title={reason || undefined}>
          <input type="radio" name={group} disabled={!!reason} value={option.mode}
            checked={draft.auth === option.mode} onChange={() => onChange(option.mode)}/>
          <span>{option.text}{reason && <small>{reason}</small>}</span>
        </label>
      })}
    </div>
  </div>
}

export function DeviceSettings({ L, embedded = false, onEditorHeader }: {
  L: Labels; embedded?: boolean; onEditorHeader?: (header?: DeviceEditorHeader) => void
}) {
  const [view, setView] = useState<DeviceView>()
  const [draft, setDraft] = useState<Draft>()
  const [removing, setRemoving] = useState('')
  const [checks, setChecks] = useState<Record<string, DeviceCheck | undefined>>({})
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [reload, setReload] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const locked = !!busy
  const editor = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const alert = useRef<HTMLDivElement>(null)
  const editing = !!draft
  const showList = useCallback(() => { setDraft(undefined); setRemoving(''); setError('') }, [])
  const editorTitle = draft && (draft.original ? L('Edit device', '编辑设备') : L('Add device', '添加设备'))
  useLayoutEffect(() => {
    if (!editorTitle || !onEditorHeader) return
    onEditorHeader({ title: editorTitle, back: showList, busy: locked })
    return () => onEditorHeader()
  }, [editorTitle, onEditorHeader, showList, locked])
  useEffect(() => {
    const stop = new AbortController()
    controller.current = stop
    request<DeviceView>(L, stop.signal).then(setView).catch(e => { if (!stop.signal.aborted) setError(e.message) })
    return () => stop.abort()
  }, [reload])
  useEffect(() => {
    const area = panel.current?.closest('.settings-scroll, .general-scroll')
    if (area) area.scrollTop = 0
    if (editing) editor.current?.focus({ preventScroll: true })
  }, [editing])
  useLayoutEffect(() => {
    // Keep newly revealed controls above the action bar without stealing keyboard focus.
    const control = panel.current?.querySelector('.device-fields input:focus:is([type="radio"], [role="switch"])')
    control?.closest('.device-section, .device-permissions')?.scrollIntoView({ block: 'nearest' })
  }, [draft?.auth, draft?.enabled])
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])

  async function submit(operation: string, data: object, test = false) {
    const signal = controller.current?.signal
    if (!view || !signal || locked) return
    setError('')
    setBusy(operation)
    try {
      const input = { version: view.version, ...data }
      if (test) {
        const result = await request<DeviceCheck>(L, signal, input, true)
        setChecks(previous => ({ ...previous, [operation]: result }))
      } else {
        const saved = await request<DeviceView>(L, signal, input)
        setView(saved)
        if (draft) {
          const id = draft.original?.id ?? saved.devices.find(row => !view.devices.some(device => device.id === row.id))?.id
          if (id) setChecks(previous => ({ ...previous, [id]: previous[draftKey] }))
          setFilter('')
        }
        showList()
      }
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message)
    } finally {
      if (!signal.aborted) setBusy('')
    }
  }
  function start(item?: Device) {
    setRemoving('')
    setError('')
    setChecks(previous => ({ ...previous, [draftKey]: undefined }))
    setDraft(newDraft(item))
  }
  function change(fields: Partial<Draft>) {
    if (draft) {
      const reset = ['hostAlias', 'port', 'username', 'auth'].some(key => key in fields)
      setDraft({ ...draft, ...fields, ...(reset && { credential: '' }) })
    }
    if (['hostAlias', 'port', 'username', 'directory', 'auth', 'credential'].some(key => key in fields)) {
      setError('')
      setChecks(previous => ({ ...previous, [draftKey]: undefined }))
    }
  }
  function save() {
    if (!draft) return
    const tags = [...new Set(draft.tags.split(/[,，]/).map(s => s.trim()).filter(Boolean))]
    if (tags.length > 12 || tags.some(tag => tag.length > 32)) {
      setError(L('Use up to 12 tags, each up to 32 characters.', '最多添加 12 个标签，每个标签不超过 32 字。'))
      return
    }
    const { label, purpose, enabled, checkOnly } = draft
    const device: DeviceInput = { ...address(draft), label: label.trim(), purpose: purpose.trim(), tags, enabled, checkOnly }
    void submit('save', { action: 'save', id: draft.original?.id, device, auth: authentication(draft) })
  }

  const devices = view?.devices ?? []
  const visible = devices.filter(item => [item.label, destination(item), item.purpose, ...item.tags].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const managed = draft?.original?.managed
  const missingCredential = draft && draft.auth !== 'key' && !keepCredential(draft) &&
    !(draft.auth === 'onepassword' ? draft.credential.trim() : draft.credential)
  const testButton = (key: string, onClick: () => void) =>
    <button type="button" disabled={locked || !view?.network || !!missingCredential} onClick={onClick}>
      {busy === key ? <LoaderCircle size={14} className="device-spin"/> : key === draftKey && <Plug size={15} aria-hidden="true"/>}
      {busy === key ? L('Testing…', '测试中…') : L('Test connection', '测试连接')}
    </button>

  return <div className={embedded ? 'device-embedded' : 'general-scroll roppo-ui'}>
    <article ref={panel} className={'device-settings' + (embedded ? '' : ' settings-directory')} data-editing={editing || undefined}>
      {(!draft || !onEditorHeader) && <div className="device-heading">
        {draft && <button type="button" aria-label={L('Back to devices', '返回设备列表')} disabled={locked} onClick={showList}><ChevronLeft size={18}/></button>}
        {embedded ? <h3>{editorTitle ?? L('SSH devices', 'SSH 设备')}</h3> : <h1>{editorTitle ?? L('Devices', '设备连接')}</h1>}
        {!draft && view && <button className="device-primary" disabled={locked} onClick={() => start()}><Plus size={15}/>{L('Add device', '添加设备')}</button>}
      </div>}
      {!embedded && !draft && <p className="device-note">{L('Connect SSH hosts and let AI find them by name, purpose or tag.', '通过 SSH 连接远程机器。AI 可以按名称、用途或标签查找你已授权的设备。')}</p>}
      {!view && !error && <p role="status">{L('Loading devices…', '正在读取设备…')}</p>}
      {view && !view.network && <p className="device-warning" role="status">{L('Network access is off. You can save devices, but connection tests and AI access are unavailable.', '任务联网已关闭。可以保存设备，暂时无法测试连接或供 AI 使用。')}</p>}
      {view?.cleanupFailed && <p className="device-warning" role="alert">{L('Device updated. The old password could not be deleted from the Mac Keychain. Check the Roppo.SSH entries there.', '设备已更新，但旧密码未能删除。请在本机钥匙串中检查 Roppo.SSH 条目。')}</p>}
      {view && draft && <form className="device-editor" onSubmit={e => { e.preventDefault(); save() }} autoComplete="off">
        <fieldset disabled={locked} className="device-fields">
          <section className="device-section">
            <h3><Monitor size={16} aria-hidden="true"/>{L('Device details', '设备信息')}</h3>
            <div className="device-group">
              <label className="device-field">{L('Device name', '设备名称')}
                <input ref={editor} required maxLength={100} placeholder={L('Lab workstation', '实验室工作站')}
                  value={draft.label} onChange={e => change({ label: e.target.value })}/>
              </label>
              <label className="device-field">{L('Purpose', '用途')}
                <input maxLength={240} placeholder={L('Model evaluation', '运行模型推理和评测')}
                  value={draft.purpose} onChange={e => change({ purpose: e.target.value })}/>
              </label>
              <label className="device-field">{L('Tags', '标签')}
                <input maxLength={420} placeholder={L('GPU, A100, Linux', 'GPU，A100，Linux')} title={L('Separate tags with commas', '标签用逗号分隔')}
                  value={draft.tags} onChange={e => change({ tags: e.target.value })}/>
              </label>
            </div>
          </section>
          <section className="device-section">
            <h3><SquareTerminal size={16} aria-hidden="true"/>{L('SSH connection', 'SSH 连接')}</h3>
            <div className="device-group">
              <label className="device-field">{L('Host', '主机地址')}
                <input required dir="ltr" disabled={managed} maxLength={253} aria-label={L('Host or SSH alias', '主机地址或 SSH 别名')}
                  placeholder={L('IP, host or SSH alias', '主机名、IP 或 SSH 别名')}
                  value={draft.hostAlias} onChange={e => change({ hostAlias: e.target.value })}/>
              </label>
              <div className="device-login">
                <label className="device-field">{L('Username', '用户名')}
                  <input disabled={managed} dir="ltr" maxLength={64} placeholder={L('SSH default', 'SSH 默认')}
                    value={draft.username} onChange={e => change({ username: e.target.value })}/>
                </label>
                <label className="device-field">{L('Port', '端口')}
                  <input disabled={managed} type="number" inputMode="numeric" min={1} max={65535} placeholder={L('Default', '默认')}
                    value={draft.port} onChange={e => change({ port: e.target.value })}/>
                </label>
              </div>
              <label className="device-field">{L('Directory', '远程工作目录')}
                <input dir="ltr" required disabled={managed} maxLength={1024} pattern="/.*"
                  title={L('Enter an absolute POSIX path.', '请填写以 / 开头的远程绝对路径。')} aria-label={L('Remote working directory', '远程工作目录')}
                  placeholder="/home/alex/project" value={draft.directory} onChange={e => change({ directory: e.target.value })}/>
              </label>
              {!managed && <Authentication L={L} draft={draft} view={view} onChange={auth => change({ auth })}/>}
              {draft.auth === 'keychain' && <label className="device-field">{L('SSH password', 'SSH 密码')}
                <input key="password" type="password" dir="ltr" autoComplete="new-password" required={!keepCredential(draft)}
                  placeholder={keepCredential(draft) ? L('Leave blank to keep', '留空沿用原密码') : L('Remote password', '输入远程账号密码')}
                  value={draft.credential} onChange={e => change({ credential: e.target.value })}/>
              </label>}
              {draft.auth === 'onepassword' && <label className="device-field device-reference">{L('Field reference', '字段引用')}
                <input key="reference" dir="ltr" spellCheck={false} maxLength={1024} required={!keepCredential(draft)}
                  aria-label={L('1Password field reference', '1Password 字段引用')}
                  placeholder={keepCredential(draft) ? L('Leave blank to keep', '留空沿用原引用') : 'op://Private/Server/password'}
                  value={draft.credential} onChange={e => change({ credential: e.target.value })}/>
              </label>}
            </div>
            <p className="device-note">{managed
              ? L('The startup configuration controls this address and workspace.', '地址和工作区由宿主启动配置管理。')
              : draft.auth === 'keychain'
                ? L('The Mac Keychain encrypts this password. Roppo reads it when connecting.', '密码加密保存在本机钥匙串中，连接时自动读取。')
                : draft.auth === 'onepassword'
                  ? L('Only the reference is saved. The 1Password CLI may ask you to unlock the vault.', '仅保存引用。连接时，1Password CLI 可能需要你解锁保险库。')
                  : L('Uses local SSH keys or agent. Verify the host fingerprint before connecting.', '使用本机 SSH 密钥或代理。首次连接前，请核对主机指纹。')}
              {draft.original?.auth === 'keychain' && draft.auth !== 'keychain' && L(' Saving deletes the old Keychain password.', '保存后会删除原钥匙串密码。')}
            </p>
          </section>
          <section className="device-permissions">
            <div className="device-permission-title">
              <ShieldCheck size={16} aria-hidden="true"/>
              <Toggle label={L('Allow AI access', '允许 AI 使用')} checked={draft.enabled} disabled={locked} onChange={enabled => change({ enabled })}/>
            </div>
            <p className="device-note">{!draft.enabled
              ? L('AI can find this device by name, purpose and tags once enabled.', '开启后，AI 可按名称、用途和标签查找这台设备。')
              : draft.checkOnly ? L('AI can check login and directory access only.', 'AI 只能检查登录和目录是否可用。')
              : draft.original?.workspace ? access({ ...draft.original, checkOnly: draft.checkOnly }, L)
              : L('Commands use the remote account and chat approval mode. The directory only sets the starting path.', '命令按对话审批模式，以远端账号权限执行。工作目录只决定起始位置。')}</p>
            {draft.enabled && <label className="device-check-limit">
              <input type="checkbox" checked={draft.checkOnly} onChange={e => change({ checkOnly: e.target.checked })}/>
              {L('Limit AI to connection checks', '仅允许 AI 检查连接')}
            </label>}
          </section>
        </fieldset>
        <div className="device-actions">
          <div className="device-probe">
            {testButton(draftKey, () => void submit(draftKey, { id: draft.original?.id, address: address(draft), auth: authentication(draft) }, true))}
            {checks[draftKey] && <ProbeResult result={checks[draftKey]} L={L}/>}
          </div>
          <button type="button" disabled={locked} onClick={showList}>{L('Cancel', '取消')}</button>
          <button className="device-primary" type="submit" disabled={locked || !draft.label.trim() || !!missingCredential}>
            {busy === 'save' ? L('Saving…', '保存中…') : L('Save', '保存')}
          </button>
        </div>
      </form>}
      {!draft && view && <>
        {!devices.length && <div className="device-empty">
          <div aria-hidden="true"><Laptop size={24}/><MoveRight size={18}/><Server size={23}/></div>
          <strong>{L('No remote devices yet', '尚未添加远程设备')}</strong>
          <p>{L('Give a server a tag like “GPU” and ask AI to check available memory on that device.', '给服务器添加「GPU」标签后，就可以让 AI 在这台设备上检查显存。')}</p>
        </div>}
        {devices.length > 1 && <label className="device-search"><Search size={15}/><input type="search" aria-label={L('Search devices', '搜索设备')} placeholder={L('Search by device, address, purpose or tag', '搜索设备名称、地址、用途或标签')} value={filter} onChange={e => setFilter(e.target.value)}/></label>}
        {!!devices.length && !visible.length && <p role="status">{L('No matching devices.', '没有匹配的设备。')}</p>}
        {visible.map(item => <section className="device-row" key={item.id} aria-label={item.label}>
          <div className="device-summary">
            <span className="device-icon"><Server size={18}/></span>
            <div><h3>{item.label}</h3><code>{destination(item)} · {item.directory}</code></div>
            <Toggle label={L('AI access', 'AI 使用')} disabled={locked} checked={item.enabled}
              onChange={enabled => void submit('toggle', { action: 'toggle', id: item.id, enabled })}/>
          </div>
          {item.purpose && <p className="device-purpose">{item.purpose}</p>}
          <div className="device-tags">
            {item.tags.map(tag => <span key={tag}>{tag}</span>)}
            <small>{authLabel(item.auth, L)} · {access(item, L)}{item.managed && L(' · Host managed', ' · 宿主管理')}</small>
          </div>
          {checks[item.id] && <ProbeResult result={checks[item.id]!} L={L}/>}
          {removing === item.id ? <div className="device-actions">
            <span>{L('Remove this connection? Remote files will be kept.', '移除此连接？远程文件将保留。')}</span>
            <button onClick={() => setRemoving('')} disabled={locked}>{L('Cancel', '取消')}</button>
            <button className="device-danger" disabled={locked} onClick={() => { setFilter(''); void submit('remove', { action: 'remove', id: item.id }) }}>{L('Confirm removal', '确认移除')}</button>
          </div> : <div className="device-actions">
            {testButton(item.id, () => void submit(item.id, { id: item.id }, true))}
            <button onClick={() => start(item)} disabled={locked}><Pencil size={13}/>{L('Edit', '编辑')}</button>
            {!item.managed && <button aria-label={L('Remove ', '移除') + item.label} disabled={locked} onClick={() => setRemoving(item.id)}><Trash2 size={15}/></button>}
          </div>}
        </section>)}
        {!!devices.length && <p className="device-note">{L('AI can discover enabled devices on the next turn. Disabling a device blocks new calls. An already started remote process may continue.', '启用后，AI 可从下一轮对话查找设备。关闭会阻止后续调用，远端已启动的进程可能继续运行。')}</p>}
      </>}
      {error && <div className="device-error" ref={alert} role="alert">{error}
        <button type="button" onClick={() => { showList(); setChecks({}); setView(undefined); setReload(n => n + 1) }}>{L('Reload', '重新读取')}</button>
      </div>}
    </article>
  </div>
}
