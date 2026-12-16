import { useCallback, useEffect, useRef, useState } from 'react';
import { chat, command, request, visibleEvents, WorkspaceRequestError } from './api';
import type { Conversation, RoomPost, RoppoRoom, RoppoRoomView } from './contracts';

const route = chat + '/roppos';
const roomFromHash = () => location.hash.match(/^#roppo-room\/([0-9a-f-]{36})$/i)?.[1] ?? '';
type Directory = { rooms: RoppoRoom[]; assistants: Conversation[]; conversationIds: string[] };
type Notice = { type: 'directory' } | { type: 'room'; roomId: string; previewChanged?: boolean }
  | { type: 'deleted'; roomId: string };

function mergeMessages(previous: RoppoRoomView, next: RoppoRoomView) {
  const byId = new Map([...previous.messages, ...next.messages].map(message => [message.id, message]));
  return Array.from(byId.values()).sort((a, b) => a.sequence - b.sequence);
}

export function useRoppoRooms(enabled: boolean, beginDirectorySync: () => (data: Directory) => void, report: (error: unknown) => void) {
  const [roomId, setRoomId] = useState(roomFromHash);
  const [rooms, setRooms] = useState<RoppoRoom[]>([]);
  const [view, setView] = useState<RoppoRoomView>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const selected = useRef(roomId);
  const mutationVersion = useRef(0);
  const expanded = useRef(false);
  const pendingMessage = useRef<{ roomId: string; fingerprint: string; clientMessageId: string }>();

  const activate = useCallback((id: string) => {
    if (selected.current === id) return;
    selected.current = id;
    setRoomId(id);
    setView(undefined);
    expanded.current = false;
    setLoadingEarlier(false);
    setError('');
  }, []);
  const open = useCallback((id: string, inline = false) => {
    activate(id);
    if (!inline) history.replaceState(null, '', '/chat#roppo-room/' + id);
  }, [activate]);
  const close = useCallback((conversationId?: string) => {
    if (!selected.current) return;
    activate('');
    history.replaceState(null, '', conversationId ? '/chat#conversation/' + conversationId : '/chat');
  }, [activate]);
  const forgetRoom = useCallback((id: string) => {
    mutationVersion.current++;
    setRooms(previous => previous.filter(room => room.id !== id));
    if (pendingMessage.current?.roomId === id) pendingMessage.current = undefined;
    if (selected.current === id) close();
    else if (selected.current) refresh(v => v + 1);
  }, [close]);

  useEffect(() => {
    const follow = () => activate(roomFromHash());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [activate]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let directoryTask: number | undefined;
    let roomTask: number | undefined;
    let reading = false;
    let pending = false;
    const readDirectory = async () => {
      if (reading) { pending = true; return; }
      reading = true;
      const version = mutationVersion.current;
      const sync = beginDirectorySync();
      try {
        const data = await request<Directory>(route, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (version !== mutationVersion.current) { pending = true; return; }
        setRooms(data.rooms);
        sync(data);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      } finally {
        reading = false;
        if (pending && !controller.signal.aborted) { pending = false; scheduleDirectory(); }
      }
    };
    const scheduleDirectory = () => {
      if (directoryTask !== undefined) return;
      directoryTask = window.setTimeout(() => { directoryTask = undefined; void readDirectory(); }, 100);
    };
    const scheduleRoom = () => {
      if (roomTask !== undefined || !selected.current) return;
      roomTask = window.setTimeout(() => { roomTask = undefined; refresh(v => v + 1); }, 100);
    };
    const reconnect = () => { scheduleDirectory(); scheduleRoom(); };
    // Subscribe before reading the initial directory so a change cannot fall in the gap.
    let opened = false;
    const fallback = window.setTimeout(() => { void readDirectory(); }, 250);
    const unsubscribe = visibleEvents(route + '/events', stream => {
      stream.addEventListener('open', () => {
        window.clearTimeout(fallback);
        if (opened) reconnect();
        else { opened = true; void readDirectory(); }
      });
      stream.addEventListener('change', event => {
        const notice = JSON.parse((event as MessageEvent).data) as Notice;
        if (notice.type === 'directory') reconnect();
        else if (notice.type === 'deleted') forgetRoom(notice.roomId);
        else {
          if (notice.previewChanged) scheduleDirectory();
          if (notice.roomId === selected.current) scheduleRoom();
        }
      });
    });
    return () => {
      window.clearTimeout(fallback);
      unsubscribe();
      controller.abort();
      window.clearTimeout(directoryTask);
      window.clearTimeout(roomTask);
    };
  }, [enabled, report, beginDirectorySync, forgetRoom]);

  useEffect(() => {
    if (!enabled || !roomId) return;
    const controller = new AbortController();
    const version = mutationVersion.current;
    request<RoppoRoomView>(route + '/' + roomId, { signal: controller.signal }).then(next => {
      if (controller.signal.aborted || version !== mutationVersion.current) return;
      setView(previous => expanded.current && previous?.room.id === next.room.id
        ? { ...next, before: previous.before, messages: mergeMessages(previous, next) } : next);
      setError('');
    }).catch(error => {
      if (controller.signal.aborted || version !== mutationVersion.current) return;
      // A background tab may have missed the deletion event while the stream was closed.
      if (error instanceof WorkspaceRequestError && error.code === 'roppo_room_missing') {
        forgetRoom(roomId);
        return;
      }
      setError(error instanceof Error ? error.message : '无法读取会话。');
    });
    return () => controller.abort();
  }, [enabled, revision, roomId, forgetRoom]);

  const before = view?.before;
  const loadEarlier = async () => {
    if (!roomId || !before || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const next = await request<RoppoRoomView>(route + '/' + roomId + '?before=' + before);
      if (selected.current !== roomId) return;
      expanded.current = true;
      setView(previous => previous?.room.id === roomId
        ? { ...previous, before: next.before, messages: mergeMessages(next, previous) } : next);
    } catch (error) {
      report(error);
    } finally {
      if (selected.current === roomId) setLoadingEarlier(false);
    }
  };

  const send = async (input: RoomPost) => {
    const fingerprint = JSON.stringify(input);
    if (pendingMessage.current?.roomId !== roomId || pendingMessage.current.fingerprint !== fingerprint)
      pendingMessage.current = { roomId, fingerprint, clientMessageId: crypto.randomUUID() };
    const sent = pendingMessage.current;
    await command(route + '/' + roomId, { ...input, clientMessageId: sent.clientMessageId });
    if (pendingMessage.current === sent) pendingMessage.current = undefined;
    refresh(v => v + 1);
  };

  const rename = async (id: string, name: string) => {
    const room = await command<RoppoRoom>(route + '/' + id, { name }, 'PATCH');
    mutationVersion.current++;
    setRooms(previous => previous.map(item => item.id === room.id ? { ...item, title: room.title } : item));
    setView(previous => previous?.room.id === room.id ? { ...previous, room } : previous);
    refresh(v => v + 1);
  };

  const remove = async (id: string) => {
    await request(route + '/' + id, { method: 'DELETE' });
    forgetRoom(id);
  };

  const latest = view?.room.id === roomId ? view : undefined;
  return {
    rooms, roomId: enabled ? roomId : '', open, close, send, rename, remove, loadEarlier, loadingEarlier, error,
    current: latest,
  };
}
