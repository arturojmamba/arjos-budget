/**
 * One payment, seen by more than one source, counts once; two payments never become one on amount and
 * date alone (docs/specs/matching.md). Made-up data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { compare, compareNames, nameWords, sentence, type Observation } from '../server/matching.ts';
import {
  receive, mapCard, captureView, statementReview, settleStatementRow, listCaptures, captureMatches, matchCapture, settleDuplicate,
  reviewLater, unmatch, matchOf, reviewCount,
} from '../server/captures.ts';
import { previewImport, commitImport, undoImport } from '../server/importers/import.ts';
import { createTransaction, updateTransaction } from '../server/ledger.ts';

// ---------------------------------------------------------------------------
// The matcher on its own

const cap = (o: Partial<Observation> = {}): Observation => ({ source: 'capture', accountId: 1, amount: -2400, currency: 'GBP', date: '2026-12-05', merchant: "Nando's", ...o });
const row = (o: Partial<Observation> = {}): Observation => ({ source: 'statement', accountId: 1, amount: -2400, currency: 'GBP', date: '2026-12-06', merchant: 'NANDOS LONDON WC2', ...o });

test('names: variations of one place match; two known places conflict; an unknown name is unknown', () => {
  assert.equal(compareNames("Nando's", 'NANDOS LONDON WC2'), 'match');
  assert.equal(compareNames('Cafe Lumen', 'SQ *CAFE LUMEN 4412'), 'match', 'a card-reader prefix and a store number say nothing');
  assert.equal(compareNames('PureGym', 'PURE GYM LTD'), 'match');
  assert.equal(compareNames("McDonald's", 'MCDONALDS 1234 OXFORD ST'), 'match');
  assert.equal(compareNames('Amazon', 'AMZN MKTP UK*2A3B4C5D6'), 'alias', 'a built-in alias');
  assert.equal(compareNames('KFC', 'KFC - EUSTON'), 'match');
  assert.equal(compareNames("Nando's", 'BOOTS 1234 OXFORD ST'), 'conflict', 'both are known, different places');
  assert.equal(compareNames("Nando's", 'FGJV LTD'), 'unknown', 'Coil doesn’t know FGJV: it can’t say');
  assert.equal(compareNames('Cafe Lumen', 'CAFE ROUGE'), 'unknown', '“cafe” in common is chance, not a match');
  assert.equal(compareNames('Spa', 'HOTEL'), 'unknown', 'kinds of place differing say nothing');
  assert.equal(compareNames(null, 'BOOTS'), 'unknown');
  assert.deepEqual(nameWords('SQ *CAFÉ LUMEN 1234 LONDON'), ['lumen']);
});

test('compare: same, unsure and distinct', () => {
  assert.equal(compare(cap(), row()).verdict, 'same');
  assert.equal(compare(cap(), row({ merchant: 'BOOTS 1234' })).verdict, 'distinct', 'Nando’s and Boots, £24 each, are two purchases');
  assert.equal(compare(cap(), row({ merchant: 'FGJV LTD' })).verdict, 'unsure');
  assert.equal(compare(cap(), row({ accountId: 2 })).verdict, 'distinct');
  assert.equal(compare(cap(), row({ currency: 'EUR' })).verdict, 'distinct');
  assert.equal(compare(cap(), row({ amount: 2400 })).verdict, 'distinct', 'money out against money in');
  assert.equal(compare(cap(), row({ amount: -2500 })).verdict, 'distinct', 'a different amount is a different purchase…');
  const tip = compare(cap(), row({ amount: -2800 }), { allowTip: true });
  assert.equal(tip.verdict, 'unsure', '…unless it could be a tip, which you confirm');
  assert.equal(tip.tip, 400);
  assert.equal(compare(cap(), row({ amount: -3200 }), { allowTip: true }).verdict, 'distinct', 'more than 30% more is not a tip');
  assert.equal(compare(cap(), row({ amount: -2800, merchant: 'CITY TRANSIT' }), { allowTip: true }).verdict, 'distinct', 'a “tip” somewhere Coil can’t name is another purchase');
  assert.equal(compare(cap(), row({ date: '2026-12-04' })).verdict, 'same', 'a statement a day before (time zones)');
  assert.equal(compare(cap(), row({ date: '2026-12-03' })).verdict, 'unsure', 'two days before: the capture’s date may be late, so ask');
  assert.equal(compare(cap(), row({ date: '2026-12-09' })).verdict, 'same', 'four days after');
  assert.equal(compare(cap(), row({ date: '2026-12-10' })).verdict, 'distinct', 'five days after is too far');
  assert.equal(compare(cap({ reference: 'R1' }), row({ reference: 'R1', merchant: 'FGJV' })).verdict, 'same', 'the bank’s own reference settles it');
  assert.equal(compare(cap({ reference: 'R1' }), row({ reference: 'R2' })).verdict, 'distinct');
  assert.equal(compare(cap({ amount: 1200 }), row({ amount: 1200, merchant: 'NANDOS REFUND' })).verdict, 'same', 'money back matches money back');
  assert.match(sentence(compare(cap(), row({ merchant: 'FGJV LTD' }), { accountName: 'Crest Card 1' })),
    /^Same amount on Crest Card 1, 1 day later, but the names differ: Nando's and FGJV LTD\.$/);
});

// ---------------------------------------------------------------------------
// Captures and statements, either way round

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-11-01'");
  const amex = (db.prepare("SELECT id FROM accounts WHERE name = 'Crest Card 1'").get() as { id: number }).id;
  mapCard(db, 'Crest Gold', amex);
  const send = (b: any, at = '2026-12-05T19:30:00Z') => receive(db, { card: 'Crest Gold', ...b }, null, new Date(at)).results[0];
  const importRows = (rows: string[], choose?: (r: any) => any) => {
    const p = previewImport(db, { accountId: amex, csv: `Date,Description,Amount\n${rows.join('\n')}\n`, presetId: 'amex' });
    const r = commitImport(db, { accountId: amex, filename: 'amex.csv', presetId: 'amex', rows: p.rows.filter((x) => x.status !== 'error').map((x) => ({
      index: x.index, date: x.date!, description: x.description, bankDescription: x.bankDescription, amount: x.amount!, hash: x.hash!, action: x.action, kind: x.kind,
      categoryId: x.categoryId, transferAccountId: x.transferAccountId, matchTransactionId: x.match?.transactionId ?? null, matchPostingId: x.match?.postingId ?? null, status: x.status,
      ...(choose?.(x) ?? {}) })) });
    return { preview: p, result: r };
  };
  const purchases = () => db.prepare(
    `SELECT t.id, t.description, t.notes, SUM(p.amount) AS amount, MAX(p.import_hash) AS import_hash FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE p.account_id = ? GROUP BY t.id ORDER BY t.date, t.id`).all(amex) as any[];
  const spent = () => -purchases().reduce((t, p) => t + p.amount, 0);
  return { db, amex, send, importRows, purchases, spent };
}

test('regression: Nando’s capture then a Boots statement row at the same price stay two purchases', () => {
  const { send, importRows, purchases, spent } = setup();
  const c = send({ id: 'n1', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  const { preview, result } = importRows(['05/12/2026,BOOTS 1234 OXFORD ST,24.00']);
  assert.equal(preview.rows[0].status, 'new');
  assert.equal(result.created, 1);
  assert.equal(purchases().length, 2);
  assert.equal(spent(), 4800);
  assert.equal(c.state, 'awaiting');
});

test('regression: a Boots statement row, then a Nando’s capture at the same price, stay two purchases', () => {
  const { db, send, importRows, purchases } = setup();
  importRows(['05/12/2026,BOOTS 1234 OXFORD ST,24.00']);
  const c = send({ id: 'n2', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  assert.equal(c.state, 'awaiting', 'its own purchase, waiting for its own statement row');
  assert.equal(purchases().length, 2);
  assert.equal(captureView(db, c.captureId).description, "Nando's");
});

test('statement first: the same place is confirmed at once; a name Coil doesn’t know waits for you, and it learns', () => {
  const { db, send, importRows, purchases } = setup();
  importRows(['06/12/2026,NANDOS LONDON WC2,24.00', '06/12/2026,FGJV LTD,18.00']);
  const known = send({ id: 'k', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  assert.equal(known.state, 'confirmed', 'a delayed capture of a purchase the statement already has');
  assert.equal(matchOf(db, captureView(db, known.captureId).transactionId!)!.decidedBy, 'coil');

  const unsure = send({ id: 'u', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-05' });
  assert.equal(unsure.state, 'review');
  assert.deepEqual(unsure.needs, ['match']);
  assert.match(unsure.message, /statement may already have it/);
  assert.equal(purchases().length, 2, 'nothing counts twice while you decide');
  const [m] = captureMatches(db, unsure.captureId);
  assert.equal(m.verdict, 'unsure');
  assert.match(m.why, /names differ: Five Guys and FGJV LTD/);
  matchCapture(db, unsure.captureId, m.transactionId);
  assert.equal(captureView(db, unsure.captureId).state, 'confirmed');
  assert.equal(purchases().length, 2);

  // Next time the two names are known to be one place.
  importRows(['12/12/2026,FGJV LTD,18.00']);
  assert.equal(send({ id: 'u2', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-12' }).state, 'confirmed');
});

test('statement first, “a different purchase”: added on its own, and the names are remembered as two places', () => {
  const { db, send, importRows, purchases } = setup();
  importRows(['06/12/2026,FGJV LTD,18.00']);
  const c = send({ id: 'd1', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-05' });
  matchCapture(db, c.captureId, null);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.equal(purchases().length, 2);
  importRows(['13/12/2026,FGJV LTD,18.00']);
  assert.equal(send({ id: 'd2', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-13' }).state, 'awaiting', 'not asked again');
});

test('capture first: a name Coil doesn’t know goes to review with the reason; “Same purchase” keeps your details', () => {
  const { db, send, importRows, purchases } = setup();
  const c = send({ id: 'f', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  db.prepare("UPDATE transactions SET notes = 'Team lunch' WHERE id = ?").run(txnId);
  const { preview, result } = importRows(['06/12/2026,FGJV LTD,18.00']);
  assert.equal(preview.rows[0].match?.capture?.review, 'name');
  assert.equal(preview.rows[0].action, 'skip', 'set aside for you, not linked');
  assert.match(preview.rows[0].match!.capture!.why!, /names differ/);
  assert.equal(result.created, 0);
  const [s] = statementReview(db);
  assert.equal(s.reason, 'name');
  assert.equal(s.candidates[0].verdict, 'unsure');
  settleStatementRow(db, s.skippedId, c.captureId);
  assert.equal(captureView(db, c.captureId).state, 'confirmed');
  assert.equal(purchases().length, 1);
  assert.equal(purchases()[0].notes, 'Team lunch');
  assert.equal(matchOf(db, txnId)!.decidedBy, 'you');
});

test('several purchases at the same place on the same day each take their own row; one too many waits', () => {
  const { db, send, importRows, purchases } = setup();
  for (const id of ['a', 'b', 'c']) send({ id, amount: '£3.20', merchant: 'Cafe Lumen', date: '2026-12-03' });
  const { result } = importRows(['03/12/2026,SQ *CAFE LUMEN,3.20', '03/12/2026,SQ *CAFE LUMEN,3.20']);
  assert.equal(result.matched, 2);
  assert.equal(result.created, 0);
  assert.equal(purchases().length, 3);
  assert.equal(listCaptures(db).items.filter((c) => c.state === 'confirmed').length, 2);
  assert.equal(listCaptures(db).items.filter((c) => c.state === 'awaiting').length, 1, 'the third is still waiting for its row');
});

test('ambiguous: a sure capture beats an unsure one; two equally sure on different days are yours to choose', () => {
  const { db, send, importRows } = setup();
  send({ id: 'x', amount: '£9.00', merchant: 'Kiosk Co', date: '2026-12-10' });
  send({ id: 'y', amount: '£9.00', merchant: 'Mystery Ltd', date: '2026-12-10' });
  const { preview } = importRows(['11/12/2026,KIOSK CO,9.00']);
  assert.equal(preview.rows[0].match?.capture?.review, undefined, 'the one whose name matches is taken');
  assert.equal(listCaptures(db).items.find((c) => c.merchant === 'Kiosk Co')!.state, 'confirmed');
  assert.equal(listCaptures(db).items.find((c) => c.merchant === 'Mystery Ltd')!.state, 'awaiting');
});

test('repeated Shortcut deliveries: the same id is kept once; a new id within two minutes waits for you', () => {
  const { db, send, purchases } = setup();
  const first = send({ id: 'p1', amount: '£4.50', merchant: 'Pret', date: '2026-12-05T08:01:10Z' });
  assert.equal(send({ id: 'p1', amount: '£4.50', merchant: 'Pret', date: '2026-12-05T08:01:10Z' }).repeat, true);
  const twin = send({ id: 'p1-again', amount: '£4.50', merchant: 'Pret', date: '2026-12-05T08:02:00Z' });
  assert.equal(twin.state, 'review');
  assert.deepEqual(twin.needs, ['duplicate']);
  assert.equal(captureView(db, twin.captureId).duplicateOf!.id, first.captureId);
  assert.equal(purchases().length, 1, 'not counted twice');
  settleDuplicate(db, twin.captureId, true);
  assert.equal(purchases().length, 1);
  assert.equal(listCaptures(db).items.some((c) => c.id === twin.captureId), false, 'dropped');

  // Two coffees, really: say so and it's added.
  const second = send({ id: 'p2', amount: '£4.50', merchant: 'Pret', date: '2026-12-05T08:02:30Z' });
  settleDuplicate(db, second.captureId, false);
  assert.equal(captureView(db, second.captureId).state, 'awaiting');
  assert.equal(purchases().length, 2);
  // Later the same morning: a new purchase, not a copy.
  assert.equal(send({ id: 'p3', amount: '£4.50', merchant: 'Pret', date: '2026-12-05T10:15:00Z' }).state, 'awaiting');
});

test('a capture waiting on an earlier row is settled by the import that brings its own row', () => {
  const { db, send, importRows } = setup();
  importRows(['08/12/2026,FGJV LTD,9.00']);
  const c = send({ id: 'k', amount: '£9.00', merchant: 'Station Kiosk', date: '2026-12-09' });
  assert.deepEqual(c.needs, ['match']);
  importRows(['10/12/2026,STATION KIOSK,9.00']);
  assert.equal(captureView(db, c.captureId).state, 'confirmed', 'its own row arrived, so it no longer asks');
});

test('tips: a statement a little more at the same place is asked about; at another place it’s another purchase', () => {
  const { send, importRows, purchases } = setup();
  send({ id: 't', amount: '£40.00', merchant: 'Wagamama', date: '2026-12-05' });
  const { preview } = importRows(['06/12/2026,WAGAMAMA SOHO,46.00', '06/12/2026,BOOTS 99,44.00']);
  assert.equal(preview.rows[0].match?.capture?.review, 'tip');
  assert.equal(preview.rows[0].match?.capture?.tip, 600);
  assert.equal(preview.rows[1].status, 'new', 'Boots isn’t a tip on a Wagamama bill');
  assert.equal(purchases().length, 2);
});

test('refunds: money back confirms a captured refund, never a purchase', () => {
  const { db, send, importRows, purchases } = setup();
  const buy = send({ id: 'buy', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  const back = send({ id: 'back', amount: '-£24.00', merchant: "Nando's", date: '2026-12-07' });
  const { result } = importRows(['08/12/2026,NANDOS LONDON WC2,-24.00']);
  assert.equal(result.matched, 1);
  assert.equal(captureView(db, back.captureId).state, 'confirmed');
  assert.equal(captureView(db, buy.captureId).state, 'awaiting', 'the purchase still waits for its own row');
  assert.equal(purchases().length, 2);
});

test('a hand-entered payment is never linked to a statement row from a known other place', () => {
  const { db, amex, importRows, purchases } = setup();
  createTransaction(db, { date: '2026-12-05', description: "Nando's", kind: 'expense', postings: [{ accountId: amex, amount: -2400 }] });
  const { preview } = importRows(['05/12/2026,BOOTS 1234,24.00']);
  assert.equal(preview.rows[0].status, 'new');
  assert.equal(purchases().length, 2);
});

test('“Not the same purchase”: a capture matched first splits back, keeping your details; undoing the import still works', () => {
  const { db, send, importRows, purchases, spent } = setup();
  const c = send({ id: 'm', amount: '£40.00', merchant: 'Trattoria Roma', date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  db.prepare("UPDATE transactions SET notes = 'Anniversary' WHERE id = ?").run(txnId);
  const { result } = importRows(['06/12/2026,TRATTORIA ROMA,46.00'], (x) => (x.match?.capture ? { action: 'link' } : {}));
  assert.equal(result.matched, 1, 'you linked it with the tip');
  assert.equal(spent(), 4600);

  const r = unmatch(db, txnId);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.equal(captureView(db, c.captureId).postedAmount, 4000, 'the tip is taken back off');
  assert.equal(purchases().find((p) => p.id === txnId)!.notes, 'Anniversary');
  assert.ok(purchases().find((p) => p.id === r.statementTransactionId)!.import_hash, 'the statement row is its own purchase, still known as imported');
  assert.equal(spent(), 8600);
  assert.equal(matchOf(db, txnId), null);
  assert.throws(() => unmatch(db, txnId), /isn’t matched/);

  undoImport(db, result.batchId);
  assert.equal(purchases().length, 1, 'undoing the import removes its row and nothing else');
  assert.equal(spent(), 4000);
});

test('“Not the same purchase”: a capture matched to an earlier statement row gets its own purchase back', () => {
  const { db, send, importRows, purchases } = setup();
  importRows(['06/12/2026,NANDOS LONDON WC2,24.00']);
  const c = send({ id: 'late', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  const imported = captureView(db, c.captureId).transactionId!;
  unmatch(db, imported);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.notEqual(captureView(db, c.captureId).transactionId, imported);
  assert.equal(purchases().length, 2);
});

test('undoing an import gives a capture that arrived after it its own purchase back', () => {
  const { db, send, importRows, purchases } = setup();
  const { result } = importRows(['06/12/2026,NANDOS LONDON WC2,24.00']);
  const c = send({ id: 'late', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  assert.equal(c.state, 'confirmed');
  undoImport(db, result.batchId);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.equal(purchases().length, 1, 'the purchase still counts');
});

test('a match made before Coil kept matches (1.21.41) can still be undone', () => {
  const { db, send, importRows, purchases } = setup();
  const c = send({ id: 'old', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  importRows(['06/12/2026,NANDOS LONDON WC2,24.00']);
  db.exec('DELETE FROM match_decisions');
  assert.equal(matchOf(db, txnId)!.legacy, true);
  unmatch(db, txnId);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.equal(purchases().length, 2);
});

test('Review later: still listed, but out of Needs you for now', () => {
  const { db, send, importRows } = setup();
  send({ id: 'f', amount: '£18.00', merchant: 'Five Guys', date: '2026-12-05' });
  importRows(['06/12/2026,FGJV LTD,18.00']);
  const later = send({ id: 'g', amount: '£7.00', merchant: 'Kiosk Two', date: '2026-12-05' });
  void later;
  assert.equal(reviewCount(db), 1);
  const [s] = statementReview(db);
  reviewLater(db, { skippedId: s.skippedId });
  assert.equal(reviewCount(db), 0);
  assert.equal(statementReview(db)[0].later, true);
});

// ---------------------------------------------------------------------------
// A matched purchase split across categories afterwards (fixed in 1.21.49): the match and the import follow
// the statement's fingerprint to its new posting, and a tip is taken back off as a difference, never by
// writing the whole old amount onto one part.

function splitInTwo(db: ReturnType<typeof setup>['db'], txnId: number, parts: number[]) {
  const p = db.prepare('SELECT account_id, amount FROM postings WHERE transaction_id = ?').get(txnId) as { account_id: number; amount: number };
  const [a, b] = db.prepare("SELECT id FROM categories WHERE kind = 'expense' AND parent_id IS NULL ORDER BY id LIMIT 2").all() as { id: number }[];
  const t = db.prepare('SELECT date, description FROM transactions WHERE id = ?').get(txnId) as { date: string; description: string };
  updateTransaction(db, txnId, { date: t.date, description: t.description, kind: 'expense', postings: [
    { accountId: p.account_id, amount: -parts[0], categoryId: a.id }, { accountId: p.account_id, amount: -parts[1], categoryId: b.id }] });
  return [a.id, b.id];
}
const partsOf = (db: ReturnType<typeof setup>['db'], txnId: number) =>
  db.prepare('SELECT amount, category_id FROM postings WHERE transaction_id = ? ORDER BY id').all(txnId).map((p: any) => [p.amount, p.category_id]);

test('regression: undoing an import after splitting the purchase it matched puts back only what the import changed', () => {
  const { db, send, importRows, spent } = setup();
  const c = send({ id: 's1', amount: '£40.00', merchant: 'Trattoria Roma', date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  const { result } = importRows(['06/12/2026,TRATTORIA ROMA,40.00']);
  assert.equal(result.matched, 1);
  const [a, b] = splitInTwo(db, txnId, [2500, 1500]);
  undoImport(db, result.batchId);
  assert.equal(spent(), 4000, 'was £55: the whole £40 was written back onto the £25 part');
  assert.deepEqual(partsOf(db, txnId), [[-2500, a], [-1500, b]], 'the split stays as you made it');
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
});

test('regression: undoing an import takes a tip back off a split purchase without touching the other part', () => {
  const { db, send, importRows, spent } = setup();
  const c = send({ id: 's2', amount: '£40.00', merchant: 'Trattoria Roma', date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  const { result } = importRows(['06/12/2026,TRATTORIA ROMA,46.00'], (x) => (x.match?.capture ? { action: 'link' } : {}));
  assert.equal(spent(), 4600);
  const [a, b] = splitInTwo(db, txnId, [3100, 1500]);
  undoImport(db, result.batchId);
  assert.equal(spent(), 4000);
  assert.deepEqual(partsOf(db, txnId), [[-2500, a], [-1500, b]]);
});

test('regression: “Not the same purchase” still works after the purchase was split, and adds nothing that wasn’t spent', () => {
  const { db, send, importRows, purchases, spent } = setup();
  const c = send({ id: 's3', amount: '£40.00', merchant: 'Trattoria Roma', date: '2026-12-05' });
  const txnId = captureView(db, c.captureId).transactionId!;
  send({ id: 's3b', amount: '£3.00', merchant: 'Pret', date: '2026-12-05' });
  const { result } = importRows(['06/12/2026,TRATTORIA ROMA,46.00'], (x) => (x.match?.capture ? { action: 'link' } : {}));
  assert.equal(result.matched, 1);
  const [a, b] = splitInTwo(db, txnId, [3100, 1500]);
  const r = unmatch(db, txnId);
  assert.deepEqual(partsOf(db, txnId), [[-2500, a], [-1500, b]], 'the tip comes off the part that carried the statement row');
  assert.equal(purchases().find((p) => p.id === r.statementTransactionId)!.amount, -4600);
  assert.equal(spent(), 4000 + 300 + 4600, 'was £15 too much, or refused outright');
  undoImport(db, result.batchId);
  assert.equal(spent(), 4300, 'undoing the import afterwards removes only its row');
});

test('regression: a purchase matched statement first can be split, then split back from its capture', () => {
  const { db, send, importRows, purchases } = setup();
  send({ id: 's4x', amount: '£3.00', merchant: 'Pret', date: '2026-12-04' });
  importRows(['06/12/2026,NANDOS LONDON WC2,24.00']);
  const c = send({ id: 's4', amount: '£24.00', merchant: "Nando's", date: '2026-12-05' });
  const imported = captureView(db, c.captureId).transactionId!;
  splitInTwo(db, imported, [2000, 400]);
  unmatch(db, imported);
  assert.equal(captureView(db, c.captureId).state, 'awaiting');
  assert.equal(purchases().length, 3);
  assert.equal(purchases().find((p) => p.id === imported)!.amount, -2400);
});
