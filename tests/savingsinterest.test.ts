import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { savingsInterest, setTaxBand } from '../server/savingsinterest.ts';

function setup() {
  const db = testDb();
  const acc = (name: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(name) as { id: number }).id;
  const interest = (db.prepare("SELECT id FROM categories WHERE name = 'Interest' AND kind = 'income'").get() as { id: number }).id;
  const earn = (account: string, date: string, pounds: number, categoryId = interest) =>
    createTransaction(db, simpleToPostings({ kind: 'income', date, description: 'INTEREST', accountId: acc(account), amount: Math.round(pounds * 100), categoryId }));
  return { db, acc, interest, earn };
}

test('interest this tax year against the Personal Savings Allowance', () => {
  const { db, acc, earn } = setup();
  earn('Harbour Savings', '2026-04-05', 50); // last tax year
  earn('Harbour Savings', '2026-04-30', 30);
  earn('Harbour Savings', '2026-05-31', 32);
  earn('Northbank Current', '2026-05-31', 2);
  // Tax-free: interest in an ISA doesn't count.
  db.prepare("UPDATE accounts SET type = 'savings', wrapper = 'isa' WHERE name = 'Crest Card 2'").run();
  earn('Crest Card 2', '2026-05-31', 40);

  const s = savingsInterest(db, '2026-06-30');
  assert.equal(s.taxYear, '2026/27');
  assert.equal(s.band, 'basic');
  assert.equal(s.allowance, 100000);
  assert.equal(s.earned, 6400);
  assert.equal(s.remaining, 100000 - 6400);
  assert.deepEqual(s.accounts.map((a) => [a.id, a.amount]), [[acc('Harbour Savings'), 6200], [acc('Northbank Current'), 200]]);
  // 86 days in, so a year at this rate.
  assert.equal(s.projected, Math.round((6400 / 86) * 365));

  setTaxBand(db, 'higher');
  assert.equal(savingsInterest(db, '2026-06-30').allowance, 50000);
  setTaxBand(db, 'additional');
  assert.equal(savingsInterest(db, '2026-06-30').remaining, -6400, 'no allowance at additional rate');
  assert.throws(() => setTaxBand(db, 'none'), /basic, higher or additional/);
});

test('too early in the tax year to guess the rest', () => {
  const { db, earn } = setup();
  earn('Harbour Savings', '2026-04-30', 30);
  assert.equal(savingsInterest(db, '2026-05-01').projected, null);
});
