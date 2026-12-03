import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { parseStatement } from '../server/importers/csv.ts';
import { previewImport } from '../server/importers/import.ts';

// Made-up statements in the shapes banks send.
const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20261106</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>GBP
<BANKACCTFROM><BANKID>112233<ACCTID>00001111<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261105
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261105000000[0:GMT]<TRNAMT>-23.45<FITID>A1<NAME>BASKETCO STORES<MEMO>BASKETCO STORES 3297 LONDON
<STMTTRN><TRNTYPE>POS<DTPOSTED>20261103<TRNAMT>-3.20<FITID>A2<NAME>CAFE LUMEN &amp; CO
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261101<TRNAMT>1500.00<FITID>A3<NAME>ACME LTD<MEMO>SALARY
</BANKTRANLIST>
<LEDGERBAL><BALAMT>2473.35<DTASOF>20261106</LEDGERBAL>
<AVAILBAL><BALAMT>2600.00<DTASOF>20261106</AVAILBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const OFX_XML_CARD = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>GBP</CURDEF>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261104</DTPOSTED><TRNAMT>-59.99</TRNAMT><FITID>C1</FITID><NAME>GADGETHUT</NAME></STMTTRN>
<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261102</DTPOSTED><TRNAMT>200.00</TRNAMT><FITID>C2</FITID><NAME>PAYMENT RECEIVED</NAME></STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>-412.50</BALAMT><DTASOF>20261105</DTASOF></LEDGERBAL>
</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

const QIF_UK = `!Type:Bank
D05/11/2026
T-23.45
PBASKETCO STORES
MCard 1234
^
D13/10/2026
T1,500.00
PACME LTD
LSalary
^
D01/10'26
T-80.00
PSUPERMARKET
SGroceries
$-50.00
SHousehold
$-30.00
^
`;

test('OFX (SGML): transactions, signs, the memo kept, and the closing balance on the newest row', () => {
  const t = parseStatement(OFX_SGML);
  assert.deepEqual(t[0], ['Date', 'Description', 'Memo', 'Amount', 'Transaction type', 'Bank reference', 'Balance']);
  assert.deepEqual(t.slice(1).map((r) => [r[0], r[1], r[3], r[6]]), [
    ['2026-11-05', 'BASKETCO STORES 3297 LONDON', '-23.45', '2473.35'], // memo has more detail than the name
    ['2026-11-03', 'CAFE LUMEN & CO', '-3.20', ''],
    ['2026-11-01', 'ACME LTD', '1500.00', ''],
  ]);
  assert.equal(t[3][2], 'SALARY');
});

test('OFX imports with its own preset and sets the balance; a card statement keeps purchases as money out', () => {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const p = previewImport(db, { accountId: acc('Northbank Current'), csv: OFX_SGML });
  assert.equal(p.presetId, 'ofx');
  assert.equal(p.summary.error, 0);
  assert.deepEqual(p.rows.map((r) => r.amount), [-2345, -320, 150000]);
  assert.deepEqual(p.anchor, { date: '2026-11-05', balance: 247335 });
  const c = previewImport(db, { accountId: acc('Northbank Credit Card'), csv: OFX_XML_CARD });
  assert.equal(c.presetId, 'ofx');
  assert.deepEqual(c.rows.map((r) => [r.date, r.amount]), [['2026-11-04', -5999], ['2026-11-02', 20000]]);
  assert.deepEqual(c.anchor, { date: '2026-11-04', balance: -41250 });
});

test('QIF: day-first UK dates, quoted short years, and a split counts once at its total', () => {
  const t = parseStatement(QIF_UK);
  assert.deepEqual(t.slice(1).map((r) => [r[0], r[1], r[3], r[5]]), [
    ['2026-11-05', 'BASKETCO STORES', '-23.45', ''],
    ['2026-10-13', 'ACME LTD', '1,500.00', 'Salary'],
    ['2026-10-01', 'SUPERMARKET', '-80.00', ''],
  ]);
  const db = testDb();
  const id = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const p = previewImport(db, { accountId: id, csv: QIF_UK });
  assert.equal(p.presetId, 'qif');
  assert.deepEqual(p.rows.map((r) => r.amount), [-2345, 150000, -8000]);
  assert.equal(p.anchor, null);
});

test('QIF: month-first dates are recognised when the file shows it; investment files are refused', () => {
  const us = parseStatement('!Type:CCard\nD11/25/2026\nT-10.00\nPSHOP\n^\nD12/01/2026\nT-5.00\nPCAFE\n^\n');
  assert.deepEqual(us.slice(1).map((r) => r[0]), ['2026-11-25', '2026-12-01']);
  assert.throws(() => parseStatement('!Type:Invst\nD1/2/2026\nNBuy\n^\n'), /investments/);
});
