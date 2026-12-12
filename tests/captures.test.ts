import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testDb } from './fixtures.ts';
import { receive, readAmount, readDate, createKey, keyFromHeader, revokeKey, mapCard, completeCapture, listCaptures, captureView, statementReview, settleStatementRow } from '../server/captures.ts';
import { previewImport, commitImport, undoImport } from '../server/importers/import.ts';
import { createBudget, listBudgets } from '../server/budgets.ts';
import { addPicture } from '../server/pictures.ts';
import { startServer } from '../server/start.ts';
import { openDb } from '../server/db.ts';

// A 1×1 PNG: a receipt photo stand-in.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-11-01'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(n) as { id: number }).id;
  const amex = acc('Crest Card 1');
  mapCard(db, 'Crest Gold', amex);
  const send = (body: any) => receive(db, body, null, new Date('2026-12-05T19:30:00Z'));
  const statement = (rows: string[]) => `Date,Description,Amount\n${rows.join('\n')}\n`;
  const importStatement = (csv: string) => {
    const p = previewImport(db, { accountId: amex, csv, presetId: 'amex' });
    const r = commitImport(db, { accountId: amex, filename: 'amex.csv', presetId: 'amex', rows: p.rows.filter((x) => x.status !== 'error').map((x) => ({
      index: x.index, date: x.date!, description: x.description, bankDescription: x.bankDescription, amount: x.amount!, hash: x.hash!, action: x.action, kind: x.kind,
      categoryId: x.categoryId, transferAccountId: x.transferAccountId, matchTransactionId: x.match?.transactionId ?? null, matchPostingId: x.match?.postingId ?? null, status: x.status })) });
    return { preview: p, result: r };
  };
  const purchases = () => db.prepare(
    `SELECT t.id, t.description, t.notes, p.amount, p.import_hash, p.category_id FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE p.account_id = ? ORDER BY t.date, t.id`,
  ).all(amex) as any[];
  return { db, acc, cat, amex, send, statement, importStatement, purchases };
}

test('reading Wallet amounts and dates', () => {
  assert.deepEqual(readAmount('£24.00'), { pence: 2400, currency: 'GBP', negative: false });
  assert.deepEqual(readAmount('1.234,56 €'), { pence: 123456, currency: 'EUR', negative: false });
  assert.deepEqual(readAmount('US$5.5'), { pence: 550, currency: 'USD', negative: false });
  assert.deepEqual(readAmount('GBP 3.20'), { pence: 320, currency: 'GBP', negative: false });
  assert.deepEqual(readAmount('-£3.50'), { pence: 350, currency: 'GBP', negative: true });
  assert.deepEqual(readAmount(24), { pence: 2400, currency: null, negative: false });
  assert.equal(readAmount(''), null);
  assert.equal(readAmount('Amount'), null);
  const at = new Date('2026-12-05T12:00:00Z');
  assert.equal(readDate('2026-07-01T23:30:00+00:00', at), '2026-07-02', 'British summer time moves a late purchase to the next day');
  assert.equal(readDate('2026-12-04', at), '2026-12-04');
  assert.equal(readDate(undefined, at), '2026-12-05', 'no date: the day it arrived');
});

