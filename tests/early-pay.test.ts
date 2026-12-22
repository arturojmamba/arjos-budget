/** Pay that lands well before its payday, as December's often does, still belongs to that payday (docs/specs/your-pay.md). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, updateTransaction } from '../server/ledger.ts';
import { autoMatch, createRecurring, occurrences, repairEarlyPay } from '../server/recurring.ts';
import { payCycle } from '../server/paycycle.ts';
import { payday, paydayStatus, setCheck, completePayday, paydayLogs } from '../server/payday.ts';
import { freeToSpend } from '../server/freetospend.ts';
import { plan } from '../server/plan.ts';

const PAY = 240000;
function world(o: { startDate?: string; schedule?: 'last_working_day' | 'fixed' } = {}) {
  const db = testDb();
  const current = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare("SELECT id FROM categories WHERE name = ? AND kind = 'income'").get(n) as { id: number }).id;
  const salary = createRecurring(db, { name: 'Salary', type: 'income', amount: PAY, frequency: 'monthly', schedule: o.schedule ?? 'last_working_day', startDate: o.startDate ?? '2026-10-30', accountId: current, categoryId: cat('Salary') });
  const land = (date: string, x: { amount?: number; description?: string; categoryId?: number | null; period?: string } = {}) => {
    const id = createTransaction(db, { date, description: x.description ?? 'SALARY', kind: 'income', period: x.period, postings: [{ accountId: current, amount: x.amount ?? PAY, categoryId: x.categoryId === undefined ? cat('Salary') : x.categoryId }] });
    autoMatch(db, undefined, date);
    return id;
  };
  const period = (id: number) => (db.prepare('SELECT period FROM transactions WHERE id = ?').get(id) as { period: string }).period;
  return { db, current, cat, salary, land, period };
}

for (const day of ['2026-12-18', '2026-12-22', '2026-12-24']) {
  test(`December's pay landing on ${day} counts for January, once`, () => {
    const { db, land, period } = world();
    land('2026-11-30');
    const before = freeToSpend(db, day).free;
    const id = land(day);
    assert.equal(period(id), '2027-01');
    const occ = occurrences(db, '2026-12-01', '2026-12-31', day).filter((o) => o.type === 'income');
    assert.deepEqual(occ.map((o) => [o.dueDate, o.status, o.paidDate, o.period]), [['2026-12-31', 'paid', day, '2027-01']], 'not expected again on the 31st');
    const c = payCycle(db, day);
    assert.deepEqual([c.start, c.end, c.previous, c.fundedMonth], [day, '2027-01-29', '2026-11-30', '2027-01']);
    const f = freeToSpend(db, day);
    assert.equal(f.free, before, "December's figure doesn't change");
    assert.deepEqual([f.next?.month, f.next?.payday, f.nextPayday], ['2027-01', day, '2027-01-29']);
    assert.equal(plan(db, '2027-01', day).income.planned, PAY);
    assert.equal(plan(db, '2026-12', day).income.planned, PAY, "November's pay only");
  });
}

test('Payday opens for the early pay, and its ticks and log hold whichever date they were made under', () => {
  const { db, land } = world();
  land('2026-11-30');
  setCheck(db, '2026-12-31', 'plan', true); // planned ahead, before it landed
  land('2026-12-22');
  const p = payday(db, null, '2026-12-22');
  assert.deepEqual([p.cycle, p.period, p.next, p.nextPeriod, p.closing], ['2026-12-22', '2027-01', '2027-01-29', '2027-02', '2026-12']);
  assert.deepEqual([p.pay.arrived, p.pay.actual, p.pay.actualDate], [true, PAY, '2026-12-22']);
  assert.equal(p.steps.plan, true);
  assert.equal(payday(db, p.previous, '2026-12-22').cycle, '2026-11-30');
  assert.equal(payday(db, '2026-11-30', '2026-12-22').next, '2026-12-22');
  assert.deepEqual([paydayStatus(db, '2026-12-22').cycle, paydayStatus(db, '2026-12-22').period, paydayStatus(db, '2026-12-22').show], ['2026-12-22', '2027-01', true]);
  completePayday(db, p.cycle, '2026-12-22');
  assert.ok(payday(db, null, '2026-12-23').completedAt);
  assert.equal(paydayLogs(db, '2026-12-23').length, 1);
});

test('what isn’t early pay stays in the month it lands', () => {
  const { db, current, cat, land, period } = world();
  assert.equal(period(land('2026-12-10')), '2026-12', 'three weeks before payday');
  assert.equal(period(land('2026-12-21', { amount: 50000 })), '2026-12', 'far less than the usual pay');
  assert.equal(period(land('2026-12-21', { categoryId: cat('Gifts'), description: 'GIFT' })), '2026-12', 'another category');
  createRecurring(db, { name: 'Second job', type: 'income', amount: 230000, frequency: 'monthly', startDate: '2026-10-20', accountId: current, categoryId: cat('Salary') });
  assert.equal(period(land('2026-12-20', { amount: 230000, description: 'SECOND JOB' })), '2026-12', 'another income due that day');
  assert.equal(period(land('2026-12-22')), '2027-01');
  assert.equal(period(land('2026-12-23')), '2026-12', 'that payday is already paid');
});

test('a mid-month payday paid early still funds its own month', () => {
  const { db, land, period } = world({ schedule: 'fixed', startDate: '2026-10-15' });
  assert.equal(period(land('2026-12-08')), '2026-12');
  assert.deepEqual([payCycle(db, '2026-12-09').start, payCycle(db, '2026-12-09').fundedMonth], ['2026-12-08', '2026-12']);
});

test('a month you choose wins, and editing the notes keeps the month Coil chose', () => {
  const { db, current, cat, land, period } = world();
  const chosen = land('2026-12-22');
  const input = { date: '2026-12-22', description: 'SALARY', kind: 'income' as const, postings: [{ accountId: current, amount: PAY, categoryId: cat('Salary') }] };
  updateTransaction(db, chosen, { ...input, notes: 'Early for Christmas' });
  assert.equal(period(chosen), '2027-01');
  updateTransaction(db, chosen, { ...input, period: '2026-12' });
  autoMatch(db, undefined, '2026-12-23');
  assert.equal(period(chosen), '2026-12');
});

test('pay with no category is moved when Bills links it by name', () => {
  const { land, period } = world();
  assert.equal(period(land('2026-12-22', { categoryId: null })), '2027-01');
});

test('pay recorded before the update is moved once', () => {
  const { db, land, period } = world();
  const id = land('2026-12-22', { description: 'ACME LTD' }); // a name Bills doesn't know
  db.prepare("UPDATE transactions SET period = '2026-12' WHERE id = ?").run(id); // as 1.21.50 left it
  assert.equal(repairEarlyPay(db, '2026-12-22'), 1);
  assert.equal(period(id), '2027-01');
  db.prepare("UPDATE transactions SET period = '2026-12' WHERE id = ?").run(id);
  assert.equal(repairEarlyPay(db, '2026-12-23'), 0);
  assert.equal(period(id), '2026-12');
});
