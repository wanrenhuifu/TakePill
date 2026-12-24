import { liveQuery } from 'dexie';
import { useEffect, useRef, useState } from 'react';
import { GUEST_CHAT_OWNER, type ChatMessageRecord, type ChatSessionRecord } from '../storage/db';
import { repository } from '../storage/repository';

type SessionKey = { owner: string; id: string };
type ChatEntry = Pick<ChatMessageRecord, 'role' | 'content' | 'state' | 'orchestration'>;

export function useChatHistory(profileId: string | null, enabled: boolean) {
  const owner = profileId ?? GUEST_CHAT_OWNER;
  const [selection, setSelection] = useState<SessionKey>();
  const selected = useRef<SessionKey | undefined>(undefined);
  const writes = useRef(new Map<string, Promise<unknown>>());
  const [sessions, setSessions] = useState<{ owner: string; items: ChatSessionRecord[] }>();
  const [messages, setMessages] = useState<{ key: SessionKey; items: ChatMessageRecord[] }>();
  const [error, setError] = useState('');
  const session = selection?.owner === owner && enabled ? selection : undefined;

  function select(id?: string) {
    selected.current = id ? { owner, id } : undefined;
    setSelection(selected.current);
    setError('');
  }

  useEffect(() => {
    if (!enabled) return;
    const subscription = liveQuery(() => repository.sessions.list(owner)).subscribe({
      next: items => setSessions({ owner, items }),
      error: () => setError('无法读取本地对话列表。'),
    });
    return () => subscription.unsubscribe();
  }, [owner, enabled]);

  useEffect(() => {
    if (!session) return;
    const subscription = liveQuery(() => repository.sessions.messages(session.owner, session.id)).subscribe({
      next: items => setMessages({ key: session, items }),
      error: () => setError('无法读取此对话的本地记录。'),
    });
    return () => subscription.unsubscribe();
  }, [session]);

  function append(entry: ChatEntry): { key: SessionKey; saved: Promise<number | undefined> } {
    if (!enabled) {
      return { key: { owner, id: '' }, saved: Promise.resolve(undefined) };
    }
    const current = selected.current;
    const create = current?.owner !== owner;
    const key = create ? { owner, id: crypto.randomUUID() } : current;
    if (create) {
      selected.current = key;
      setSelection(key);
    }
    const previous = writes.current.get(key.id);
    const write = () => repository.sessions.append({ ...entry, profileId: key.owner,
      sessionId: key.id, createdAt: new Date().toISOString() }, { create });
    const saved = previous ? previous.then(write, write) : write();
    writes.current.set(key.id, saved);
    const release = () => { if (writes.current.get(key.id) === saved) writes.current.delete(key.id); };
    void saved.then(release, () => {
      release();
      if (selected.current !== key) return;
      if (create) { selected.current = undefined; setSelection(undefined); }
      setError('对话未能保存到本机。');
    });
    return { key, saved };
  }

  async function rename(id: string, title: string) {
    try { await repository.sessions.rename(owner, id, title); }
    catch { setError('无法重命名此对话，请重试。'); }
  }

  async function remove(id: string) {
    try { await repository.sessions.remove(owner, id); }
    catch { setError('无法删除此对话，请重试。'); }
  }

  return { session, select, append, rename, remove, error,
    sessions: enabled && sessions?.owner === owner ? sessions.items : [],
    messages: session && messages?.key === session ? messages.items : [],
  };
}
