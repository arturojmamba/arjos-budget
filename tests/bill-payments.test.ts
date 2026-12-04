import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createOutsideEntry, createTransaction, deleteTransaction, mergeIntoTransfer, simpleToPostings } from '../server/ledger.ts';
import { autoMatch, createRecurring, setPayment, repairOutsideInterest } from '../server/recurring.ts';
import { recordOutsideRepayment, updateOutsideRepayment } from '../server/debts.ts';
import { createPlan, confirmPurchase } from '../server/purchases.ts';
import { listAccounts } from '../server/queries.ts';

/**
 * A payment's state is written only by Bills (docs/specs/bills-paid.md): however a repayment on a
 * finance purchase is paid, its interest is split out once, and unpaid takes it away again.
 */

const TODAY = '2026-11-19';

/** A £1,200 laptop on finance: £200 deposit, £1,000 over 12 months at 19.9%. */
function finance() {
  const db = testDb();
  const current = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const plan = createPlan(db, { purchase: { name: 'Laptop', price: 120000, date: TODAY, priority: 'important' },
    options: [{ id: 'f', kind: 'finance', payments: 12, apr: 1990, deposit: 20000 }] } as any);
  const r = confirmPurchase(db, plan, { optionId: 'f', fromAccountId: current, provider: 'Lendco', shop: 'TECHSTORE' }, TODAY);
  const debt = r.debtAccountId!;
  const bill = r.recurringId!;
  const schedule = JSON.parse((db.prepare('SELECT schedule FROM purchase_plans WHERE id = ?').get(plan) as { schedule: string }).schedule) as
    { date: string; payment: number; interest: number; fees: number; principal: number }[];
  const owed = () => -listAccounts(db, { includeArchived: true }).find((a) => a.id === debt)!.balance;
  const interestEntries = () => (db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description LIKE 'Interest and fees:%'").get() as { n: number }).n;
  const status = (due: string) => (db.prepare('SELECT status FROM recurring_payments WHERE recurring_id = ? AND due_date = ?').get(bill, due) as { status: string } | undefined)?.status ?? 'unpaid';
  return { db, current, debt, bill, schedule, owed, interestEntries, status };
}

test('repayments paid outside your accounts split out their interest, so the debt clears exactly', () => {
  const { db, debt, schedule, owed, interestEntries } = finance();
  for (const row of schedule) recordOutsideRepayment(db, debt, { date: row.date, amount: row.payment, method: 'cash', dueDate: row.date });
  assert.equal(interestEntries(), schedule.filter((r) => r.interest + r.fees > 0).length);
  assert.equal(owed() + 0, 0, 'cleared exactly, not in credit by the interest');
});

test('ticking a repayment paid, then unpaid, then paid again: the interest comes and goes, and is never counted twice', () => {
  const { db, bill, schedule, owed, interestEntries } = finance();
  const first = schedule[0];
  setPayment(db, bill, { dueDate: first.date, status: 'paid', record: { amount: first.payment, date: first.date } });
  assert.equal(interestEntries(), 1);
  assert.equal(owed(), 100000 - first.principal);
  setPayment(db, bill, { dueDate: first.date, status: 'unpaid' });
  assert.equal(interestEntries(), 0, 'unpaid removes the interest');
  setPayment(db, bill, { dueDate: first.date, status: 'skipped' });
  assert.equal(interestEntries(), 0, 'skipped has none');
  setPayment(db, bill, { dueDate: first.date, status: 'paid' });
  setPayment(db, bill, { dueDate: first.date, status: 'paid' });
  assert.equal(interestEntries(), 1, 'paid again: once');
});

test('deleting the transaction a repayment was matched to makes it unpaid and removes its interest', () => {
  const { db, current, debt, bill, schedule, interestEntries, status } = finance();
  const first = schedule[0];
  const t = createTransaction(db, simpleToPostings({ kind: 'transfer', date: first.date, description: 'LENDCO', accountId: current, toAccountId: debt, amount: first.payment } as any));
  setPayment(db, bill, { dueDate: first.date, status: 'paid', transactionId: t });
  assert.equal(status(first.date), 'paid');
  assert.equal(interestEntries(), 1);
  deleteTransaction(db, t);
  assert.equal(status(first.date), 'unpaid');
  assert.equal(interestEntries(), 0);
});

test('changing a repayment paid outside your accounts moves its interest to the new date', () => {
  const { db, debt, schedule } = finance();
  const first = schedule[0];
  const t = recordOutsideRepayment(db, debt, { date: first.date, amount: first.payment, method: 'cash', dueDate: first.date });
  updateOutsideRepayment(db, t, { date: '2026-12-21', amount: first.payment, method: 'cash' });
  const interest = db.prepare("SELECT date FROM transactions WHERE description LIKE 'Interest and fees:%'").all() as { date: string }[];
  assert.deepEqual(interest.map((x) => x.date), ['2026-12-21']);
});

test('merging two halves of a transfer keeps what either half paid in Bills and income', () => {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const current = acc('Northbank Current'), savings = acc('Harbour Savings');
  const out = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-05', description: 'TO SAVINGS', accountId: current, amount: 5000 } as any), { matchBills: false });
  const inn = createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-11-05', description: 'FROM CURRENT', accountId: savings, amount: 5000 } as any), { matchBills: false });
  // Ticked off with the half that the merge deletes.
  const rec = createRecurring(db, { name: 'Top-up', type: 'income', amount: 5000, frequency: 'monthly', startDate: '2026-11-05', accountId: savings });
  setPayment(db, rec, { dueDate: '2026-11-05', status: 'paid', transactionId: inn });
  const merged = mergeIntoTransfer(db, out, inn);
  const p = db.prepare("SELECT status, transaction_id FROM recurring_payments WHERE recurring_id = ? AND due_date = '2026-11-05'").get(rec) as { status: string; transaction_id: number };
  assert.equal(p.status, 'paid');
  assert.equal(p.transaction_id, merged);
});

test('the repair after updating adds the interest older cash repayments missed, once', () => {
  const { db, bill, debt, schedule, owed, interestEntries } = finance();
  // Before this release: the repayment was recorded and ticked off, but its interest wasn't split out.
  for (const row of schedule.slice(0, 3)) {
    const t = createOutsideEntry(db, { date: row.date, description: 'Paid in cash', accountId: debt, amount: row.payment, method: 'cash' });
    db.prepare("INSERT INTO recurring_payments (recurring_id, due_date, status, transaction_id, amount, paid_date) VALUES (?, ?, 'paid', ?, ?, ?)")
      .run(bill, row.date, t, row.payment, row.date);
  }
  // One paid from the bank already has its interest.
  const fourth = schedule[3];
  setPayment(db, bill, { dueDate: fourth.date, status: 'paid', record: { amount: fourth.payment, date: fourth.date } });
  assert.equal(interestEntries(), 1);
  assert.equal(repairOutsideInterest(db), 3);
  assert.equal(interestEntries(), 4, 'the three cash ones added, the bank one not doubled');
  assert.equal(owed(), 100000 - schedule.slice(0, 4).reduce((n, r) => n + r.principal, 0), 'the debt is down by what repaid it');
  assert.equal(repairOutsideInterest(db), 0, 'runs once');
  assert.equal(interestEntries(), 4);
});

test('a payment entered ahead of its date is matched as its due date comes round', () => {
  const db = testDb();
  const current = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const rent = createRecurring(db, { name: 'Rent', type: 'bill', amount: 95000, frequency: 'monthly', startDate: '2027-03-01', accountId: current });
  // Entered on 20 February, dated 1 March.
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2027-03-01', description: 'Rent', accountId: current, amount: 95000 } as any), { matchBills: false });
  const paid = () => !!db.prepare("SELECT 1 FROM recurring_payments WHERE recurring_id = ? AND due_date = '2027-03-01' AND status = 'paid'").get(rent);
  autoMatch(db, undefined, '2027-02-20');
  assert.equal(paid(), false, 'too far ahead to match yet');
  autoMatch(db, undefined, '2027-02-25');
  assert.equal(paid(), true, 'matched once the due date is near');
});
