import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createDebt, saveDebt, repairRepaymentDates, addRepaymentToBills } from '../server/debts.ts';
import { occurrences, setPayment } from '../server/recurring.ts';
import { setSetting } from '../server/db.ts';

const TODAY = '2026-12-01';
const base = (bank: number) => ({ debtType: 'personal', originalBalance: 5416, apr: 0, minType: 'fixed', minFixed: 5416, frequency: 'monthly', paymentAccountId: bank } as any);

function setup() {
  const db = testDb();
  const bank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const debt = createDebt(db, { ...base(bank), name: 'Wisdom Tooth', owed: 5416, dueDay: 1 });
  addRepaymentToBills(db, debt, TODAY);
  return { db, bank, debt };
}
const due = (db: any, debt: number) => occurrences(db, '2026-11-01', '2027-02-28')
  .filter((o) => (db.prepare('SELECT transfer_account_id FROM recurring WHERE id = ?').get(o.recurringId) as any).transfer_account_id === debt);

test('changing the next payment date on a debt moves its repayment in Bills and income', () => {
  const { db, bank, debt } = setup();
  assert.equal(due(db, debt)[0].dueDate, '2026-12-01');
  saveDebt(db, debt, { ...base(bank), dueDay: 22 }, TODAY);
  const list = due(db, debt);
  assert.equal(list[0].dueDate, '2026-12-22', 'the 1 Dec one is gone, not still due today');
  assert.ok(list.every((o) => o.dueDate.endsWith('-22')));
  assert.equal(list[0].expected, 5416);
});

test('payments already made stay where they are', () => {
  const { db, bank, debt } = setup();
  const r = due(db, debt)[0].recurringId;
  // Paid on the 1st in November (backdate the schedule to see it), then the date changes.
  db.prepare("UPDATE recurring SET start_date = '2026-11-01' WHERE id = ?").run(r);
  setPayment(db, r, { dueDate: '2026-11-01', status: 'paid', record: { amount: 5416, date: '2026-11-01' } });
  saveDebt(db, debt, { ...base(bank), dueDay: 22 }, TODAY);
  const list = due(db, debt);
  assert.deepEqual(list.map((o) => [o.dueDate, o.status]).slice(0, 2), [['2026-11-01', 'paid'], ['2026-12-22', list[1].status]]);
  assert.ok(!list.some((o) => o.dueDate === '2026-12-01'));
});

test('a new minimum changes the amount from now on; saving without changes leaves the bill alone', () => {
  const { db, bank, debt } = setup();
  const before = JSON.stringify(db.prepare('SELECT * FROM recurring').all());
  saveDebt(db, debt, { ...base(bank), dueDay: 1 }, TODAY);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM recurring').all()), before);
  saveDebt(db, debt, { ...base(bank), dueDay: 1, minFixed: 4000 }, TODAY);
  assert.equal(due(db, debt)[0].expected, 4000);
});

test('after updating, debts whose repayment kept an old date are fixed once', () => {
  const { db, debt } = setup();
  // As before this release: the debt's day changed but the bill didn't.
  db.prepare('UPDATE debts SET due_day = 22 WHERE account_id = ?').run(debt);
  setSetting(db, 'repayment_dates_repaired', '');
  assert.equal(repairRepaymentDates(db, TODAY), 1);
  assert.equal(due(db, debt)[0].dueDate, '2026-12-22');
  // Only once: a bill you move by hand later is left alone.
  db.prepare("UPDATE recurring SET start_date = '2026-12-05' WHERE transfer_account_id = ?").run(debt);
  assert.equal(repairRepaymentDates(db, TODAY), 0);
});
