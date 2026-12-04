import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { updateAccount } from '../server/admin.ts';
import { listGoals, createGoal, updateGoal, moveMoney, deleteGoal, archiveGoal, recordReached } from '../server/goals.ts';

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2025-12-31'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const move = (date: string, amount: number, from: number, to: number) =>
    createTransaction(db, simpleToPostings({ kind: 'transfer', date, description: 'Move', accountId: from, toAccountId: to, amount }));
  const goal = (name: string, today = '2026-06-20') => listGoals(db, today).goals.find((g) => g.name === name)!;
  return { db, acc, move, goal };
}

test('one goal follows the whole account; money added each month is new money saved into it', () => {
  const { db, acc, move, goal } = setup();
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  createGoal(db, { name: 'Emergency fund', accountId: harbour, target: 300000, isEmergency: true, monthlyTarget: 50000 });
  move('2026-04-02', 50000, northbank, harbour);
  move('2026-05-02', 50000, northbank, harbour);
  move('2026-06-02', 30000, northbank, harbour);
  move('2026-06-10', 5000, harbour, northbank);
  const g = goal('Emergency fund');
  assert.equal(g.mode, 'rest');
  assert.equal(g.saved, 125000);
  assert.equal(g.thisMonth, 25000);
  assert.equal(g.remaining, 175000);
  assert.deepEqual(g.history.slice(-3).map((h) => [h.month, h.saved, h.added]), [['2026-04', 50000, 50000], ['2026-05', 100000, 50000], ['2026-06', 125000, 25000]]);
  assert.equal(g.eta, '2026-12', '£1,750 left at the Mar–May average of about £333 a month');
  assert.equal(g.status, 'on_track');
});

