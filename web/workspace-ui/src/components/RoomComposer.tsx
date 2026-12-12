import { AtSign, LockKeyhole, Paperclip, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SendShortcut } from '../../../shared/send-shortcut';
import { chat, request } from '../live/api';
import type { Attachment, RoomPost, RoppoRoomView } from '../live/contracts';
import { ChatComposerInput, ChatComposerSend, isComposerSend } from './ChatComposer';

export type RoomQuote = RoppoRoomView['messages'][number];
export function RoomComposer({ view, sendShortcut, quote, clearQuote, onSend, onError }: {
  view: RoppoRoomView; sendShortcut: SendShortcut; quote?: RoomQuote; clearQuote: () => void;
  onSend: (input: RoomPost) => Promise<void>; onError: (e: unknown) => void;
}) {
  const room = view.room;
  const url = chat + '/roppos/' + room.id + '/attachments';
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [privateReply, setPrivateReply] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const tag = draft.match(/(?:^|\s)[@＠]([^，,、。！？\s]*)$/u);
  const members = [{ id: 'everyone', name: '所有人', unavailable: false }, ...room.members];
  const shown = members.filter(m => !tag?.[1] || [m.name, m.id].join(' ').toLowerCase().includes(tag[1].toLowerCase()));
  const canSend = !pending && (!!draft.trim() || !!files.length);
  const menu = (editing || !!tag) && !quote;
  const canChoosePrivate = !!quote || (picked.length === 1 && picked[0] !== 'everyone');
  useEffect(() => {
    const controller = new AbortController();
    request<{ attachments: Attachment[] }>(url, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setFiles(result.attachments);
    }).catch(e => { if (!controller.signal.aborted) onError(e); });
    return () => controller.abort();
  }, [url]);
  useEffect(() => {
    setPrivateReply(false);
    if (quote) { setPicked([]); setEditing(false); field.current?.focus(); }
  }, [quote]);
  const transact = async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try { await work(); }
    catch (e) { onError(e); }
    finally { busy.current = false; setPending(false); }
  };
  const submit = () => {
    if (!canSend) return;
    void transact(async () => {
      await onSend({
        text: draft.trim(),
        ...(canChoosePrivate && privateReply && { privateReply: true as const }),
        ...(quote ? { replyTo: quote.id } : picked.includes('everyone') ? { everyone: true } : picked.length ? { mentions: picked } : {}),
        ...(files.length ? { attachments: files.map(f => f.id) } : {}),
      });
      setDraft(''); setPrivateReply(false); setPicked([]); setFiles([]); setEditing(false); clearQuote();
    });
  };
  const toggle = (id: string) => {
    setPrivateReply(false);
    setPicked(prev => prev.includes(id) ? prev.filter(v => v !== id)
      : id === 'everyone' ? [id] : [...prev.filter(v => v !== 'everyone'), id]);
    if (tag) setDraft(draft.slice(0, tag.index).trimEnd());
    setEditing(false);
    field.current?.focus();
  };
  const upload = (entries: File[]) => void transact(async () => {
    for (const file of entries) {
      const item = await request<Attachment>(url + '/' + crypto.randomUUID() + '?name=' + encodeURIComponent(file.name), {
        method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file,
      });
      setFiles(prev => [...prev.filter(f => f.id !== item.id), item]);
    }
  });
  return <div className="chat-composer room-composer"
    onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); upload(Array.from(e.dataTransfer.files)); }}>
    {menu && <div className="room-picker">
      {shown.map(m => <button key={m.id} disabled={pending || m.unavailable} type="button" onClick={() => toggle(m.id)}>
        <span>@{m.name}</span><small>{m.unavailable ? '已不可用' : m.id === 'everyone' ? 'everyone' : m.id.slice(0, 6)}</small>
      </button>)}
      {!shown.length && <p>未找到匹配的群成员</p>}
    </div>}
    <div className="chat-composer-frame">
      <div className="room-chips">
        {quote && <button disabled={pending} type="button" onClick={clearQuote}>
          <span>回复 {quote.sender?.name} · {quote.text.slice(0, 64)}</span><X size={13} />
        </button>}
        {picked.map(id => <button type="button" key={id} disabled={pending} onClick={() => toggle(id)}>
          <span>@{members.find(m => m.id === id)?.name ?? '已离群'}</span><X size={13} />
        </button>)}
        {files.map(file => <button type="button" key={file.id} disabled={pending} onClick={() => void transact(async () => {
          await request(url + '/' + file.id, { method: 'DELETE' });
          setFiles(old => old.filter(f => f.id !== file.id));
        })}><span>{file.name}</span><X size={13} /></button>)}
      </div>
      <ChatComposerInput inputRef={field} aria-label="群聊消息" placeholder={'给 ' + room.title + ' 发消息，输入 @ 选择助理'}
        readOnly={pending} value={draft} onChange={e => setDraft(e.target.value)}
        onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); upload(Array.from(e.clipboardData.files)); } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (menu && event.key === 'Escape') {
            if (tag) setDraft(draft.slice(0, tag.index).trimEnd());
            setEditing(false); return;
          }
          if (menu && (event.key === 'Tab' || event.key === 'Enter') && shown.length === 1 && !shown[0].unavailable) {
            event.preventDefault(); toggle(shown[0].id); return;
          }
          if (!isComposerSend(event, sendShortcut)) return;
          event.preventDefault(); submit();
        }} />
      <div className="chat-composer-toolbar">
        <input type="file" multiple ref={picker} hidden aria-label="上传群文件" onChange={e => {
          upload(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = '';
        }} />
        <button className="room-icon" type="button" disabled={pending} aria-label="添加群文件" title="添加文件" onClick={() => picker.current?.click()}>
          <Paperclip size={16} />
        </button>
        <button className="room-icon" type="button" disabled={pending || !!quote} aria-label="选择提及的助理"
          title="选择提及的助理" onClick={() => setEditing(!editing)}><AtSign size={17} /></button>
        {canChoosePrivate && <button type="button" className="room-icon room-private-option" aria-pressed={privateReply}
          disabled={pending} title="你的提问仍在群里，助理只在私聊回复" onClick={() => setPrivateReply(value => !value)}>
          <LockKeyhole size={13} />私信回复
        </button>}
        <small>{pending ? '处理中…' : privateReply && canChoosePrivate ? '提问公开，回复私信'
          : quote ? '定向回复' : picked.length || tag ? '指定助理回复' : '助理自主接话'}</small>
        <ChatComposerSend disabled={!canSend} shortcut={sendShortcut} onSend={submit} />
      </div>
    </div>
  </div>;
}
