/**
 * Sprint 5: one subscription under several bank descriptions (docs/specs/subscriptions.md).
 * Dates are counted back from today, so the "last year" windows hold whenever the tests run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings, deleteTransaction } from '../server/ledger.ts';
import { createRecurring, listRecurring, occurrences, reviewRecurring, deleteRecurring, setPayment, suggestRecurring, updateRecurring, stillToPay, dismissSuggestion } from '../server/recurring.ts';
import { mergeSuggestions, previewMerge, mergeRecurring, undoMerge, dismissMerge, oneSubscription, summarise, guessFrequency, type Stream } from '../server/merges.ts';
import { monthlyAverages, monthPlan } from '../server/plan.ts';
import { saveShares } from '../server/shares.ts';
import { freeToSpend } from '../server/freetospend.ts';
import { addMonths, monthOf, onDay, todayIso } from '../server/dates.ts';

const TODAY = todayIso();
/** A day in the month n months before this one. */
const ago = (n: number, day = 9) => onDay(addMonths(monthOf(TODAY), -n), day);

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2020-01-01'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(n) as { id: number }).id;
  const spend = (date: string, description: string, account: string, amount: number, category = 'Subscriptions') =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date, description, accountId: acc(account), amount, categoryId: cat(category) }), { matchBills: false });
  const item = (name: string, pattern: string, account: string, amount: number, startDate: string, extra: Record<string, unknown> = {}) =>
    createRecurring(db, { name, matchPattern: pattern, type: 'subscription', amount, frequency: 'monthly', startDate, accountId: acc(account), categoryId: cat('Subscriptions'), ...extra } as any);
  const ledger = () => JSON.stringify(db.prepare('SELECT p.id, p.transaction_id, p.account_id, p.amount, p.category_id, p.category_source, t.description, t.date FROM postings p JOIN transactions t ON t.id = p.transaction_id ORDER BY p.id').all());
  const regular = () => { const m = monthlyAverages(db); return m.bills + m.subscriptions; };
  return { db, acc, cat, spend, item, ledger, regular };
}

/** Netflix on the current account as NETFLIX.COM for six months, then on the card as NETFLIX INTERNATIONAL at a new price. */
function netflix(s: ReturnType<typeof setup>) {
  for (let n = 10; n >= 5; n--) s.spend(ago(n), 'NETFLIX.COM', 'Northbank Current', 1099);
  for (let n = 4; n >= 1; n--) s.spend(ago(n, 10), 'NETFLIX INTERNATIONAL', 'Crest Card 1', 1299);
}

const stream = (key: string, names: string[], pays: [string, number, number?][], extra: Partial<Stream> = {}): Stream => ({
  key, recurringId: null, variable: false, frequency: null, names,
  payments: pays.map(([date, amount, accountId = 1], i) => ({ transactionId: i + 1 + key.length * 100, date, amount, accountId, description: names[0] })), ...extra,
});

test('the test for one subscription: names, how often, never twice in a period, a price that steps', () => {
  const a = stream('a', ['NETFLIX.COM'], [['2026-01-09', 1099], ['2026-02-09', 1099], ['2026-03-09', 1099]]);
  const moved = stream('b', ['NETFLIX INTERNATIONAL'], [['2026-04-10', 1299, 2], ['2026-05-10', 1299, 2]]);
  assert.equal(oneSubscription(a, moved).one, true, 'a new card and a new price is one subscription that changed');
  const icloud = stream('c', ['APPLE.COM/BILL'], [['2026-01-05', 299], ['2026-02-05', 299], ['2026-03-05', 299]]);
  const music = stream('d', ['APPLE.COM/BILL'], [['2026-01-12', 1099], ['2026-02-12', 1099], ['2026-03-12', 1099]]);
  const v = oneSubscription(icloud, music);
  assert.equal(v.one, false);
  assert.match(v.why!, /same month 3 times/);
  const family = stream('e', ['APPLE.COM/BILL'], [['2026-04-05', 1699]]);
  assert.equal(oneSubscription(icloud, family).one, false, '£2.99 to £16.99 is too far for a price change');
  assert.equal(oneSubscription(a, stream('f', ['SPOTIFY'], [['2026-04-09', 1099]])).one, false, 'different places');
  const weekly = stream('g', ['NETFLIX'], [['2026-04-01', 1099], ['2026-04-08', 1099], ['2026-04-15', 1099]]);
  assert.match(oneSubscription(a, weekly).why!, /weekly/);
  assert.equal(guessFrequency(['2026-01-01', '2026-04-01', '2026-07-01']), 'quarterly');
});

