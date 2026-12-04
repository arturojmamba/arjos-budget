import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings, deleteTransaction } from '../server/ledger.ts';
import { getTransaction } from '../server/queries.ts';
import { createRecurring, setPayment, deleteRecurring } from '../server/recurring.ts';
import { saveShares, listShares } from '../server/shares.ts';
import { setOwed, linkPayback } from '../server/owed.ts';
import { todayIso, addDays } from '../server/dates.ts';

function setup() {
  const db = testDb();
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'expense'").get(n) as { id: number }).id;
  const due = addDays(todayIso(), -3);
  const bill = createRecurring(db, { name: 'Streamly', matchPattern: 'streamly', type: 'subscription', amount: 1800, frequency: 'monthly', startDate: due, accountId: acc, categoryId: cat('Entertainment') });
  saveShares(db, bill, [{ name: 'Sam', amount: 600 }, { name: 'Priya', amount: 600 }]);
  const pay = (amount = 1800, description = 'STREAMLY FAMILY') =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date: due, description, accountId: acc, amount, categoryId: cat('Entertainment') }));
  const moneyIn = (amount: number, description: string) =>
    createTransaction(db, simpleToPostings({ kind: 'income', date: addDays(due, 1), description, accountId: acc, amount, categoryId: null }));
  const owed = (txn: number) => (getTransaction(db, txn)?.owed ?? []).map((o) => [o.name, o.amount, o.paid, o.fromBill]);
  const shares = () => listShares(db, bill).map((s) => ({ id: s.id, name: s.name, amount: s.amount }));
  return { db, acc, cat, due, bill, pay, moneyIn, owed, shares };
}

test('bill shares: a matched payment is owed by each person sharing the bill', () => {
  const { pay, owed } = setup();
  const p = pay();
  assert.deepEqual(owed(p), [['Sam', 600, 0, 'Streamly'], ['Priya', 600, 0, 'Streamly']]);
});

test('bill shares: changing people or amounts updates cycles not paid back yet', () => {
  const { db, bill, pay, moneyIn, owed, shares } = setup();
  const p = pay();
  const sam = getTransaction(db, p)!.owed.find((o) => o.name === 'Sam')!;
  linkPayback(db, sam.id, moneyIn(600, 'FROM SAM'));
  const [s, pr] = shares();
  saveShares(db, bill, [{ id: s.id, name: 'Sam', amount: 500 }, { id: pr.id, name: 'Priya K', amount: 400 }, { name: 'Jo', amount: 300 }]);
  assert.deepEqual(owed(p), [['Sam', 600, 600, 'Streamly'], ['Priya K', 400, 0, 'Streamly'], ['Jo', 300, 0, 'Streamly']], 'Sam has paid, so keeps 6.00');
  // Sam stops sharing: what he paid back stays owed on that payment, as if split by hand.
  saveShares(db, bill, [{ id: pr.id, name: 'Priya K', amount: 400 }]);
  assert.deepEqual(owed(p), [['Priya K', 400, 0, 'Streamly'], ['Sam', 600, 600, null]]);
});

test('bill shares: unmatching the cycle releases pay-backs; a part payment owes nothing', () => {
  const { db, bill, due, pay, moneyIn, owed } = setup();
  const p = pay();
  const sam = getTransaction(db, p)!.owed.find((o) => o.name === 'Sam')!;
  const back = moneyIn(600, 'FROM SAM');
  linkPayback(db, sam.id, back);
  setPayment(db, bill, { dueDate: due, status: 'unpaid' });
  assert.deepEqual(owed(p), []);
  assert.equal(getTransaction(db, back)!.kind, 'income');
  assert.equal(getTransaction(db, back)!.moneyBack, null);
  setPayment(db, bill, { dueDate: due, status: 'paid', transactionId: p });
  assert.equal(owed(p).length, 2, 'linked by hand: owed again');
  deleteTransaction(db, p);
  const small = pay(1000, 'STREAMLY PART');
  setPayment(db, bill, { dueDate: due, status: 'paid', transactionId: small });
  assert.deepEqual(owed(small), [], 'too small to leave you a share');
});

test('bill shares: Split with people on a bill payment keeps the bill\'s people', () => {
  const { db, pay, owed } = setup();
  const p = pay();
  setOwed(db, p, [{ name: 'Alex', amount: 300 }]);
  assert.deepEqual(owed(p).map((o) => o[0]), ['Sam', 'Priya', 'Alex']);
  assert.throws(() => setOwed(db, p, [{ name: 'Alex', amount: 600 }]), /leave your own share/);
  setOwed(db, p, []);
  assert.deepEqual(owed(p).map((o) => o[0]), ['Sam', 'Priya']);
});

test('bill shares: deleting the bill drops what is still owed, keeps what was paid back', () => {
  const { db, bill, pay, moneyIn, owed } = setup();
  const p = pay();
  const sam = getTransaction(db, p)!.owed.find((o) => o.name === 'Sam')!;
  linkPayback(db, sam.id, moneyIn(600, 'FROM SAM'));
  deleteRecurring(db, bill);
  assert.deepEqual(owed(p), [['Sam', 600, 600, null]]);
});

