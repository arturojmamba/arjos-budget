import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import {
  createTransaction, simpleToPostings, recategorise, moveCategory, makeTransfer, mergeIntoTransfer, movePosting, attachImport,
  undoImportBatch, createOutsideEntry, updateOutsideEntry,
} from '../server/ledger.ts';
import { getTransaction } from '../server/queries.ts';
import { setOwed, linkPayback } from '../server/owed.ts';

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current');
  const card = acc('Crest Card 1');
  const spend = (date: string, amount: number, description = 'Pizza place', category = 'Eating Out') =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date, description, accountId: current, amount, categoryId: cat(category) }));
  const moneyIn = (date: string, amount: number, description: string) =>
    createTransaction(db, simpleToPostings({ kind: 'income', date, description, accountId: current, amount, categoryId: null }));
  const batch = () => Number(db.prepare('INSERT INTO import_batches(account_id, filename, preset, row_count) VALUES (?, ?, ?, ?)').run(current, 't.csv', null, 1).lastInsertRowid);
  const owedId = (txn: number) => getTransaction(db, txn)!.owed[0].id;
  return { db, acc, cat, current, card, spend, moneyIn, batch, owedId };
}

test('ledger: recategorising a payment moves its pay-backs; a pay-back\'s own category is locked', () => {
  const { db, cat, spend, moneyIn, owedId } = setup();
  const meal = spend('2026-10-28', 6000);
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const back = moneyIn('2026-11-03', 2000, 'Sam');
  linkPayback(db, owedId(meal), back);
  recategorise(db, { transactionId: meal }, cat('Groceries'));
  assert.equal(getTransaction(db, back)!.postings[0].categoryId, cat('Groceries'));
  assert.throws(() => recategorise(db, { transactionId: back }, cat('Shopping')), /Sam paying you back for Pizza place/);
  const incomeCat = (db.prepare("SELECT id FROM categories WHERE kind = 'income' LIMIT 1").get() as { id: number }).id;
  assert.throws(() => recategorise(db, { transactionId: meal }, incomeCat), /income category, but this is an expense/);
  moveCategory(db, cat('Groceries'), cat('Shopping'));
  assert.equal(getTransaction(db, back)!.postings[0].categoryId, cat('Shopping'));
});

test('ledger: a payment becomes a transfer in the month the money left, and not while people owe you for it', () => {
  const { db, current, card, spend, acc } = setup();
  // Money out of the current account on 31 Oct; the card shows it on 2 Nov: it counts in October.
  const out = spend('2026-10-31', 12000, 'Card payment', 'Shopping');
  makeTransfer(db, out, { accountId: card, date: '2026-11-02' });
  let t = getTransaction(db, out)!;
  assert.equal(t.kind, 'transfer');
  assert.equal(t.period, '2026-10');
  assert.ok(t.postings.every((p) => p.categoryId == null));
  // Seen from the card first (money in on 2 Nov), the current account side (31 Oct) is when it left.
  const cardSide = createTransaction(db, { date: '2026-11-02', description: 'Payment received', kind: 'income', postings: [{ accountId: card, amount: 5000 }] });
  makeTransfer(db, cardSide, { accountId: current, date: '2026-10-31' });
  t = getTransaction(db, cardSide)!;
  assert.equal(t.period, '2026-10');
  const shared = spend('2026-11-05', 3000);
  setOwed(db, shared, [{ name: 'Priya', amount: 1000 }]);
  assert.throws(() => makeTransfer(db, shared, { accountId: acc('Crest Card 1') }), /Priya owes you part of this/);
  const other = createTransaction(db, { date: '2026-11-05', description: 'In', kind: 'income', postings: [{ accountId: card, amount: 3000 }] });
  assert.throws(() => mergeIntoTransfer(db, shared, other), /Priya owes you part of this/);
});

