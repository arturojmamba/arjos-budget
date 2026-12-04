import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createDebt, addRepaymentToBills, archiveDebt } from '../server/debts.ts';
import { autoMatch, createRecurring, listRecurring } from '../server/recurring.ts';

/**
 * An item's history in Bills and income lists every payment bill matching's rule says is its own, at any
 * date, not only the ones linked to a due date. A debt lists every repayment on its account, the same ones
 * Accounts shows.
 */

function setup() {
  const db = testDb();
  const northbank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const debt = createDebt(db, { name: 'Loan', debtType: 'personal_loan', originalBalance: 30000, owed: 30000, apr: 0, minType: 'fixed', minFixed: 5000, paymentAccountId: northbank } as any);
  // Owed £300 from August, so the repayments below pay it off.
  db.prepare("UPDATE accounts SET anchor_date = '2026-08-01' WHERE id = ?").run(debt);
  const repay = (date: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'transfer', date, description: 'LOAN REPAYMENT', accountId: northbank, toAccountId: debt, amount }));
  const onAccount = () => (db.prepare(
    "SELECT t.id FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.account_id = ? AND t.kind = 'transfer' AND p.amount > 0 ORDER BY t.date DESC, t.id DESC",
  ).all(debt) as { id: number }[]).map((r) => r.id);
  const item = (id: number) => listRecurring(db).find((r) => r.id === id)!;
  return { db, northbank, debt, repay, onAccount, item };
}

test('an archived repayment shows every repayment on the debt, linked to a due date or not', () => {
  const { db, debt, repay, onAccount, item } = setup();
  // Paid before the repayment was added to Bills.
  repay('2026-08-14', 5000);
  repay('2026-09-04', 5000);
  const rid = addRepaymentToBills(db, debt, '2026-10-01');
  const start = (db.prepare('SELECT start_date FROM recurring WHERE id = ?').get(rid) as { start_date: string }).start_date;
  repay(start, 5000); // matched to its due date
  repay('2026-10-28', 12345); // a different amount: not matched
  autoMatch(db, rid, '2026-11-15');
  repay('2026-11-20', 2655); // the last of it
  archiveDebt(db, debt);
  autoMatch(db, undefined, '2026-11-25'); // archived items aren't matched any more

  const h = item(rid).history;
  assert.equal(item(rid).active, false);
  assert.deepEqual(h.map((x) => x.transactionId), onAccount(), 'the same repayments as the debt account, newest first');
  assert.deepEqual(h.map((x) => [x.paidDate, x.amount]), [['2026-11-20', 2655], ['2026-10-28', 12345], [start, 5000], ['2026-09-04', 5000], ['2026-08-14', 5000]]);
  assert.deepEqual(h.filter((x) => x.dueDate != null).map((x) => x.dueDate), [start], 'only the matched one has a due date');
});

test("a repayment linked to another item for the same debt shows on that item, not this one", () => {
  const { db, debt, northbank, repay, item } = setup();
  const old = addRepaymentToBills(db, debt, '2026-10-01');
  const start = (db.prepare('SELECT start_date FROM recurring WHERE id = ?').get(old) as { start_date: string }).start_date;
  repay('2026-09-04', 5000);
  const other = createRecurring(db, { name: 'Loan top-up', type: 'saving', amount: 9000, frequency: 'monthly', startDate: start, accountId: northbank, transferAccountId: debt } as any);
  const t = repay(start, 9000); // too far from £50 to be the first item's
  autoMatch(db, other, '2026-11-15');
  assert.ok(item(other).history.some((x) => x.transactionId === t && x.dueDate === start));
  assert.ok(!item(old).history.some((x) => x.transactionId === t));
  assert.ok(item(old).history.some((x) => x.paidDate === '2026-09-04' && x.dueDate == null));
});

