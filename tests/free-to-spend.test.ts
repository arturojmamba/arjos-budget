/**
 * Free to spend on the days around payday, how current statements are, and planned purchases in the score.
 * One fictional household: £2,400 pay on the last working day into Northbank Current, Rent £1,000 on the 1st,
 * Energy £85 on the 26th, £300 to Harbour Savings on the 2nd, and £895 of everyday spending in November.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { openDb } from '../server/db.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createRecurring, occurrences, notYetSeen } from '../server/recurring.ts';
import { freeToSpend, type FreeSum } from '../server/freetospend.ts';
import { freshness, accountFreshness } from '../server/freshness.ts';
import { commitImport } from '../server/importers/import.ts';
import { addDays } from '../server/dates.ts';
import { weekScores } from '../server/score.ts';
import { createPlan, confirmPurchase } from '../server/purchases.ts';

function household({ salary = true } = {}) {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-09-30'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  if (salary) createRecurring(db, { name: 'Salary', type: 'income', amount: 240000, frequency: 'monthly', startDate: '2026-10-30', schedule: 'last_working_day', accountId: northbank, categoryId: cat('Salary', 'income') });
  createRecurring(db, { name: 'Rent', type: 'bill', amount: 100000, frequency: 'monthly', startDate: '2026-11-01', accountId: northbank, categoryId: cat('Rent / Housing') });
  createRecurring(db, { name: 'Energy', type: 'bill', amount: 8500, frequency: 'monthly', startDate: '2026-11-26', accountId: northbank, categoryId: cat('Bills & Utilities') });
  createRecurring(db, { name: 'Harbour Savings', type: 'saving', amount: 30000, frequency: 'monthly', startDate: '2026-11-02', accountId: northbank, transferAccountId: harbour });
  const add = (kind: 'income' | 'expense', date: string, description: string, pence: number, category: string) =>
    createTransaction(db, simpleToPostings({ kind, date, description, accountId: northbank, amount: pence, categoryId: cat(category, kind === 'income' ? 'income' : 'expense') } as any));
  if (salary) add('income', '2026-10-30', 'NORTHWIND LTD SALARY', 240000, 'Salary');
  add('expense', '2026-11-01', 'HOMELET RENT', 100000, 'Rent / Housing');
  createTransaction(db, simpleToPostings({ kind: 'transfer', date: '2026-11-02', description: 'To Harbour', accountId: northbank, toAccountId: harbour, amount: 30000 } as any));
  // £895 of everyday spending through November.
  for (const [d, p] of [['2026-11-03', 21500], ['2026-11-09', 23000], ['2026-11-16', 22000], ['2026-11-23', 23000]] as const) add('expense', d, 'BASKETCO', p, 'Groceries');
  return { db, northbank, harbour, cat, add };
}

/** Every Free to spend figure is its own sum, line by line. */
function adds(s: FreeSum) {
  assert.equal(s.income.total - s.bills.total - s.savings.total - s.debts.total - s.everyday, s.free);
}

test('the day before payday: the rest of November, today counted', () => {
  const { db } = household();
  const f = freeToSpend(db, '2026-11-29');
  assert.equal(f.month, '2026-11');
  assert.equal(f.free, 12000);
  assert.equal(f.daysLeft, 2);
  assert.equal(f.perDay, 6000);
  assert.equal(f.lastDay, false);
  assert.equal(f.next, null, "December's pay hasn't landed");
  assert.equal(f.nextPayday, '2026-11-30');
  adds(f.sum);
  assert.deepEqual(f.sum.bills.items.map((b) => [b.name, b.amount, b.done]), [['Rent', 100000, true], ['Energy', 8500, false]]);
});

test("payday at the end of the month: today is November's last day, and December comes separately from the 1st", () => {
  const { db } = household();
  const f = freeToSpend(db, '2026-11-30');
  assert.equal(f.month, '2026-11');
  assert.equal(f.free, 12000, 'pay for December leaves November alone');
  assert.equal(f.daysLeft, 1);
  assert.equal(f.lastDay, true);
  assert.equal(f.perDay, 12000);
  assert.ok(f.next);
  assert.equal(f.next.month, '2026-12');
  assert.equal(f.next.payday, '2026-11-30');
  assert.equal(f.next.first, '2026-12-01');
  assert.equal(f.next.days, 31);
  assert.equal(f.next.free, 240000 - 100000 - 8500 - 30000);
  assert.equal(f.next.perDay, Math.floor(101500 / 31));
  adds(f.next.sum);
  // The rings follow the month too: nearly all of November gone.
  assert.ok(f.time > 0.98);
});

