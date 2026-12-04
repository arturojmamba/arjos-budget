import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb, UNDO_MONEY_BACK } from './fixtures.ts';
import { createRecurring, occurrences } from '../server/recurring.ts';
import { createTransaction } from '../server/ledger.ts';
import { payCycle, takeHome, yourPay } from '../server/paycycle.ts';
import { payday } from '../server/payday.ts';
import { plan } from '../server/plan.ts';
import { openDb } from '../server/db.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

test('a bonus is found by role: renamed, or in a category under it, it is still a bonus', () => {
  const { db, current, cat } = world();
  const bonuses = cat('Bonuses');
  db.prepare("UPDATE categories SET name = 'Extras' WHERE id = ?").run(bonuses);
  const annual = Number(db.prepare("INSERT INTO categories (name, kind, parent_id, colour) VALUES ('Annual', 'income', ?, '#65a30d')").run(bonuses).lastInsertRowid);
  createRecurring(db, { name: 'Salary', type: 'income', amount: 300000, frequency: 'monthly', startDate: '2026-01-15', accountId: current, categoryId: cat('Salary') });
  // A quarterly retention bonus, in the subcategory: not regular pay.
  createRecurring(db, { name: 'Retention', type: 'income', amount: 120000, frequency: 'quarterly', startDate: '2026-01-15', accountId: current, categoryId: annual });
  assert.equal(takeHome(db, '2026-11-20').amount, 300000);
  // One paid in mid-month is extra in Plan.
  createTransaction(db, { date: '2026-11-10', description: 'ANNUAL BONUS', kind: 'income', postings: [{ accountId: current, amount: 50000, categoryId: annual }] });
  assert.equal(plan(db, '2026-11', '2026-11-20').income.extra, 50000);
});

test('upgrading gives the Bonuses category its role', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-bonus-'));
  const file = path.join(dir, 'f.db');
  let db = openDb(file);
  db.prepare("UPDATE categories SET role = NULL WHERE role = 'bonus'").run();
  db.exec(`${UNDO_MONEY_BACK}; ALTER TABLE categories DROP COLUMN is_essential; PRAGMA user_version = 25`); // what later versions added
  db.close();
  db = openDb(file);
  assert.equal((db.prepare("SELECT name FROM categories WHERE role = 'bonus'").get() as { name: string }).name, 'Bonuses');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('with a salary and a side income: Your pay is the salary, Take-home is both, and each screen shows its own', async () => {
  const { db, current, cat } = world();
  const { createBudget, listBudgets } = await import('../server/budgets.ts');
  const { createGoal, listGoals } = await import('../server/goals.ts');
  const today = '2026-11-20';
  const salary = createRecurring(db, { name: 'Salary', type: 'income', amount: 300000, frequency: 'monthly', schedule: 'last_working_day', startDate: '2026-01-30', accountId: current, categoryId: cat('Salary') } as any);
  // A side income in a category not marked "counts next month": it used to be left out of Take-home.
  createRecurring(db, { name: 'Tutoring', type: 'income', amount: 50000, frequency: 'monthly', startDate: '2026-01-10', accountId: current, categoryId: cat('Freelance') });
  assert.equal(yourPay(db, today)!.id, salary);
  assert.equal(payday(db, '2026-11-30', today).pay.expected, 300000, 'Payday expects Your pay');
  assert.deepEqual([takeHome(db, today).amount, takeHome(db, today).source], [350000, 'income']);
  // 10% of £3,500 for a budget and a goal.
  const groceries = (db.prepare("SELECT id FROM categories WHERE name = 'Groceries'").get() as { id: number }).id;
  createBudget(db, { name: 'Food', period: 'monthly', percent: 1000, categoryIds: [groceries] }, today);
  assert.equal(listBudgets(db, '2026-11', today).budgets.find((b: any) => b.name === 'Food')!.limit, 35000);
  const saver = (db.prepare("SELECT id FROM accounts WHERE type = 'savings' ORDER BY id LIMIT 1").get() as { id: number }).id;
  createGoal(db, { name: 'Holiday', accountId: saver, monthlyPercent: 1000 } as any, today);
  assert.equal(listGoals(db, today).goals.find((g: any) => g.name === 'Holiday')!.monthlyTarget, 35000);
  // A pay rise moves both from its date.
  db.prepare("INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, '2026-12-01', 320000, 0)").run(salary);
  assert.equal(takeHome(db, '2026-12-02').amount, 370000);
  assert.equal(takeHome(db, today).amount, 350000);
});