test('acceptance: capture £24 at Nando’s on Amex, receipt, retry, statement; a second £24 stays separate', () => {
  const { db, cat, amex, send, statement, importStatement, purchases } = setup();
  createBudget(db, { name: 'Eating Out', period: 'monthly', amount: 15000, categoryIds: [cat('Eating Out')] }, '2026-12-01');
  const left = () => listBudgets(db, '2026-12', '2026-12-06').budgets.find((b) => b.name === 'Eating Out')!.remaining;
  assert.equal(left(), 15000);

  const capture = { id: 'iphone-20261205193000123-4821', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-12-05T19:30:00Z' };
  const first = send(capture);
  assert.equal(first.results[0].state, 'awaiting');
  assert.equal(first.message, "Nando's added to Crest Card 1. Awaiting statement", 'the notification on the phone says no amount');
  assert.equal(first.sent, 'yes');
  assert.equal(left(), 12600, '£126 left straight away');
  const txnId = captureView(db, first.results[0].captureId).transactionId!;
  assert.equal(captureView(db, first.results[0].captureId).categoryName, 'Eating Out');

  addPicture(db, txnId, { name: 'receipt.png', data: PNG });
  db.prepare("UPDATE transactions SET notes = 'Birthday dinner' WHERE id = ?").run(txnId);

  // The Shortcut couldn't hear back, so it sends the same capture again (from its waiting file).
  const again = send({ batch: JSON.stringify(capture) + '\n' });
  assert.equal(again.results[0].repeat, true);
  assert.equal(again.results[0].captureId, first.results[0].captureId);
  assert.equal(purchases().length, 1, 'retrying adds nothing');
  assert.equal(left(), 12600);

  // The statement names it differently and posts it two days later, beside a second, genuine £24 there.
  const { preview, result } = importStatement(statement(['07/12/2026,NANDOS LONDON WC2,24.00', '09/12/2026,NANDOS LONDON WC2,24.00']));
  assert.equal(preview.rows[0].match?.capture?.captureId, first.results[0].captureId);
  assert.equal(preview.rows[0].action, 'link');
  assert.equal(preview.rows[1].status, 'new', 'the second £24 is its own purchase');
  assert.equal(result.matched, 1);
  assert.equal(result.created, 1);

  const all = purchases();
  assert.equal(all.length, 2);
  const mine = all.find((p) => p.id === txnId)!;
  assert.equal(mine.amount, -2400);
  assert.ok(mine.import_hash, 'confirmed by the statement');
  assert.equal(mine.description, "Nando's", 'your name for it stays');
  assert.equal(mine.notes, 'Birthday dinner');
  assert.equal(mine.category_id, cat('Eating Out'));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM transaction_pictures WHERE transaction_id = ?').get(txnId) as any).n, 1, 'one receipt');
  const v = captureView(db, first.results[0].captureId);
  assert.equal(v.state, 'confirmed');
  assert.equal(v.bankDescription, 'NANDOS LONDON WC2');
  // Only the captured purchase is in December's budget so far; the second is its own £24.
  assert.equal(left(), 15000 - 2400 - 2400);

  // Importing the same statement again changes nothing.
  const twice = importStatement(statement(['07/12/2026,NANDOS LONDON WC2,24.00', '09/12/2026,NANDOS LONDON WC2,24.00']));
  assert.equal(twice.result.created, 0);
  assert.equal(purchases().length, 2);
  void amex;
});

test('two genuine same-price captures each take their own statement row; equally near captures on different days go to review', () => {
  const { send, statement, importStatement, purchases, db } = setup();
  send({ id: 'a', amount: '£3.20', merchant: 'Cafe Lumen', card: 'Crest Gold', date: '2026-12-03' });
  send({ id: 'b', amount: '£3.20', merchant: 'Cafe Lumen', card: 'Crest Gold', date: '2026-12-03' });
  const { result } = importStatement(statement(['03/12/2026,CAFE LUMEN,3.20', '03/12/2026,CAFE LUMEN,3.20']));
  assert.equal(result.matched, 2);
  assert.equal(result.created, 0);
  assert.equal(purchases().filter((p) => p.import_hash).length, 2);

  // A day either side: both could be the row (a statement can be dated a day before a purchase; more than that is only ever unsure).
  send({ id: 'c', amount: '£9.00', merchant: 'Kiosk', card: 'Crest Gold', date: '2026-12-11' });
  send({ id: 'd', amount: '£9.00', merchant: 'Kiosk', card: 'Crest Gold', date: '2026-12-13' });
  const { preview, result: r2 } = importStatement(statement(['12/12/2026,KIOSK,9.00']));
  assert.equal(preview.rows[0].match?.capture?.review, 'several');
  assert.equal(preview.rows[0].action, 'skip', 'Coil asks rather than guesses');
  assert.equal(r2.matched, 0);
  const review = statementReview(db);
  assert.equal(review.length, 1);
  assert.equal(review[0].candidates.length, 2);
  settleStatementRow(db, review[0].skippedId, review[0].candidates[1].captureId);
  assert.equal(statementReview(db).length, 0);
  assert.equal(listCaptures(db).items.find((c) => c.merchant === 'Kiosk' && c.date === '2026-12-13')!.state, 'confirmed');
  assert.equal(listCaptures(db).items.find((c) => c.merchant === 'Kiosk' && c.date === '2026-12-11')!.state, 'awaiting');
});

test('a tip goes to review, and linking takes the statement amount; Undo puts it back', () => {
  const { db, send, statement, importStatement, purchases } = setup();
  const c = send({ id: 't1', amount: '£40.00', merchant: 'Trattoria', card: 'Crest Gold', date: '2026-12-05' }).results[0];
  const { preview, result } = importStatement(statement(['06/12/2026,TRATTORIA ROMA,46.00']));
  assert.equal(preview.rows[0].match?.capture?.review, 'tip');
  assert.equal(preview.rows[0].match?.capture?.tip, 600);
  assert.equal(result.created, 0, 'not added as a second purchase');
  const [row] = statementReview(db);
  assert.equal(row.reason, 'tip');
  settleStatementRow(db, row.skippedId, c.captureId);
  assert.equal(purchases()[0].amount, -4600, 'the card charged £46 with the tip');
  assert.equal(captureView(db, c.captureId).state, 'confirmed');
  undoImport(db, result.batchId);
  assert.equal(purchases()[0].amount, -4000);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
});

test('a statement refund never confirms a purchase; a capture that arrives after its statement attaches to it', () => {
  const { send, statement, importStatement, purchases } = setup();
  send({ id: 'r1', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-12-05' });
  const { result } = importStatement(statement(['06/12/2026,NANDOS REFUND,-24.00']));
  assert.equal(result.matched, 0);
  assert.equal(result.created, 1);

  importStatement(statement(['08/12/2026,BOOKSHOP,12.00']));
  const late = send({ id: 'late', amount: '£12.00', merchant: 'Bookshop', card: 'Crest Gold', date: '2026-12-08' }).results[0];
  assert.equal(late.state, 'confirmed', 'the statement already had it');
  assert.equal(purchases().filter((p) => p.amount === -1200).length, 1, 'no second copy');
});

test('missing or foreign details: kept for review, asking only for what’s needed', () => {
  const { db, acc, send, purchases } = setup();
  const unknownCard = send({ id: 'u1', amount: '£8.00', merchant: 'Bakery', card: 'Northbank Visa' }).results[0];
  assert.deepEqual(unknownCard.needs, ['card']);
  const abroad = send({ id: 'u2', amount: '12,00 €', merchant: 'Café de Flore', card: 'Crest Gold' }).results[0];
  assert.deepEqual(abroad.needs, ['pounds']);
  const blank = send({ id: 'u3', amount: '', merchant: '', card: 'Crest Gold' }).results[0];
  assert.deepEqual(blank.needs, ['amount', 'merchant']);
  assert.equal(purchases().length, 0, 'nothing counts until it’s complete');
  assert.equal(listCaptures(db).review, 3);

  mapCard(db, 'Northbank Visa', acc('Northbank Credit Card'));
  assert.equal(captureView(db, unknownCard.captureId).state, 'awaiting', 'mapping the card adds what was waiting for it');
  const done = completeCapture(db, abroad.captureId, { amount: 1046 });
  assert.equal(done.state, 'awaiting');
  assert.equal(done.amount, 1046);
  assert.equal(done.originalAmount, '12,00 €');
  assert.throws(() => completeCapture(db, abroad.captureId, { amount: 1 }), /already in your transactions/);
});

test('a test from the Shortcut is noted but adds nothing', () => {
  const { db, send, purchases } = setup();
  const r = send({ id: 'x', amount: '', merchant: '', card: '' });
  assert.equal(r.results[0].state, 'test');
  assert.equal(send({ batch: '' }).results[0].state, 'test', 'an empty waiting file, run by hand, is a test too');
  assert.match(r.message, /Test received/);
  assert.equal(purchases().length, 0);
  assert.ok(listCaptures(db).lastTest);
});

test('the Shortcut’s key: send-only, revocable, and it works while Coil is locked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const dbFile = path.join(dir, 'finance.db');
  const seed = openDb(dbFile);
  const { key, id } = createKey(seed, 'iPhone');
  assert.equal(keyFromHeader(seed, `Bearer ${key}`), id);
  assert.equal(keyFromHeader(seed, 'Bearer coilcap_wrong'), null);
  assert.ok(!JSON.stringify(seed.prepare('SELECT * FROM capture_keys').all()).includes(key), 'only a hash is kept');
  seed.close();

  const app = await startServer({ dbFile, backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  const call = (p: string, body: unknown, auth?: string) =>
    fetch(`${app.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body) });
  // Lock Coil with a passcode: the key still sends, and opens nothing else.
  const set = await call('/api/lock/passcode', { passcode: '2468' });
  assert.equal(set.status, 200);
  const sent = await call('/api/capture', { id: 'k1', amount: '£5.00', merchant: 'Kiosk', card: 'Crest Gold' }, `Bearer ${key}`);
  assert.equal(sent.status, 200);
  assert.equal((await sent.json()).ok, true);
  const again = await call('/api/capture', { id: 'k1', amount: '£5.00', merchant: 'Kiosk', card: 'Crest Gold' }, `Bearer ${key}`);
  assert.equal((await again.json()).results[0].repeat, true);
  assert.equal((await fetch(`${app.url}/api/transactions`, { headers: { Authorization: `Bearer ${key}` } })).status, 401, 'the key opens nothing else');
  assert.equal((await call('/api/capture', { id: 'k2' })).status, 401, 'no key, no capture');
  await app.close();

  const db = openDb(dbFile);
  revokeKey(db, id);
  assert.equal(keyFromHeader(db, `Bearer ${key}`), null, 'revoked');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