test('the turn of the month: December, all 31 days', () => {
  const { db } = household();
  const f = freeToSpend(db, '2026-12-01');
  assert.equal(f.month, '2026-12');
  assert.equal(f.daysLeft, 31);
  assert.equal(f.free, 101500);
  assert.equal(f.perDay, 3274);
  assert.equal(f.next, null);
  assert.equal(f.nextPayday, '2026-12-31');
  assert.ok(f.time < 0.02);
  adds(f.sum);
});

test('no payday set up: the calendar month, counting what has arrived', () => {
  const { db, add } = household({ salary: false });
  for (const [d, p] of [['2026-11-06', 80000], ['2026-11-18', 90000], ['2026-11-27', 82000]] as const) add('income', d, 'CLIENT', p, 'Freelance');
  const f = freeToSpend(db, '2026-11-30');
  assert.equal(f.hasPay, false);
  assert.equal(f.nextPayday, null);
  assert.equal(f.next, null);
  assert.equal(f.daysLeft, 1);
  assert.equal(f.sum.income.total, 252000);
  assert.equal(f.free, 252000 - 100000 - 8500 - 30000 - 89500);
  adds(f.sum);
});

// ---------------------------------------------------------------------------
// How current: what a statement covers, not when it was imported

const row = (i: number, date: string, description: string, amount: number, action: 'create' | 'skip' = 'create', status = 'new') => ({
  index: i, date, description, bankDescription: description, amount, hash: `${description}-${date}-${i}`, action, kind: 'expense' as const, categoryId: null, transferAccountId: null, status: status as any,
});

test('an import records the last date its statement covers, even when that row was a duplicate', () => {
  const { db, northbank } = household();
  const res = commitImport(db, { accountId: northbank, rows: [row(0, '2026-11-20', 'DAILY GRIND', 418), row(1, '2026-11-25', 'BASKETCO', 23000, 'skip', 'duplicate')] });
  assert.equal((db.prepare('SELECT covers_to FROM import_batches WHERE id = ?').get(res.batchId) as any).covers_to, '2026-11-25');
});

test('each account says how current it is: imported, added by hand, a balance only, or nothing yet', () => {
  const { db, northbank } = household();
  const crest = (db.prepare("SELECT id FROM accounts WHERE name = 'Crest Card 1'").get() as { id: number }).id;
  commitImport(db, { accountId: northbank, rows: [row(0, '2026-11-25', 'QUICKBITE', 2129)] });
  commitImport(db, { accountId: crest, rows: [row(0, '2026-11-17', 'CITY TRANSIT', 840)] });
  const f = freshness(db, '2026-11-30');
  const by = (n: string) => f.accounts.find((a) => a.name === n)!;
  assert.equal(by('Northbank Current').source, 'import');
  assert.equal(by('Northbank Current').coversTo, '2026-11-25');
  assert.equal(by('Crest Card 1').behind, 13);
  assert.equal(f.oldest!.name, 'Crest Card 1');
  assert.deepEqual(f.behind.map((a) => a.name), ['Crest Card 1'], 'Northbank is 5 days behind: under a week');
  assert.equal(by('Harbour Savings').source, 'manual', 'savings moved in by hand');
  assert.equal(by('Lark').source, 'none');
  // A savings account with only a balance.
  db.exec("DELETE FROM postings WHERE account_id = (SELECT id FROM accounts WHERE name = 'Harbour Savings')");
  assert.equal(accountFreshness(db, '2026-11-30').find((a) => a.name === 'Harbour Savings')!.balanceOnly, true);
});

