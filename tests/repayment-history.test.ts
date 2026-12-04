import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createDebt, addRepaymentToBills, archiveDebt } from '../server/debts.ts';
import { autoMatch, createRecurring, listRecurring } from '../server/recurring.ts';

/**
 * A debt repayment's history in Bills and income lists the repayments on the debt's account, the same
 * ones Accounts shows, not only the ones bill matching linked to a due date.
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

test('other bills still list only their linked due dates', () => {
  const { db, northbank, item } = setup();
  const cat = (db.prepare("SELECT id FROM categories WHERE name = 'Subscriptions'").get() as { id: number }).id;
  const rid = createRecurring(db, { name: 'Streamer', type: 'subscription', amount: 999, frequency: 'monthly', startDate: '2026-10-05', accountId: northbank, categoryId: cat, matchPattern: 'STREAMER' } as any);
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-05', description: 'STREAMER', accountId: northbank, categoryId: cat, amount: 999 }));
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-20', description: 'SOMETHING ELSE', accountId: northbank, categoryId: cat, amount: 999 }));
  autoMatch(db, rid, '2026-10-25');
  assert.deepEqual(item(rid).history.map((x) => x.dueDate), ['2026-10-05']);
});
