import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { balanceCheckins, confirmBalance, snoozeCheckin } from '../server/checkins.ts';
import { dueNotifications, updateNotifySettings } from '../server/notify.ts';
import { healthChecks } from '../server/health.ts';

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-10-01'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const current = acc('Northbank Current');
  const card = acc('Northbank Credit Card');
  db.prepare('UPDATE accounts SET anchor_balance = 100000 WHERE id = ?').run(current);
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-10', description: 'Shop', accountId: current, categoryId: null, amount: 2500 }));
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-12', description: 'Shop', accountId: card, categoryId: null, amount: 4000 }));
  return { db, current, card };
}
const ids = (db: any, today: string) => balanceCheckins(db, today).map((c) => c.id);

test('check-ins: due 30 days after the balance was confirmed, only for used accounts', () => {
  const { db, current, card } = setup();
  assert.deepEqual(ids(db, '2026-10-30'), []);
  const due = balanceCheckins(db, '2026-10-31');
  assert.deepEqual(due.map((c) => c.id).sort(), [current, card].sort()); // unused accounts left out
  const c = due.find((x) => x.id === current)!;
  assert.equal(c.balance, 97500);
  assert.equal(c.days, 30);
  assert.equal(due.find((x) => x.id === card)!.isLiability, true);
});

test('check-ins: confirming re-anchors today; a different balance is kept with the difference', () => {
  const { db, current, card } = setup();
  assert.deepEqual(confirmBalance(db, current, {}, '2026-11-05'), { balance: 97500, difference: 0 });
  assert.ok(!ids(db, '2026-11-05').includes(current));
  assert.ok(ids(db, '2026-12-05').includes(current)); // and again a month later
  assert.deepEqual(confirmBalance(db, card, { balance: -4500 }, '2026-11-05'), { balance: -4500, difference: -500 });
  const row = db.prepare('SELECT anchor_balance, anchor_date FROM accounts WHERE id = ?').get(card) as any;
  assert.deepEqual({ ...row }, { anchor_balance: -4500, anchor_date: '2026-11-05' });
  assert.throws(() => confirmBalance(db, current, { balance: 'lots' }, '2026-11-05'));
});

test('check-ins: "not now" waits a week; reminders go through health and notifications', () => {
  const { db, current } = setup();
  snoozeCheckin(db, current, '2026-11-01');
  assert.ok(!ids(db, '2026-11-07').includes(current));
  assert.ok(ids(db, '2026-11-08').includes(current));
  assert.ok(healthChecks(db, '2026-11-08').some((h) => h.id === 'checkin'));
  updateNotifySettings(db, { bills: false, payday: false, weekly: false, budgets: false, imports: true });
  const n = dueNotifications(db, '2026-11-08').filter((x) => x.key.startsWith('checkin:'));
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Check your balances');
  assert.equal(n[0].route, '/accounts');
});
