import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createRecurring } from '../server/recurring.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { runShort } from '../server/runshort.ts';
import { dueNotifications, markSent, noticeKeys, updateNotifySettings } from '../server/notify.ts';

const TODAY = '2026-11-19';

function world(balance: number, pay = true) {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current'), savings = acc('Harbour Savings');
  db.prepare("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-06-30'").run();
  db.prepare("UPDATE accounts SET anchor_balance = ?, anchor_date = '2026-11-18' WHERE id = ?").run(balance, current);
  db.prepare("UPDATE accounts SET anchor_balance = 500000, anchor_date = '2026-11-18' WHERE id = ?").run(savings);
  if (pay) createRecurring(db, { name: 'Salary', type: 'income', amount: 280000, frequency: 'monthly', startDate: '2026-01-30', schedule: 'last_working_day', accountId: current, categoryId: cat('Salary', 'income') });
  createRecurring(db, { name: 'Council tax', type: 'bill', amount: 30000, frequency: 'monthly', startDate: '2026-01-25', accountId: current, categoryId: cat('Bills & Utilities') });
  for (const m of ['2026-08', '2026-09', '2026-10']) {
    createTransaction(db, simpleToPostings({ kind: 'expense', date: `${m}-10`, description: 'Groceries', accountId: current, categoryId: cat('Groceries'), amount: 60000 } as any));
  }
  return db;
}

test('run short: nothing when the money lasts to payday', () => {
  assert.equal(runShort(world(150000), TODAY), null);
});

test('run short: below zero before payday, with the day, what goes out and whether savings cover it', () => {
  const r = runShort(world(60000), TODAY)!;
  assert.ok(r);
  assert.equal(r.until, '2026-11-30');
  assert.equal(r.hasPay, true);
  assert.deepEqual(r.accounts, ['Northbank Current']);
  // £600, less the usual £600 of shopping spread over the 12 days left (£50 a day) and £300 council
  // tax on the 25th: below zero that day, and £250 under by the 29th, the day before pay lands.
  assert.equal(r.date, '2026-11-25');
  assert.deepEqual(r.goingOut, ['Council tax']);
  assert.equal(r.lowest, -25000);
  assert.equal(r.spareSavings, 500000);
});

test('run short: without pay set up, looks 30 days ahead', () => {
  const r = runShort(world(70000, false), TODAY)!;
  assert.equal(r.until, '2026-12-19');
  assert.equal(r.hasPay, false);
});

test('run short: one notification per pay cycle, without amounts unless asked', () => {
  const db = world(60000);
  updateNotifySettings(db, { bills: true, payday: false, weekly: false, budgets: false, imports: false });
  const n = dueNotifications(db, TODAY).filter((x) => x.key.startsWith('runshort:'));
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Northbank Current could run short');
  assert.equal(n[0].body, 'It could go below zero from around 25 Nov, before payday.');
  markSent(db, noticeKeys(n[0]), TODAY);
  assert.equal(dueNotifications(db, '2026-11-20').filter((x) => x.key.startsWith('runshort:')).length, 0);
});