test("a bill after the statement's last date is not yet seen, not overdue; it's overdue once a statement covers it", () => {
  const { db, northbank } = household();
  commitImport(db, { accountId: northbank, rows: [row(0, '2026-11-25', 'QUICKBITE', 2129)] });
  const energy = () => occurrences(db, '2026-11-01', '2026-11-30', '2026-11-30').find((o) => o.name === 'Energy')!;
  assert.equal(energy().status, 'due', 'four days late, but the statement stops the day before it was due');
  assert.equal(energy().seenTo, '2026-11-25');
  assert.equal(notYetSeen(energy()), true);
  commitImport(db, { accountId: northbank, rows: [row(0, '2026-11-29', 'CORNER DELI', 620)] });
  assert.equal(energy().status, 'overdue');
  assert.equal(notYetSeen(energy()), false);
});

test("an account you don't import into goes by the date alone", () => {
  const { db } = household();
  const energy = occurrences(db, '2026-11-01', '2026-11-30', '2026-11-30').find((o) => o.name === 'Energy')!;
  assert.equal(energy.seenTo, null);
  assert.equal(energy.status, 'overdue');
  assert.equal(notYetSeen(energy), false);
});

// ---------------------------------------------------------------------------
// The Coil score: a purchase you planned isn't a surprise

test('a confirmed, imported and matched £300 purchase loses no points; an unrelated one and an unconfirmed simulation do', () => {
  const { db, northbank, add } = household();
  // Eight usual weeks of £10 a day before Monday 9 November.
  for (let d = 0; d < 56; d++) add('expense', addDays('2026-09-14', d), 'MARKETFIELD', 1000, 'Groceries');
  const plan = (name: string) => createPlan(db, { purchase: { name, price: 30000, date: '2026-11-11', priority: 'important' }, options: [{ id: 'a', kind: 'outright' }] });
  confirmPurchase(db, plan('Standing desk'), { optionId: 'a', fromAccountId: northbank, shop: 'DESKWELL' }, '2026-11-10');
  plan('New bike'); // saved, never confirmed
  add('expense', '2026-11-11', 'DESKWELL', 30000, 'Shopping');
  add('expense', '2026-11-12', 'SPOKE AND CHAIN', 30000, 'Shopping');
  const w = weekScores(db, { week: '2026-11-09' }, '2026-11-20').week!;
  assert.deepEqual(w.planned.map((p) => [p.label, p.plan]), [['DESKWELL', 'Standing desk']]);
  assert.deepEqual(w.surprises.filter((s) => s.kind === 'one-off').map((s) => s.label), ['SPOKE AND CHAIN']);
  assert.equal(w.parts.surprises, 20 - 5 * w.surprises.length);
});

test('a confirmed purchase whose payment never matched is still a surprise', () => {
  const { db, northbank, add } = household();
  for (let d = 0; d < 56; d++) add('expense', addDays('2026-09-14', d), 'MARKETFIELD', 1000, 'Groceries');
  confirmPurchase(db, createPlan(db, { purchase: { name: 'Standing desk', price: 30000, date: '2026-11-11', priority: 'important' }, options: [{ id: 'a', kind: 'outright' }] }),
    { optionId: 'a', fromAccountId: northbank, shop: 'DESKWELL' }, '2026-11-10');
  add('expense', '2026-11-11', 'OFFICE BARN', 30000, 'Shopping'); // a different shop: not matched
  const w = weekScores(db, { week: '2026-11-09' }, '2026-11-20').week!;
  assert.equal(w.planned.length, 0);
  assert.ok(w.surprises.some((s) => s.label === 'OFFICE BARN'));
});

// ---------------------------------------------------------------------------
// Set up Coil: three steps, resumable, with manual and irregular paths

import { setupStatus, setupStep, payPreview } from '../server/setup.ts';
import { yourPay } from '../server/paycycle.ts';

