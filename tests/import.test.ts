import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, updateTransaction, simpleToPostings } from '../server/ledger.ts';
import { previewImport, commitImport, undoImport, listSkipped, restoreSkipped, dismissSkipped } from '../server/importers/import.ts';
import { parseCsv, parseHtmlTable } from '../server/importers/csv.ts';
import { listAccounts, listTransactions } from '../server/queries.ts';
import { figures } from '../server/monthfigures.ts';

/** A month's income and spending, from the month-figures module. */
const monthTotals = (db: Parameters<typeof figures>[0], m: string) => { const f = figures(db, m); return { income: f.income, spending: f.spending }; };

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2025-12-31'");
  const acc = (name: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(name) as { id: number }).id;
  const cat = (name: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(name) as { id: number }).id;
  return { db, acc, cat };
}

/** Real bank export layouts (Lloyds current account, Amex) with made-up rows. */
const LLOYDS_FORMAT = `Transaction Date,Transaction Type,Sort Code,Account Number,Transaction Description,Debit Amount,Credit Amount,Balance
05/11/2026,DEB,'11-22-33,12345678,BASKETCO STORES 3297,23.45,,2476.55
05/11/2026,DEB,'11-22-33,12345678,CAFE LUMEN,3.20,,2500.00
05/11/2026,DEB,'11-22-33,12345678,CAFE LUMEN,3.20,,2503.20
03/11/2026,DD,'11-22-33,12345678,CREST CARD,120.00,,2506.40
31/10/2026,BGC,'11-22-33,12345678,ACME LTD SALARY,,2626.40,2626.40
`;

const AMEX_FORMAT = `Date,Description,Amount
04/11/2026,PAYMENT RECEIVED - THANK YOU,-120.00
02/11/2026,"MARKETFIELD S/MKTS, LONDON",45.10
01/11/2026,STREAMIX.COM,9.99
`;

const commitAll = (db: any, accountId: number, preview: any, overrides: Record<number, any> = {}) =>
  commitImport(db, {
    accountId,
    filename: 'test.csv',
    presetId: preview.presetId,
    anchor: preview.anchor,
    rows: preview.rows
      .filter((r: any) => r.status !== 'error')
      .map((r: any) => ({
        index: r.index, date: r.date, description: r.description, bankDescription: r.bankDescription, amount: r.amount, hash: r.hash,
        action: r.action, kind: r.kind, categoryId: r.categoryId, transferAccountId: r.transferAccountId,
        matchTransactionId: r.match?.transactionId, matchPostingId: r.match?.postingId, ...overrides[r.index],
      })),
  });

test('csv parser handles quotes, embedded commas and BOM', () => {
  const rows = parseCsv('﻿a,b,c\r\n1,"x, ""y""",3\r\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', 'x, "y"', '3']]);
});

test('detects the Lloyds and Amex CSV formats with correct signs', () => {
  const { db, acc } = setup();
  const l = previewImport(db, { accountId: acc('Northbank Current'), csv: LLOYDS_FORMAT });
  assert.equal(l.presetId, 'lloyds_current');
  assert.equal(l.rows[0].amount, -2345);
  assert.equal(l.rows[4].amount, 262640);
  assert.deepEqual(l.anchor, { date: '2026-11-05', balance: 247655 });

  const a = previewImport(db, { accountId: acc('Crest Card 1'), csv: AMEX_FORMAT });
  assert.equal(a.presetId, 'amex');
  assert.equal(a.rows[1].amount, -4510, 'purchase reduces (increases debt on) the card');
  assert.equal(a.rows[0].amount, 12000, 'payment reduces debt');
  assert.equal(a.rows[1].description, 'MARKETFIELD S/MKTS, LONDON');
});