test('summary: total, current price, price changes, a move of card, a gap, and the next payment', () => {
  const pays = [['2026-01-09', 1099, 1], ['2026-02-09', 1099, 1], ['2026-06-10', 1299, 2], ['2026-07-10', 1299, 2]] as const;
  const s = summarise(pays.map(([date, amount, accountId], i) => ({ transactionId: i, date, amount, accountId, description: 'x' })), 'monthly', '2026-07-20');
  assert.equal(s.total, 4796);
  assert.equal(s.current, 1299);
  assert.deepEqual(s.priceChanges, [{ date: '2026-06-10', from: 1099, to: 1299 }]);
  assert.deepEqual(s.moves, [{ date: '2026-06-10', fromAccountId: 1, toAccountId: 2 }]);
  assert.deepEqual(s.gaps, [{ from: '2026-02-09', to: '2026-06-10' }]);
  assert.equal(s.next, '2026-08-10');
  assert.equal(summarise([{ transactionId: 1, date: '2026-01-09', amount: 1, accountId: 1, description: 'x' }], 'monthly', '2026-07-20').next, null, 'stopped: nothing for two months');
});

test('payments under another description on another card are found, previewed and counted once', () => {
  const s = setup();
  netflix(s);
  const id = s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  // Last month: the payment came as NETFLIX INTERNATIONAL, so Netflix looks overdue while the payment counts as spending too.
  const late = ago(1, 20);
  assert.ok(stillToPay(s.db, late, late).some((o) => o.recurringId === id && o.status === 'overdue'), 'counted twice before');
  const sug = mergeSuggestions(s.db);
  assert.equal(sug.length, 1);
  assert.equal(sug[0].kind, 'names');
  assert.equal(sug[0].into.id, id);
  assert.equal(sug[0].count, 4);
  assert.equal(sug[0].otherAccount, true);
  assert.deepEqual(sug[0].names.map((n) => n.pattern), ['netflix international']);

  const before = s.ledger();
  const p = previewMerge(s.db, sug[0].request);
  assert.equal(p.linked, 4, 'the four card payments become Netflix payments');
  assert.equal(p.item.summary.count, 10);
  assert.equal(p.item.summary.total, 6 * 1099 + 4 * 1299);
  assert.equal(p.item.summary.current, 1299);
  assert.equal(p.item.summary.priceChanges.length, 1);
  assert.equal(p.item.summary.moves.length, 1);
  assert.ok(p.item.summary.next && p.item.summary.next >= TODAY);
  assert.deepEqual(p.item.names.map((n: any) => [n.pattern, n.count]), [['netflix.com', 6], ['netflix international', 4]]);
  assert.equal(s.ledger(), before, 'the preview saved nothing');
  assert.equal(mergeSuggestions(s.db).length, 1, 'and changed nothing');

  const m = mergeRecurring(s.db, sug[0].request);
  assert.equal(m.linked, 4);
  assert.equal(s.ledger(), before, 'no transaction, posting or category changed');
  assert.deepEqual(figuresNow(s), p.after, 'the preview is what saving does');
  const r = listRecurring(s.db).find((x) => x.id === id)!;
  assert.equal(r.history.length, 10);
  assert.equal(r.amount, 1299, 'the price follows the latest payment');
  assert.deepEqual(r.names.map((n) => n.pattern), ['netflix international']);
  assert.equal(mergeSuggestions(s.db).length, 0);
  assert.ok(!stillToPay(s.db, late, late).some((o) => o.recurringId === id), 'counted once: not overdue any more');
  // Linked payments are bill payments now, not everyday spending as well as an overdue bill.
  const linked = s.db.prepare("SELECT COUNT(*) AS n FROM recurring_payments WHERE recurring_id = ? AND status = 'paid'").get(id) as { n: number };
  assert.equal(linked.n, 10);

  const billsBefore = p.before.billsRemaining;
  const u = undoMerge(s.db, m.id);
  assert.equal(u.unlinked, 4);
  assert.equal(listRecurring(s.db).find((x) => x.id === id)!.amount, 1099, 'the price it picked up goes back too');
  assert.equal(figuresNow(s).billsRemaining, billsBefore, 'still to pay is as it was');
  assert.equal(listRecurring(s.db).find((x) => x.id === id)!.names.length, 0);
  assert.equal((s.db.prepare("SELECT COUNT(*) AS n FROM recurring_payments WHERE recurring_id = ? AND status = 'paid'").get(id) as { n: number }).n, 6);
  assert.equal(s.ledger(), before);
  assert.throws(() => undoMerge(s.db, m.id), /undone already/);
});

