/**
 * Overview's notifications: a bell in the top bar that opens what Coil has told you about, newest first,
 * a page at a time. The bell is red while something is unread; opening it reads them. Notices stay until
 * you delete them (server/inbox.ts).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { relativeDay, shortDate } from '../format.ts';
import { navigate } from '../router.ts';
import { useApp, useConfirm, useLeaveTrail, usePaged } from './ui.tsx';
import { Icon } from './Icon.tsx';

interface InboxItem { id: number; kind: string; title: string; body: string; route: string; createdAt: string; read: boolean }
interface InboxData { items: InboxItem[]; unread: number }

const PAGE = 5;
const ICONS: Record<string, string> = { bills: 'calendar', payday: 'wallet', weekly: 'chart-pie', budgets: 'target', imports: 'upload', updates: 'download' };

/** When it arrived, as the rest of the app says dates: Today 09:15, Yesterday, or 3 Dec 2026. */
function when(createdAt: string, today: string): string {
  const d = new Date(`${createdAt.replace(' ', 'T')}Z`);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const day = relativeDay(iso, today);
  if (day === 'Today') return `Today ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return day === 'Yesterday' ? day : shortDate(iso);
}

export function InboxButton() {
  const { meta, toast } = useApp();
  const [data, setData] = useState<InboxData | null>(null);
  const [open, setOpen] = useState(false);
  // What was unread when it opened keeps its dot until it closes, so you can see what's new.
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const [confirm, confirmNode] = useConfirm();
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useLeaveTrail(panelRef, open);

  const load = useCallback(() => api.get<InboxData>('/api/inbox').then(setData).catch(() => { /* the bell just stays as it was */ }), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5 * 60_000);
    window.addEventListener('focus', load);
    return () => { clearInterval(t); window.removeEventListener('focus', load); };
  }, [load]);

  function toggle() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (data && data.unread > 0) {
      setFresh(new Set(data.items.filter((x) => !x.read).map((x) => x.id)));
      setData({ items: data.items.map((x) => ({ ...x, read: true })), unread: 0 });
      api.post('/api/inbox/read', {}).catch(() => load());
    } else setFresh(new Set());
  }

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.overlay')) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.overlay')) { e.stopPropagation(); setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', key, true); };
  }, [open]);

  async function remove(id: number) {
    setData((d) => d && { ...d, items: d.items.filter((x) => x.id !== id) });
    try { await api.del(`/api/inbox/${id}`); } catch (err: any) { toast(err.message); load(); }
  }
  async function removeAll() {
    if (!await confirm('Delete all notifications? This can’t be undone.', { label: 'Delete all', danger: true })) return;
    setData({ items: [], unread: 0 });
    try { await api.del('/api/inbox/all'); } catch (err: any) { toast(err.message); load(); }
  }
  function go(x: InboxItem) {
    setOpen(false);
    navigate(x.route);
  }

  const items = data?.items ?? [];
  const unread = data?.unread ?? 0;
  const { rows, pager } = usePaged(items, PAGE, open ? 'open' : 'closed');
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <div className="menu-wrap inbox-wrap" ref={ref}>
      <button type="button" className={`icon-btn inbox-btn lit ${unread ? 'unread' : ''} ${open ? 'on' : ''}`} onClick={toggle}
        aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}>
        <Icon name="bell" size={18} />
      </button>
      {open && (
        <div className="menu inbox-panel" role="dialog" aria-label="Notifications" ref={panelRef}>
          <div className="inbox-head">
            <strong>Notifications</strong>
            {items.length > 0 && <button type="button" className="link-btn" onClick={removeAll}>Delete all</button>}
          </div>
          {items.length === 0 ? (
            <div className="inbox-empty"><Icon name="bell" size={24} /><span>No notifications</span><span className="muted small">Bills coming up, payday, your weekly summary and budgets show here.</span></div>
          ) : (
            <ul className="inbox-list">
              {rows.map((x) => (
                <li key={x.id} className={fresh.has(x.id) ? 'fresh' : ''}>
                  <button type="button" className="inbox-item" onClick={() => go(x)}>
                    <span className="inbox-icon" aria-hidden="true"><Icon name={ICONS[x.kind] ?? 'bell'} size={16} /></span>
                    <span className="inbox-text">
                      <span className="inbox-title">{fresh.has(x.id) && <i className="inbox-dot" aria-label="New" />}{x.title}</span>
                      {x.body && <span className="inbox-body">{x.body}</span>}
                      <span className="inbox-when">{when(x.createdAt, meta.today)}</span>
                    </span>
                  </button>
                  <button type="button" className="icon-btn sm inbox-del" onClick={() => remove(x.id)} aria-label={`Delete “${x.title}”`} title="Delete"><Icon name="x" size={14} /></button>
                </li>
              ))}
            </ul>
          )}
          {pager}
        </div>
      )}
      {confirmNode}
    </div>
  );
}