/** Santander's Midata export layout with made-up rows: semicolons, £ inside signed amounts, a footer line. */
const SANTANDER_MIDATA = `Date;Type;Merchant/Description;Debit/Credit;Balance;
04/11/2026;CARD PAYMENT;CARD PAYMENT TO BASKETCO STORES ON 03-11-2026;-£23.45;+£1176.55;
02/11/2026;DD;DIRECT DEBIT PAYMENT TO CREST CARD REF 0001, MANDATE NO 0002;-£300.00;+£1200.00;
31/10/2026;BANK GIRO CREDIT;ACME LTD SALARY;+£1,500.00;+£1500.00;

Arranged overdraft limit;02/12/2026;+£0.00;
`;

test('reads Santander Midata exports, including £ from a Latin-1 file', () => {
  const { db, acc } = setup();
  const id = acc('Northbank Current');
  // As decoded properly (Windows-1252) and as a UTF-8 reader mangles it (£ becomes U+FFFD).
  for (const csv of [SANTANDER_MIDATA, SANTANDER_MIDATA.replaceAll('£', '�')]) {
    const p = previewImport(db, { accountId: id, csv });
    assert.equal(p.presetId, 'santander_midata');
    assert.equal(p.rows.length, 3, 'the overdraft-limit footer is not a transaction');
    assert.equal(p.summary.error, 0);
    assert.deepEqual(p.rows.map((r) => r.amount), [-2345, -30000, 150000]);
    assert.equal(p.rows[2].date, '2026-10-31');
    assert.match(p.rows[1].bankDescription, /\| DD$/);
    assert.deepEqual(p.anchor, { date: '2026-11-04', balance: 117655 });
  }
});

/** Santander's "Excel" download, which is really an HTML table, with made-up rows. */
const td = (text: string) => `<td id="TDListadoBorderBottom"><font id="CuerpoDetalle">${text}</font></td>`;
const santanderRow = (date: string, desc: string, inn: string, out: string, bal: string, cur = '') =>
  `<tr style="height:30pt"><td id="TDSeparadorInicial" />${td(date)}<td id="TDListadoBorderBottom" />${td(desc)}<td id="TDListadoBorderBottom" />` +
  `<td id="CuerpoDetalle">${inn ? `<font id="CuerpoDetalle"> ${inn}</font>` : '<font id="CuerpoDetalle" />'}</td>` +
  `<td id="CuerpoDetalle">${out ? `<font id="CuerpoDetalle"> ${out}</font>` : '<font id="CuerpoDetalle" />'}</td>` +
  `<td id="CuerpoDetalle"><font id="CuerpoDetalle"> ${bal}</font></td><td id="CuerpoDetalleDoble">${cur ? `<font id="CuerpoDetalle">${cur}</font>` : '<font id="CuerpoDetalle" />'}</td></tr>`;
const santanderXls = (rows: string[]) => `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><style type="text/css">#CuerpoDetalle {font-size:10pt}</style></head><body><table>
<tr><td id="CabeceraTitulo">Transactions</td></tr>
<tr><td>Account name 0000:</td><td>01/10/2026 to 04/11/2026</td></tr>
<tr><td /></tr>
<tr style="height:31.5pt"><td /><td id="TDSubTituloBorderBotton">Date</td><td /><td id="TDSubTituloBorderBotton">Description</td><td /><td id="TDSubTituloBorderBotton">Money in</td><td id="TDSubTituloBorderBotton">Money Out</td><td id="TDSubTituloBorderBotton"> Balance</td></tr>
<tr><td /></tr>
${rows.join('\n')}
<tr><td /></tr>
</table></body></html>`;
const SANTANDER_XLS = santanderXls([
  santanderRow('04/11/2026', 'CARD PAYMENT TO BASKETCO STORES &amp; CAFE', '', '£23.45', '£1,176.55'),
  santanderRow('02/11/2026', 'DIRECT DEBIT PAYMENT TO CREST CARD', '', '£300.00', '£1,200.00', 'GBP'),
  santanderRow('31/10/2026', 'ACME LTD SALARY', '£1,500.00', '', '£1,500.00', 'GBP'),
]);