function figuresNow(s: ReturnType<typeof setup>) {
  const p = monthPlan(s.db, TODAY.slice(0, 7), TODAY);
  return { regular: p.monthly.bills + p.monthly.subscriptions, billsRemaining: p.billsRemaining, everyday: p.otherSpending, free: freeToSpend(s.db, TODAY).free };
}

test('two items that are one subscription: kept is the one paid most recently, the other stops and counts once', () => {
  const s = setup();
  netflix(s);
  const old = s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  reviewRecurring(s.db, old, { cancelled: true });
  reviewRecurring(s.db, old, { toCancel: false });
  s.db.prepare('UPDATE recurring SET active = 1 WHERE id = ?').run(old); // forgot to mark it cancelled
  const now = s.item('Netflix International', 'netflix international', 'Crest Card 1', 1299, ago(4, 10));
  assert.equal(s.regular(), 1099 + 1299, 'counted twice before');
  const sug = mergeSuggestions(s.db).find((x) => x.kind === 'items')!;
  assert.ok(sug, 'suggested');
  assert.deepEqual([sug.into.id, sug.from!.id], [now, old]);
  const before = s.ledger();
  const p = previewMerge(s.db, { ...sug.request, name: 'Netflix' });
  assert.equal(p.before.regular, 2398);
  assert.equal(p.after.regular, 1299);
  assert.deepEqual(p.nameChoices, ['Netflix International', 'Netflix']);
  const m = mergeRecurring(s.db, { ...sug.request, name: 'Netflix' });
  assert.equal(s.regular(), 1299, 'counted once');
  assert.equal(s.ledger(), before);
  const list = listRecurring(s.db);
  assert.ok(!list.some((x) => x.id === old), 'the merged item is no longer listed on its own');
  const kept = list.find((x) => x.id === now)!;
  assert.equal(kept.name, 'Netflix');
  assert.equal(kept.history.length, 10, 'its history includes what the other paid');
  assert.equal(kept.merges.length, 1);
  // Its old payments still count in their months, under the kept name, and it has no due dates of its own.
  const past = occurrences(s.db, ago(8, 1), ago(8, 28)).filter((o) => o.recurringId === old);
  assert.equal(past.length, 1);
  assert.equal(past[0].status, 'paid');
  assert.equal(past[0].name, 'Netflix');
  assert.equal(monthPlan(s.db, ago(8).slice(0, 7)).billsTotal, 1099);
  assert.equal(occurrences(s.db, TODAY, ago(-3)).filter((o) => o.recurringId === old).length, 0);
  assert.throws(() => updateRecurring(s.db, old, { name: 'x', type: 'subscription', amount: 1, frequency: 'monthly', startDate: ago(1), accountId: s.acc('Lark') }), /merged into another/);

  undoMerge(s.db, m.id);
  const back = listRecurring(s.db);
  assert.equal(back.find((x) => x.id === now)!.name, 'Netflix International');
  assert.equal(back.find((x) => x.id === old)!.active, true);
  assert.equal(s.regular(), 2398);
  assert.equal(s.ledger(), before);
});

test('separate subscriptions from one provider are never suggested; merging by hand warns', () => {
  const s = setup();
  for (let n = 6; n >= 1; n--) { s.spend(ago(n, 5), 'APPLE.COM/BILL', 'Northbank Current', 299); s.spend(ago(n, 12), 'APPLE.COM/BILL', 'Northbank Current', 1099); }
  const sug = suggestRecurring(s.db).filter((x) => x.name.toLowerCase().includes('apple'));
  assert.deepEqual(sug.map((x) => x.amount).sort((a, b) => a - b), [299, 1099], 'two suggestions, one per price');
  const icloud = s.item('iCloud', 'apple.com/bill', 'Northbank Current', 299, ago(6, 5));
  assert.deepEqual(suggestRecurring(s.db).filter((x) => x.name.toLowerCase().includes('apple')).map((x) => x.amount), [1099], 'tracking one plan still suggests the other');
  const music = s.item('Apple Music', 'apple.com/bill', 'Northbank Current', 1099, ago(6, 12));
  assert.equal(listRecurring(s.db).find((x) => x.id === icloud)!.history.length, 6);
  assert.equal(listRecurring(s.db).find((x) => x.id === music)!.history.length, 6);
  assert.equal(mergeSuggestions(s.db).length, 0);
  const p = previewMerge(s.db, { into: icloud, from: music });
  assert.match(p.warning, /same month 6 times/);
});

