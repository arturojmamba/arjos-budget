import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createBudget } from '../server/budgets.ts';
import { addDays } from '../server/dates.ts';
import { band, weekScores } from '../server/score.ts';

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2025-12-31'");
  const acc = (db.prepare("SELECT id FROM accounts WHERE name = 'Lark'").get() as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, 'expense') as { id: number }).id;
  const spend = (date: string, description: string, pounds: number, category = 'Groceries') =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date, description, accountId: acc, amount: Math.round(pounds * 100), categoryId: cat(category) }));
  // Eight usual weeks before Monday 9 November 2026: £10 a day.
  for (let d = 0; d < 56; d++) spend(addDays('2026-09-14', d), 'BASKETCO', 10);
  return { db, cat, spend };
}
const WEEK = '2026-11-09';
const TODAY = '2026-11-20'; // the week after, so 9–15 November is a full past week

test('bands follow the breakdown', () => {
  assert.deepEqual([0, 40, 41, 60, 61, 80, 81, 95, 96, 100].map(band),
    ['Very low', 'Very low', 'Low', 'Low', 'OK', 'OK', 'High', 'High', 'Very high', 'Very high']);
});

test('a usual week scores 100; rent and bills are left out', () => {
  const { db, spend } = setup();
  for (let d = 0; d < 7; d++) spend(addDays(WEEK, d), 'BASKETCO', 10);
  spend(WEEK, 'LANDLORD', 900, 'Rent / Housing');
  const w = weekScores(db, { week: WEEK }, TODAY).week!;
  assert.equal(w.spending.usual, 7000);
  assert.equal(w.spending.dayToDay, 7000);
  assert.deepEqual(w.parts, { spending: 50, steadiness: 30, surprises: 20 });
  assert.equal(w.score, 100);
  assert.equal(w.band, 'Very high');
});

test('spending over usual costs points, reaching 0 at 75% more', () => {
  const { db, spend } = setup();
  for (let d = 0; d < 7; d++) spend(addDays(WEEK, d), 'BASKETCO', 13.75); // 37.5% over
  assert.equal(weekScores(db, { week: WEEK }, TODAY).week!.parts.spending, 25);
  const { db: db2, spend: spend2 } = setup();
  for (let d = 0; d < 7; d++) spend2(addDays(WEEK, d), 'BASKETCO', 20); // 100% over
  assert.equal(weekScores(db2, { week: WEEK }, TODAY).week!.parts.spending, 0);
});

test('a splurge day loses steadiness; a one-off is a surprise, not spending', () => {
  const { db, spend } = setup();
  for (let d = 0; d < 7; d++) spend(addDays(WEEK, d), 'BASKETCO', d === 5 ? 40 : 5);
  spend(addDays(WEEK, 2), 'TELLY WORLD', 400, 'Shopping');
  const w = weekScores(db, { week: WEEK }, TODAY).week!;
  assert.equal(w.steadiness.steadyDays, 6);
  assert.equal(w.parts.steadiness, Math.round((30 * 6) / 7));
  assert.equal(w.spending.dayToDay, 7000); // the £400 isn't in it
  assert.equal(w.parts.spending, 50);
  assert.deepEqual(w.surprises.map((s) => s.kind), ['one-off']);
  assert.equal(w.parts.surprises, 15);
});

test('a budget going over that week and interest are surprises; a budget already over is not', () => {
  const { db, cat, spend } = setup();
  // November's groceries before the week: £80. Food (£120) goes over during it; Snacks (£50) was over already.
  createBudget(db, { name: 'Food', period: 'monthly', amount: 12000, categoryIds: [cat('Groceries')] }, '2026-11-01');
  createBudget(db, { name: 'Snacks', period: 'monthly', amount: 5000, categoryIds: [cat('Groceries')] }, '2026-11-01');
  for (let d = 0; d < 7; d++) spend(addDays(WEEK, d), 'BASKETCO', 10);
  spend(addDays(WEEK, 3), 'CARD INTEREST', 12, 'Interest & Fees');
  const w = weekScores(db, { week: WEEK }, TODAY).week!;
  assert.deepEqual(w.surprises.map((s) => s.kind === 'budget' ? s.label : s.kind).sort(), ['Food', 'interest']);
  assert.equal(w.parts.surprises, 10);
  assert.equal(w.spending.dayToDay, 7000); // interest isn't day-to-day spending
});

test('history skips weeks without two usual weeks behind them; the current week counts days so far', () => {
  const { db, spend } = setup();
  spend('2026-11-16', 'BASKETCO', 10);
  spend('2026-11-17', 'BASKETCO', 10);
  const r = weekScores(db, { weeks: 12 }, '2026-11-17');
  assert.equal(r.history[0].from, '2026-09-28'); // 14 Sep and 21 Sep are the first two weeks of data
  const cur = r.week!;
  assert.equal(cur.current, true);
  assert.equal(cur.days, 2);
  assert.equal(cur.spending.usual, 2000);
  assert.equal(cur.score, 100);
  assert.equal(r.lastFull!.from, '2026-11-09');
  assert.throws(() => weekScores(db, { week: '2026-11-30' }, '2026-11-17'), /hasn't started/);
});
