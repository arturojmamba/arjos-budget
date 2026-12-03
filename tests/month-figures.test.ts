import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { figures } from '../server/monthfigures.ts';
import { monthSummary, listTransactions } from '../server/queries.ts';
import { trends, byCategory } from '../server/reports.ts';
import { plan } from '../server/plan.ts';
import { payday } from '../server/payday.ts';
import { setOwed, linkPayback } from '../server/owed.ts';
import { getTransaction } from '../server/queries.ts';

/**
 * ADR 0001: every screen agrees on a month's figures. One November with the awkward cases: pay that
 * lands in October but counts in November, a pay-back that arrives in December for a November
 * payment, a refund, a split, money saved, moved between savings and taken back out, a card repayment.
 */
function november() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current');
  const card = acc('Crest Card 1');
  const savings = (db.prepare("SELECT id FROM accounts WHERE type = 'savings' LIMIT 1").get() as { id: number }).id;
  const isa = (db.prepare("SELECT id FROM accounts WHERE type IN ('investment', 'pot') LIMIT 1").get() as { id: number }).id;
  const salary = (db.prepare("SELECT id FROM categories WHERE kind = 'income' LIMIT 1").get() as { id: number }).id;
  const add = (x: Parameters<typeof simpleToPostings>[0] & { period?: string }) => createTransaction(db, { ...simpleToPostings(x), period: x.period });
  add({ kind: 'income', date: '2026-10-30', description: 'PAY', accountId: current, amount: 300000, categoryId: salary, period: '2026-11' });
  add({ kind: 'income', date: '2026-11-30', description: 'PAY', accountId: current, amount: 300000, categoryId: salary, period: '2026-12' });
  const meal = add({ kind: 'expense', date: '2026-11-20', description: 'Pizza place', accountId: current, amount: 6000, categoryId: cat('Eating Out') });
  add({ kind: 'expense', date: '2026-11-03', description: 'Basketco', accountId: card, amount: 8250, categoryId: cat('Groceries') });
  add({ kind: 'expense', refund: true, date: '2026-11-09', description: 'Basketco refund', accountId: card, amount: 1250, categoryId: cat('Groceries') });
  createTransaction(db, { date: '2026-11-12', description: 'Shop', kind: 'expense', postings: [
    { accountId: current, amount: -3000, categoryId: cat('Groceries') }, { accountId: current, amount: -2000, categoryId: cat('Shopping') }] });
  add({ kind: 'transfer', date: '2026-11-01', description: 'To savings', accountId: current, toAccountId: savings, amount: 50000 });
  add({ kind: 'transfer', date: '2026-11-15', description: 'Savings to ISA', accountId: savings, toAccountId: isa, amount: 20000 });
  add({ kind: 'transfer', date: '2026-11-25', description: 'Back out', accountId: savings, toAccountId: current, amount: 10000 });
  add({ kind: 'transfer', date: '2026-11-28', description: 'Card repayment', accountId: current, toAccountId: card, amount: 8250 });
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const back = add({ kind: 'income', date: '2026-12-02', description: 'SAM', accountId: current, amount: 2000, categoryId: null });
  linkPayback(db, getTransaction(db, meal)!.owed[0].id, back);
  return db;
}

test('month figures: November counts what counts towards November', () => {
  const db = november();
  const f = figures(db, '2026-11');
  assert.equal(f.income, 300000, 'October 30th pay counts in November; November 30th pay in December');
  assert.equal(f.spending, 6000 - 2000 + 8250 - 1250 + 5000, 'net of the refund and of Sam\'s December pay-back');
  assert.equal(f.saved, 50000 - 10000, 'savings to ISA is neither; taking it back out counts against');
  assert.deepEqual(figures(db, { from: '2026-11-01', to: '2026-11-30' }), f, 'a whole-month range is the month');
});

