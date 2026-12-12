/**
 * Sprint 4: where each category came from is recorded on every path that sets one, kept when nothing about the
 * category changes, and "Why this category?" says only what's stored (docs/specs/rules.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testDb } from './fixtures.ts';
import { createTransaction, updateTransaction, simpleToPostings, splitOff, makeTransfer, undoImportBatch, BY_YOU, type CategoryOrigin } from '../server/ledger.ts';
import { createRule, bulkCategorise, deleteCategory } from '../server/admin.ts';
import { categorise, loadRules, suggest } from '../server/importers/categorise.ts';
import { smartCategory } from '../server/importers/smart.ts';
import { previewImport, commitImport } from '../server/importers/import.ts';
import { receive, mapCard, captureView } from '../server/captures.ts';
import { setOwed, linkPayback } from '../server/owed.ts';
import { createRecurring, setPayment } from '../server/recurring.ts';
import { whyCategory } from '../server/rulepast.ts';
import { startServer } from '../server/start.ts';
import { openDb } from '../server/db.ts';

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(n) as { id: number }).id;
  const card = acc('Crest Card 1');
  const buy = (date: string, description: string, category: string | null, origin: CategoryOrigin | null = null, amount = 1000) =>
    createTransaction(db, { ...simpleToPostings({ kind: 'expense', date, description, accountId: card, categoryId: category ? cat(category) : null, amount }),
      postings: [{ accountId: card, amount: -amount, categoryId: category ? cat(category) : null, origin }] });
  const source = (txnId: number) => db.prepare('SELECT category_source AS s, category_rule_id AS r, category_basis AS b FROM postings WHERE transaction_id = ? ORDER BY id').get(txnId) as
    { s: string | null; r: number | null; b: string | null };
  const importCsv = (rows: string[], edit?: (r: any) => any) => {
    const csv = `Date,Description,Amount\n${rows.join('\n')}\n`;
    const p = previewImport(db, { accountId: card, csv, presetId: 'amex' });
    const commitRows = p.rows.filter((x) => x.status !== 'error').map((x) => ({
      index: x.index, date: x.date!, description: x.description, bankDescription: x.bankDescription, amount: x.amount!, hash: x.hash!, action: x.action, kind: x.kind,
      categoryId: x.categoryId, transferAccountId: x.transferAccountId, matchTransactionId: x.match?.transactionId ?? null, matchPostingId: x.match?.postingId ?? null, status: x.status }));
    const r = commitImport(db, { accountId: card, filename: 's.csv', presetId: 'amex', rows: edit ? commitRows.map(edit) : commitRows });
    return { preview: p, result: r };
  };
  const byDescription = (d: string) => (db.prepare('SELECT id FROM transactions WHERE description = ? ORDER BY id DESC').get(d) as { id: number }).id;
  return { db, acc, cat, card, buy, source, importCsv, byDescription };
}

test('a statement import records where each category came from: a rule, how the place was filed before, the merchant list, or you', () => {
  const { db, cat, buy, source, importCsv, byDescription } = setup();
  const rule = createRule(db, { pattern: 'lumen', categoryId: cat('Eating Out') });
  const earlier = buy('2026-10-01', 'HARBOUR FLOWERS', 'Shopping', BY_YOU);
  importCsv(['05/11/2026,CAFE LUMEN 22,4.50', '06/11/2026,HARBOUR FLOWERS,12.00', '07/11/2026,GREGGS 0123,3.10', '08/11/2026,ZQX LTD,9.99', '09/11/2026,ODD PLACE,7.00'],
    (r) => (r.bankDescription.startsWith('ODD PLACE') ? { ...r, categoryId: cat('Travel') } : r));

  const lumen = source(byDescription('CAFE LUMEN 22'));
  assert.equal(lumen.s, 'rule');
  assert.equal(lumen.r, rule);
  assert.deepEqual(JSON.parse(lumen.b!), { pattern: 'lumen', matchType: 'contains' });

  const flowers = source(byDescription('HARBOUR FLOWERS'));
  assert.equal(flowers.s, 'history');
  assert.equal(JSON.parse(flowers.b!).transactionId, earlier);

  const greggs = source(byDescription('GREGGS 0123'));
  assert.equal(greggs.s, 'smart');
  assert.equal(JSON.parse(greggs.b!).matched, 'greggs');

  assert.equal(source(byDescription('ZQX LTD')).s, null, 'no category: nothing recorded');
  assert.equal(source(byDescription('ODD PLACE')).s, 'you', 'a category you chose in the preview is yours');
});

test('rows in one import are judged before any is added, so one row is never "how it was filed before" for the next', () => {
  const { cat, source, importCsv, byDescription, db } = setup();
  importCsv(['05/11/2026,NEW FLORIST,4.50', '06/11/2026,NEW FLORIST,5.00'], (r) => ({ ...r, categoryId: cat('Shopping') }));
  const both = db.prepare("SELECT p.category_source AS s FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE t.description = 'NEW FLORIST'").all() as { s: string }[];
  assert.deepEqual(both.map((x) => x.s), ['you', 'you']);
  assert.ok(byDescription('NEW FLORIST'));
});

test('Apple Pay records its source; the shared categorise() picks what the capture path always picked', () => {
  const { db, cat, card, source } = setup();
  mapCard(db, 'Crest Gold', card);
  const r = receive(db, { id: 'c1', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-12-05T19:30:00Z' }, null, new Date('2026-12-05T19:30:00Z'));
  const txn = captureView(db, r.results[0].captureId).transactionId!;
  assert.equal(source(txn).s, 'smart');
  assert.equal(captureView(db, r.results[0].captureId).categoryName, 'Eating Out');

  // The old capture path, written out: rule or history (not a transfer, the right kind), else the merchant list.
  createRule(db, { pattern: 'kiosk', categoryId: cat('Groceries') });
  createRule(db, { pattern: 'payroll', categoryId: cat('Salary') });
  const rules = loadRules(db);
  for (const [description, amount] of [['KIOSK 12', -500], ['PAYROLL LTD', -500], ['PAYROLL LTD', 500], ['PRET A MANGER', -400], ['NOBODY', -100], ['TESCO STORES', 300]] as const) {
    const income = amount > 0 && description === 'PAYROLL LTD';
    const s = suggest(db, rules, card, description, amount);
    let old = s.kind === 'transfer' || (income && s.kind !== 'income') || (!income && s.kind === 'income') ? null : s.categoryId;
    if (!old) { const sm = smartCategory(db, description, amount); old = sm && (income ? sm.kind === 'income' : sm.kind === 'expense') ? sm.categoryId : null; }
    const now = categorise(db, rules, { accountId: card, description, amount }, { only: income ? 'income' : 'expense' });
    assert.equal(now.categoryId, old, description);
  }
});

test('editing only the notes, date or amount keeps where the category came from; changing it makes it yours', () => {
  const { db, cat, card, buy, source } = setup();
  const rule = createRule(db, { pattern: 'lumen', categoryId: cat('Eating Out') });
  const id = buy('2026-11-03', 'CAFE LUMEN', 'Eating Out', { source: 'rule', ruleId: rule, basis: { pattern: 'lumen', matchType: 'contains' } });
  const edit = (categoryId: number, amount = 1000) => updateTransaction(db, id, { ...simpleToPostings({ kind: 'expense', date: '2026-11-04', description: 'CAFE LUMEN', accountId: card, categoryId, amount, notes: 'with Sam' }) });
  edit(cat('Eating Out'), 1250);
  assert.equal(source(id).s, 'rule');
  assert.equal(source(id).r, rule);
  edit(cat('Groceries'));
  assert.equal(source(id).s, 'you');
});

test('bulk edit and moving a deleted category record you; a split part keeps its source', () => {
  const { db, cat, buy, source } = setup();
  const a = buy('2026-11-03', 'GREGGS', 'Eating Out', { source: 'smart', basis: { matched: 'greggs' } });
  const b = buy('2026-11-04', 'BOOK SHOP', 'Education', { source: 'smart', basis: { matched: 'book' } });
  bulkCategorise(db, [a], cat('Groceries'));
  assert.equal(source(a).s, 'you');
  deleteCategory(db, cat('Education'), cat('Shopping'));
  assert.equal(source(b).s, 'you');
  assert.deepEqual(JSON.parse(source(b).b!), { movedFrom: 'Education' });
  const why = whyCategory(db, b)[0];
  assert.equal(why.movedFrom, 'Education');

  const c = buy('2026-11-05', 'PRET', 'Eating Out', { source: 'smart', basis: { matched: 'pret' } }, 2000);
  const part = splitOff(db, c, 500);
  assert.equal(source(part).s, 'smart');
});

test('a pay-back follows its payment; a bill recorded as paid gets the bill category; why says so', () => {
  const { db, cat, acc, card, buy, source } = setup();
  const meal = buy('2026-11-03', 'DINNER', 'Eating Out', BY_YOU, 6000);
  setOwed(db, meal, [{ name: 'Sam', amount: 3000 }] as any);
  const owedId = (db.prepare('SELECT id FROM owed WHERE transaction_id = ?').get(meal) as { id: number }).id;
  const back = createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-11-05', description: 'SAM', accountId: acc('Northbank Current'), amount: 3000 }));
  linkPayback(db, owedId, back);
  assert.equal(source(back).s, 'payback');
  assert.deepEqual(whyCategory(db, back).map((w) => [w.source, w.payback?.forDescription]), [['payback', 'DINNER']]);

  const bill = createRecurring(db, { name: 'Gym', type: 'bill', amount: 3500, frequency: 'monthly', startDate: '2026-11-01', accountId: card, categoryId: cat('Health & Fitness') } as any);
  setPayment(db, bill, { dueDate: '2026-11-01', status: 'paid', record: { amount: 3500, date: '2026-11-01' } } as any);
  const paid = (db.prepare("SELECT id FROM transactions WHERE description = 'Gym'").get() as { id: number }).id;
  assert.equal(source(paid).s, 'bill');
  assert.equal(whyCategory(db, paid)[0].bill?.name, 'Gym');
});

test('undoing an import that made a transfer puts the category and its source back', () => {
  const { db, cat, acc, card, source } = setup();
  const current = acc('Northbank Current');
  const paid = createTransaction(db, { date: '2026-11-10', description: 'CREST CARD PAYMENT', kind: 'expense',
    postings: [{ accountId: current, amount: -5000, categoryId: cat('Miscellaneous'), origin: { source: 'smart', basis: { matched: 'card' } } }] });
  const batchId = Number(db.prepare('INSERT INTO import_batches (account_id, filename) VALUES (?, ?)').run(card, 's.csv').lastInsertRowid);
  makeTransfer(db, paid, { accountId: card }, { batchId });
  assert.equal(source(paid).s, null, 'a transfer has no category, so no source');
  undoImportBatch(db, batchId);
  assert.equal(source(paid).s, 'smart');
  assert.equal(JSON.parse(source(paid).b!).matched, 'card');
});

test('hand entry over HTTP is yours; a client can\'t set where a category came from, and why is on the transaction', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-why-'));
  const dbFile = path.join(dir, 'finance.db');
  const seed = openDb(dbFile);
  const card = (seed.prepare("SELECT id FROM accounts WHERE type = 'credit_card' LIMIT 1").get() as { id: number }).id;
  const eat = (seed.prepare("SELECT id FROM categories WHERE name = 'Eating Out'").get() as { id: number }).id;
  seed.close();
  const app = await startServer({ dbFile, backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  try {
    const call = (method: string, p: string, body?: unknown) =>
      fetch(`${app.url}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
    const { id } = await call('POST', '/api/transactions', { kind: 'expense', date: '2026-11-03', description: 'GREGGS', accountId: card, amount: 300, categoryId: eat });
    let t = await call('GET', `/api/transactions/${id}`);
    assert.deepEqual(t.categoryWhy.map((w: any) => w.source), ['you'], 'even though Coil would have suggested it');
    await call('PUT', `/api/transactions/${id}`, { date: '2026-11-03', description: 'GREGGS', kind: 'expense',
      postings: [{ accountId: card, amount: -300, categoryId: eat, origin: { source: 'rule', ruleId: 99, basis: { pattern: 'forged' } } }] });
    t = await call('GET', `/api/transactions/${id}`);
    assert.deepEqual(t.categoryWhy.map((w: any) => [w.source, w.rule]), [['you', undefined]]);
  } finally {
    await app.close();
  }
});

test('a category from before Coil kept track says nothing it can\'t support', () => {
  const { db, buy } = setup();
  const id = buy('2026-10-01', 'OLD THING', 'Shopping', null);
  assert.deepEqual(whyCategory(db, id), [{ postingId: (db.prepare('SELECT id FROM postings WHERE transaction_id = ?').get(id) as { id: number }).id, categoryName: 'Shopping', source: null }]);
});
