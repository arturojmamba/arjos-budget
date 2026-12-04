import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { savingsInterest } from '../server/savingsinterest.ts';
import { yearReview } from '../server/reports.ts';
import { cutBack } from '../server/insights.ts';
import { suggestRecurring } from '../server/recurring.ts';
import { addDays, todayIso } from '../server/dates.ts';

/** Categories the app relies on are found by role, not name (docs/specs/category-roles.md). */

function world() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const add = (name: string, kind: string, parentId: number | null = null) =>
    Number(db.prepare("INSERT INTO categories (name, kind, parent_id, colour) VALUES (?, ?, ?, '#64748b')").run(name, kind, parentId).lastInsertRowid);
  const role = (r: string) => (db.prepare('SELECT id FROM categories WHERE role = ?').get(r) as { id: number }).id;
  const tx = (kind: 'expense' | 'income', date: string, description: string, account: string, pence: number, categoryId: number) =>
    createTransaction(db, simpleToPostings({ kind, date, description, accountId: acc(account), amount: pence, categoryId }));
  return { db, add, role, tx };
}

test('Subscriptions renamed, with a category under it: still subscriptions in the year review, Insights and Bills', () => {
  const { db, add, role, tx } = world();
  const subs = role('subscriptions');
  db.prepare("UPDATE categories SET name = 'Apps & streaming' WHERE id = ?").run(subs);
  const music = add('Music', 'expense', subs);
  // Monthly music charges, the last few months.
  const today = todayIso();
  for (const back of [120, 90, 60, 30]) tx('expense', addDays(today, -back), 'TUNEFUL', 'Northbank Current', 1099, music);
  assert.equal(yearReview(db, 'calendar', Number(today.slice(0, 4)), today).subscriptions > 0, true);
  assert.ok(cutBack(db, today).subscriptions.untracked.some((u: any) => u.merchant.toLowerCase().includes('tuneful')), 'Insights spots it');
  assert.equal(suggestRecurring(db).find((s: any) => s.name.toLowerCase().includes('tuneful'))?.type, 'subscription');
});

test('savings interest: the Interest category and those under it, renamed or not; nothing else with "interest" in its name', () => {
  const { db, add, role, tx } = world();
  const interest = role('savings_interest');
  db.prepare("UPDATE categories SET name = 'Bank interest' WHERE id = ?").run(interest);
  const easy = add('Easy access', 'income', interest);
  const refund = add('Interest-free refund', 'income');
  tx('income', '2026-05-31', 'INTEREST', 'Harbour Savings', 3000, interest);
  tx('income', '2026-06-30', 'INTEREST', 'Harbour Savings', 2000, easy);
  tx('income', '2026-06-15', 'KLARNA REFUND', 'Northbank Current', 9000, refund);
  assert.equal(savingsInterest(db, '2026-07-01').earned, 5000);
});