test('month figures: every screen gives the same November', () => {
  const db = november();
  const f = figures(db, '2026-11');
  const pick = (x: { income: number; spending: number; saved: number }) => ({ income: x.income, spending: x.spending, saved: x.saved });

  // Overview.
  const s = monthSummary(db, '2026-11');
  assert.deepEqual(pick(s), pick(f), 'Overview');
  assert.deepEqual(pick(monthSummary(db, '2026-12').history.find((h) => h.month === '2026-11')!), pick(f), 'Overview history');

  // Reports: the month's flow and its categories.
  const flow = trends(db, 3, '2026-12-10').flow.find((x) => x.month === '2026-11')!;
  assert.deepEqual(pick(flow), pick(f), 'Reports flow');
  assert.equal(byCategory(db, { from: '2026-11-01', to: '2026-11-30' }).reduce((n, c) => n + c.amount, 0), f.spending, 'Reports categories add up');

  // Plan: Saved, and the spending behind Free to spend.
  const p = plan(db, '2026-11', '2026-12-10');
  assert.equal(p.savings.saved, f.saved, 'Plan saved');
  assert.equal(p.spending.everyday, f.spending, 'no bills set up: everyday spending is all spending');

  // Payday closing November.
  const close = payday(db, '2026-11-30', '2026-12-10').close;
  assert.equal(close.month, '2026-11');
  assert.deepEqual(pick(close), pick(f), 'Payday close');

  // Transactions, filtered to what counts towards November (the Bills and Overview links).
  const t = listTransactions(db, { period: '2026-11', limit: 1 });
  assert.equal(t.totals.in, f.income, 'Transactions in');
  assert.equal(t.totals.out, f.spending, 'Transactions out');

  // Transactions' month view: November lists, and totals, what counts towards November, by month header too.
  const nov = listTransactions(db, { month: '2026-11' });
  assert.equal(nov.totals.in, f.income, 'Transactions month in');
  assert.equal(nov.totals.out, f.spending, 'Transactions month out');
  assert.deepEqual(pick({ income: nov.byMonth[0].in, spending: nov.byMonth[0].out, saved: nov.byMonth[0].saved }), pick(f), 'Transactions month header');
  assert.deepEqual(nov.byMonth.map((m) => m.month), ['2026-11']);
  const dates = nov.items.map((x) => x.date);
  assert.ok(dates.includes('2026-10-30'), 'October 30th pay is in November');
  assert.ok(dates.includes('2026-12-02'), 'Sam\'s December pay-back is in November');
  assert.ok(!nov.items.some((x) => x.date === '2026-11-30' && x.kind === 'income'), 'November 30th pay is in December');
  // All months: grouped by the month each counts towards, newest first, so each month's rows sit together.
  const all = listTransactions(db, {}).items.map((x) => x.period);
  assert.deepEqual(all, [...all].sort().reverse());
});

test('month figures: everyday spending, budgeted categories and Essentials each have one meaning', async () => {
  const { everydaySpending, billSpending } = await import('../server/monthfigures.ts');
  const { createRecurring } = await import('../server/recurring.ts');
  const { essentialsPerMonth } = await import('../server/goals.ts');
  const { listBudgets } = await import('../server/budgets.ts');
  const { todayIso, addMonths, monthOf } = await import('../server/dates.ts');
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'expense'").get(n) as { id: number }).id;
  const last = addMonths(monthOf(todayIso()), -1);
  const spend = (day: string, amount: number, category: string, description = category) =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date: `${last}-${day}`, description, accountId: acc, amount, categoryId: cat(category) }));
  createRecurring(db, { name: 'Brightwatt', matchPattern: 'brightwatt', type: 'bill', amount: 8600, variable: true, frequency: 'monthly', startDate: `${last}-05`, accountId: acc, categoryId: cat('Bills & Utilities') });
  spend('05', 8600, 'Bills & Utilities', 'BRIGHTWATT');
  spend('06', 4000, 'Groceries');
  spend('07', 2500, 'Education');
  spend('08', 1500, 'Eating Out');
  spend('09', 700, 'Interest & Fees');
  // Everyday spending: everything but the bill, interest included.
  assert.equal(billSpending(db, last), 8600);
  assert.equal(everydaySpending(db, last), 4000 + 2500 + 1500 + 700);
  // Essentials: fixed categories, groceries, transport and education (the emergency fund and 50/30/20 needs).
  const fixed = (db.prepare("SELECT is_fixed FROM categories WHERE name = 'Bills & Utilities'").get() as { is_fixed: number }).is_fixed;
  assert.equal(essentialsPerMonth(db), (fixed ? 8600 : 0) + 4000 + 2500);
  // Budgeted categories leave out fixed ones and Interest & Fees: neither shows as spending no budget covers.
  const loose = listBudgets(db, last).summary.unbudgetedCategories.map((u: { name: string }) => u.name);
  assert.ok(loose.includes('Eating Out'));
  assert.ok(!loose.includes('Interest & Fees'));
});

