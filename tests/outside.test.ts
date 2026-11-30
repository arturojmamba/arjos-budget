import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createDebt, listDebts, recordOutsideRepayment, updateOutsideRepayment, dueRepayments } from '../server/debts.ts';
import { createRecurring, occurrences } from '../server/recurring.ts';
import { getTransaction, listAccounts, listTransactions } from '../server/queries.ts';
import { updateTransaction, deleteTransaction } from '../server/ledger.ts';
import { plan } from '../server/plan.ts';

/** £300 owed to a friend, paid back £50 a month from the current account (the 15th). */
function setup() {
  const db = testDb();
  const bank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const debt = createDebt(db, { name: 'Sam', debtType: 'personal', owed: 30000, originalBalance: 30000, apr: 0, minType: 'fixed', minFixed: 5000 } as any);
  db.prepare("UPDATE accounts SET anchor_date = '2026-11-01', anchor_set_at = '2026-11-01 09:00:00' WHERE id = ?").run(debt);
  const bill = createRecurring(db, { name: 'Pay Sam back', type: 'saving', amount: 5000, frequency: 'monthly', startDate: '2026-11-15', accountId: bank, transferAccountId: debt });
  return { db, bank, debt, bill };
}
const owed = (db: any, id: number) => 0 - listAccounts(db).find((a) => a.id === id)!.balance + 0;

test('a cash repayment comes off what you owe, counts as a repayment, not spending, and ticks off the due one', () => {
  const { db, debt, bill } = setup();
  assert.deepEqual(dueRepayments(db, debt, '2026-11-20').map((d) => d.dueDate), ['2026-11-15', '2026-12-15']);
  const spentBefore = plan(db, '2026-11', '2026-11-20').spending.everyday;
  const id = recordOutsideRepayment(db, debt, { date: '2026-11-16', amount: 5000, method: 'cash', note: 'At the pub', dueDate: '2026-11-15' });
  assert.equal(owed(db, debt), 25000);
  const t = getTransaction(db, id)!;
  assert.equal(t.kind, 'transfer');
  assert.equal(t.paidOutside, 'cash');
  assert.equal(t.description, 'Paid in cash: At the pub');
  assert.equal(t.postings.length, 1);
  // Not spending, not income.
  assert.equal(plan(db, '2026-11', '2026-11-20').spending.everyday, spentBefore);
  const list = listTransactions(db, { month: '2026-11' } as any);
  assert.equal(list.totals.in, 0);
  // The due repayment is ticked off and counts as paid towards debts this month.
  const occ = occurrences(db, '2026-11-01', '2026-11-30').find((o) => o.recurringId === bill)!;
  assert.equal(occ.status, 'paid');
  assert.equal(plan(db, '2026-11', '2026-11-20').debts.done, 5000);
  assert.deepEqual(dueRepayments(db, debt, '2026-11-20').map((d) => d.dueDate), ['2026-12-15']);
  const d = listDebts(db, '2026-11-20').items.find((x: any) => x.accountId === debt)!;
  assert.equal(d.repayments[0].amount, 5000);
});

test('paying for something instead, as an extra payment, without ticking anything off', () => {
  const { db, debt } = setup();
  recordOutsideRepayment(db, debt, { date: '2026-11-18', amount: 3250, method: 'in_kind', note: 'Concert tickets' });
  assert.equal(owed(db, debt), 30000 - 3250);
  assert.equal(dueRepayments(db, debt, '2026-11-20').length, 2, 'the due repayment is still due');
});

test('changing and deleting an outside repayment', () => {
  const { db, debt } = setup();
  const id = recordOutsideRepayment(db, debt, { date: '2026-11-16', amount: 5000, method: 'cash', dueDate: '2026-11-15' });
  updateOutsideRepayment(db, id, { date: '2026-11-17', amount: 4000, method: 'other', note: 'Bank of mum' });
  assert.equal(owed(db, debt), 26000);
  assert.equal(getTransaction(db, id)!.description, 'Paid another way: Bank of mum');
  assert.equal((db.prepare('SELECT amount FROM recurring_payments WHERE transaction_id = ?').get(id) as any).amount, 4000);
  // The general edit form can't turn it into a two-sided transfer by accident.
  assert.throws(() => updateTransaction(db, id, { kind: 'expense', date: '2026-11-17', description: 'x', postings: [{ accountId: debt, amount: -4000, categoryId: null }] } as any), /outside your accounts/);
  deleteTransaction(db, id);
  assert.equal(owed(db, debt), 30000);
  assert.equal(dueRepayments(db, debt, '2026-11-20').length, 2, 'the tick-off goes with it');
});

test('only loans and other debts, positive amounts and a date', () => {
  const { db, bank, debt } = setup();
  const card = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Credit Card'").get() as { id: number }).id;
  assert.throws(() => recordOutsideRepayment(db, card, { date: '2026-11-16', amount: 100, method: 'cash' }), /loans and other debts/);
  assert.throws(() => recordOutsideRepayment(db, bank, { date: '2026-11-16', amount: 100, method: 'cash' }), /loans and other debts/);
  assert.throws(() => recordOutsideRepayment(db, debt, { date: '2026-11-16', amount: 0, method: 'cash' }), /how much/);
  assert.throws(() => recordOutsideRepayment(db, debt, { date: 'soon', amount: 100, method: 'cash' }), /date/);
  assert.throws(() => recordOutsideRepayment(db, debt, { date: '2026-11-16', amount: 100, method: 'barter' as any }), /how you paid/);
});
