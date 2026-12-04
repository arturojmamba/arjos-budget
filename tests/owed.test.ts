import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings, updateTransaction, deleteTransaction } from '../server/ledger.ts';
import { spendingByCategory, getTransaction } from '../server/queries.ts';
import { setOwed, linkPayback, forgiveOwed, outstandingOwed, paybackCandidates, guessPayback } from '../server/owed.ts';
import { unlink as unlinkPayback } from '../server/moneyback.ts';

function setup() {
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'expense'").get(n) as { id: number }).id;
  const incomeCat = (db.prepare("SELECT id FROM categories WHERE kind = 'income' LIMIT 1").get() as { id: number }).id;
  const meal = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-28', description: 'Pizza place', accountId: acc, amount: 6000, categoryId: cat('Eating Out') }));
  const money = (date: string, description: string, amount: number) =>
    createTransaction(db, simpleToPostings({ kind: 'income', date, description, accountId: acc, amount, categoryId: incomeCat }));
  const eating = (month: string) => (spendingByCategory(db, month).find((c: any) => c.name === 'Eating Out') as any)?.amount ?? 0;
  const owedId = (name: string) => getTransaction(db, meal)!.owed.find((o) => o.name === name)!.id;
  return { db, acc, cat, incomeCat, meal, money, eating, owedId };
}

test('owed: spending drops only when money arrives, in the month of the payment', () => {
  const { db, meal, money, eating, owedId } = setup();
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }, { name: 'Priya', amount: 2000 }]);
  assert.equal(eating('2026-10'), 6000);
  const back = money('2026-11-03', 'FROM SAM TAYLOR', 2000);
  linkPayback(db, owedId('Sam'), back);
  assert.equal(eating('2026-10'), 4000);
  assert.equal(eating('2026-11'), 0);
  const t = getTransaction(db, meal)!;
  assert.deepEqual(t.owed.map((o) => [o.name, o.paid, o.remaining]), [['Sam', 2000, 0], ['Priya', 0, 2000]]);
  assert.equal(getTransaction(db, back)!.moneyBack?.name, 'Sam');
  assert.deepEqual(outstandingOwed(db).map((o) => [o.name, o.remaining]), [['Priya', 2000]]);
});

test('owed: part payments, too much refused, unlink restores, forgive hides', () => {
  const { db, meal, money, incomeCat, owedId } = setup();
  setOwed(db, meal, [{ name: 'Priya', amount: 2000 }]);
  const a = money('2026-11-01', 'Priya', 1200);
  const b = money('2026-11-02', 'Priya', 1000);
  linkPayback(db, owedId('Priya'), a);
  assert.throws(() => linkPayback(db, owedId('Priya'), b), /owes 8\.00/);
  assert.throws(() => setOwed(db, meal, []), /paid you back already/);
  assert.throws(() => setOwed(db, meal, [{ id: owedId('Priya'), name: 'Priya', amount: 1000 }]), /paid back 12\.00/);
  unlinkPayback(db, a);
  const restored = getTransaction(db, a)!;
  assert.equal(restored.kind, 'income');
  assert.equal(restored.period, '2026-11');
  assert.equal(restored.postings[0].categoryId, incomeCat);
  forgiveOwed(db, owedId('Priya'));
  assert.equal(outstandingOwed(db).length, 0);
});

test('owed: others can\'t owe the whole payment, only spending can be split', () => {
  const { db, meal, money } = setup();
  assert.throws(() => setOwed(db, meal, [{ name: 'Sam', amount: 6000 }]), /leave your own share/);
  const inc = money('2026-11-01', 'Pay', 1000);
  assert.throws(() => setOwed(db, inc, [{ name: 'Sam', amount: 500 }]), /Only spending/);
});

test('owed: editing the payment moves its pay-backs; deleting it releases them', () => {
  const { db, acc, cat, meal, money, owedId } = setup();
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const back = money('2026-11-03', 'Sam', 2000);
  linkPayback(db, owedId('Sam'), back);
  updateTransaction(db, meal, simpleToPostings({ kind: 'expense', date: '2026-10-28', description: 'Pizza place', accountId: acc, amount: 6000, categoryId: cat('Groceries') }));
  assert.equal(getTransaction(db, back)!.postings[0].categoryId, cat('Groceries'));
  deleteTransaction(db, meal);
  assert.equal(getTransaction(db, back)!.kind, 'income');
  assert.equal(getTransaction(db, back)!.moneyBack, null);
});

test('owed: guesses and candidates by name, amount and date', () => {
  const { db, acc, meal, money } = setup();
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }, { name: 'Priya', amount: 2000 }]);
  const taken = new Map<number, number>();
  assert.equal(guessPayback(db, 'FASTER PAYMENT PRIYA K', 2000, '2026-11-05', acc, taken)?.name, 'Priya');
  assert.equal(guessPayback(db, 'FASTER PAYMENT PRIYA K', 500, '2026-11-05', acc, taken), null, 'already claimed by the row above');
  assert.equal(guessPayback(db, 'SAM', 2000, '2027-01-15', acc, new Map()), null, 'too long after');
  assert.equal(guessPayback(db, 'SAM', 2500, '2026-11-05', acc, new Map()), null, 'more than owed');
  const back = money('2026-11-03', 'SAM T', 1500);
  assert.deepEqual(paybackCandidates(db, back).map((c) => [c.name, c.likely]), [['Sam', true], ['Priya', false]]);
});

test('owed: pay-backs follow a bulk recategorise and a deleted category, and bulk edits leave pay-backs alone', async () => {
  const { bulkCategorise, deleteCategory } = await import('../server/admin.ts');
  const { db, cat, meal, money, owedId } = setup();
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const back = money('2026-11-03', 'Sam', 2000);
  linkPayback(db, owedId('Sam'), back);
  bulkCategorise(db, [meal, back], cat('Groceries'));
  assert.equal(getTransaction(db, meal)!.postings[0].categoryId, cat('Groceries'));
  assert.equal(getTransaction(db, back)!.postings[0].categoryId, cat('Groceries'), 'followed the payment');
  deleteCategory(db, cat('Groceries'), cat('Shopping'));
  assert.equal(getTransaction(db, back)!.postings[0].categoryId, cat('Shopping'));
  assert.equal(getTransaction(db, back)!.moneyBack?.name, 'Sam', 'still linked');
});