test("reads Santander's Excel download, which is an HTML table", () => {
  const { db, acc } = setup();
  const p = previewImport(db, { accountId: acc('Northbank Current'), csv: SANTANDER_XLS });
  assert.equal(p.presetId, 'santander_xls');
  assert.equal(p.summary.error, 0);
  assert.deepEqual(p.rows.map((r) => r.amount), [-2345, -30000, 150000]);
  assert.equal(p.rows[0].description, 'CARD PAYMENT TO BASKETCO STORES & CAFE');
  assert.equal(p.rows[2].date, '2026-10-31');
  assert.deepEqual(p.anchor, { date: '2026-11-04', balance: 117655 });
});

test('the same statement from a different download is not imported twice', () => {
  const { db, acc } = setup();
  const id = acc('Northbank Current');
  // Two genuine £5.00 payments on the same day, plus a row only the later download has.
  const csv = `Date;Type;Merchant/Description;Debit/Credit;Balance;
02/11/2026;PAYMENTS;CAFE LUMEN;-£5.00;+£990.00;
02/11/2026;PAYMENTS;BAKERY ROW;-£5.00;+£995.00;
01/11/2026;BANK GIRO CREDIT;ACME LTD SALARY;+£1000.00;+£1000.00;
`;
  const first = previewImport(db, { accountId: id, csv });
  assert.equal(commitAll(db, id, first).created, 3);
  const xls = santanderXls([
    santanderRow('03/11/2026', 'NEW SHOP', '', '£12.00', '£978.00'),
    santanderRow('02/11/2026', 'CARD PAYMENT TO CAFE LUMEN', '', '£5.00', '£990.00'),
    santanderRow('02/11/2026', 'CARD PAYMENT TO BAKERY ROW', '', '£5.00', '£995.00'),
    santanderRow('01/11/2026', 'BANK GIRO CREDIT ACME LTD SALARY', '£1,000.00', '', '£1,000.00'),
  ]);
  const again = previewImport(db, { accountId: id, csv: xls });
  assert.deepEqual(again.rows.map((r) => [r.description, r.status]), [
    ['NEW SHOP', 'new'],
    ['CARD PAYMENT TO CAFE LUMEN', 'duplicate'],
    ['CARD PAYMENT TO BAKERY ROW', 'duplicate'],
    ['BANK GIRO CREDIT ACME LTD SALARY', 'duplicate'],
  ]);
});

test('HTML tables keep empty and self-closing cells so columns line up', () => {
  assert.deepEqual(parseHtmlTable('<table><tr><td /><td>a</td><td></td><td>b&nbsp;c</td></tr><tr><td/></tr><tr><th>x</th><td>&#163;1</td></tr></table>'),
    [['', 'a', '', 'b c'], ['x', '£1']]);
});

test('a single Debit/Credit column is not read as both money out and money in', () => {
  const { db, acc } = setup();
  const csv = `Date;Description;Debit/Credit\n04/11/2026;Coffee;-3.20\n03/11/2026;Refund;+5.00\n`;
  const p = previewImport(db, { accountId: acc('Northbank Current'), csv });
  assert.deepEqual(p.rows.map((r) => r.amount), [-320, 500]);
});

test('identical same-day rows are kept; re-importing is a no-op', () => {
  const { db, acc } = setup();
  const id = acc('Northbank Current');
  const p1 = previewImport(db, { accountId: id, csv: LLOYDS_FORMAT });
  assert.equal(p1.summary.new, 5);
  const r1 = commitAll(db, id, p1, { 3: { kind: 'transfer', transferAccountId: acc('Crest Card 1') } });
  assert.equal(r1.created, 5);
  const cafe = listTransactions(db, { search: 'CAFE LUMEN' });
  assert.equal(cafe.total, 2, 'two identical coffees both imported');

  const p2 = previewImport(db, { accountId: id, csv: LLOYDS_FORMAT });
  assert.equal(p2.summary.duplicate, 5);
  const r2 = commitAll(db, id, p2);
  assert.equal(r2.created, 0);
  assert.equal(listTransactions(db, {}).total, 5);
});

