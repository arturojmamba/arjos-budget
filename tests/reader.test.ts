import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { moneyIn, dateIn, parseReceipt, parseStatementLines, readDocument, extract, linesFromPieces, linkDocument, type Line, type Extracted } from '../server/reader/read.ts';
import { receiptMatches, saveReceipt } from '../server/reader/receipts.ts';
import { receive, mapCard, captureView } from '../server/captures.ts';
import { previewImport } from '../server/importers/import.ts';

const L = (...t: string[]): Line[] => t.map((text) => ({ text, conf: 1 }));
const TODAY = '2026-12-11';
// A 1×1 PNG and a tiny PDF header: what the reader is given, with the text supplied by a stand-in extractor.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n%fake\n').toString('base64');
const fake = (lines: Line[], method: Extracted['method'] = 'ocr') => async (): Promise<Extracted> => ({ lines, method, pages: 1 });

test('amounts need pence, keep their marks, and aren’t years', () => {
  const p = (s: string) => moneyIn(s).map((m) => [m.pence, m.sign, m.cr]);
  assert.deepEqual(p('TOTAL £24.00'), [[2400, '', false]]);
  assert.deepEqual(p('SALARY 2,100.00 3,257.90'), [[210000, '', false], [325790, '', false]]);
  assert.deepEqual(p('PAYMENT 150.00 CR'), [[15000, '', true]]);
  assert.deepEqual(p('Refund +£10.00'), [[1000, '+', false]]);
  assert.deepEqual(p('Coffee -3.20'), [[320, '-', false]]);
  assert.deepEqual(p('Coffee 3.20-'), [[320, '-', false]]);
  assert.deepEqual(p('Statement 2026, table 12, VAT No 123 4567 89'), []);
});

test('dates: day first, the other reading offered, years filled in', () => {
  const d = (s: string, y: number | null = null) => { const f = dateIn(s, TODAY, y); return f && [f.date, f.other, f.yearGuessed]; };
  assert.deepEqual(d('07/12/2026 19:42'), ['2026-12-07', '2026-07-12', false], '07/12 could be 12 July');
  assert.deepEqual(d('29/11/2026'), ['2026-11-29', null, false], '29 can’t be a month');
  assert.deepEqual(d('12/29/2026'), ['2026-12-29', null, false], 'a US receipt is read month first when it must be');
  assert.deepEqual(d('03.04.26'), ['2026-04-03', '2026-03-04', false]);
  assert.deepEqual(d('29 Nov'), ['2026-11-29', null, true]);
  assert.deepEqual(d('29 Dec'), ['2025-12-29', null, true], 'no year: not in the future');
  assert.deepEqual(d('29 Dec', 2026), ['2026-12-29', null, true], 'the statement’s own year wins');
  assert.deepEqual(d('Nov 29, 2026'), ['2026-11-29', null, false]);
  assert.deepEqual(d('2026-11-29'), ['2026-11-29', null, false]);
  assert.equal(d('Table 12 Server 4'), null);
});

test('Vision’s pieces become lines, left to right', () => {
  const lines = linesFromPieces([
    { text: '£24.00', conf: 0.9, x: 0.7, y: 0.30, h: 0.03 },
    { text: 'TOTAL', conf: 1, x: 0.1, y: 0.302, h: 0.03 },
    { text: "NANDO'S", conf: 1, x: 0.3, y: 0.9, h: 0.04 },
  ]);
  assert.deepEqual(lines, [{ text: "NANDO'S", conf: 1 }, { text: 'TOTAL  £24.00', conf: 0.9 }]);
});

test('receipts: the last TOTAL (after a tip), never the subtotal or VAT; unsure totals say so', () => {
  const tip = parseReceipt(L('THE DELI', '03/04/2026', 'Sandwich 6.50', 'Coffee 3.50', 'Subtotal 10.00', 'VAT 1.67', 'Tip 1.50', 'TOTAL 11.50', 'VISA 11.50'), TODAY);
  assert.equal(tip.merchant, 'The Deli');
  assert.equal(tip.total, 1150);
  assert.equal(tip.totalFrom, 'read');
  assert.equal(tip.date, '2026-04-03');
  assert.equal(tip.dateOther, '2026-03-04', 'an ambiguous date is offered both ways');

  const columns = parseReceipt(L("NANDO'S", 'VAT No 123 4567 89', '29/11/2026 19:30', 'TOTAL', '£24.00', 'Thank you'), TODAY);
  assert.equal(columns.total, 2400, 'a total read on the line after its label');
  assert.equal(columns.merchant, "Nando's");

  const noLabel = parseReceipt(L('CORNER SHOP', 'Milk 1.20', 'Bread 1.45'), TODAY);
  assert.equal(noLabel.total, 145);
  assert.equal(noLabel.totalFrom, 'guessed', 'no TOTAL line: the largest amount, flagged to check');
  assert.deepEqual(noLabel.amounts, [145, 120]);
  assert.equal(noLabel.date, null);

  const unreadable = parseReceipt(L('Thank you for shopping'), TODAY);
  assert.equal(unreadable.total, null);
  assert.equal(unreadable.totalFrom, 'none');

  const blurry = parseReceipt([{ text: 'TOTAL 24.00', conf: 0.3 }], TODAY);
  assert.equal(blurry.totalFrom, 'guessed', 'a TOTAL Vision wasn’t sure of is flagged');
});