test('bill shares: money in before the bill is paid waits, then pays back that cycle in the bill\'s month', async () => {
  const { guessPayback, paymentsInFor } = await import('../server/owed.ts');
  const { db, acc, cat, due, pay, owed } = setup();
  // Sam pays a few days early; Priya pays into another account than the one set for her.
  const other = (db.prepare("SELECT id FROM accounts WHERE name != 'Northbank Current' AND type = 'current' LIMIT 1").get() as { id: number } | undefined)?.id;
  const early = createTransaction(db, simpleToPostings({ kind: 'income', date: addDays(due, -4), description: 'SAM FOR STREAMLY', accountId: acc, amount: 600, categoryId: null }));
  assert.equal(getTransaction(db, early)!.moneyBack, null, 'nothing owed yet');
  const p = pay();
  const back = getTransaction(db, early)!;
  assert.equal(back.moneyBack?.name, 'Sam');
  assert.equal(back.kind, 'expense');
  assert.equal(back.period, getTransaction(db, p)!.period);
  assert.equal(back.postings[0].categoryId, cat('Entertainment'));
  assert.deepEqual(owed(p).map((o) => [o[0], o[2]]), [['Sam', 600], ['Priya', 0]]);
  // Priya: same rule for import guesses and for "Paid back", in the cycle's window, either side of the due date.
  const priya = getTransaction(db, p)!.owed.find((o) => o.name === 'Priya')!;
  assert.equal(guessPayback(db, 'PRIYA', 600, addDays(due, -10), acc, new Map())?.name, 'Priya');
  assert.equal(guessPayback(db, 'PRIYA', 600, addDays(due, 40), acc, new Map()), null, 'next cycle\'s window');
  if (other) assert.equal(guessPayback(db, 'PRIYA', 600, due, other, new Map())?.name, 'Priya', 'no account set for her: any account');
  createTransaction(db, simpleToPostings({ kind: 'income', date: addDays(due, -6), description: 'PRIYA', accountId: acc, amount: 600, categoryId: null }));
  assert.equal(paymentsInFor(db, priya.id)[0]?.likely, true, 'before the payment, inside the window');
});

test('bill shares: the Bills grid and Payday read who paid from what\'s owed on each payment', async () => {
  const { listRecurring } = await import('../server/recurring.ts');
  const { payday } = await import('../server/payday.ts');
  const { forgiveOwed } = await import('../server/owed.ts');
  const { db, bill, due, pay, moneyIn } = setup();
  const cycle = () => listRecurring(db).find((r: any) => r.id === bill)!.shareCycles.find((c: any) => c.dueDate === due)!;
  const loose = () => payday(db).close.looseEnds.filter((l: any) => l.title.startsWith('Streamly'));
  // Money from Sam before the bill is paid: nothing owed yet, so nothing to chase either.
  moneyIn(600, 'SAM');
  assert.equal(cycle().matched, false);
  assert.equal(cycle().paidCount, 0);
  assert.equal(loose().length, 0);
  const p = pay();
  assert.equal(cycle().matched, true);
  assert.deepEqual(cycle().people.map((x: any) => [x.name, x.paid]), [['Sam', 600], ['Priya', 0]]);
  assert.match(loose()[0].title, /1 of 2 haven't paid you back/);
  forgiveOwed(db, getTransaction(db, p)!.owed.find((o) => o.name === 'Priya')!.id);
  assert.equal(cycle().people[1].forgotten, true);
  assert.equal(loose().length, 0, 'forgotten: no longer chased');
});

test('bill shares: money filed into the bill\'s category the old way is plain money in once unlinked', async () => {
  const { unlink: unlinkPayback } = await import('../server/moneyback.ts');
  const { db, acc, cat, due, pay } = setup();
  // Before pay-backs were linked, Sam's money was filed straight into the bill's category, in the month it came.
  const old = createTransaction(db, simpleToPostings({ kind: 'expense', refund: true, date: addDays(due, 1), description: 'SAM', accountId: acc, amount: 600, categoryId: cat('Entertainment') }));
  const arrived = getTransaction(db, old)!.period;
  pay();
  assert.equal(getTransaction(db, old)!.moneyBack?.name, 'Sam');
  unlinkPayback(db, old);
  const t = getTransaction(db, old)!;
  assert.equal(t.kind, 'income');
  assert.equal(t.postings[0].categoryId, null);
  assert.equal(t.period, arrived);
});

test('bill shares: Plan counts a shared bill at your share once, before and after they pay you back', async () => {
  const { plan } = await import('../server/plan.ts');
  const { monthOf } = await import('../server/dates.ts');
  const { db, due, pay, moneyIn } = setup();
  const month = monthOf(due);
  const free = () => plan(db, month, todayIso()).freeToSpend;
  const p = pay();
  const before = free();
  const back = moneyIn(600, 'MONEY IN');
  const sam = getTransaction(db, p)!.owed.find((o) => o.name === 'Sam')!;
  linkPayback(db, sam.id, back);
  assert.equal(getTransaction(db, back)!.period, month);
  assert.equal(free(), before, 'Sam paying his share back doesn\'t make you better off: you only planned your share');
  assert.ok(plan(db, month, todayIso()).spending.everyday >= 0);
});
