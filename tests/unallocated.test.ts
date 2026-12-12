import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { unallocated, tryMove, assignToBudget, recordMove, setKeepAtLeast } from '../server/unallocated.ts';
import { createRecurring } from '../server/recurring.ts';
import { saveDebt } from '../server/debts.ts';
import { createGoal } from '../server/goals.ts';
import { createBudget } from '../server/budgets.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createAccount } from '../server/admin.ts';

const TODAY = '2026-11-19';

/** Paid on the last working day (30 Nov); £1,500 in the current account; a card cleared each month owing £400. */
function world() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current'), savings = acc('Harbour Savings'), card = acc('Northbank Credit Card');
  db.prepare("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-06-30'").run();
  db.prepare("UPDATE accounts SET anchor_balance = 150000, anchor_date = '2026-11-18' WHERE id = ?").run(current);
  db.prepare("UPDATE accounts SET anchor_balance = 500000, anchor_date = '2026-11-18' WHERE id = ?").run(savings);
  db.prepare("UPDATE accounts SET anchor_balance = -40000, anchor_date = '2026-11-18' WHERE id = ?").run(card);
  db.prepare("UPDATE accounts SET archived = 1 WHERE name = 'Lark'").run();
  createRecurring(db, { name: 'Salary', type: 'income', amount: 280000, frequency: 'monthly', startDate: '2026-01-30', schedule: 'last_working_day', accountId: current, categoryId: cat('Salary', 'income') });
  createRecurring(db, { name: 'Energy', type: 'bill', amount: 8500, frequency: 'monthly', startDate: '2026-11-26', accountId: current, categoryId: cat('Bills & Utilities') });
  saveDebt(db, card, { debtType: 'credit_card', originalBalance: 40000, apr: 2490, minType: 'card', minPercent: 100, minFloor: 2500, dueDay: 15, statementDay: 20, paysInFull: true });
  const eating = createBudget(db, { name: 'Eating Out', period: 'monthly', amount: 15000, categoryIds: [cat('Eating Out')] } as any, TODAY);
  return { db, current, savings, card, cat, eating };
}

test('the breakdown: available cash, less what’s due before payday, budgets, planned saving and Keep at least', () => {
  const { db } = world();
  const u = unallocated(db, TODAY);
  assert.equal(u.until, '2026-11-29');
  assert.equal(u.nextPay, '2026-11-30');
  assert.equal(u.available, 150000);
  // Energy on the 26th, and everything owed on the card cleared each month.
  assert.deepEqual(u.due.items.map((i) => [i.name, i.amount]), [['Energy', 8500], ['Northbank Credit Card: what you owe', 40000]]);
  assert.equal(u.budgets.total, 15000);
  assert.equal(u.unallocated, 150000 - 8500 - 40000 - 15000);
  setKeepAtLeast(db, 20000);
  assert.equal(unallocated(db, TODAY).unallocated, 150000 - 8500 - 40000 - 15000 - 20000);
  // Which accounts it uses, and how up to date each is.
  assert.deepEqual(u.accounts.map((a) => a.name), ['Northbank Current']);
});

test('a card purchase from a budget is counted once: Unallocated doesn’t move; unplanned spending lowers it once', () => {
  const { db, card, cat } = world();
  const before = unallocated(db, TODAY).unallocated;
  createTransaction(db, simpleToPostings({ kind: 'expense', date: TODAY, description: 'Nando’s', accountId: card, categoryId: cat('Eating Out'), amount: 2400 } as any));
  const after = unallocated(db, TODAY);
  assert.equal(after.budgets.total, 12600, 'Eating Out has £126 left');
  assert.equal(after.due.items.find((i) => i.name.startsWith('Northbank Credit Card'))!.amount, 42400);
  assert.equal(after.unallocated, before, 'planned spending was already spoken for');
  // Not from a budget: it lowers Unallocated by its amount, not twice.
  createTransaction(db, simpleToPostings({ kind: 'expense', date: TODAY, description: 'Cinema', accountId: card, categoryId: cat('Entertainment'), amount: 1500 } as any));
  assert.equal(unallocated(db, TODAY).unallocated, before - 1500);
});