test('the guide: main account, then a statement or by hand, then pay and the month it funds; Later keeps the step', () => {
  const db = testDb();
  const today = '2026-11-29';
  assert.equal(setupStatus(db, today).state!.step, 1);
  let s = setupStep(db, { action: 'account', name: 'Northbank Current', balance: 124018, balanceDate: today }, today);
  assert.equal(s.state!.step, 2);
  assert.equal(s.account!.name, 'Northbank Current');
  s = setupStep(db, { action: 'later' }, today);
  assert.equal(s.show, true, 'Later keeps it, to resume');
  assert.equal(s.state!.later, true);
  assert.equal(setupStatus(db, today).state!.step, 2, 'and the same step');
  s = setupStep(db, { action: 'statement', how: 'manual' }, today);
  assert.equal(s.state!.step, 3);
  assert.equal(s.state!.later, false);
  assert.deepEqual(payPreview(db, 'last_working_day', 1, today), { payday: '2026-11-30', funds: '2026-12' });
  assert.deepEqual(payPreview(db, 'fixed', 15, today), { payday: '2026-12-15', funds: '2026-12' });
  s = setupStep(db, { action: 'pay', amount: 240000, schedule: 'last_working_day' }, today);
  assert.equal(s.show, false);
  assert.equal(yourPay(db, today)!.amount, 240000);
});

test('the guide: irregular income finishes it without a payday; a statement imported from Import moves it on', () => {
  const db = testDb();
  const today = '2026-11-29';
  const s = setupStep(db, { action: 'account', name: 'Lark Current', balance: 5000, balanceDate: today }, today);
  commitImport(db, { accountId: s.account!.id, rows: [row(0, '2026-11-27', 'CLIENT', 50000)] });
  assert.equal(setupStatus(db, today).state!.step, 3);
  assert.equal(setupStatus(db, today).state!.statement, 'imported');
  assert.equal(setupStep(db, { action: 'irregular' }, today).show, false);
  assert.equal(yourPay(db, today), null);
});

test('an established household never sees the guide', () => {
  const { db } = household();
  assert.equal(setupStatus(db, '2026-11-29').show, false);
});

test('on a brand-new database the guide sets up the starter Current account instead of adding a second one', () => {
  const db = openDb(':memory:');
  const today = '2026-12-11';
  const before = db.prepare("SELECT id FROM accounts WHERE type = 'current'").all() as { id: number }[];
  assert.equal(before.length, 1);
  const s = setupStep(db, { action: 'account', name: 'Harbour Current', balance: 124050, balanceDate: today }, today);
  assert.equal(s.state!.accountId, before[0].id);
  const after = db.prepare("SELECT name, anchor_balance, anchor_date FROM accounts WHERE type = 'current'").all();
  assert.deepEqual(after.map((a: any) => [a.name, a.anchor_balance, a.anchor_date]), [['Harbour Current', 124050, today]]);
});

test('a statement you imported in the last week isn’t asked for again, however long ago its last transaction was', () => {
  const { db, northbank } = household();
  const add = (date: string, importedAt: string, status = 'new') => {
    const { batchId } = commitImport(db, { accountId: northbank, rows: [row(0, date, 'QUICKBITE', 2129, status === 'duplicate' ? 'skip' : 'create', status)] });
    db.prepare('UPDATE import_batches SET imported_at = ? WHERE id = ?').run(importedAt, batchId);
  };
  const behind = (today: string) => freshness(db, today).behind.map((a) => a.name);
  add('2026-12-15', '2026-12-16 09:00:00');
  assert.deepEqual(behind('2026-12-22'), []);
  assert.deepEqual(behind('2026-12-23'), ['Northbank Current'], 'a week after the import');
  add('2026-11-30', '2026-12-23 09:00:00');
  assert.deepEqual(behind('2026-12-23'), ['Northbank Current'], 'importing an older statement changes nothing');
  add('2026-12-15', '2026-12-23 10:00:00', 'duplicate');
  assert.deepEqual(behind('2026-12-23'), [], 'the same rows again: nothing new, but checked today');
  assert.equal(freshness(db, '2026-12-23').oldest!.coversTo, '2026-12-15', 'it still says how far it goes');
});

test('importing only an old statement still leaves the account behind', () => {
  const { db, northbank } = household();
  const { batchId } = commitImport(db, { accountId: northbank, rows: [row(0, '2026-11-30', 'QUICKBITE', 2129)] });
  db.prepare("UPDATE import_batches SET imported_at = '2026-12-22 09:00:00' WHERE id = ?").run(batchId);
  assert.deepEqual(freshness(db, '2026-12-22').behind.map((a) => a.name), ['Northbank Current']);
});
