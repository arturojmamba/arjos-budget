import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createRecurring } from '../server/recurring.ts';
import { updateNotifySettings, runNotifications } from '../server/notify.ts';
import { inbox, markRead, deleteFromInbox, addToInbox } from '../server/inbox.ts';

/** The notifications inbox on Overview (server/inbox.ts). */
function setup() {
  const db = testDb();
  const northbank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'expense'").get(n) as { id: number }).id;
  createRecurring(db, { name: 'Gym', type: 'bill', amount: 3000, frequency: 'monthly', startDate: '2026-01-06', accountId: northbank, categoryId: cat('Health & Fitness') });
  createRecurring(db, { name: 'StreamFlix', type: 'subscription', amount: 1099, frequency: 'monthly', startDate: '2026-01-07', accountId: northbank, categoryId: cat('Entertainment') });
  updateNotifySettings(db, { bills: true, payday: false, weekly: false, budgets: false, imports: false });
  return db;
}
const titles = (db: ReturnType<typeof setup>, today: string) => inbox(db, today).items.map((x) => x.title);

test('what is due goes in the inbox unread, once, even with system notifications off', () => {
  const db = setup();
  updateNotifySettings(db, { enabled: false });
  assert.deepEqual(titles(db, '2026-12-05'), ['Gym is due tomorrow']);
  assert.equal(inbox(db, '2026-12-05').unread, 1);
  assert.deepEqual(titles(db, '2026-12-05'), ['Gym is due tomorrow'], 'not added twice');
});

test('read stays in the inbox; deleting removes it for good', () => {
  const db = setup();
  inbox(db, '2026-12-05');
  markRead(db);
  const r = inbox(db, '2026-12-05');
  assert.equal(r.unread, 0);
  assert.equal(r.items.length, 1, 'read notices stay');
  assert.equal(r.items[0].read, true);
  deleteFromInbox(db, r.items[0].id);
  assert.deepEqual(titles(db, '2026-12-05'), [], "deleted, and it doesn't come back while still due");
  assert.throws(() => deleteFromInbox(db, r.items[0].id), /not found/);
});

test('mark some read, delete all', () => {
  const db = setup();
  inbox(db, '2026-12-05');
  inbox(db, '2026-12-06');
  const { items } = inbox(db, '2026-12-06');
  assert.deepEqual(items.map((x) => x.title), ['StreamFlix is due tomorrow', 'Gym is due tomorrow'], 'newest first');
  markRead(db, [items[1].id]);
  assert.equal(inbox(db, '2026-12-06').unread, 1);
  deleteFromInbox(db, 'all');
  assert.equal(inbox(db, '2026-12-06').items.length, 0);
});

test('what the desktop app shows is kept too, and a bill already here is not added again in a combined notice', () => {
  const db = setup();
  updateNotifySettings(db, { billDays: 3, quietFrom: 0, quietTo: 0 });
  inbox(db, '2026-12-05');
  // The desktop app sends Gym and StreamFlix together later: Gym is already here, so nothing new is added.
  const shown = runNotifications(db, new Date(2026, 11, 4, 12), () => true);
  assert.equal(shown.length, 1);
  addToInbox(db, [{ key: 'test', kind: 'test', title: 'Test', body: '', route: '/' }]);
  assert.equal(inbox(db, '2026-12-04').items.length, 1, 'no duplicate, and test notices are not kept');
});
