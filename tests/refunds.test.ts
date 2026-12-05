import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, deleteTransaction, updateTransaction, recategorise, simpleToPostings } from '../server/ledger.ts';
import { linkRefund, refundCandidates } from '../server/refunds.ts';
import { unlink as unlinkRefund } from '../server/moneyback.ts';
import { getTransaction } from '../server/queries.ts';
import { figures } from '../server/monthfigures.ts';

/** A refund counts against the purchase it refunds (docs/specs/refunds.md). */

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ? AND parent_id IS NULL').get(n) as { id: number }).id;
  const northbank = acc('Northbank Current');
  // A car in July, and an insurance payout in September for a little more than it cost.
  const car = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-07-08', description: 'UB CARS LTD', accountId: northbank, categoryId: cat('Shopping'), amount: 850000 }));
  const payout = createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-09-03', description: 'EUI LIMITED', accountId: northbank, categoryId: null, amount: 887100 }));
  const filed = (id: number) => db.prepare('SELECT t.kind, t.period, p.category_id AS categoryId, p.amount FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE t.id = ?').get(id) as any;
  const month = (m: string) => { const f = figures(db, m); return { income: f.income, spending: f.spending }; };
  return { db, northbank, cat, car, payout, filed, month };
}

test('an insurance payout two months later counts against the car, in July', () => {
  const { db, car, payout, filed, month, cat } = setup();
  const before = { jul: month('2026-07'), sep: month('2026-09') };
  linkRefund(db, payout, car);
  assert.deepEqual({ ...filed(payout) }, { kind: 'expense', period: '2026-07', categoryId: cat('Shopping'), amount: 887100 });
  assert.equal(month('2026-07').spending, before.jul.spending - 887100, 'July: the car less the payout, £371 under nothing');
  assert.equal(month('2026-09').income, before.sep.income - 887100, 'September no longer has it as income');
  assert.deepEqual(getTransaction(db, payout)!.moneyBack, { forTransactionId: car, forDescription: 'UB CARS LTD', forDate: '2026-07-08', owedId: null, name: null });
});

test('the purchase shows the refunds linked to it, and loses them when unlinked', () => {
  const { db, northbank, car, payout } = setup();
  assert.deepEqual(getTransaction(db, car)!.refunds, []);
  linkRefund(db, payout, car);
  // A second, smaller refund for the same car.
  const more = createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-09-20', description: 'EUI EXCESS', accountId: northbank, categoryId: null, amount: 25000 }));
  linkRefund(db, more, car);
  assert.deepEqual(getTransaction(db, car)!.refunds, [
    { id: payout, description: 'EUI LIMITED', date: '2026-09-03', amount: 887100 },
    { id: more, description: 'EUI EXCESS', date: '2026-09-20', amount: 25000 },
  ]);
  assert.deepEqual(getTransaction(db, payout)!.refunds, [], 'the refund itself has none');
  unlinkRefund(db, payout);
  assert.deepEqual(getTransaction(db, car)!.refunds.map((r) => r.id), [more]);
});

test('unlinking puts it back exactly as it was', () => {
  const { db, car, payout, filed } = setup();
  const was = { ...filed(payout) };
  linkRefund(db, payout, car);
  unlinkRefund(db, payout);
  assert.deepEqual({ ...filed(payout) }, was);
  assert.equal(getTransaction(db, payout)!.moneyBack, null);
  assert.throws(() => unlinkRefund(db, payout), /isn't money back/);
});

test('the refund follows the purchase, and deleting the purchase releases it', () => {
  const { db, northbank, car, payout, filed, cat } = setup();
  linkRefund(db, payout, car);
  recategorise(db, { transactionId: car }, cat('Eating Out'));
  assert.equal(filed(payout).categoryId, cat('Eating Out'));
  updateTransaction(db, car, simpleToPostings({ kind: 'expense', date: '2026-06-30', description: 'UB CARS LTD', accountId: northbank, categoryId: cat('Eating Out'), amount: 850000 }));
  assert.equal(filed(payout).period, '2026-06');
  // Editing the refund keeps it with the purchase.
  updateTransaction(db, payout, simpleToPostings({ kind: 'income', date: '2026-09-03', description: 'EUI LTD', accountId: northbank, categoryId: null, amount: 887000 }));
  assert.deepEqual({ ...filed(payout) }, { kind: 'expense', period: '2026-06', categoryId: cat('Eating Out'), amount: 887000 });
  assert.throws(() => recategorise(db, { transactionId: payout }, cat('Shopping')), /refund for UB CARS LTD/);
  deleteTransaction(db, car);
  assert.deepEqual({ ...filed(payout) }, { kind: 'income', period: '2026-09', categoryId: null, amount: 887000 });
});

test('only money in can be a refund, for a purchase on or before it', () => {
  const { db, northbank, car, payout, cat } = setup();
  assert.throws(() => linkRefund(db, car, payout), /Only money coming in/);
  const later = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-01', description: 'LATER', accountId: northbank, categoryId: cat('Shopping'), amount: 1000 }));
  assert.throws(() => linkRefund(db, payout, later), /on or before the refund/);
  assert.throws(() => linkRefund(db, payout, payout), /spending, not money in/);
});

test('the purchases offered: the year before, closest in amount first, searchable', () => {
  const { db, northbank, car, cat } = setup();
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-08-01', description: 'COFFEE', accountId: northbank, categoryId: cat('Shopping'), amount: 300 }));
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2025-08-01', description: 'TOO OLD', accountId: northbank, categoryId: cat('Shopping'), amount: 880000 }));
  const items = refundCandidates(db, { date: '2026-09-03', amount: 887100 });
  assert.equal(items[0].id, car);
  assert.ok(!items.some((i) => i.description === 'TOO OLD'));
  assert.deepEqual(refundCandidates(db, { date: '2026-09-03', search: 'coff' }).map((i) => i.description), ['COFFEE']);
});
