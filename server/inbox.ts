/**
 * The notifications inbox: every notice Coil works out (notify.ts), kept in the app until you delete
 * it, read or not. Overview's bell opens it.
 *
 * It fills itself whenever it's looked at, from what's due now, whether or not system notifications are
 * on (each kind still follows its own switch in Settings). The desktop app adds what it shows too, so a
 * notice it sent first is here as well. A notice is in the inbox once: its keys (a combined bills notice
 * has one per bill) are checked against everything already there, deleted ones included.
 */
import { type DB, tx } from './db.ts';
import { todayIso } from './dates.ts';
import { ValidationError } from './money.ts';
import { dueNotifications, noticeKeys, notifySettings, type Notice } from './notify.ts';

export interface InboxItem { id: number; kind: Notice['kind']; title: string; body: string; route: string; createdAt: string; read: boolean }

/** Deleted notices are forgotten after this long: by then they can't be due again (notify.ts keeps sent keys as long). */
const FORGET_DELETED_DAYS = 120;

/** Add notices that aren't in the inbox yet. Test notices aren't kept. */
export function addToInbox(db: DB, notices: Notice[]) {
  const has = db.prepare("SELECT 1 FROM inbox WHERE '|' || key || '|' LIKE '%|' || ? || '|%' LIMIT 1");
  const ins = db.prepare('INSERT OR IGNORE INTO inbox (key, kind, title, body, route) VALUES (?, ?, ?, ?, ?)');
  tx(db, () => {
    for (const n of notices) {
      if (n.kind === 'test' || noticeKeys(n).some((k) => has.get(k))) continue;
      ins.run(n.key, n.kind, n.title, n.body, n.route);
    }
  });
}

/** Everything in the inbox, newest first, after adding what's due now. */
export function inbox(db: DB, today = todayIso()): { items: InboxItem[]; unread: number } {
  addToInbox(db, dueNotifications(db, today, { ...notifySettings(db), enabled: true }));
  db.prepare(`DELETE FROM inbox WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-${FORGET_DELETED_DAYS} days')`).run();
  const rows = db.prepare('SELECT id, kind, title, body, route, created_at, read_at FROM inbox WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC').all() as
    { id: number; kind: Notice['kind']; title: string; body: string; route: string; created_at: string; read_at: string | null }[];
  const items = rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, route: r.route, createdAt: r.created_at, read: r.read_at != null }));
  return { items, unread: items.filter((x) => !x.read).length };
}

/** Mark these as read, or everything when no ids are given. */
export function markRead(db: DB, ids?: number[]) {
  if (ids) {
    const st = db.prepare("UPDATE inbox SET read_at = datetime('now') WHERE id = ? AND read_at IS NULL");
    tx(db, () => { for (const id of ids) st.run(id); });
  } else db.prepare("UPDATE inbox SET read_at = datetime('now') WHERE read_at IS NULL AND deleted_at IS NULL").run();
}

/** Delete one notice, or all of them. They stay deleted even while they're still due. */
export function deleteFromInbox(db: DB, which: number | 'all') {
  if (which === 'all') { db.prepare("UPDATE inbox SET deleted_at = datetime('now') WHERE deleted_at IS NULL").run(); return; }
  const r = db.prepare("UPDATE inbox SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(which);
  if (r.changes === 0) throw new ValidationError('Notification not found');
}