test('card repayment imported from both sides becomes a single transfer', () => {
  const { db, acc, cat } = setup();
  const northbank = acc('Northbank Current');
  const crest = acc('Crest Card 1');

  // Import Northbank first, leaving the Crest payment as an uncategorised expense.
  const p1 = previewImport(db, { accountId: northbank, csv: LLOYDS_FORMAT });
  const crestRow = p1.rows.find((r) => r.description === 'CREST CARD')!;
  assert.equal(crestRow.kind, 'transfer', 'hinted as a transfer to the Crest card');
  commitAll(db, northbank, p1, { [crestRow.index]: { kind: 'expense', categoryId: null, transferAccountId: null } });

  // Importing Crest finds the other side and merges it.
  const p2 = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  const pay = p2.rows.find((r) => r.amount === 12000)!;
  assert.equal(pay.status, 'transfer_match');
  commitAll(db, crest, p2, {
    1: { categoryId: cat('Groceries') },
    2: { categoryId: cat('Subscriptions') },
  });
  const nov = monthTotals(db, '2026-11');
  assert.equal(nov.spending, 2345 + 320 + 320 + 4510 + 999, '£120 repayment not counted as spending');
  const crestBal = listAccounts(db).find((a) => a.id === crest)!.balance;
  assert.equal(crestBal, 12000 - 4510 - 999);
});

test('transfer created from one side is linked (not duplicated) when the other side is imported', () => {
  const { db, acc, cat } = setup();
  const northbank = acc('Northbank Current');
  const crest = acc('Crest Card 1');
  const p1 = previewImport(db, { accountId: northbank, csv: LLOYDS_FORMAT });
  commitAll(db, northbank, p1, { 3: { kind: 'transfer', transferAccountId: crest } });
  const p2 = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  const pay = p2.rows.find((r) => r.amount === 12000)!;
  assert.equal(pay.status, 'possible_duplicate');
  assert.equal(pay.action, 'link');
  commitAll(db, crest, p2, { 1: { categoryId: cat('Groceries') }, 2: { categoryId: cat('Subscriptions') } });
  assert.equal(listTransactions(db, { accountId: crest }).total, 3);
});

test('manual entries are linked, not duplicated', () => {
  const { db, acc, cat } = setup();
  const crest = acc('Crest Card 1');
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-01', description: 'Streamix', accountId: crest, categoryId: cat('Subscriptions'), amount: 999 }));
  const p = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  assert.equal(p.rows[2].status, 'possible_duplicate');
  commitAll(db, crest, p, { 0: { action: 'skip' } });
  assert.equal(listTransactions(db, { search: 'streamix' }).total, 1);
});

test('remembered categories become rules applied to the next import', () => {
  const { db, acc, cat } = setup();
  const crest = acc('Crest Card 1');
  const p = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  commitAll(db, crest, p, { 0: { action: 'skip' }, 1: { categoryId: cat('Groceries'), remember: true }, 2: { categoryId: cat('Subscriptions') } });
  const next = `Date,Description,Amount\n20/11/2026,"MARKETFIELD S/MKTS, CROYDON 0441",12.00\n21/11/2026,STREAMIX.COM,9.99\n`;
  const p2 = previewImport(db, { accountId: crest, csv: next });
  assert.equal(p2.rows[0].categoryId, cat('Groceries'));
  assert.equal(p2.rows[0].suggestionSource, 'rule');
  assert.equal(p2.rows[1].categoryId, cat('Subscriptions'));
  assert.equal(p2.rows[1].suggestionSource, 'history');
});

test('import sets the reconciled balance from the bank, and undo removes created rows', () => {
  const { db, acc } = setup();
  const id = acc('Northbank Current');
  const p = previewImport(db, { accountId: id, csv: LLOYDS_FORMAT });
  const res = commitAll(db, id, p, { 3: { kind: 'transfer', transferAccountId: acc('Crest Card 1') } });
  assert.equal(listAccounts(db).find((a) => a.id === id)!.balance, 247655);
  assert.equal(listAccounts(db, { asOf: '2026-10-31' }).find((a) => a.id === id)!.balance, 262640, 'history reconstructs');
  undoImport(db, res.batchId);
  assert.equal(listTransactions(db, {}).total, 0);
});