test('month figures: Interest & Fees is found by its role, so renaming or replacing it changes nothing', async () => {
  const { interestCategoryId } = await import('../server/monthfigures.ts');
  const { smartCategory } = await import('../server/importers/smart.ts');
  const { deleteCategory } = await import('../server/admin.ts');
  const { plan } = await import('../server/plan.ts');
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const interest = interestCategoryId(db)!;
  assert.equal((db.prepare('SELECT name FROM categories WHERE id = ?').get(interest) as { name: string }).name, 'Interest & Fees');
  db.prepare("UPDATE categories SET name = 'Bank charges' WHERE id = ?").run(interest);
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-10', description: 'INTEREST CHARGED', accountId: acc, amount: 900, categoryId: interest }));
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-11', description: 'Lunch', accountId: acc, amount: 600, categoryId: null }));
  assert.equal(figures(db, '2026-11').interest, 900, 'its own line, renamed or not');
  assert.equal(plan(db, '2026-11', '2026-11-20').spending.interest, 900);
  assert.equal(plan(db, '2026-11', '2026-11-20').spending.everyday, 1500, 'still part of everyday spending');
  assert.equal(smartCategory(db, 'OVERDRAFT INTEREST', -500)?.categoryId, interest, 'imports still find it');
  // Deleted, moving its transactions to another category: the role goes with them.
  const other = Number(db.prepare("INSERT INTO categories (name, kind, colour) VALUES ('Fees and interest', 'expense', '#000000')").run().lastInsertRowid);
  deleteCategory(db, interest, other);
  assert.equal(interestCategoryId(db), other);
  assert.equal(figures(db, '2026-11').interest, 900);
});

test('month figures: every breakdown adds up to the month', async () => {
  const { spendingByCategory, incomeByCategory, spendingByMonthAndCategory, dailySpending, spendingRows } = await import('../server/monthfigures.ts');
  const db = november();
  const f = figures(db, '2026-11');
  const sum = (xs: { amount: number }[]) => xs.reduce((n, x) => n + x.amount, 0);
  assert.equal(sum(spendingByCategory(db, '2026-11')), f.spending, 'by category');
  assert.equal(sum(incomeByCategory(db, '2026-11')), f.income, 'income by category');
  assert.equal(sum(spendingByMonthAndCategory(db, '2026-11')), f.spending, 'by month and category');
  assert.equal(sum(dailySpending(db, '2026-11')), f.spending, 'by day');
  assert.equal(sum(spendingRows(db, '2026-11')), f.spending, 'every posting');
  assert.ok(dailySpending(db, '2026-11').some((d) => d.date === '2026-12-02'), 'the December pay-back is a November day');
  // Budgets' 50/30/20: needs and wants split the month's spending; savings is the month's Saved.
  const { budgetGuide } = await import('../server/budgets.ts');
  const actual = budgetGuide(db, '2026-11', '2026-12-10').actual;
  assert.equal(actual.needs + actual.wants, f.spending);
  assert.equal(actual.savings, f.saved, 'money taken back out of savings counts against it here too');
});
