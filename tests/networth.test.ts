import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { monthSummary, netWorthAt } from '../server/queries.ts';

test('a debt paid off and archived still counts in the months it was owed, so "on last month" adds up', () => {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2025-12-31'");
  const current = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const debt = Number(db.prepare("INSERT INTO accounts (name, type, anchor_balance, anchor_date) VALUES ('Borrowed for a trip', 'other_liability', -30000, '2026-09-30')").run().lastInsertRowid);
  createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-10-01', description: 'Pay', accountId: current, amount: 100000 }));
  createTransaction(db, simpleToPostings({ kind: 'transfer', date: '2026-11-15', description: 'Paid back', accountId: current, toAccountId: debt, amount: 30000 }));
  db.prepare('UPDATE accounts SET archived = 1 WHERE id = ?').run(debt);

  const oct = monthSummary(db, '2026-10');
  const nov = monthSummary(db, '2026-11');
  assert.equal(oct.netWorth, 70000, 'October still owed the archived debt');
  assert.equal(oct.liabilities, -30000);
  assert.equal(oct.netWorth, netWorthAt(db, '2026-10-31'));
  assert.equal(nov.netWorth, 70000, 'paying it back moves money, it does not change net worth');
  assert.equal(nov.netWorthChange, nov.netWorth - oct.netWorth, 'the change matches the two figures shown');
  assert.ok(!nov.accounts.some((a: { id: number }) => a.id === debt), 'archived accounts stay out of the list');
});
