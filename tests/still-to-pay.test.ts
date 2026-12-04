import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createRecurring, setPayment, stillToPay } from '../server/recurring.ts';
import { createDebt, debtTimeline } from '../server/debts.ts';
import { loadContext } from '../server/afford.ts';
import { healthChecks } from '../server/health.ts';

/**
 * Still to pay has one meaning (docs/specs/bills-paid.md): from today on, plus anything overdue in the
 * last 31 days. Bills, Can I afford it?, the health notice and the Debts timeline all agree.
 */

const TODAY = '2026-11-11';

function world() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current');
  const rent = createRecurring(db, { name: 'Rent', type: 'bill', amount: 95000, frequency: 'monthly', startDate: '2026-09-01', accountId: current, categoryId: cat('Rent / Housing') });
  createRecurring(db, { name: 'Salary', type: 'income', amount: 280000, frequency: 'monthly', startDate: '2026-09-10', accountId: current, categoryId: cat('Salary', 'income') });
  const loan = createDebt(db, { name: 'Sofa loan', debtType: 'personal', originalBalance: 60000, owed: 60000, apr: 0, minType: 'fixed', minFixed: 20000, paymentAccountId: current } as any);
  db.prepare("UPDATE accounts SET anchor_date = '2026-09-01' WHERE id = ?").run(loan);
  const repayment = createRecurring(db, { name: 'Sofa loan', type: 'saving', amount: 20000, frequency: 'monthly', startDate: '2026-10-01', accountId: current, transferAccountId: loan });
  db.prepare("DELETE FROM recurring WHERE type = 'saving' AND transfer_account_id = ? AND id != ?").run(loan, repayment);
  // October's rent and repayment were paid; November's (due on the 1st, 10 days ago) weren't.
  setPayment(db, rent, { dueDate: '2026-10-01', status: 'paid' });
  setPayment(db, repayment, { dueDate: '2026-10-01', status: 'paid' });
  return { db, rent, repayment, loan };
}

test('still to pay: overdue in the last 31 days counts, older is missed, past income has arrived', () => {
  const { db } = world();
  const due = stillToPay(db, '2026-12-31', TODAY).map((o) => `${o.name} ${o.dueDate} ${o.status}`);
  assert.deepEqual(due, [
    'Rent 2026-11-01 overdue', 'Sofa loan 2026-11-01 overdue',
    'Rent 2026-12-01 upcoming', 'Sofa loan 2026-12-01 upcoming', 'Salary 2026-12-10 upcoming',
  ]);
  // Six weeks on, November's are over a month overdue: taken as missed.
  assert.ok(!stillToPay(db, '2026-12-31', '2026-12-20').some((o) => o.dueDate === '2026-11-01'));
});

test('a bill 10 days overdue is still to pay on Bills, Can I afford it?, the health notice and the Debts timeline alike', () => {
  const { db } = world();
  // Can I afford it? pays it today (it used to drop anything more than 5 days late).
  const rentEvents = loadContext(db, TODAY, 2).events.filter((e) => e.label === 'Rent');
  assert.deepEqual(rentEvents.slice(0, 2).map((e) => [e.date, e.amount]), [[TODAY, -95000], ['2026-12-01', -95000]]);
  // The health notice counts it.
  const notice = healthChecks(db, TODAY).find((i) => i.id === 'overdue');
  assert.match(notice!.title, /^2 bills marked overdue/);
  // The timeline counts November's repayment: three of £200 clear the £600.
  const sofa = debtTimeline(db, TODAY).debts.find((d) => d.name === 'Sofa loan')!;
  assert.equal(sofa.source, 'bills');
  assert.equal(sofa.finalDate, '2027-01-01');
});

test('the Debts timeline uses the expected amount, so a price change shows', () => {
  const { db, repayment } = world();
  // From December the repayment is £400: November's £200 and December's £400 clear it.
  db.prepare("INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, '2026-11-20', 40000, 0)").run(repayment);
  const sofa = debtTimeline(db, TODAY).debts.find((d) => d.name === 'Sofa loan')!;
  assert.equal(sofa.finalDate, '2026-12-01');
});
