import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createRecurring, occurrences } from '../server/recurring.ts';
import { createTransaction } from '../server/ledger.ts';
import { payCycle, yourPay } from '../server/paycycle.ts';
import { payday } from '../server/payday.ts';

/** Your pay, its paydays and which month income counts towards, from one pay module (docs/specs/your-pay.md). */

function world() {
  const db = testDb();
  const current = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'income'").get(n) as { id: number }).id;
  return { db, current, cat };
}

test('after a pay rise, Your pay and Payday use the new amount from its date', () => {
  const { db, current, cat } = world();
  const salary = createRecurring(db, { name: 'Salary', type: 'income', amount: 200000, frequency: 'monthly', schedule: 'last_working_day', startDate: '2026-01-30', accountId: current, categoryId: cat('Salary') } as any);
  const rent = createRecurring(db, { name: 'Lodger', type: 'income', amount: 250000, frequency: 'monthly', startDate: '2026-01-15', accountId: current, categoryId: cat('Other Income') });
  // A £1,000 rise from November.
  db.prepare("INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, '2026-11-01', 300000, 0)").run(salary);
  assert.equal(yourPay(db, '2026-10-20')!.id, rent, 'before the rise the lodger pays more');
  assert.deepEqual([yourPay(db, '2026-11-20')!.id, yourPay(db, '2026-11-20')!.amount], [salary, 300000]);
  assert.equal(payday(db, '2026-11-30', '2026-11-30').pay.expected, 300000);
});

test('a second, smaller income does not move paydays', () => {
  const { db, current, cat } = world();
  createRecurring(db, { name: 'Salary', type: 'income', amount: 300000, frequency: 'monthly', schedule: 'last_working_day', startDate: '2026-01-30', accountId: current, categoryId: cat('Salary') } as any);
  createRecurring(db, { name: 'Freelance', type: 'income', amount: 40000, frequency: 'monthly', startDate: '2026-01-12', accountId: current, categoryId: cat('Freelance') });
  const pc = payCycle(db, '2026-12-04');
  // Monday 30 November is the last working day.
  assert.deepEqual([pc.start, pc.end, pc.fundedMonth], ['2026-11-30', '2026-12-31', '2026-12']);
});

test('income landing late counts towards the same month in Bills and on its transaction', () => {
  const { db, current, cat } = world();
  // Your pay and a second income share an unmarked category (Freelance): both fund the next month.
  const fees = cat('Freelance');
  createRecurring(db, { name: 'Contract', type: 'income', amount: 300000, frequency: 'monthly', startDate: '2026-01-27', accountId: current, categoryId: fees });
  const dayRate = createRecurring(db, { name: 'Day rate', type: 'income', amount: 50000, frequency: 'monthly', startDate: '2026-01-28', accountId: current, categoryId: fees });
  const bill = occurrences(db, '2026-11-28', '2026-11-28', '2026-11-20').find((o) => o.recurringId === dayRate)!;
  const txn = createTransaction(db, { date: '2026-11-28', description: 'DAY RATE', kind: 'income', postings: [{ accountId: current, amount: 50000, categoryId: fees }] });
  const period = (db.prepare('SELECT period FROM transactions WHERE id = ?').get(txn) as { period: string }).period;
  assert.equal(period, '2026-12');
  assert.equal(bill.period, period);
  // Gifts (unmarked, not your pay's category) count where they land.
  const gift = createTransaction(db, { date: '2026-11-28', description: 'GIFT', kind: 'income', postings: [{ accountId: current, amount: 5000, categoryId: cat('Gifts') }] });
  assert.equal((db.prepare('SELECT period FROM transactions WHERE id = ?').get(gift) as { period: string }).period, '2026-11');
});
