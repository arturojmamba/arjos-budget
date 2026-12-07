import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { figures } from '../server/monthfigures.ts';
import { moneyFlow, type MoneyFlow } from '../server/moneyflow.ts';

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ? AND parent_id IS NULL').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current');
  const savings = (db.prepare("SELECT id FROM accounts WHERE type = 'savings' LIMIT 1").get() as { id: number }).id;
  const add = (x: Parameters<typeof simpleToPostings>[0]) => createTransaction(db, simpleToPostings(x));
  return { db, cat, current, savings, add };
}

const inOf = (f: MoneyFlow, id: string) => f.links.filter((l) => l.to === id).reduce((s, l) => s + l.amount, 0);
const outOf = (f: MoneyFlow, id: string) => f.links.filter((l) => l.from === id).reduce((s, l) => s + l.amount, 0);
const node = (f: MoneyFlow, id: string) => f.nodes.find((n) => n.id === id);

/** Every node passes on what it receives: nothing appears or vanishes in the middle. */
function balanced(f: MoneyFlow) {
  for (const n of f.nodes) {
    if (n.column === 0) assert.equal(outOf(f, n.id), n.amount, `${n.label} sends what it has`);
    else if (n.column === 3 || n.kind === 'saved' || n.kind === 'left') assert.equal(inOf(f, n.id), n.amount, `${n.label} gets what it shows`);
    else { assert.equal(inOf(f, n.id), n.amount, `${n.label} in`); assert.equal(outOf(f, n.id), n.amount, `${n.label} out`); }
  }
}

test('money in splits into fixed costs, saving, flexible spending and what was left, and agrees with figures()', () => {
  const { db, cat, current, savings, add } = setup();
  add({ kind: 'income', date: '2026-11-15', description: 'PAY', accountId: current, amount: 300000, categoryId: cat('Salary', 'income') });
  add({ kind: 'income', date: '2026-11-10', description: 'Gig', accountId: current, amount: 20000, categoryId: cat('Freelance', 'income') });
  add({ kind: 'expense', date: '2026-11-01', description: 'Rent', accountId: current, amount: 95000, categoryId: cat('Rent / Housing') });
  add({ kind: 'expense', date: '2026-11-03', description: 'Basketco', accountId: current, amount: 12000, categoryId: cat('Groceries') });
  add({ kind: 'expense', date: '2026-11-04', description: 'Pizza', accountId: current, amount: 4000, categoryId: cat('Eating Out') });
  add({ kind: 'transfer', date: '2026-11-02', description: 'To savings', accountId: current, toAccountId: savings, amount: 50000 });

  const span = { from: '2026-11-01', to: '2026-11-30' };
  const f = moneyFlow(db, span);
  const x = figures(db, span);
  assert.equal(f.income, x.income);
  assert.equal(f.spending, x.spending);
  assert.equal(f.saved, x.saved);
  assert.deepEqual(f.nodes.filter((n) => n.column === 0).map((n) => [n.label, n.amount]), [['Salary', 300000], ['Freelance', 20000]]);
  assert.equal(node(f, 'fixed')?.amount, 95000);
  assert.equal(node(f, 'flexible')?.amount, 16000);
  assert.equal(node(f, 'saved')?.amount, 50000);
  assert.equal(node(f, 'left')?.amount, 320000 - 95000 - 16000 - 50000);
  assert.equal(node(f, 'shortfall'), undefined);
  assert.equal(node(f, `cat${cat('Groceries')}`)?.categoryId, cat('Groceries'));
  balanced(f);
});

test('spending more than came in is paid from your balances, and savings drawn down come from savings', () => {
  const { db, cat, current, savings, add } = setup();
  add({ kind: 'income', date: '2026-11-15', description: 'PAY', accountId: current, amount: 100000, categoryId: cat('Salary', 'income') });
  add({ kind: 'expense', date: '2026-11-01', description: 'Rent', accountId: current, amount: 95000, categoryId: cat('Rent / Housing') });
  add({ kind: 'expense', date: '2026-11-05', description: 'Flights', accountId: current, amount: 60000, categoryId: cat('Travel') });
  add({ kind: 'transfer', date: '2026-11-04', description: 'From savings', accountId: savings, toAccountId: current, amount: 30000 });

  const f = moneyFlow(db, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(f.saved, 0);
  assert.equal(node(f, 'saved'), undefined);
  assert.equal(node(f, 'left'), undefined);
  assert.equal(node(f, 'fromSavings')?.amount, 30000);
  assert.equal(node(f, 'shortfall')?.amount, 155000 - 100000 - 30000);
  // Income pays the rent first; what's beyond it is flexible spending.
  assert.deepEqual(f.links.filter((l) => l.from === 'in').map((l) => [l.to, l.amount]), [['fixed', 95000], ['flexible', 5000]]);
  balanced(f);
});

test('many categories: the biggest by name and the rest together', () => {
  const { db, current, add } = setup();
  const flex = db.prepare("SELECT id FROM categories WHERE kind = 'expense' AND parent_id IS NULL AND is_fixed = 0 AND IFNULL(role, '') = ''").all() as { id: number }[];
  assert.ok(flex.length >= 8);
  flex.forEach((c, i) => add({ kind: 'expense', date: '2026-11-05', description: `Shop ${i}`, accountId: current, amount: 1000 * (i + 1), categoryId: c.id }));
  const f = moneyFlow(db, { from: '2026-11-01', to: '2026-11-30' });
  const shown = f.nodes.filter((n) => n.column === 3);
  assert.equal(shown.length, 7);
  assert.equal(shown[6].label, `${flex.length - 6} more`);
  assert.equal(node(f, 'shortfall')?.amount, f.spending);
  balanced(f);
});
