import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createAccount } from '../server/admin.ts';
import { listAccounts } from '../server/queries.ts';
import { isaStatus, flexibleUse } from '../server/isa.ts';
import { setValuation } from '../server/investments.ts';
import { setFlexibleIsa, isFlexibleIsa } from '../server/contributions.ts';
import { addMoneyPutIn, updateMoneyPutIn, deleteMoneyPutIn, listMoneyPutIn, needsOpeningChoice, openingIsValue } from '../server/putin.ts';
import { investmentAccounts } from '../server/investing.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';

const TODAY = '2026-12-01';

/** A Moneybox ISA whose value (£6,300, growth included) was typed in as its balance. */
function setup() {
  const db = testDb();
  const id = createAccount(db, { name: 'Moneybox ISA', type: 'investment', wrapper: 'isa', institution: 'Moneybox', balance: 630000, balanceDate: '2026-11-30' } as any);
  return { db, id };
}
const acc = (db: any, id: number) => listAccounts(db).find((a) => a.id === id)!;
const isa = (db: any, id: number) => isaStatus(db, TODAY).accounts.find((a: any) => a.id === id)!;

test('the client\'s case: £4,000 this year counts, £2,000 from an earlier year doesn\'t, the value stays', () => {
  const { db, id } = setup();
  // The balance typed in: Coil asks whether it's the value or money put in.
  assert.deepEqual(needsOpeningChoice(db, id), { amount: 630000, date: '2026-11-30' });
  assert.throws(() => addMoneyPutIn(db, id, { date: '2026-05-10', amount: 400000 }), /value or money you put in/);
  openingIsValue(db, id);
  assert.equal(needsOpeningChoice(db, id), null);
  addMoneyPutIn(db, id, { date: '2026-05-10', amount: 400000 });
  addMoneyPutIn(db, id, { date: '2025-09-01', amount: 200000, note: 'Before Coil' });
  const a = acc(db, id);
  assert.equal(a.balance, 630000, 'the value is what was typed in');
  assert.equal(a.contributed, 600000);
  assert.equal(a.growth, 30000);
  const i = isa(db, id);
  assert.equal(i.used, 400000);
  assert.equal(i.flexible, false, 'not Trading 212: not flexible unless you say so');
  assert.equal(isaStatus(db, TODAY).used, 400000);
  // Investing summary.
  const inv = investmentAccounts(db);
  assert.deepEqual([inv.total.value, inv.total.putIn, inv.total.growth], [630000, 600000, 30000]);
});

test('one running entry, updated as more goes in', () => {
  const { db, id } = setup();
  openingIsValue(db, id);
  const e = addMoneyPutIn(db, id, { date: '2026-05-10', amount: 400000 });
  updateMoneyPutIn(db, id, e, { date: '2026-05-10', amount: 450000 });
  assert.equal(isa(db, id).used, 450000);
  assert.equal(acc(db, id).contributed, 450000);
  assert.equal(acc(db, id).balance, 630000, 'paid in before the value was taken: already in it');
  assert.equal(listMoneyPutIn(db, id)[0].amount, 450000);
  deleteMoneyPutIn(db, id, e);
  assert.equal(isa(db, id).used, 0);
});

test('money put in after the last value adds to the value; Update value replaces it', () => {
  const { db, id } = setup();
  openingIsValue(db, id);
  addMoneyPutIn(db, id, { date: '2026-12-01', amount: 10000 });
  assert.equal(acc(db, id).balance, 640000);
  setValuation(db, id, '2026-12-01', 655000);
  assert.equal(acc(db, id).balance, 655000);
});

test('a transfer in from another ISA is money put in but not this year\'s allowance', () => {
  const { db, id } = setup();
  openingIsValue(db, id);
  addMoneyPutIn(db, id, { date: '2026-06-01', amount: 300000, notThisYear: true, note: 'Transfer from old ISA' });
  addMoneyPutIn(db, id, { date: '2026-07-01', amount: 50000 });
  const i = isa(db, id);
  assert.equal(i.used, 50000);
  assert.equal(i.notThisYear, 300000);
  assert.equal(acc(db, id).contributed, 350000);
  assert.equal(listMoneyPutIn(db, id).find((x) => x.amount === 300000)!.notThisYear, true);
});

test('from one of your accounts: a real transfer, and not recorded twice', () => {
  const { db, id } = setup();
  openingIsValue(db, id);
  const bank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  addMoneyPutIn(db, id, { date: '2026-08-01', amount: 25000, fromAccountId: bank });
  assert.throws(() => addMoneyPutIn(db, id, { date: '2026-08-02', amount: 25000, fromAccountId: bank }), /already recorded/);
  assert.equal(isa(db, id).used, 25000);
  assert.throws(() => deleteMoneyPutIn(db, id, listMoneyPutIn(db, id)[0].id), /Transactions/);
});

test('not flexible: taking money out and putting it back uses allowance again; flexible doesn\'t', () => {
  const events = [{ date: '2026-05-01', amount: 100000 }, { date: '2026-06-01', amount: -50000 }, { date: '2026-07-01', amount: 50000 }];
  assert.equal(flexibleUse(events, false).used, 150000);
  assert.equal(flexibleUse(events, true).used, 100000);
  const { db, id } = setup();
  openingIsValue(db, id);
  const bank = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  addMoneyPutIn(db, id, { date: '2026-05-01', amount: 100000 });
  createTransaction(db, simpleToPostings({ kind: 'transfer', date: '2026-06-01', description: 'Withdrawal', accountId: id, toAccountId: bank, amount: 50000 } as any));
  addMoneyPutIn(db, id, { date: '2026-07-01', amount: 50000 });
  assert.equal(isa(db, id).used, 150000);
  setFlexibleIsa(db, id, true);
  assert.equal(isFlexibleIsa(db, id), true);
  assert.equal(isa(db, id).used, 100000);
});

test('"it\'s money put in" (no conversion) keeps the old meaning; non-ISAs can\'t skip allowance', () => {
  const db = testDb();
  const gia = createAccount(db, { name: 'General account', type: 'investment', balance: 0, balanceDate: '2026-11-30' } as any);
  assert.equal(needsOpeningChoice(db, gia), null, 'nothing to ask with a zero balance');
  assert.throws(() => addMoneyPutIn(db, gia, { date: '2026-06-01', amount: 100, notThisYear: true }), /Only ISAs/);
  assert.throws(() => addMoneyPutIn(db, gia, { date: '2099-01-01', amount: 100 }), /future/);
  assert.throws(() => addMoneyPutIn(db, gia, { date: '2026-06-01', amount: 0 }), /how much/);
});

test('"It\'s money I put in": recorded as a payment, worth the same until the value is updated', async () => {
  const { openingIsPutIn } = await import('../server/putin.ts');
  const { db, id } = setup();
  openingIsPutIn(db, id);
  assert.equal(needsOpeningChoice(db, id), null);
  const a = acc(db, id);
  assert.deepEqual([a.balance, a.contributed, a.growth], [630000, 630000, 0]);
  assert.equal(listMoneyPutIn(db, id)[0].note, 'Opening balance');
});