test('ledger: undoing an import puts back fingerprints, moves and transfers it made, then deletes what it created', () => {
  const { db, current, card, acc, spend, batch } = setup();
  const b = batch();
  const trail = { batchId: b };
  const handEntered = spend('2026-11-01', 450, 'Coffee', 'Eating Out');
  const hp = getTransaction(db, handEntered)!.postings[0].id;
  attachImport(db, hp, 'hash-1', 'COFFEE 123', trail);
  const repay = createTransaction(db, simpleToPostings({ kind: 'transfer', date: '2026-11-02', description: 'Card', accountId: current, toAccountId: card, amount: 9000 }));
  const cardPosting = getTransaction(db, repay)!.postings.find((p) => p.amount > 0)!.id;
  const other = acc('Crest Card 2') ?? card;
  movePosting(db, cardPosting, other, { importHash: 'hash-2', bankDescription: 'PAYMENT' }, trail);
  const oneSided = spend('2026-11-03', 2500, 'Transfer out', 'Shopping');
  makeTransfer(db, oneSided, { accountId: card, importHash: 'hash-3', bankDescription: 'IN' }, trail);
  const created = createTransaction(db, { date: '2026-11-04', description: 'New', kind: 'expense', postings: [{ accountId: current, amount: -100 }], importBatchId: b });

  undoImportBatch(db, b);
  const h = getTransaction(db, handEntered)!.postings[0];
  assert.equal(db.prepare('SELECT import_hash FROM postings WHERE id = ?').get(hp)!.import_hash, null);
  assert.equal(h.bankDescription, null);
  assert.equal(getTransaction(db, repay)!.postings.find((p) => p.id === cardPosting)!.accountId, card);
  const back = getTransaction(db, oneSided)!;
  assert.equal(back.kind, 'expense');
  assert.equal(back.postings.length, 1);
  assert.ok(back.postings[0].categoryId != null);
  assert.equal(getTransaction(db, created), null);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM import_changes').get() as { n: number }).n, 0);
});

test('ledger: entries made outside your accounts count in their own month', () => {
  const { db, acc } = setup();
  const debt = acc('Crest Card 1');
  const id = createOutsideEntry(db, { date: '2026-11-30', description: 'Cash: to Sam', merchant: 'cash', accountId: debt, amount: 5000, method: 'cash' });
  let t = getTransaction(db, id)!;
  assert.equal(t.kind, 'transfer');
  assert.equal(t.period, '2026-11');
  assert.equal(t.paidOutside, 'cash');
  updateOutsideEntry(db, id, { date: '2026-12-01', description: 'Cash: to Sam', merchant: 'cash', amount: 6000 });
  t = getTransaction(db, id)!;
  assert.equal(t.period, '2026-12');
  assert.equal(t.postings[0].amount, 6000);
  assert.throws(() => updateOutsideEntry(db, (db.prepare("SELECT id FROM transactions WHERE paid_outside IS NULL LIMIT 1").get() as any)?.id ?? -1, { date: '2026-12-01', description: 'x', amount: 1 }), /outside your accounts|not found/);
});

test('ledger: editing a pay-back keeps it filed with its payment and within what\'s owed', async () => {
  const { updateTransaction } = await import('../server/ledger.ts');
  const { db, cat, current, spend, moneyIn, owedId } = setup();
  const meal = spend('2026-10-28', 6000);
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const back = moneyIn('2026-11-03', 1500, 'Sam');
  linkPayback(db, owedId(meal), back);
  // The form sends whatever it shows: a new description, a smaller amount, another category and month.
  updateTransaction(db, back, { date: '2026-11-04', description: 'From Sam', kind: 'income', period: '2026-12', postings: [{ accountId: current, amount: 1000, categoryId: null }] });
  const t = getTransaction(db, back)!;
  assert.equal(t.description, 'From Sam');
  assert.equal(t.kind, 'expense');
  assert.equal(t.period, '2026-10', 'the month of the payment it pays back');
  assert.equal(t.postings[0].categoryId, cat('Eating Out'));
  assert.equal(getTransaction(db, meal)!.owed[0].paid, 1000, 'what Sam has paid follows the new amount');
  assert.throws(() => updateTransaction(db, back, { date: '2026-11-04', description: 'From Sam', kind: 'expense', postings: [{ accountId: current, amount: 2500 }] }), /Sam owes £20\.00/);
  assert.throws(() => updateTransaction(db, back, { date: '2026-11-04', description: 'From Sam', kind: 'expense', postings: [{ accountId: current, amount: -1000 }] }), /choose Not a pay-back/);
});

test('ledger: a new transaction ticks off the bill it pays, unless the caller links it itself', async () => {
  const { createRecurring, listRecurring } = await import('../server/recurring.ts');
  const { todayIso, addDays } = await import('../server/dates.ts');
  const { db, cat, current } = setup();
  const day = addDays(todayIso(), -3);
  const bill = createRecurring(db, { name: 'Brightwatt', matchPattern: 'brightwatt', type: 'bill', amount: 8600, frequency: 'monthly', startDate: day, accountId: current, categoryId: cat('Bills & Utilities') });
  const paidFor = () => listRecurring(db).find((r) => r.id === bill)!.history.filter((h) => h.status === 'paid' && h.dueDate != null).length;
  createTransaction(db, simpleToPostings({ kind: 'expense', date: day, description: 'BRIGHTWATT', accountId: current, amount: 8600, categoryId: cat('Bills & Utilities') }), { matchBills: false });
  assert.equal(paidFor(), 0);
  createTransaction(db, simpleToPostings({ kind: 'expense', date: day, description: 'BRIGHTWATT ENERGY', accountId: current, amount: 8600, categoryId: cat('Bills & Utilities') }));
  assert.equal(paidFor(), 1);
});
