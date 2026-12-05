import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, deleteTransaction, updateTransaction, recategorise, simpleToPostings } from '../server/ledger.ts';
import { linkRefund, linkRefunds, refundCandidates, shares } from '../server/refunds.ts';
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
  assert.deepEqual(getTransaction(db, payout)!.moneyBack, { forTransactionId: car, forDescription: 'UB CARS LTD', forDate: '2026-07-08', owedId: null, name: null, split: null });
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

/** An employer paying back two expenses at once, a month apart. */
function expenses() {
  const { db, northbank, cat, filed, month } = setup();
  const order = (date: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'expense', date, description: 'DELIVEROO', accountId: northbank, categoryId: cat('Eating Out'), amount }));
  const oct = order('2026-10-23', 10549);
  const nov = order('2026-11-06', 10714);
  const pay = createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-11-23', description: 'ACCENTURE', accountId: northbank, categoryId: null, amount: 22073 }));
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;
  const balance = () => (db.prepare('SELECT SUM(amount) AS n FROM postings WHERE account_id = ?').get(northbank) as { n: number }).n;
  return { db, cat, filed, month, oct, nov, pay, count, balance };
}

test('shares: each purchase in full, oldest first, the rest on the last', () => {
  assert.deepEqual(shares(22073, [10549, 10714]), [10549, 11524]);
  assert.deepEqual(shares(15000, [10549, 10714]), [10549, 4451]);
  assert.throws(() => shares(10000, [10549, 10714]), /only covers the first 1/);
  assert.throws(() => shares(10549, [10549, 10714]), /only covers the first 1/);
});

test('a refund for two purchases in different months is split, each part in its purchase\'s month', () => {
  const { db, cat, filed, month, oct, nov, pay, count, balance } = expenses();
  const before = { n: count(), bal: balance(), oct: month('2026-10').spending, nov: month('2026-11') };
  linkRefunds(db, pay, [nov, oct]);
  assert.equal(count(), before.n + 1, 'one part split off');
  assert.equal(balance(), before.bal, 'the account balance is the same');
  const [part] = getTransaction(db, nov)!.refunds;
  assert.deepEqual({ ...filed(pay) }, { kind: 'expense', period: '2026-10', categoryId: cat('Eating Out'), amount: 10549 }, 'the bank payment keeps the oldest');
  assert.deepEqual({ ...filed(part.id) }, { kind: 'expense', period: '2026-11', categoryId: cat('Eating Out'), amount: 11524 });
  assert.equal(month('2026-10').spending, before.oct - 10549);
  assert.equal(month('2026-11').spending, before.nov.spending - 11524);
  assert.equal(month('2026-11').income, before.nov.income - 22073);
  assert.deepEqual(getTransaction(db, pay)!.moneyBack!.split, { total: 22073, parts: 2 });
  assert.deepEqual(getTransaction(db, part.id)!.moneyBack!.split, { total: 22073, parts: 2 });
  // The fingerprint for re-importing stays on the bank's payment only.
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM postings WHERE transaction_id = ? AND import_hash IS NOT NULL').get(part.id) as { n: number }).n, 0);
});

test('unlinking either part joins the payment back as it was', () => {
  for (const which of ['bank', 'part'] as const) {
    const { db, filed, oct, nov, pay, count, balance } = expenses();
    const was = { ...filed(pay) }, n = count(), bal = balance();
    linkRefunds(db, pay, [oct, nov]);
    const part = getTransaction(db, nov)!.refunds[0].id;
    unlinkRefund(db, which === 'bank' ? pay : part);
    assert.deepEqual({ ...filed(pay) }, was, which);
    assert.equal(count(), n, which);
    assert.equal(balance(), bal, which);
    assert.deepEqual(getTransaction(db, oct)!.refunds, []);
    assert.deepEqual(getTransaction(db, nov)!.refunds, []);
  }
});

test('deleting one of the purchases puts the split payment back as it was', () => {
  const { db, filed, oct, nov, pay, count } = expenses();
  const was = { ...filed(pay) }, n = count();
  linkRefunds(db, pay, [oct, nov]);
  deleteTransaction(db, nov);
  assert.deepEqual({ ...filed(pay) }, was);
  assert.equal(count(), n - 1, 'only the purchase is gone');
});

test('several purchases: each must be spending on or before the refund', () => {
  const { db, cat, oct, pay } = expenses();
  const northbank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const later = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-30', description: 'DELIVEROO', accountId: northbank, categoryId: cat('Eating Out'), amount: 1000 }));
  assert.throws(() => linkRefunds(db, pay, [oct, later]), /after the refund/);
  assert.throws(() => linkRefunds(db, pay, []), /Choose a purchase/);
});