test('a subscription found under two descriptions is one suggestion; Add brings both, Not regular hides both', () => {
  const s = setup();
  for (let n = 6; n >= 4; n--) s.spend(ago(n), 'STREAMBOX.COM', 'Northbank Current', 899);
  for (let n = 3; n >= 1; n--) s.spend(ago(n, 11), 'STREAMBOX INTERNATIONAL', 'Crest Card 1', 899);
  const all = suggestRecurring(s.db).filter((x) => x.name.toLowerCase().includes('streambox'));
  assert.equal(all.length, 1);
  const sg = all[0];
  assert.equal(sg.count, 6);
  assert.equal(sg.accountId, s.acc('Crest Card 1'), 'the latest account');
  assert.deepEqual(sg.names.map((n) => [n.description, n.count, n.accountId]), [['STREAMBOX COM', 3, s.acc('Northbank Current')]]);
  assert.equal(sg.keys.length, 2);
  const id = createRecurring(s.db, { name: sg.name, type: sg.type, amount: sg.amount, frequency: sg.frequency, startDate: sg.startDate, accountId: sg.accountId, categoryId: sg.categoryId, matchPattern: sg.matchPattern, names: sg.names } as any);
  assert.equal(listRecurring(s.db).find((x) => x.id === id)!.history.length, 6);
  assert.equal(suggestRecurring(s.db).filter((x) => x.name.toLowerCase().includes('streambox')).length, 0);
  // Not regular, on a fresh copy: every key it was found under is dismissed, so neither description comes back.
  const t = setup();
  for (let n = 6; n >= 4; n--) t.spend(ago(n), 'STREAMBOX.COM', 'Northbank Current', 899);
  for (let n = 3; n >= 1; n--) t.spend(ago(n, 11), 'STREAMBOX INTERNATIONAL', 'Crest Card 1', 899);
  const one = suggestRecurring(t.db).find((x) => x.name.toLowerCase().includes('streambox'))!;
  for (const k of one.keys) dismissSuggestion(t.db, k);
  assert.equal(suggestRecurring(t.db).filter((x) => x.name.toLowerCase().includes('streambox')).length, 0);
});

test('cancelled, then back under a new name: the suggestion offers to bring the old history', () => {
  const s = setup();
  for (let n = 11; n >= 8; n--) s.spend(ago(n), 'STREAMIX.COM', 'Northbank Current', 999);
  const old = s.item('Streamix', 'streamix.com', 'Northbank Current', 999, ago(11));
  reviewRecurring(s.db, old, { cancelled: true });
  for (let n = 3; n >= 1; n--) s.spend(ago(n, 15), 'STREAMIX INTL', 'Crest Card 1', 1099);
  const sg = suggestRecurring(s.db).find((x) => x.name.toLowerCase().includes('streamix'))!;
  assert.deepEqual(sg.resumes, { id: old, name: 'Streamix' });
  const id = createRecurring(s.db, { name: 'Streamix', type: 'subscription', amount: sg.amount, frequency: 'monthly', startDate: sg.startDate, accountId: sg.accountId, categoryId: sg.categoryId, matchPattern: sg.matchPattern } as any);
  const p = previewMerge(s.db, { into: id, from: old });
  assert.equal(p.kept.id, id, 'the one running now is kept');
  assert.equal(p.item.summary.gaps.length, 1, 'the months it was stopped show as a gap');
  assert.equal(p.item.summary.count, 7);
  mergeRecurring(s.db, { into: id, from: old });
  assert.equal(listRecurring(s.db).find((x) => x.id === id)!.history.length, 7);
});

test('Not the same subscription stops the suggestion, and teaches purchase matching nothing', () => {
  const s = setup();
  netflix(s);
  s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  const sug = mergeSuggestions(s.db)[0];
  dismissMerge(s.db, sug.a, sug.b);
  assert.equal(mergeSuggestions(s.db).length, 0);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM merchant_aliases').get() as { n: number }).n, 0);
  assert.throws(() => dismissMerge(s.db, 'x', 'y'), /Missing/);
});

