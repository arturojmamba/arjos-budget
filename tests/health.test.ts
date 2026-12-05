import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createAccount } from '../server/admin.ts';
import { healthChecks } from '../server/health.ts';

test('health checks find duplicate accounts, hand-typed duplicates and uncategorised spending', () => {
  const db = testDb();
  const northbank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const ids = () => healthChecks(db, '2026-06-20').map((h) => h.id);
  assert.ok(!ids().includes('uncategorised'));
  createAccount(db, { name: 'Wool jumper', type: 'loan', balance: -6466 });
  createAccount(db, { name: 'wool jumper', type: 'loan', balance: -6466 });
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-06-01', description: 'Beanery', accountId: northbank, categoryId: null, amount: 350 }));
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-06-02', description: 'Beanery', accountId: northbank, categoryId: null, amount: 350 }));
  const found = ids();
  assert.ok(found.includes('dup-acct-wool jumper'));
  assert.ok(found.includes('dup-tx'));
  assert.ok(found.includes('uncategorised'));
  assert.ok(found.includes('debt-details'));
});

test('transactions skipped for now stop counting as needing a category, and still list under Needs category', async () => {
  const { getTransaction, listTransactions, monthSummary } = await import('../server/queries.ts');
  const { skipCategory } = await import('../server/ledger.ts');
  const db = testDb();
  const northbank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const a = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-06-01', description: 'Beanery', accountId: northbank, categoryId: null, amount: 350 }));
  const b = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-06-02', description: 'Market stall', accountId: northbank, categoryId: null, amount: 800 }));
  const flagged = () => healthChecks(db, '2026-06-20').find((h) => h.id === 'uncategorised')?.title;
  assert.equal(flagged(), '2 transactions without a category');
  skipCategory(db, [a], true);
  assert.equal(flagged(), '1 transaction without a category');
  assert.equal(getTransaction(db, a)!.categorySkipped, true);
  assert.equal((monthSummary(db, '2026-06') as any).uncategorised, 1);
  skipCategory(db, [b], true);
  assert.equal(flagged(), undefined);
  assert.equal(listTransactions(db, { uncategorised: true, month: '2026-06' } as any).total, 2, 'skipped ones still show, labelled');
  skipCategory(db, [a], false);
  assert.equal(flagged(), '1 transaction without a category');
});