test('a card that carries a balance reserves only the payment due before payday', () => {
  const { db, card } = world();
  saveDebt(db, card, { debtType: 'credit_card', originalBalance: 40000, apr: 2490, minType: 'card', minPercent: 1, minFloor: 2500, dueDay: 25, statementDay: 1, paysInFull: false });
  const u = unallocated(db, TODAY);
  const pay = u.due.items.find((i) => i.name === 'Northbank Credit Card payment')!;
  assert.equal(pay.date, '2026-11-25');
  assert.ok(pay.amount < 40000 && pay.amount >= 2500, `minimum payment, got ${pay.amount}`);
});

test('trying a move changes nothing; it comes out of Unallocated, then Keep at least', () => {
  const { db } = world();
  setKeepAtLeast(db, 20000);
  const u = unallocated(db, TODAY);
  assert.deepEqual(tryMove(u, 10000), { after: u.unallocated - 10000, keepLeft: 20000, intoKeep: 0, short: 0 });
  const big = tryMove(u, u.unallocated + 5000);
  assert.deepEqual(big, { after: -5000, keepLeft: 15000, intoKeep: 5000, short: 0 });
  assert.equal(tryMove(u, u.unallocated + 25000).short, 5000);
  assert.equal(unallocated(db, TODAY).unallocated, u.unallocated);
});

test('assigning to a budget changes the plan, not balances; only a recorded transfer moves money', () => {
  const { db, current, savings, eating } = world();
  const before = unallocated(db, TODAY);
  const r = assignToBudget(db, eating, 5000, TODAY);
  assert.deepEqual([r.before, r.after], [15000, 20000]);
  const after = unallocated(db, TODAY);
  assert.equal(after.unallocated, before.unallocated - 5000);
  assert.equal(after.available, before.available, 'no money moved');

  // A goal in the savings account that shares it: a recorded transfer moves money and sets it aside.
  const goal = createGoal(db, { name: 'Holiday', accountId: savings, mode: 'share', target: 100000 } as any);
  const bal = (id: number) => (db.prepare('SELECT IFNULL(SUM(amount), 0) AS n FROM postings WHERE account_id = ?').get(id) as { n: number }).n;
  const m = recordMove(db, { goalId: goal, fromAccountId: current, amount: 10000, date: TODAY }, TODAY);
  assert.equal(m.transferred, true);
  assert.equal(bal(savings), 10000);
  assert.equal(bal(current), -10000);
  assert.equal((db.prepare('SELECT SUM(amount) AS n FROM goal_moves WHERE goal_id = ?').get(goal) as { n: number }).n, 10000);
  assert.equal(unallocated(db, TODAY).unallocated, after.unallocated - 10000);

  // An investment account.
  const isa = createAccount(db, { name: 'Shares ISA', type: 'investment', balance: 0, balanceDate: '2026-11-01' } as any);
  recordMove(db, { accountId: isa, fromAccountId: current, amount: 5000, date: TODAY }, TODAY);
  assert.equal(bal(isa), 5000);
  assert.throws(() => recordMove(db, { accountId: savings, fromAccountId: current, amount: 5000 }, TODAY), /Choose where/);
});

test('with no pay set up it runs to the month’s end; with no budgets, usual spending stands in', () => {
  const db = testDb();
  const u = unallocated(db, TODAY);
  assert.equal(u.hasPay, false);
  assert.equal(u.until, '2026-11-30');
  assert.equal(u.budgets.usual, true);
  assert.ok(u.notes.some((n) => /No regular pay/.test(n)));
});

test('on payday: pay not yet in a statement counts as coming in; budgets are the funded month’s', () => {
  const { db } = world();
  const u = unallocated(db, '2026-11-30');
  assert.equal(u.until, '2026-12-30');
  assert.deepEqual(u.incoming.items.map((i) => [i.name, i.amount]), [['Salary', 280000]]);
  // November is funded by the pay that landed on 30 Oct; this pay funds December, so its budgets count (30 of 31 days).
  assert.equal(u.budgets.total, Math.round(15000 * 30 / 31));
  assert.equal(u.unallocated, u.available + 280000 - u.due.total - u.budgets.total - u.saving.total);
});