test('Undo leaves a payment changed since as it is, and says so', () => {
  const s = setup();
  netflix(s);
  const id = s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  const m = mergeRecurring(s.db, mergeSuggestions(s.db)[0].request);
  const due = (s.db.prepare('SELECT due_date FROM recurring_merge_links WHERE merge_id = ? ORDER BY due_date LIMIT 1').get(m.id) as { due_date: string }).due_date;
  setPayment(s.db, id, { dueDate: due, status: 'skipped' });
  const u = undoMerge(s.db, m.id);
  assert.equal(u.unlinked, 3);
  assert.equal(u.kept, 1);
});

test('guards: sharing, merged twice, itself, income; deleting the kept item gives the other back', () => {
  const s = setup();
  netflix(s);
  const old = s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  const now = s.item('Netflix International', 'netflix international', 'Crest Card 1', 1299, ago(4, 10));
  saveShares(s.db, old, [{ name: 'Sam', amount: 500, accountId: null, matchPattern: null } as any]);
  assert.equal(mergeSuggestions(s.db).filter((x) => x.kind === 'items').length, 0, 'not suggested while the other is shared');
  assert.throws(() => previewMerge(s.db, { into: now, from: old }), /shared with people/);
  saveShares(s.db, old, []);
  assert.throws(() => previewMerge(s.db, { into: now, from: now }), /another/);
  const pay = createRecurring(s.db, { name: 'Pay', type: 'income', amount: 100000, frequency: 'monthly', startDate: ago(3), accountId: s.acc('Northbank Current'), categoryId: s.cat('Salary') });
  assert.throws(() => previewMerge(s.db, { into: pay, from: now }), /Only bills and subscriptions/);
  const before = s.ledger();
  mergeRecurring(s.db, { into: now, from: old });
  assert.throws(() => mergeRecurring(s.db, { into: now, from: old }), /merged into another item already/);
  deleteRecurring(s.db, now);
  const back = s.db.prepare('SELECT active, merged_into FROM recurring WHERE id = ?').get(old) as { active: number; merged_into: number | null };
  assert.deepEqual({ ...back }, { active: 0, merged_into: null }, 'it comes back as an ended item');
  assert.equal(s.ledger(), before, 'no transaction was deleted');
});

test('a description added by hand in the form matches on its own account only', () => {
  const s = setup();
  netflix(s);
  s.spend(ago(2, 20), 'NETFLIX INTERNATIONAL', 'Lark', 1299); // someone else's card, by name only
  const id = s.item('Netflix', 'netflix.com', 'Northbank Current', 1099, ago(10));
  const r0 = listRecurring(s.db).find((x) => x.id === id)!;
  updateRecurring(s.db, id, { name: r0.name, type: r0.type, amount: r0.amount, frequency: r0.frequency, startDate: r0.startDate, accountId: r0.accountId, categoryId: r0.categoryId, matchPattern: r0.matchPattern, names: [{ pattern: 'netflix international', accountId: s.acc('Crest Card 1') }] });
  const r = listRecurring(s.db).find((x) => x.id === id)!;
  assert.equal(r.history.length, 10);
  assert.ok(!r.history.some((h) => h.paidDate === ago(2, 20)), 'not the payment on Lark');
  // Deleting a linked payment leaves the rest.
  deleteTransaction(s.db, r.history[0].transactionId!);
  assert.equal(listRecurring(s.db).find((x) => x.id === id)!.history.length, 9);
});

test('a bill whose amount varies is never offered other descriptions: its name alone could match anything', () => {
  const s = setup();
  for (let n = 6; n >= 4; n--) s.spend(ago(n), 'BRIGHTWATT ENERGY', 'Northbank Current', 7000 + n * 100, 'Bills & Utilities');
  for (let n = 3; n >= 1; n--) s.spend(ago(n), 'BRIGHTWATT ENERGY LTD DD', 'Crest Card 1', 7000 + n * 100, 'Bills & Utilities');
  s.item('Brightwatt', 'brightwatt energy', 'Northbank Current', 7400, ago(6), { variable: true, type: 'bill' });
  assert.equal(mergeSuggestions(s.db).filter((x) => x.kind === 'names').length, 0);
});

test('regression: fares at a few set prices are not split into "subscriptions"', () => {
  const s = setup();
  for (let n = 6; n >= 1; n--) for (const d of [3, 4, 10, 11, 17]) s.spend(ago(n, d), 'CITY TRANSIT TRAVEL CHARGE', 'Northbank Current', d === 17 ? 560 : 280, 'Transport');
  assert.equal(suggestRecurring(s.db).filter((x) => x.name.toLowerCase().includes('transit')).length, 0);
});