test('unknown layouts fall back to guessed columns', () => {
  const { db, acc } = setup();
  const csv = 'Account: 1234\nPosted Date,Payee,Paid out,Paid in\n2026-11-01,Gym,30.00,\n2026-11-02,Refund,,5.00\n';
  const p = previewImport(db, { accountId: acc('Lark'), csv });
  assert.equal(p.rows.length, 2);
  assert.equal(p.rows[0].amount, -3000);
  assert.equal(p.rows[1].amount, 500);
});

test('skipped rows are kept and can be restored or dismissed', () => {
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const row = (index: number, date: string, desc: string, amount: number, action: 'create' | 'skip', status = 'new') => ({
    index, date, description: desc, bankDescription: desc, amount, hash: `h${index}`, action, kind: 'expense' as const, categoryId: null, transferAccountId: null, status: status as any,
  });
  const res = commitImport(db, { accountId: acc, rows: [
    row(0, '2026-05-01', 'Basketco', -1000, 'create'),
    row(1, '2026-05-02', 'PAYPAL *PAYIN3', -7933, 'skip'),
    row(2, '2026-05-03', 'Beanery', -350, 'skip', 'possible_duplicate'),
    row(3, '2026-05-04', 'Exact dupe', -100, 'skip', 'duplicate'),
  ] });
  assert.equal(res.skipped, 3);
  const skipped = listSkipped(db);
  assert.deepEqual(skipped.map((s) => [s.description, s.reason]), [['Beanery', 'possible_duplicate'], ['PAYPAL *PAYIN3', 'skipped']]);
  const txId = restoreSkipped(db, skipped[1].id, {});
  const t = listTransactions(db, { month: '2026-05' }).items.find((x) => x.id === txId)!;
  assert.equal(t.kind, 'expense');
  assert.equal(t.postings[0].amount, -7933);
  assert.equal(listSkipped(db).length, 1);
  dismissSkipped(db, listSkipped(db)[0].id);
  assert.equal(listSkipped(db).length, 0);
  // Undoing the import removes the restored row too.
  undoImport(db, res.batchId);
  assert.equal(listTransactions(db, { month: '2026-05' }).total, 0);
});

test('a split purchase is still one bank row: re-imports and hand-entered splits are recognised by their total', () => {
  const { db, acc, cat } = setup();
  const id = acc('Northbank Current');
  const csv = `Date;Type;Merchant/Description;Debit/Credit;Balance;
02/11/2026;PAYMENTS;BASKETCO;-£80.00;+£920.00;
01/11/2026;BANK GIRO CREDIT;ACME LTD SALARY;+£1000.00;+£1000.00;
`;
  commitAll(db, id, previewImport(db, { accountId: id, csv }));
  const shop = listTransactions(db, { search: 'basketco' }).items[0];
  updateTransaction(db, shop.id, simpleToPostings({ kind: 'expense', date: '2026-11-02', description: 'BASKETCO', accountId: id, amount: 8000,
    splits: [{ categoryId: cat('Groceries'), amount: 5000 }, { categoryId: cat('Shopping'), amount: 3000 }] }));
  // The same file again (exact fingerprint), and the Excel download of it (date and total).
  assert.equal(previewImport(db, { accountId: id, csv }).rows[0].status, 'duplicate');
  const xls = santanderXls([santanderRow('02/11/2026', 'CARD PAYMENT TO BASKETCO', '', '£80.00', '£920.00')]);
  assert.equal(previewImport(db, { accountId: id, csv: xls }).rows[0].status, 'duplicate');
  // Typed in by hand as a split, then imported: linked, not added again.
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-05', description: 'Chemist', accountId: id, amount: 1200,
    splits: [{ categoryId: cat('Personal Care'), amount: 700 }, { categoryId: cat('Groceries'), amount: 500 }] }));
  const later = previewImport(db, { accountId: id, csv: `Date;Type;Merchant/Description;Debit/Credit;Balance;\n05/11/2026;PAYMENTS;CHEMIST;-£12.00;+£908.00;\n` });
  assert.equal(later.rows[0].status, 'possible_duplicate');
  commitAll(db, id, later);
  const chemist = listTransactions(db, { search: 'chemist' });
  assert.equal(chemist.total, 1);
  assert.equal(chemist.items[0].postings.length, 2, 'still split after linking');
});