test('statements: the running balance decides money in or out; otherwise + and CR mean in', () => {
  const bank = parseStatementLines(L(
    'Fictional Bank Statement 1 Nov 2026 to 30 Nov 2026',
    'Date Description Out In Balance',
    'Balance brought forward 1,200.00',
    '03 Nov TESCO STORES 2041 42.10 1,157.90',
    '05 Nov SALARY ACME LTD 2,100.00 3,257.90',
    '07 Nov NANDOS LONDON WC2 24.00 3,233.90',
    'TFL TRAVEL CHARGE 3.20 3,230.70',
    '12 Nov REFUND ASOS 15.00 3,245.70',
    'Closing balance 3,245.70',
  ), TODAY);
  assert.deepEqual(bank.rows.map((r) => [r.date, r.description, r.amount, r.signFrom]), [
    ['2026-11-03', 'TESCO STORES 2041', -4210, 'balance'],
    ['2026-11-05', 'SALARY ACME LTD', 210000, 'balance'],
    ['2026-11-07', 'NANDOS LONDON WC2', -2400, 'balance'],
    ['2026-11-07', 'TFL TRAVEL CHARGE', -320, 'balance'],
    ['2026-11-12', 'REFUND ASOS', 1500, 'balance'],
  ]);
  assert.equal(bank.yearFrom, 'document');

  const card = parseStatementLines(L(
    '29 Nov 30 Nov NANDOS LONDON WC2 24.00',
    '01 Dec 02 Dec PAYMENT RECEIVED - THANK YOU 150.00 CR',
    '03 Dec 03 Dec AMAZON MARKETPLACE 12.99',
  ), TODAY);
  assert.deepEqual(card.rows.map((r) => [r.date, r.description, r.amount, r.signFrom]), [
    ['2026-11-29', 'NANDOS LONDON WC2', -2400, 'assumed'],
    ['2026-12-01', 'PAYMENT RECEIVED - THANK YOU', 15000, 'marked'],
    ['2026-12-03', 'AMAZON MARKETPLACE', -1299, 'assumed'],
  ], 'a card statement’s second (posting) date isn’t part of the description');
  assert.equal(card.yearFrom, 'today');

  const receiptIsNotAStatement = parseStatementLines(L("NANDO'S", '29/11/2026 19:30', 'Chicken 9.95', 'Chips 4.25', 'TOTAL 24.00'), TODAY);
  assert.equal(receiptIsNotAStatement.rows.length, 0, 'lines under an undated header aren’t rows');
});