test('splitting an account: money set aside for goals, the rest goes to the main one', () => {
  const { db, acc, move, goal } = setup();
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  move('2026-05-01', 400000, northbank, harbour);
  const ef = createGoal(db, { name: 'Emergency fund', accountId: harbour });
  const house = createGoal(db, { name: 'House deposit', accountId: harbour, target: 2000000, deadline: '2028-05-31', startWith: 50000 }, '2026-06-01');
  assert.equal(goal('House deposit').mode, 'share');
  assert.equal(goal('House deposit').saved, 50000);
  assert.equal(goal('Emergency fund').saved, 350000);
  moveMoney(db, house, { amount: 25000, date: '2026-06-15' });
  assert.equal(goal('House deposit').saved, 75000);
  assert.equal(goal('House deposit').thisMonth, 25000, 'the starting amount was already saved, so only the later £250 counts as added');
  assert.equal(goal('Emergency fund').saved, 325000);
  assert.equal(goal('Emergency fund').thisMonth, -25000, 'setting money aside moves it from the rest');
  assert.equal(goal('House deposit').neededPerMonth, Math.ceil((2000000 - 75000) / 24));
  assert.equal(goal('House deposit').status, 'behind');
  assert.throws(() => moveMoney(db, house, { amount: 400000 }), /isn't set aside yet/);
  assert.throws(() => moveMoney(db, ef, { amount: 100 }), /follows the rest/);
  assert.throws(() => createGoal(db, { name: 'Another rest', accountId: harbour, mode: 'rest' }), /already uses what is left/);
  // Two share goals can pass money between them.
  const car = createGoal(db, { name: 'Car', accountId: harbour, mode: 'share' });
  moveMoney(db, car, { amount: 10000, fromGoalId: house, date: '2026-06-16' });
  assert.equal(goal('Car').saved, 10000);
  assert.equal(goal('House deposit').saved, 65000);
  const list = listGoals(db, '2026-06-20');
  assert.deepEqual(list.accounts.find((a) => a.id === harbour), { id: harbour, name: 'Harbour Savings', type: 'savings', colour: list.accounts[0].colour, balance: 400000, setAside: 75000, unassigned: 0, overAssigned: 0, hasRest: true, withAJob: { emergency: 0, goals: 400000 } });
  // Deleting a goal puts its money back with the rest.
  deleteGoal(db, house);
  assert.equal(goal('Emergency fund').saved, 390000);
});

test('without a main goal, unassigned money is shown; overspending a split account is flagged', () => {
  const { db, acc, move } = setup();
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  move('2026-05-01', 100000, northbank, harbour);
  createGoal(db, { name: 'Holiday', accountId: harbour, mode: 'share', startWith: 60000 }, '2026-05-02');
  let a = listGoals(db, '2026-06-20').accounts[0];
  assert.equal(a.unassigned, 40000);
  move('2026-06-03', 70000, harbour, northbank);
  a = listGoals(db, '2026-06-20').accounts[0];
  assert.equal(a.overAssigned, 30000);
});

test('investments: the goal tracks market value, split into paid in and growth', () => {
  const { db, acc, move, goal } = setup();
  const t212 = acc('Trading 212 ISA');
  move('2026-05-01', 100000, acc('Northbank Current'), t212);
  db.prepare("INSERT INTO valuations (account_id, date, value) VALUES (?, '2026-06-19', 112000)").run(t212);
  createGoal(db, { name: 'ISA £20k', accountId: t212, target: 2000000 });
  const g = goal('ISA £20k');
  assert.equal(g.saved, 112000);
  assert.equal(g.contributed, 100000);
  assert.equal(g.growth, 12000);
  assert.equal(g.thisMonth, 0, 'growth is not money added');
});

test('switching a main goal to set-aside keeps its money; archived goals are hidden', () => {
  const { db, acc, move, goal } = setup();
  const harbour = acc('Harbour Savings');
  move('2026-05-01', 80000, acc('Northbank Current'), harbour);
  const id = createGoal(db, { name: 'Wedding', accountId: harbour });
  updateGoal(db, id, { name: 'Wedding', accountId: harbour, mode: 'share' });
  assert.equal(goal('Wedding', '2099-01-01').mode, 'share');
  assert.equal(goal('Wedding', '2099-01-01').saved, 80000);
  archiveGoal(db, id, true);
  assert.equal(listGoals(db, '2026-06-20').goals.length, 0);
  updateAccount(db, harbour, { balance: 1000 });
});

test('added uses the Saved rule: moving between savings accounts adds nothing, and Plan and Can I afford it? agree', async () => {
  const { db, acc, move, goal } = setup();
  const { plan } = await import('../server/plan.ts');
  const { loadContext } = await import('../server/afford.ts');
  const northbank = acc('Northbank Current'), easy = acc('Harbour Savings');
  const isa = Number(db.prepare("INSERT INTO accounts (name, type, wrapper, institution, colour, anchor_balance, anchor_date) VALUES ('Harbour ISA', 'savings', 'isa', 'Harbour', '#0f766e', 0, '2025-12-31')").run().lastInsertRowid);
  createGoal(db, { name: 'Rainy day', accountId: easy, monthlyTarget: 60000 });
  createGoal(db, { name: 'House', accountId: isa, monthlyTarget: 40000 });
  move('2026-06-02', 50000, northbank, easy);
  move('2026-06-05', 30000, easy, isa); // a shuffle between savings accounts
  const today = '2026-06-20';
  assert.deepEqual([goal('Rainy day', today).thisMonth, goal('Rainy day', today).saved], [50000, 20000]);
  assert.deepEqual([goal('House', today).thisMonth, goal('House', today).saved], [0, 30000], 'the move shows in its balance, not as added');
  // Plan: £500 of Rainy day's £600 done; none of House's £400.
  const items = plan(db, '2026-06', today).savings.items;
  assert.deepEqual(['Rainy day', 'House'].map((n) => items.find((i: any) => i.name === n)!.done), [50000, 0]);
  // Can I afford it? keeps back what's left of each this month: £100 and £400.
  const left = loadContext(db, today, 1).events.filter((e: any) => e.kind === 'saving' && e.period === '2026-06').map((e: any) => [e.label, e.amount]);
  assert.deepEqual(left, [['Rainy day (goal)', -10000], ['House (goal)', -40000]]);
});

test('money with a job: Goals and Can I afford it? share each account out the same way', async () => {
  const { db, acc, move } = setup();
  const { loadContext } = await import('../server/afford.ts');
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  const pot = Number(db.prepare("INSERT INTO accounts (name, type, institution, colour, anchor_balance, anchor_date) VALUES ('Holiday pot', 'pot', 'Lark', '#db2777', 0, '2025-12-31')").run().lastInsertRowid);
  // Harbour: £4,000 — the emergency fund takes the rest after £500 set aside for a car.
  move('2026-05-01', 400000, northbank, harbour);
  createGoal(db, { name: 'Emergency fund', accountId: harbour, isEmergency: true });
  const car = createGoal(db, { name: 'Car', accountId: harbour, startWith: 50000 }, '2026-05-02');
  // The pot: £300 set aside for a trip, then £200 spent from it, so the set-aside is more than the balance.
  move('2026-05-01', 30000, northbank, pot);
  createGoal(db, { name: 'Trip', accountId: pot, mode: 'share', startWith: 30000 } as any, '2026-05-02');
  move('2026-06-01', 20000, pot, northbank);
  const today = '2026-06-20';
  const goals = listGoals(db, today);
  const job = (id: number) => goals.accounts.find((a: any) => a.id === id)!.withAJob;
  assert.deepEqual(job(harbour), { emergency: 350000, goals: 50000 });
  assert.deepEqual(job(pot), { emergency: 0, goals: 10000 }, 'never more than the balance');
  const ctx = loadContext(db, today, 1);
  for (const id of [harbour, pot]) {
    const a = ctx.accounts.find((x: any) => x.id === id)!;
    assert.deepEqual({ emergency: a.emergency, goals: a.goals }, job(id));
  }
  assert.ok(car);
});

test("reading goals never writes; the date a goal's reached is recorded by the check", () => {
  const { db, acc, move } = setup();
  const northbank = acc('Northbank Current'), harbour = acc('Harbour Savings');
  const id = createGoal(db, { name: 'Bike', accountId: harbour, target: 50000 }, '2026-05-01');
  const stored = () => (db.prepare('SELECT completed_at FROM goals WHERE id = ?').get(id) as { completed_at: string | null }).completed_at;
  // A transaction takes it past its target: the list shows it reached today, but writes nothing.
  move('2026-06-10', 60000, northbank, harbour);
  const before = db.prepare('SELECT * FROM goals').all();
  assert.equal(listGoals(db, '2026-06-12').goals.find((g) => g.id === id)!.completedAt, '2026-06-12');
  assert.deepEqual(db.prepare('SELECT * FROM goals').all(), before, 'listing goals changes nothing');
  assert.equal(stored(), null);
  // The check records it; later lists show that date.
  assert.equal(recordReached(db, '2026-06-12'), 1);
  assert.equal(stored(), '2026-06-12');
  assert.equal(listGoals(db, '2026-06-30').goals.find((g) => g.id === id)!.completedAt, '2026-06-12');
  assert.equal(recordReached(db, '2026-06-30'), 0, 'nothing new');
  // Spending it takes it back below its target: the next check clears the date.
  move('2026-07-01', 30000, harbour, northbank);
  assert.equal(recordReached(db, '2026-07-02'), 1);
  assert.equal(stored(), null);
});