test('money in from someone who owes you is suggested as their pay-back, and undo releases it', async () => {
  const { setOwed } = await import('../server/owed.ts');
  const { getTransaction } = await import('../server/queries.ts');
  const { db, acc, cat } = setup();
  const id = acc('Northbank Current');
  const meal = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-28', description: 'Pizza place', accountId: id, amount: 6000, categoryId: cat('Eating Out') }));
  setOwed(db, meal, [{ name: 'Sam', amount: 2000 }]);
  const csv = `Transaction Date,Transaction Type,Sort Code,Account Number,Transaction Description,Debit Amount,Credit Amount,Balance\n04/11/2026,FPI,'11-22-33,12345678,FROM SAM TAYLOR,,5.00,25.00\n03/11/2026,FPI,'11-22-33,12345678,FROM SAM TAYLOR,,20.00,20.00\n`;
  const p = previewImport(db, { accountId: id, csv });
  const rows = [...p.rows].sort((a, b) => a.date!.localeCompare(b.date!));
  assert.equal(rows[0].paysBack?.name, 'Sam');
  assert.equal(rows[0].categoryId, cat('Eating Out'));
  assert.equal(rows[1].paysBack, undefined, 'nothing left owed after the first');
  const res = commitAll(db, id, p, Object.fromEntries(p.rows.map((r) => [r.index, { owedId: r.paysBack?.owedId ?? null }])));
  const t = getTransaction(db, meal)!;
  assert.equal(t.owed[0].remaining, 0);
  const back = t.owed[0].payments[0].transactionId;
  assert.equal(getTransaction(db, back)!.period, '2026-10');
  undoImport(db, res.batchId);
  assert.equal(getTransaction(db, meal)!.owed[0].remaining, 2000);
});

test('undo puts back what an import changed: a merged transfer and a linked hand-entered row', () => {
  const { db, acc, cat } = setup();
  const northbank = acc('Northbank Current');
  const crest = acc('Crest Card 1');
  const p1 = previewImport(db, { accountId: northbank, csv: LLOYDS_FORMAT });
  const crestRow = p1.rows.find((r) => r.description === 'CREST CARD')!;
  commitAll(db, northbank, p1, { [crestRow.index]: { kind: 'expense', categoryId: null, transferAccountId: null } });
  const streamix = createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-11-01', description: 'Streamix', accountId: crest, categoryId: cat('Subscriptions'), amount: 999 }));

  const p2 = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  assert.equal(p2.rows.find((r) => r.amount === 12000)!.action, 'merge_transfer');
  assert.equal(p2.rows.find((r) => r.amount === -999)!.action, 'link');
  const res = commitAll(db, crest, p2, { 1: { categoryId: cat('Groceries') } });
  const payment = listTransactions(db, { search: 'crest card' }).items[0];
  assert.equal(payment.kind, 'transfer');
  assert.equal(payment.period, '2026-11', 'counts in the month the money left Northbank');

  undoImport(db, res.batchId);
  const back = listTransactions(db, { search: 'crest card' }).items[0];
  assert.equal(back.kind, 'expense', 'the payment is one-sided again');
  assert.equal(back.postings.length, 1);
  assert.equal(back.postings[0].accountId, northbank);
  const s = db.prepare('SELECT import_hash, bank_description FROM postings WHERE transaction_id = ?').get(streamix) as any;
  assert.equal(s.import_hash, null, 'the hand-entered row is no longer marked as imported');
  assert.equal(listTransactions(db, { accountId: crest }).total, 1, 'only the hand-entered row is left on the card');
  // The same statement can be imported again and finds the same matches.
  const p3 = previewImport(db, { accountId: crest, csv: AMEX_FORMAT });
  assert.equal(p3.rows.find((r) => r.amount === 12000)!.action, 'merge_transfer');
  assert.equal(p3.rows.find((r) => r.amount === -999)!.action, 'link');
});