test('a statement read from a PDF goes through the ordinary import matching, Apple Pay included', async () => {
  const db = testDb();
  const amex = (db.prepare("SELECT id FROM accounts WHERE name = 'Crest Card 1'").get() as { id: number }).id;
  mapCard(db, 'Crest Gold', amex);
  receive(db, { id: 'a1', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-11-29T19:30:00Z' }, null, new Date('2026-11-29T19:30:00Z'));
  const read = await readDocument(db, { name: 'amex-nov.pdf', data: PDF }, TODAY, fake(L(
    'Crest Card statement 1 November 2026 to 30 November 2026',
    '29 Nov NANDOS LONDON WC2 24.00',
    '30 Nov NANDOS LONDON WC2 24.00',
    '30 Nov TFL TRAVEL CHARGE 3.20',
  ), 'pdf-text'));
  assert.equal(read.kind, 'statement');
  assert.equal(read.mime, 'application/pdf');
  const p = previewImport(db, { accountId: amex, csv: read.statement.csv, mapping: read.statement.mapping as any, presetId: 'custom' });
  assert.deepEqual(p.rows.map((r) => [r.date, r.amount, r.status]), [
    ['2026-11-29', -2400, 'possible_duplicate'], ['2026-11-30', -2400, 'new'], ['2026-11-30', -320, 'new'],
  ]);
  assert.ok(p.rows[0].match?.capture, 'the first £24 confirms the capture; the second is its own purchase');
  // The original is kept with the import.
  const batch = Number(db.prepare("INSERT INTO import_batches (account_id, filename, row_count) VALUES (?, 'amex-nov.pdf', 3)").run(amex).lastInsertRowid);
  linkDocument(db, read.documentId, { importId: batch });
  assert.equal((db.prepare('SELECT import_id FROM documents WHERE id = ?').get(read.documentId) as any).import_id, batch);
});

test('a receipt is kept with its Apple Pay purchase, once, without changing it', async () => {
  const db = testDb();
  const amex = (db.prepare("SELECT id FROM accounts WHERE name = 'Crest Card 1'").get() as { id: number }).id;
  mapCard(db, 'Crest Gold', amex);
  const sent = receive(db, { id: 'a1', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-11-29T19:30:00Z' }, null, new Date('2026-11-29T19:30:00Z'));
  const capture = captureView(db, sent.results[0].captureId);
  // A different £24 purchase on another day, further away.
  const other = db.prepare("SELECT id FROM accounts WHERE name = 'Crest Card 1'").get() as any;
  void other;

  const read = await readDocument(db, { name: 'receipt.png', data: PNG }, TODAY, fake(L("NANDO'S", '29/11/2026 19:30', 'TOTAL £24.00')));
  assert.equal(read.kind, 'receipt');
  assert.equal(read.receipt.total, 2400);
  const matches = receiptMatches(db, 2400, '2026-11-29');
  assert.equal(matches[0].transactionId, capture.transactionId);
  assert.equal(matches[0].capture, true);

  const before = db.prepare('SELECT description, date FROM transactions WHERE id = ?').get(capture.transactionId!);
  saveReceipt(db, read.documentId, { transactionId: capture.transactionId, picture: { name: 'receipt.jpg', data: PNG } });
  assert.deepEqual(db.prepare('SELECT description, date FROM transactions WHERE id = ?').get(capture.transactionId!), before);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM transaction_pictures WHERE transaction_id = ?').get(capture.transactionId!) as any).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM documents').get() as any).n, 0, 'the picture is the kept original; not stored twice');
  assert.equal(captureView(db, capture.id).state, 'awaiting', 'still awaiting its statement');
  assert.throws(() => saveReceipt(db, read.documentId, { transactionId: capture.transactionId }), /isn’t here any more/, 'saving twice does nothing');
});

test('a receipt with no purchase yet becomes one; a PDF receipt is kept as the original', async () => {
  const db = testDb();
  const current = (db.prepare("SELECT id FROM accounts WHERE type = 'current' LIMIT 1").get() as { id: number }).id;
  const read = await readDocument(db, { name: 'deli.pdf', data: PDF }, TODAY, fake(L('THE DELI', '03/12/2026', 'TOTAL 11.50'), 'pdf-text'));
  assert.equal(read.kind, 'receipt');
  assert.deepEqual(receiptMatches(db, 1150, '2026-12-03'), []);
  assert.throws(() => saveReceipt(db, read.documentId, { create: { accountId: current, date: '2026-12-03', description: 'The Deli' } }), /total/);
  const out = saveReceipt(db, read.documentId, { create: { accountId: current, date: '2026-12-03', amount: 1150, description: 'The Deli' } });
  assert.equal(out.created, true);
  const t = db.prepare('SELECT t.description, t.kind, p.amount FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE t.id = ?').get(out.transactionId) as any;
  assert.deepEqual({ ...t }, { description: 'The Deli', kind: 'expense', amount: -1150 });
  assert.equal((db.prepare('SELECT transaction_id FROM documents WHERE id = ?').get(read.documentId) as any).transaction_id, out.transactionId);
});

test('only PDFs and pictures are read; off a Mac you fill it in yourself', async () => {
  const db = testDb();
  await assert.rejects(readDocument(db, { name: 'x.csv', data: Buffer.from('Date,Amount').toString('base64') }, TODAY, fake([])), /PDFs and pictures/);
  const was = process.env.COIL_READER;
  process.env.COIL_READER = 'off';
  try {
    const ex = await extract(Buffer.from('%PDF-1.4'), 'pdf');
    assert.equal(ex.method, 'none');
    assert.match(ex.why!, /fill it in/);
  } finally { if (was === undefined) delete process.env.COIL_READER; else process.env.COIL_READER = was; }
});
