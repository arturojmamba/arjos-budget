import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { attachImport, createTransaction, makeTransfer, simpleToPostings, updateTransaction } from '../server/ledger.ts';
import { commitImport, type RowAction } from '../server/importers/import.ts';
import { classifyStatement, type StatementRow } from '../server/importers/classify.ts';
import { setOwed } from '../server/owed.ts';

/** What each row matches in the ledger (null: new). */
const matchStatement = (...a: Parameters<typeof classifyStatement>) => classifyStatement(...a).map((d) => d.match);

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

// What a new row is suggested as, in order of strength: rule, history, an account named in it, smart guess; a pay-back beats them all.

test('a rule you made beats how the merchant was recorded before', () => {
  const { db, acc, cat, spend, row } = setup();
  const current = acc('Northbank Current');
  spend(current, '2026-09-01', 'MCDONALDS', -450); // filed to Groceries
  db.prepare("INSERT INTO rules(pattern, match_type, category_id) VALUES ('mcdonalds', 'contains', ?)").run(cat('Subscriptions'));
  const [d] = classifyStatement(db, current, [row('2026-11-02', -799, 'MCDONALDS')]);
  assert.equal(d.suggestion?.source, 'rule');
  assert.equal(d.suggestion?.categoryId, cat('Subscriptions'));
});

test('how the merchant was recorded before beats a smart guess', () => {
  const { db, acc, cat, spend, row } = setup();
  const current = acc('Northbank Current');
  spend(current, '2026-09-01', 'MCDONALDS', -450);
  const [d] = classifyStatement(db, current, [row('2026-11-02', -799, 'MCDONALDS')]);
  assert.equal(d.suggestion?.source, 'history');
  assert.equal(d.suggestion?.categoryId, cat('Groceries'));
});

test('one of your accounts named in it makes a transfer; a smart guess is only used when nothing else said anything', () => {
  const { db, acc, cat, row } = setup();
  const current = acc('Northbank Current');
  const [toSavings, burger, unknown] = classifyStatement(db, current,
    [row('2026-11-02', -5000, 'TFR TO HARBOUR SAVINGS'), row('2026-11-02', -799, 'MCDONALDS 1234'), row('2026-11-02', -1234, 'ZQX LTD')]);
  assert.equal(toSavings.suggestion?.kind, 'transfer');
  assert.equal(toSavings.suggestion?.transferAccountId, acc('Harbour Savings'));
  assert.equal(burger.suggestion?.source, 'smart');
  assert.equal(burger.suggestion?.categoryId, cat('Eating Out'));
  assert.equal(burger.suggestion?.smartMatch, 'mcdonalds');
  assert.deepEqual(unknown.suggestion, { kind: 'expense', categoryId: null, transferAccountId: null, description: 'ZQX LTD', source: 'none', smartMatch: undefined });
});

test("a pay-back beats a rule, and the oldest row gets it", () => {
  const { db, acc, cat, spend, row } = setup();
  const current = acc('Northbank Current');
  const meal = spend(current, '2026-10-28', 'Pizza place', -6000);
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  db.prepare("INSERT INTO rules(pattern, match_type, category_id) VALUES ('sam taylor', 'contains', ?)").run(cat('Subscriptions'));
  const [later, earlier] = classifyStatement(db, current, [row('2026-11-04', 2000, 'FROM SAM TAYLOR'), row('2026-11-03', 2000, 'FROM SAM TAYLOR')]);
  assert.equal(earlier.suggestion?.paysBack?.name, 'Sam');
  assert.equal(earlier.suggestion?.source, 'match');
  assert.equal(earlier.suggestion?.categoryId, cat('Groceries'), "the original payment's category");
  assert.equal(later.suggestion?.paysBack, undefined, 'nothing left owed');
  assert.equal(later.suggestion?.source, 'rule');
});

test('money in on a card is never a pay-back, and a row in the ledger gets no suggestion', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current'), card = acc('Crest Card 1');
  const meal = spend(current, '2026-10-28', 'Pizza place', -6000);
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const [onCard] = classifyStatement(db, card, [row('2026-11-03', 2000, 'FROM SAM TAYLOR')]);
  assert.equal(onCard.suggestion?.paysBack, undefined);
  spend(current, '2026-11-02', 'Shop', -1500, 'abc');
  const [known] = classifyStatement(db, current, [row('2026-11-02', -1500, 'SHOP', 'abc')]);
  assert.equal(known.match?.type, 'already');
  assert.equal(known.suggestion, undefined);
});

// Import checks that the match the preview offered still holds.

/** Import one row with the action and match the preview gave it. */
function commitOne(db: Parameters<typeof commitImport>[0], accountId: number, r: StatementRow, action: RowAction, matchPostingId: number) {
  return commitImport(db, { accountId, rows: [{ ...r, index: 0, action, kind: 'expense', categoryId: null, transferAccountId: null, matchPostingId }] });
}

test('linking to a hand-entered entry is refused once it has moved out of the date window', () => {
  const { db, acc, cat, row } = setup();
  const current = acc('Northbank Current');
  const input = (date: string) => simpleToPostings({ kind: 'expense', date, description: 'Coffee', accountId: current, categoryId: cat('Groceries'), amount: 320 });
  const t = createTransaction(db, input('2026-11-01'));
  const r = row('2026-11-03', -320);
  const [m] = matchStatement(db, current, [r]);
  updateTransaction(db, t, input('2026-10-20'));
  assert.throws(() => commitOne(db, current, r, 'link', m!.postingId), /changed — preview again/);
  updateTransaction(db, t, input('2026-11-01'));
  assert.equal(commitOne(db, current, r, 'link', m!.postingId).matched, 1);
});

test('moving a payment from the other card is refused once that card has imported it', () => {
  const { db, acc, row } = setup();
  const current = acc('Northbank Current'), card1 = acc('Crest Card 1'), card2 = acc('Crest Card 2');
  createTransaction(db, { date: '2026-11-03', description: 'CREST CARD', kind: 'transfer',
    postings: [{ accountId: current, amount: -12000, importHash: 'bank' }, { accountId: card2, amount: 12000 }] });
  const r = row('2026-11-04', 12000, 'PAYMENT RECEIVED - THANK YOU');
  const [m] = matchStatement(db, card1, [r]);
  assert.equal(m?.type, 'wrong_card');
  attachImport(db, m!.postingId, 'card2-statement', 'PAYMENT RECEIVED');
  assert.throws(() => commitOne(db, card1, r, 'move', m!.postingId), /matching payment changed/);
});

test('pairing with the other side of a transfer is refused once it is paired already, or if it never qualified', () => {
  const { db, acc, spend, row } = setup();
  const current = acc('Northbank Current'), savings = acc('Harbour Savings'), lark = acc('Lark');
  const t = spend(current, '2026-11-05', 'HARBOUR', -5000, 'bank');
  const r = row('2026-11-06', 5000, 'NORTHBANK TFR');
  const [m] = matchStatement(db, savings, [r]);
  assert.equal(m?.type, 'transfer_side');
  // Import used to accept any one-sided entry of the right amount, whatever its date.
  const far = spend(current, '2026-09-01', 'OLD', -5000, 'bank-old');
  const farPosting = (db.prepare('SELECT id FROM postings WHERE transaction_id = ?').get(far) as { id: number }).id;
  assert.throws(() => commitOne(db, savings, r, 'merge_transfer', farPosting), /changed — preview again/);
  makeTransfer(db, t, { accountId: lark });
  assert.throws(() => commitOne(db, savings, r, 'merge_transfer', m!.postingId), /changed — preview again/);
});