test('a bill lists its earlier payments by name and amount, not other spending', () => {
  const { db, northbank, item } = setup();
  const cat = (db.prepare("SELECT id FROM categories WHERE name = 'Subscriptions'").get() as { id: number }).id;
  const spend = (date: string, description: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'expense', date, description, accountId: northbank, categoryId: cat, amount }));
  // Paid before the subscription was added to Bills.
  spend('2026-08-05', 'STREAMER', 999);
  spend('2026-09-05', 'STREAMER', 999);
  spend('2026-09-12', 'STREAMER SHOP', 15000); // the same name, far from its price: not this subscription
  spend('2026-10-20', 'SOMETHING ELSE', 999);
  const rid = createRecurring(db, { name: 'Streamer', type: 'subscription', amount: 999, frequency: 'monthly', startDate: '2026-10-05', accountId: northbank, categoryId: cat, matchPattern: 'STREAMER' } as any);
  spend('2026-10-05', 'STREAMER', 999);
  autoMatch(db, rid, '2026-10-25');
  assert.deepEqual(item(rid).history.map((x) => [x.paidDate, x.dueDate]), [['2026-10-05', '2026-10-05'], ['2026-09-05', null], ['2026-08-05', null]]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM recurring_payments WHERE recurring_id = ?').get(rid) as { n: number }).n, 1, 'nothing new is linked');
});

test('an item whose amount varies lists only its linked payments: the name alone could be another charge', () => {
  const { db, northbank, item } = setup();
  const cat = (db.prepare("SELECT id FROM categories WHERE name = 'Subscriptions'").get() as { id: number }).id;
  const spend = (date: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'expense', date, description: 'APPLE.COM/BILL', accountId: northbank, categoryId: cat, amount }));
  spend('2026-08-07', 499); // before it was added, but which subscription? Not listed
  const rid = createRecurring(db, { name: 'Apple', type: 'subscription', amount: 899, variable: true, frequency: 'monthly', startDate: '2026-09-07', accountId: northbank, categoryId: cat, matchPattern: 'APPLE.COM/BILL' } as any);
  spend('2026-09-07', 899);
  spend('2026-09-18', 349); // another Apple subscription, billed the same way
  autoMatch(db, rid, '2026-09-25');
  assert.deepEqual(item(rid).history.map((x) => [x.paidDate, x.dueDate]), [['2026-09-07', '2026-09-07']]);
});

test('an income lists every matching payment into its account, not only the paydays it was linked to', () => {
  const { db, northbank, item } = setup();
  const pay = (db.prepare("SELECT id FROM categories WHERE name = 'Salary'").get() as { id: number } | undefined)?.id ?? null;
  const income = (date: string, description: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'income', date, description, accountId: northbank, categoryId: pay, amount }));
  // Paid before the income was added to Bills.
  income('2026-08-28', 'ACME LTD SALARY', 300000);
  income('2026-09-30', 'ACME LTD SALARY', 250000);
  income('2026-09-15', 'SOMEONE ELSE', 4000); // doesn't match its name
  income('2026-10-12', 'ACME LTD EXPENSES', 4000); // its name, but nowhere near pay: matching wouldn't take it either
  const rid = createRecurring(db, { name: 'Pay', type: 'income', amount: 250000, frequency: 'monthly', schedule: 'last_working_day', startDate: '2026-11-30', accountId: northbank, categoryId: pay, matchPattern: 'ACME LTD' } as any);
  income('2026-11-30', 'ACME LTD SALARY', 250000);
  autoMatch(db, rid, '2026-12-02');
  const h = item(rid).history;
  assert.deepEqual(h.map((x) => [x.paidDate, x.amount, x.dueDate]), [['2026-11-30', 250000, '2026-11-30'], ['2026-09-30', 250000, null], ['2026-08-28', 300000, null]]);
  assert.deepEqual(item(rid).extras, [], 'pay before it was added is shown, not counted as extra pay');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM recurring_payments WHERE recurring_id = ?').get(rid) as { n: number }).n, 1, 'nothing new is linked');
});
