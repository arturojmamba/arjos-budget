import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testDb, UNDO_CAPTURES } from './fixtures.ts';
import { openDb } from '../server/db.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { setOwed, linkPayback } from '../server/owed.ts';
import { linkRefund } from '../server/refunds.ts';
import { autoMatch, createRecurring } from '../server/recurring.ts';
import { billSpending, everydaySpending } from '../server/monthfigures.ts';
import { getTransaction } from '../server/queries.ts';

/** Money back: pay-backs and refunds for a purchase are one kind of link (server/moneyback.ts). */

function setup() {
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND parent_id IS NULL").get(n) as { id: number }).id;
  const spend = (date: string, description: string, amount: number, category = 'Shopping') =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date, description, accountId: acc, categoryId: cat(category), amount }));
  const moneyIn = (date: string, description: string, amount: number) =>
    createTransaction(db, simpleToPostings({ kind: 'income', date, description, accountId: acc, categoryId: null, amount }));
  return { db, acc, cat, spend, moneyIn };
}

test('a payment in is money back for one thing: a refund can\'t also be a pay-back, or the other way round', () => {
  const { db, spend, moneyIn } = setup();
  const dinner = spend('2026-10-01', 'DINNER', 6000, 'Eating Out');
  setOwed(db, dinner, [{ name: 'Sam', amount: 2000 }]);
  const sam = getTransaction(db, dinner)!.owed[0].id;
  const shoes = spend('2026-10-02', 'SHOES', 2000);

  const refund = moneyIn('2026-10-10', 'SHOE SHOP REFUND', 2000);
  linkRefund(db, refund, shoes);
  assert.throws(() => linkPayback(db, sam, refund), /This is a refund for SHOES: choose Not a refund for a purchase first/);

  const back = moneyIn('2026-10-11', 'FROM SAM', 2000);
  linkPayback(db, sam, back);
  assert.throws(() => linkRefund(db, back, shoes), /This is Sam paying you back for DINNER: choose Not a pay-back first/);
});

test('a refund for a bill payment comes off the bill, in the bill\'s month, not everyday spending', () => {
  const { db, acc, cat, spend, moneyIn } = setup();
  const rid = createRecurring(db, { name: 'Gym', type: 'bill', amount: 4000, frequency: 'monthly', startDate: '2026-10-05', accountId: acc, categoryId: cat('Shopping'), matchPattern: 'GYM' } as any);
  const gym = spend('2026-10-05', 'GYM LTD', 4000);
  autoMatch(db, rid, '2026-10-06');
  spend('2026-10-12', 'GROCER', 1500);
  const before = { bills: billSpending(db, '2026-10'), everyday: everydaySpending(db, '2026-10') };
  assert.equal(before.bills, 4000);
  const refund = moneyIn('2026-11-02', 'GYM LTD REFUND', 4000);
  linkRefund(db, refund, gym);
  assert.equal(billSpending(db, '2026-10'), 0, 'the bill cost nothing in the end');
  assert.equal(everydaySpending(db, '2026-10'), before.everyday, 'everyday spending is untouched');
});

