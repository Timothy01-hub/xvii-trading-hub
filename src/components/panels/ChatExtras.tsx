import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { apiFetch } from '../../lib/api';

const card = 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl';
const input =
  'w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated,var(--bg-surface))] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)]';
const btn = 'px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[36px] disabled:opacity-50';
const ghost = 'px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]';
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

function Err({ error, onClose }: { error: string; onClose: () => void }) {
  if (!error) return null;
  return (
    <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex justify-between gap-3">
      <span>{error}</span>
      <button type="button" onClick={onClose} className="text-xs underline">Dismiss</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Member direct messages
// ---------------------------------------------------------------------------
interface Contact { id: string; displayName: string; roleSlug: string }
interface DmMsg { id: string; senderUserId: string; body: string; createdAt: string }

export function DirectMessagesView({ currentUserId, lastEvent }: { currentUserId: string; lastEvent: { type: string; payload?: Record<string, unknown> } | null }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [partners, setPartners] = useState<string[]>([]);
  const [disabled, setDisabled] = useState('');
  const [openId, setOpenId] = useState('');
  const [msgs, setMsgs] = useState<DmMsg[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const r = await apiFetch<{ contacts: Contact[]; partnerIds: string[] }>('/api/chat/dm/conversations');
      setContacts(r.contacts);
      setPartners(r.partnerIds);
      setDisabled('');
    } catch (e) {
      setDisabled(errMsg(e));
    }
  }, []);
  const loadThread = useCallback(async () => {
    if (!openId) return;
    try {
      setMsgs((await apiFetch<{ messages: DmMsg[] }>('/api/chat/dm/with/' + openId)).messages);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [openId]);

  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => {
    void loadThread();
    const t = setInterval(() => { void loadThread(); }, 20000);
    return () => clearInterval(t);
  }, [loadThread]);
  useEffect(() => {
    if (lastEvent?.type === 'dm_message_created') { void loadThread(); void loadList(); }
  }, [lastEvent, loadThread, loadList]);

  if (disabled) {
    return <div className={card + ' p-5 text-sm text-[var(--text-secondary)]'}>{disabled}</div>;
  }
  const sorted = [...contacts].sort((a, b) => Number(partners.includes(b.id)) - Number(partners.includes(a.id)));
  const open = contacts.find((c) => c.id === openId);

  const send = async () => {
    if (!text.trim() || !openId) return;
    setBusy(true);
    try {
      await apiFetch('/api/chat/dm/with/' + openId, { method: 'POST', body: { body: text.trim(), clientMessageId: crypto.randomUUID?.() } });
      setText('');
      await loadThread();
      void loadList();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <Err error={error} onClose={() => setError('')} />
      <p className="text-xs text-[var(--text-muted)]">Never share passwords, codes or payment details in private messages. Messages are scanned by the anti-scam filter.</p>
      <div className="grid md:grid-cols-[240px_1fr] gap-3">
        <div className={card + ' p-2 max-h-[420px] overflow-y-auto'}>
          {sorted.length === 0 && <p className="p-3 text-xs text-[var(--text-muted)]">No contacts yet.</p>}
          {sorted.map((c) => (
            <button key={c.id} type="button" onClick={() => setOpenId(c.id)}
              className={'w-full text-left px-3 py-2 rounded-lg text-sm ' + (openId === c.id ? 'bg-[var(--accent-primary)]/15 text-[var(--accent-text)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-elevated,transparent)]')}>
              <span className="font-semibold">{c.displayName}</span>
              <span className="block text-[10px] uppercase text-[var(--text-muted)]">{partners.includes(c.id) ? 'conversation · ' : ''}{c.roleSlug}</span>
            </button>
          ))}
        </div>
        <div className={card + ' p-3 flex flex-col min-h-[300px]'}>
          {!open ? (
            <p className="text-sm text-[var(--text-muted)] m-auto">Select a person to start chatting.</p>
          ) : (
            <>
              <h3 className="text-sm font-bold text-[var(--text-primary)] pb-2 border-b border-[var(--border-subtle)]">{open.displayName}</h3>
              <div className="flex-1 space-y-2 py-3 overflow-y-auto max-h-[320px]">
                {msgs.length === 0 && <p className="text-xs text-[var(--text-muted)]">No messages yet. Say hello.</p>}
                {msgs.map((m) => {
                  const mine = m.senderUserId === currentUserId;
                  return (
                    <div key={m.id} className={mine ? 'text-right' : ''}>
                      <span className={'inline-block max-w-[80%] px-3 py-2 rounded-xl text-sm whitespace-pre-wrap break-words ' + (mine ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]' : 'bg-[var(--bg-elevated,var(--bg-surface))] border border-[var(--border-subtle)] text-[var(--text-primary)]')}>{m.body}</span>
                      <span className="block text-[10px] text-[var(--text-muted)] mt-0.5">{new Date(m.createdAt).toLocaleTimeString('en-GB', { timeZone: 'Africa/Lusaka', hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <input className={input} value={text} maxLength={1500} placeholder="Type a message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void send(); }} />
                <button type="button" className={btn} disabled={busy || !text.trim()} onClick={() => void send()}><Send className="w-4 h-4" /></button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
