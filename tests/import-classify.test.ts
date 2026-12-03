import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction } from '../server/ledger.ts';
import { matchStatement, type StatementRow } from '../server/importers/classify.ts';

/** A small ledger and a few statement rows: no CSV needed. */
function setup() {
  const db = testDb();
  const acc = (name: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(name) as { id: number }).id;
  const cat = (name: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(name) as { id: number }).id;
  const spend = (accountId: number, date: string, description: string, amount: number, importHash: string | null = null) =>
    createTransaction(db, { date, description, kind: 'expense', postings: [{ accountId, amount, categoryId: cat('Groceries'), importHash }] });
  let n = 0;
  const row = (date: string, amount: number, description = 'SHOP', hash = `h${++n}`): StatementRow =>
    ({ index: n, date, amount, description, bankDescription: description, hash });
  return { db, acc, cat, spend, row };
}

test('a row imported before is matched by its fingerprint', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current');
  const t = spend(current, '2026-11-02', 'Shop', -1500, 'abc');
  const [m] = matchStatement(db, current, [row('2026-11-02', -1500, 'SHOP', 'abc')]);
  assert.equal(m?.type, 'already');
  assert.equal(m?.transactionId, t);
});

test('the same row from another download is matched on date and amount, one entry each', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current');
  spend(current, '2026-11-02', 'Shop', -1500, 'from-the-csv');
  const [a, b] = matchStatement(db, current, [row('2026-11-02', -1500), row('2026-11-02', -1500)]);
  assert.equal(a?.type, 'other_download');
  assert.equal(b, null, 'the second row is new: the one entry is taken');
});

test('an exact fingerprint in this file is never taken by another row as a different download', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current');
  spend(current, '2026-11-02', 'Shop', -1500, 'abc');
  const [loose, exact] = matchStatement(db, current, [row('2026-11-02', -1500, 'SHOP', 'other'), row('2026-11-02', -1500, 'SHOP', 'abc')]);
  assert.equal(loose, null);
  assert.equal(exact?.type, 'already');
});

test('a hand-entered entry within the window is matched; two identical rows don\'t both take it', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current');
  const t = spend(current, '2026-11-01', 'Coffee', -320);
  const [a, b] = matchStatement(db, current, [row('2026-11-04', -320), row('2026-11-04', -320)]);
  assert.equal(a?.type, 'hand_entered');
  assert.equal(a?.transactionId, t);
  assert.equal(a?.kind, 'expense');
  assert.equal(b, null);
  const [far] = matchStatement(db, current, [row('2026-11-10', -320)]);
  assert.equal(far, null, 'outside the window');
});

test('a card payment filed to the other card is matched to it', () => {
  const { db, acc, row } = setup();
  const current = acc('Northbank Current'), card1 = acc('Crest Card 1'), card2 = acc('Crest Card 2');
  // Imported from the bank statement, filed to card 2…
  const t = createTransaction(db, { date: '2026-11-03', description: 'CREST CARD', kind: 'transfer',
    postings: [{ accountId: current, amount: -12000, importHash: 'bank' }, { accountId: card2, amount: 12000 }] });
  // …but card 1's statement has it.
  const [m] = matchStatement(db, card1, [row('2026-11-04', 12000, 'PAYMENT RECEIVED - THANK YOU')]);
  assert.equal(m?.type, 'wrong_card');
  assert.equal(m?.transactionId, t);
  assert.equal(m?.accountName, 'Crest Card 2');
  assert.equal(m?.fromAccountName, 'Northbank Current');
});

test('the other side of a transfer recorded on another account is matched', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current'), savings = acc('Harbour Savings');
  const t = spend(current, '2026-11-05', 'HARBOUR', -5000, 'bank');
  const [m] = matchStatement(db, savings, [row('2026-11-06', 5000, 'NORTHBANK TFR')]);
  assert.equal(m?.type, 'transfer_side');
  assert.equal(m?.transactionId, t);
  assert.equal(m?.accountName, 'Northbank Current');
  // Not when nothing says it's a transfer and the dates are days apart.
  const [far] = matchStatement(db, savings, [row('2026-11-08', 5000, 'INTEREST')]);
  assert.equal(far, null);
});

test('a row with nothing like it in the ledger is new', () => {
  const { db, acc, row } = setup();
  assert.deepEqual(matchStatement(db, acc('Northbank Current'), [row('2026-11-02', -999)]), [null]);
});