test('upgrading moves pay-backs and refunds into one table, unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-moneyback-'));
  const file = path.join(dir, 'f.db');
  let db = openDb(file);
  const acc = (db.prepare("SELECT id FROM accounts ORDER BY id LIMIT 1").get() as { id: number }).id;
  const cat = (db.prepare("SELECT id FROM categories WHERE name = 'Shopping'").get() as { id: number }).id;
  const add = (kind: string, period: string, amount: number, category: number | null) => {
    const id = Number(db.prepare("INSERT INTO transactions (date, period, description, merchant, kind) VALUES ('2026-10-01', ?, 'X', 'X', ?)").run(period, kind).lastInsertRowid);
    db.prepare('INSERT INTO postings (transaction_id, account_id, amount, category_id) VALUES (?, ?, ?, ?)').run(id, acc, amount, category);
    return id;
  };
  const meal = add('expense', '2026-10', -6000, cat);
  const back = add('expense', '2026-10', 2000, cat);
  const shoes = add('expense', '2026-09', -2000, cat);
  const refund = add('expense', '2026-09', 1500, cat);
  // As version 29 left them.
  db.exec(`${UNDO_CAPTURES} ALTER TABLE import_batches DROP COLUMN covers_to; DROP TABLE transaction_pictures; DROP TABLE inbox; ALTER TABLE transactions DROP COLUMN category_skipped; DROP TABLE money_back;
    CREATE TABLE owed_payments (id INTEGER PRIMARY KEY, owed_id INTEGER NOT NULL REFERENCES owed(id) ON DELETE CASCADE,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE, amount INTEGER NOT NULL CHECK (amount > 0),
      was_kind TEXT NOT NULL, was_category_id INTEGER, was_period TEXT NOT NULL);
    CREATE TABLE refund_links (id INTEGER PRIMARY KEY, transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
      purchase_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE, was_kind TEXT NOT NULL, was_category_id INTEGER,
      was_period TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    PRAGMA user_version = 29`);
  const owed = Number(db.prepare("INSERT INTO owed (transaction_id, name, amount) VALUES (?, 'Sam', 2000)").run(meal).lastInsertRowid);
  db.prepare("INSERT INTO owed_payments (id, owed_id, transaction_id, amount, was_kind, was_category_id, was_period) VALUES (7, ?, ?, 2000, 'income', NULL, '2026-11')").run(owed, back);
  db.prepare("INSERT INTO refund_links (transaction_id, purchase_id, was_kind, was_category_id, was_period) VALUES (?, ?, 'income', NULL, '2026-10')").run(refund, shoes);
  db.close();

  db = openDb(file);
  const rows = db.prepare('SELECT id, transaction_id, for_transaction_id, owed_id, amount, was_kind, was_category_id, was_period FROM money_back ORDER BY transaction_id').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { id: 7, transaction_id: back, for_transaction_id: meal, owed_id: owed, amount: 2000, was_kind: 'income', was_category_id: null, was_period: '2026-11' },
    { id: rows[1].id, transaction_id: refund, for_transaction_id: shoes, owed_id: null, amount: 1500, was_kind: 'income', was_category_id: null, was_period: '2026-10' },
  ]);
  assert.equal(getTransaction(db, back)!.moneyBack?.name, 'Sam');
  assert.equal(getTransaction(db, refund)!.moneyBack?.forTransactionId, shoes);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('owed_payments', 'refund_links')").get(), undefined, 'the old tables are gone');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('one endpoint links either kind of money back, and one unlinks it', async () => {
  const { startServer } = await import('../server/start.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-moneyback-api-'));
  const file = path.join(dir, 'f.db');
  let db = openDb(file);
  const acc = (db.prepare('SELECT id FROM accounts ORDER BY id LIMIT 1').get() as { id: number }).id;
  const cat = (db.prepare("SELECT id FROM categories WHERE name = 'Shopping'").get() as { id: number }).id;
  const spend = (description: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-01', description, accountId: acc, categoryId: cat, amount }));
  const moneyIn = (description: string, amount: number) => createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-10-10', description, accountId: acc, categoryId: null, amount }));
  const dinner = spend('DINNER', 6000);
  setOwed(db, dinner, [{ name: 'Sam', amount: 2000 }]);
  const sam = getTransaction(db, dinner)!.owed[0].id;
  const shoes = spend('SHOES', 2000);
  const fromSam = moneyIn('FROM SAM', 2000);
  const refund = moneyIn('SHOE REFUND', 2000);
  db.close();

  const app = await startServer({ dbFile: file, backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  const call = (method: string, id: number, body?: object) =>
    fetch(`${app.url}/api/transactions/${id}/money-back`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal((await call('POST', fromSam, { owedId: sam })).status, 200);
  assert.equal((await call('POST', refund, { purchaseId: shoes })).status, 200);
  db = openDb(file);
  assert.deepEqual({ ...getTransaction(db, fromSam)!.moneyBack }, { forTransactionId: dinner, forDescription: 'DINNER', forDate: '2026-10-01', owedId: sam, name: 'Sam', split: null });
  assert.deepEqual({ ...getTransaction(db, refund)!.moneyBack }, { forTransactionId: shoes, forDescription: 'SHOES', forDate: '2026-10-01', owedId: null, name: null, split: null });
  assert.equal((await call('DELETE', fromSam)).status, 200);
  assert.equal((await call('DELETE', refund)).status, 200);
  assert.equal(getTransaction(db, fromSam)!.moneyBack, null);
  assert.equal(getTransaction(db, refund)!.moneyBack, null);
  assert.equal((await call('DELETE', refund)).status, 400, "it isn't money back any more");
  db.close();
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
