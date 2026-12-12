/**
 * Cover overspending (Sprint 3, docs/specs/covers.md). One fictional household on 19 November 2026: paid £2,800
 * on the last working day into Northbank Current (it funds December), £1,500 in that account, Energy £85 due on
 * the 26th, and monthly budgets: Eating Out £150, Shopping £60, Groceries £300 (an Essential).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, simpleToPostings } from '../server/ledger.ts';
import { createRecurring } from '../server/recurring.ts';
import { createBudget, updateBudget, deleteBudget, listBudgets, syncPercentBudgets } from '../server/budgets.ts';
import { coverOptions, previewCover, coverOverspend, undoCover, coverHistory } from '../server/covers.ts';
import { unallocated } from '../server/unallocated.ts';
import { freeToSpend } from '../server/freetospend.ts';
import { budgetRecord } from '../server/insights.ts';
import { weekScores } from '../server/score.ts';
import { payday } from '../server/payday.ts';
import { loadContext } from '../server/afford.ts';
import { dueNotifications } from '../server/notify.ts';

const TODAY = '2026-11-19';

function world() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string, kind = 'expense') => (db.prepare('SELECT id FROM categories WHERE name = ? AND kind = ?').get(n, kind) as { id: number }).id;
  const current = acc('Northbank Current');
  db.prepare("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-06-30'").run();
  db.prepare("UPDATE accounts SET anchor_balance = 150000, anchor_date = '2026-11-18' WHERE id = ?").run(current);
  db.prepare("UPDATE accounts SET archived = 1 WHERE name = 'Lark'").run();
  createRecurring(db, { name: 'Salary', type: 'income', amount: 280000, frequency: 'monthly', startDate: '2026-01-30', schedule: 'last_working_day', accountId: current, categoryId: cat('Salary', 'income') });
  createRecurring(db, { name: 'Energy', type: 'bill', amount: 8500, frequency: 'monthly', startDate: '2026-11-26', accountId: current, categoryId: cat('Bills & Utilities') });
  const budget = (name: string, amount: number, category: string, extra: object = {}) =>
    createBudget(db, { name, period: 'monthly', amount, categoryIds: [cat(category)], ...extra } as any, '2026-09-01');
  const eating = budget('Eating Out', 15000, 'Eating Out');
  const shopping = budget('Shopping', 6000, 'Shopping');
  const groceries = budget('Groceries', 30000, 'Groceries');
  // Spent from the current account on the 18th (the balance above is after them).
  const spend = (date: string, pence: number, category: string, refund = false) =>
    createTransaction(db, simpleToPostings({ kind: 'expense', date, description: category, accountId: current, amount: pence, categoryId: cat(category), refund } as any));
  spend('2026-11-18', 16800, 'Eating Out'); // £18 over
  const view = (id: number, month = '2026-11', opts = {}) => listBudgets(db, month, TODAY, opts).budgets.find((b) => b.id === id)!;
  const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  return { db, cat, current, eating, shopping, groceries, spend, view, count, budget };
}

test('the example: Eating Out £18 over, Shopping £60 left; move £18 and they are £0 and £42 left, this month only', () => {
  const { db, eating, shopping, view, count } = world();
  assert.equal(view(eating).remaining, -1800);
  const amounts = db.prepare('SELECT * FROM budget_amounts ORDER BY id').all();
  const ledger = [count('transactions'), count('postings')];

  const r = coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY);
  assert.equal(r.total, 1800);
  assert.equal(r.stillOver, 0);

  const e = view(eating), s = view(shopping);
  assert.equal(e.remaining, 0);
  assert.equal(e.status, 'ok', 'spending exactly what it has is all used, not over');
  assert.equal(e.covered, 1800);
  assert.equal(e.limit, 15000, 'the limit you set is unchanged');
  assert.equal(s.remaining, 4200);
  assert.equal(s.covered, -1800);

  // Only November: December's limits are as they were.
  assert.equal(view(eating, '2026-12').available, 15000);
  assert.equal(view(shopping, '2026-12').available, 6000);
  assert.deepEqual(db.prepare('SELECT * FROM budget_amounts ORDER BY id').all(), amounts, 'budget_amounts untouched');
  assert.deepEqual([count('transactions'), count('postings')], ledger, 'no money moves');
});

test('several sources, and covering only part of it', () => {
  const { db, eating, shopping, groceries, view } = world();
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 500 }, { budgetId: groceries, amount: 700 }] }, TODAY);
  assert.equal(view(eating).remaining, -600, '£6 still over');
  assert.equal(view(shopping).remaining, 5500);
  assert.equal(view(groceries).remaining, 29300);
  // The rest later, from Shopping again.
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 600 }] }, TODAY);
  assert.equal(view(eating).remaining, 0);
  assert.equal(view(shopping).remaining, 4900);
});

test('no double allocation: a source gives at most what it has left, a cover at most what is over', () => {
  const { db, eating, shopping, groceries, spend, cat, budget } = world();
  const cover = (parts: any, id = eating, month = '2026-11') => coverOverspend(db, { budgetId: id, month, parts }, TODAY);
  assert.throws(() => cover([{ budgetId: shopping, amount: 6100 }]), /only £60\.00 left/);
  assert.throws(() => cover([{ budgetId: groceries, amount: 1900 }]), /£18\.00 over, so cover at most that/);
  assert.throws(() => cover([{ budgetId: eating, amount: 100 }]), /can't cover itself/);
  assert.throws(() => cover([{ budgetId: shopping, amount: 100 }, { budgetId: shopping, amount: 100 }]), /once/);
  assert.throws(() => cover([{ budgetId: shopping, amount: 10.5 }]), /whole pence/);
  assert.throws(() => cover([{ budgetId: shopping, amount: -100 }]), /whole pence/);
  assert.throws(() => cover([]), /where the money comes from/);
  assert.throws(() => cover([{ budgetId: shopping, amount: 100 }], shopping), /isn't over/);
  assert.throws(() => cover([{ budgetId: shopping, amount: 100 }], eating, '2026-12'), /Nothing has been spent/);
  // An overspent budget can't give.
  spend('2026-11-18', 7000, 'Shopping');
  assert.throws(() => cover([{ budgetId: shopping, amount: 100 }]), /nothing left to give/);
  // Weekly budgets and savings goals can't be covered or give.
  const weekly = createBudget(db, { name: 'Lunches', period: 'weekly', amount: 1000, categoryIds: [cat('Entertainment')] } as any, '2026-09-01');
  assert.throws(() => cover([{ budgetId: weekly, amount: 100 }]), /Only other monthly spending budgets/);
  assert.throws(() => cover([{ budgetId: groceries, amount: 100 }], weekly), /Only monthly spending budgets/);
  void budget;
});

test('stale figures are checked when saving: spending since the sheet opened is caught', () => {
  const { db, eating, shopping, spend } = world();
  const opts = coverOptions(db, eating, '2026-11', TODAY);
  assert.equal(opts.sources.find((s) => s.budgetId === shopping)!.left, 6000);
  spend('2026-11-19', 5000, 'Shopping'); // Shopping now has £10 left
  assert.throws(() => coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY), /only £10\.00 left now/);
});

test('refunds can push "left" above the limit; a source never gives more than the budget itself', () => {
  const { db, eating, shopping, spend, view } = world();
  spend('2026-11-10', 2000, 'Shopping', true); // a refund with nothing bought: £80 "left" of £60
  assert.equal(view(shopping).remaining, 8000);
  assert.equal(coverOptions(db, eating, '2026-11', TODAY).sources.find((s) => s.budgetId === shopping)!.left, 6000);
});

test('undo puts both sides back and keeps the cover as history', () => {
  const { db, eating, shopping, view } = world();
  const { id } = coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY);
  const u = undoCover(db, id);
  assert.equal(u.name, 'Eating Out');
  assert.equal(view(eating).remaining, -1800);
  assert.equal(view(shopping).remaining, 6000);
  assert.throws(() => undoCover(db, id), /already undone/);
  const h = coverHistory(db, eating, '2026-11');
  assert.equal(h.length, 1);
  assert.ok(h[0].undoneAt);
  assert.deepEqual(h[0].parts.map((p) => [p.name, p.amount]), [['Shopping', 1800]]);
  // Seen from the source: what it gave, and to whom.
  assert.deepEqual(coverHistory(db, shopping, '2026-11')[0].parts.map((p) => [p.name, p.amount]), [['To Eating Out', -1800]]);
});

test('Unallocated: only this month, only what spare cash absorbed, and covering from it leaves it as it is', () => {
  const { db, eating, shopping, spend, view } = world();
  const before = unallocated(db, TODAY).unallocated;
  assert.ok(before > 1800, `has spare cash: ${before}`);
  const opts = coverOptions(db, eating, '2026-11', TODAY);
  assert.equal(opts.sources[0].budgetId, null, 'Unallocated is offered first');
  assert.equal(opts.sources[0].left, 1800);
  assert.equal(opts.sources[0].suggested, 1800);

  const total = listBudgets(db, '2026-11', TODAY).summary.total;
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: null, amount: 1800 }] }, TODAY);
  assert.equal(view(eating).remaining, 0);
  assert.equal(unallocated(db, TODAY).unallocated, before, 'the overspend already lowered it: no double count');
  assert.equal(listBudgets(db, '2026-11', TODAY).summary.total, total + 1800, 'the month’s budgets grow by what Unallocated gave');
  assert.equal(view(shopping).remaining, 6000);

  // Not for an earlier month.
  spend('2026-10-05', 16000, 'Eating Out');
  assert.ok(!coverOptions(db, eating, '2026-10', TODAY).sources.some((s) => s.budgetId == null));
  assert.throws(() => coverOverspend(db, { budgetId: eating, month: '2026-10', parts: [{ budgetId: null, amount: 500 }] }, TODAY), /only cover this month/);
});

test('Unallocated short: only the part of the overspend spare cash absorbed can come from it', () => {
  const { db, eating } = world();
  const u = unallocated(db, TODAY).unallocated;
  // Spend so Unallocated goes to −£5 with Eating Out £18 + more over.
  const extra = u + 500;
  createTransaction(db, simpleToPostings({ kind: 'expense', date: TODAY, description: 'Big dinner', accountId: (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as any).id, amount: extra, categoryId: (db.prepare("SELECT id FROM categories WHERE name = 'Eating Out'").get() as any).id } as any));
  assert.equal(unallocated(db, TODAY).unallocated, -500);
  const over = 1800 + extra;
  const src = coverOptions(db, eating, '2026-11', TODAY).sources.find((s) => s.budgetId == null)!;
  assert.equal(src.left, over - 500, 'all but the £5 that left you short');
  assert.throws(() => coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: null, amount: over }] }, TODAY), /Unallocated can cover/);
});

test('covering from another budget frees what it held back: Unallocated goes up by as much; the month total stays', () => {
  const { db, eating, shopping } = world();
  const before = unallocated(db, TODAY).unallocated;
  const total = listBudgets(db, '2026-11', TODAY).summary.total;
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY);
  assert.equal(unallocated(db, TODAY).unallocated, before + 1800);
  const after = listBudgets(db, '2026-11', TODAY).summary;
  assert.equal(after.total, total);
  assert.equal(after.over, 0);
});

test('Free to spend is the same before and after any cover', () => {
  const { db, eating, shopping } = world();
  const before = freeToSpend(db, TODAY);
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 800 }, { budgetId: null, amount: 1000 }] }, TODAY);
  const after = freeToSpend(db, TODAY);
  assert.equal(after.free, before.free);
  assert.equal(after.perDay, before.perDay);
  assert.equal(after.used, before.used);
});

test('the preview is exactly what saving does, and saves nothing', () => {
  const { db, eating, shopping, count, view } = world();
  const parts = [{ budgetId: shopping, amount: 1000 }];
  const p = previewCover(db, eating, '2026-11', parts, TODAY);
  assert.equal(count('budget_covers'), 0);
  assert.equal(p.stillOver, 800);
  assert.deepEqual(p.before.budgets.map((b) => [b.name, b.remaining]), [['Eating Out', -1800], ['Shopping', 6000]]);
  assert.deepEqual(p.after.budgets.map((b) => [b.name, b.remaining]), [['Eating Out', -800], ['Shopping', 5000]]);
  assert.equal(p.after.unallocated! - p.before.unallocated!, 1000);
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts }, TODAY);
  assert.equal(view(eating).remaining, p.after.budgets[0].remaining);
  assert.equal(unallocated(db, TODAY).unallocated, p.after.unallocated);
});

test('the suggestion: Unallocated, then what budgets look likely to spare, Essentials last', () => {
  const { db, eating, shopping, groceries } = world();
  // Less cash, so Unallocated is short and can't help.
  db.prepare("UPDATE accounts SET anchor_balance = 30000 WHERE name = 'Northbank Current'").run();
  const opts = coverOptions(db, eating, '2026-11', TODAY);
  assert.ok(!opts.sources.some((s) => s.budgetId == null), 'Unallocated is short, so it isn’t offered');
  assert.equal(opts.over, 1800);
  assert.equal(opts.suggestedTotal, 1800);
  assert.equal(opts.sources.find((s) => s.budgetId === shopping)!.suggested, 1800, 'Shopping, unspent, goes first');
  assert.equal(opts.sources.find((s) => s.budgetId === groceries)!.suggested, 0);
  assert.equal(opts.sources.find((s) => s.budgetId === groceries)!.essential, true);
});

test('the suggestion leaves money a budget is on pace to need, and its bills still to pay', () => {
  const { db, eating, shopping, groceries, spend, cat, current } = world();
  db.prepare("UPDATE accounts SET anchor_balance = 30000 WHERE name = 'Northbank Current'").run();
  spend('2026-11-05', 3500, 'Shopping'); // on pace for ~£55 of £60 by the 30th
  createRecurring(db, { name: 'Weekly shop', type: 'bill', amount: 2000, frequency: 'monthly', startDate: '2026-11-28', accountId: current, categoryId: cat('Groceries') });
  const opts = coverOptions(db, eating, '2026-11', TODAY);
  const s = opts.sources.find((x) => x.budgetId === shopping)!;
  const g = opts.sources.find((x) => x.budgetId === groceries)!;
  assert.equal(s.left, 2500);
  assert.ok(s.spare < 1000, `Shopping is likely to need most of it: spare ${s.spare}`);
  assert.equal(g.billsDue, 2000);
  assert.equal(g.spare, 28000, 'Groceries spares what it has, less its bill');
  assert.equal(opts.suggestedTotal, 1800);
  assert.equal(g.suggested + s.suggested, 1800);
});

test('rollover: a source that gives carries less; the covered budget carries nothing; future limits stay', () => {
  const { db, cat, budget, view } = world();
  const fun = budget('Fun', 10000, 'Entertainment', { rollover: true });
  const travel = budget('Travel', 10000, 'Travel');
  createTransaction(db, simpleToPostings({ kind: 'expense', date: '2026-10-10', description: 'Trip', accountId: (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Current'").get() as any).id, amount: 12000, categoryId: cat('Travel') } as any));
  // October: Fun spent nothing, so £100 would carry. Give £20 of it to Travel.
  coverOverspend(db, { budgetId: travel, month: '2026-10', parts: [{ budgetId: fun, amount: 2000 }] }, TODAY);
  assert.equal(view(travel, '2026-10').remaining, 0);
  const nov = view(fun);
  // Sep £100 unused → Oct has £200, gives £20 → £180 carries into November.
  assert.equal(view(fun, '2026-10').available, 10000 + 10000 - 2000);
  assert.equal(nov.carried, 18000);
  assert.equal(nov.limit, 10000);
});

test('% budgets keep following your pay; a cover sits on top for its month', () => {
  const { db, eating, cat, budget, view } = world();
  const care = budget('Personal Care', 1, 'Personal Care', { percent: 500 }); // 5% of £2,800 = £140
  syncPercentBudgets(db, TODAY);
  assert.equal(view(care).limit, 14000);
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: care, amount: 1800 }] }, TODAY);
  syncPercentBudgets(db, TODAY);
  const c = view(care);
  assert.equal(c.limit, 14000);
  assert.equal(c.available, 12200);
  assert.equal(c.percent, 500);
  assert.equal(view(care, '2026-12').available, 14000);
  void cat;
});

test('deleting or changing a budget never leaves one side of a cover behind', () => {
  const { db, eating, shopping, groceries, cat, view } = world();
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1000 }, { budgetId: groceries, amount: 800 }] }, TODAY);
  // A source deleted: what the target gained shrinks with it.
  deleteBudget(db, groceries);
  assert.equal(view(eating).covered, 1000);
  // A source that stops being monthly gives back and gets back: the cover is undone, as history.
  updateBudget(db, shopping, { name: 'Shopping', period: 'weekly', amount: 1500, categoryIds: [cat('Shopping')] }, TODAY);
  assert.equal(view(eating).covered, 0);
  assert.equal(coverHistory(db, eating, '2026-11')[0].undoReason, 'period');
  // A target deleted: its sources get their money back.
  const s2 = createBudget(db, { name: 'Travel', period: 'monthly', amount: 5000, categoryIds: [cat('Travel')] } as any, '2026-09-01');
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: s2, amount: 1800 }] }, TODAY);
  assert.equal(view(s2).remaining, 3200);
  deleteBudget(db, eating);
  assert.equal(view(s2).remaining, 5000);
});

test('what happened stays true: the Coil score and the track record judge the limit you set', () => {
  const { db, eating, shopping, spend, view } = world();
  // Some usual weeks first, so the score has something to compare with.
  for (const d of ['2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10']) spend(d, 4000, 'Groceries');
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY);
  assert.equal(view(eating).status, 'ok');
  assert.equal(view(eating, '2026-11', { covers: false }).status, 'over', 'left out, as the score asks');
  const week = weekScores(db, { week: '2026-11-16', weeks: 1 }, TODAY).week!; // Mon 16 – Sun 22 Nov
  assert.ok(week.surprises.some((s: any) => s.kind === 'budget' && s.label === 'Eating Out'), 'still a surprise the week it went over');
  const rec = budgetRecord(db, TODAY).find((r: any) => r.id === eating)!;
  assert.equal(rec.limit, 15000);
});

test('Payday’s plan judges the limits you set; Can I afford it? and notifications follow what each budget has now', () => {
  const { db, eating, shopping } = world();
  const before = payday(db, null, TODAY);
  const ctxBefore = loadContext(db, TODAY, 2);
  coverOverspend(db, { budgetId: eating, month: '2026-11', parts: [{ budgetId: shopping, amount: 1800 }] }, TODAY);
  const after = payday(db, null, TODAY);
  assert.equal(after.plan.budgets.total, before.plan.budgets.total);
  assert.equal(after.plan.buffer, before.plan.buffer);
  // Can I afford it? keeps back what's unspent in budgets: Shopping has £18 less to spend, Eating Out was already at £0.
  assert.equal(loadContext(db, TODAY, 2).budgetLeft, ctxBefore.budgetLeft - 1800);
  assert.equal(loadContext(db, TODAY, 2).everyday.budgeted, ctxBefore.everyday.budgeted, 'the monthly forecast uses the limits you set');
  // Eating Out isn't over any more, so no "over" notice; it's all used.
  const notices = dueNotifications(db, TODAY);
  assert.ok(!notices.some((n) => n.key === `budget:${eating}:2026-11:over`));
});
