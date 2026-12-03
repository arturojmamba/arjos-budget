import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings, updateTransaction } from '../server/ledger.ts';
import { spendingByCategory, getTransaction } from '../server/queries.ts';

function setup() {
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'expense'").get(n) as { id: number }).id;
  return { db, acc, cat };
}

test('split: one transaction, one posting per part, each counted in its own category', () => {
  const { db, acc, cat } = setup();
  const id = createTransaction(db, simpleToPostings({
    kind: 'expense', date: '2026-11-10', description: 'Supermarket', accountId: acc, amount: 8000,
    splits: [{ categoryId: cat('Groceries'), amount: 5000 }, { categoryId: cat('Shopping'), amount: 3000 }],
  }));
  const t = getTransaction(db, id)!;
  assert.deepEqual(t.postings.map((p) => [p.categoryId, p.amount]), [[cat('Groceries'), -5000], [cat('Shopping'), -3000]]);
  const byCat = Object.fromEntries(spendingByCategory(db, '2026-11').map((c: any) => [c.name, c.amount]));
  assert.equal(byCat['Groceries'], 5000);
  assert.equal(byCat['Shopping'], 3000);
});

test('split: parts must add up, be positive and number at least two; refunds flip every part', () => {
  const { acc, cat } = setup();
  const base = { kind: 'expense' as const, date: '2026-11-10', description: 'Shop', accountId: acc, amount: 8000 };
  assert.throws(() => simpleToPostings({ ...base, splits: [{ categoryId: cat('Groceries'), amount: 5000 }, { categoryId: null, amount: 2000 }] }), /add up to £70\.00, not £80\.00/);
  assert.throws(() => simpleToPostings({ ...base, splits: [{ categoryId: null, amount: 8000 }] }), /at least two/);
  assert.throws(() => simpleToPostings({ ...base, splits: [{ categoryId: null, amount: 9000 }, { categoryId: null, amount: -1000 }] }), /more than £0/);
  const r = simpleToPostings({ ...base, refund: true, splits: [{ categoryId: null, amount: 5000 }, { categoryId: null, amount: 3000 }] });
  assert.deepEqual(r.postings.map((p) => p.amount), [5000, 3000]);
});

test('split: splitting an imported transaction keeps its fingerprint on one part only', () => {
  const { db, acc, cat } = setup();
  const input = simpleToPostings({ kind: 'expense', date: '2026-11-10', description: 'Supermarket', accountId: acc, amount: 8000, categoryId: cat('Groceries') });
  input.postings[0].importHash = 'abc';
  input.postings[0].bankDescription = 'SUPERMKT 123';
  const id = createTransaction(db, input);
  updateTransaction(db, id, simpleToPostings({
    kind: 'expense', date: '2026-11-10', description: 'Supermarket', accountId: acc, amount: 8000,
    splits: [{ categoryId: cat('Groceries'), amount: 5000 }, { categoryId: cat('Shopping'), amount: 3000 }],
  }));
  const rows = db.prepare('SELECT import_hash, bank_description FROM postings WHERE transaction_id = ? ORDER BY id').all(id) as any[];
  assert.deepEqual(rows.map((r) => r.import_hash), ['abc', null]);
  assert.deepEqual(rows.map((r) => r.bank_description), ['SUPERMKT 123', 'SUPERMKT 123']);
});
