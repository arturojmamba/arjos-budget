/**
 * Sprint 4: rules applied to past transactions (docs/specs/rules.md). The preview's groups are exactly what saving
 * changes; protected transactions stay unless ticked; another rule's wins are explained; one Undo puts it all back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, updateTransaction, simpleToPostings, BY_YOU, type CategoryOrigin } from '../server/ledger.ts';
import { createRule, deleteRule, testRules, deleteCategory } from '../server/admin.ts';
import { skipCategory } from '../server/ledger.ts';
import { previewPast, saveRule, undoRun, ruleRuns, whyCategory } from '../server/rulepast.ts';
import { createRules } from '../server/rulesuggest.ts';
import { setOwed, linkPayback } from '../server/owed.ts';
import { createBudget, listBudgets } from '../server/budgets.ts';

const SMART: CategoryOrigin = { source: 'smart', basis: { matched: 'x' } };

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const cat = (n: string) => (db.prepare('SELECT id FROM categories WHERE name = ?').get(n) as { id: number }).id;
  const card = acc('Crest Card 1');
  const current = acc('Northbank Current');
  const buy = (date: string, description: string, category: string | null, origin: CategoryOrigin | null = SMART, amount = 1000, accountId = card) =>
    createTransaction(db, { date, description, kind: 'expense', postings: [{ accountId, amount: -amount, categoryId: category ? cat(category) : null, origin: category ? origin : null }] });
  const categoryOf = (id: number) => (db.prepare('SELECT c.name FROM postings p LEFT JOIN categories c ON c.id = p.category_id WHERE p.transaction_id = ? ORDER BY p.id').get(id) as { name: string | null }).name;
  const src = (id: number) => (db.prepare('SELECT category_source AS s FROM postings WHERE transaction_id = ? ORDER BY id').get(id) as { s: string | null }).s;
  const rule = (pattern: string, category: string, extra: Record<string, unknown> = {}) => ({ pattern, categoryId: cat(category), ...extra });
  return { db, acc, cat, card, current, buy, categoryOf, src, rule };
}

/** A small history of "LUMEN" visits, one of every kind the preview sorts. */
function lumenHistory(s: ReturnType<typeof setup>) {
  const { db, cat, card, current, buy } = s;
  const ids = {
    smart: buy('2026-09-02', 'CAFE LUMEN 01', 'Groceries', SMART), // Coil guessed: would change
    none: buy('2026-09-05', 'CAFE LUMEN 02', null), // no category: would change
    right: buy('2026-09-08', 'CAFE LUMEN 03', 'Eating Out', SMART), // already right
    you: buy('2026-09-10', 'CAFE LUMEN 04', 'Shopping', BY_YOU), // your choice: kept
    old: buy('2026-09-12', 'CAFE LUMEN 05', 'Shopping', null), // before Coil kept track: kept
    skipped: buy('2026-09-14', 'CAFE LUMEN 06', null), // left without a category on purpose: kept
    refund: createTransaction(db, { date: '2026-09-16', description: 'CAFE LUMEN REFUND', kind: 'expense', postings: [{ accountId: card, amount: 500, categoryId: cat('Groceries'), origin: SMART }] }),
    split: createTransaction(db, { ...simpleToPostings({ kind: 'expense', date: '2026-09-18', description: 'CAFE LUMEN 07', accountId: card, amount: 2000,
      splits: [{ categoryId: cat('Groceries'), amount: 1200 }, { categoryId: cat('Shopping'), amount: 800 }] }) }),
    transfer: createTransaction(db, simpleToPostings({ kind: 'transfer', date: '2026-09-20', description: 'LUMEN SAVINGS', accountId: current, toAccountId: s.acc('Harbour Savings'), amount: 1000 })),
    income: createTransaction(db, simpleToPostings({ kind: 'income', date: '2026-09-22', description: 'LUMEN PAYROLL', accountId: current, amount: 1000, categoryId: cat('Salary') })),
  };
  skipCategory(db, [ids.skipped], true);
  return ids;
}

test('the preview sorts every match: would change, already right, kept (and why), never; saving changes exactly what was ticked', () => {
  const s = setup();
  const ids = lumenHistory(s);
  const p = previewPast(s.db, s.rule('lumen', 'Eating Out'), {});
  assert.equal(p.allowed, true);
  assert.deepEqual({ ...p.counts }, { change: 2, right: 1, kept: 5, other: 0, never: 2, matched: 10, selected: 2 });
  const reason = (id: number) => p.items.find((i) => i.transactionId === id)?.reason;
  assert.equal(reason(ids.you), 'you');
  assert.equal(reason(ids.old), 'unrecorded');
  assert.equal(reason(ids.skipped), 'skipped');
  assert.equal(reason(ids.refund), 'refund');
  assert.equal(reason(ids.split), 'split');
  assert.deepEqual(p.items.filter((i) => i.selected).map((i) => i.transactionId).sort(), [ids.smart, ids.none].sort());

  const saved = saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  assert.equal(saved.run!.changed, p.counts.selected, 'saving changes exactly what the preview selected');
  assert.equal(s.categoryOf(ids.smart), 'Eating Out');
  assert.equal(s.categoryOf(ids.none), 'Eating Out');
  for (const k of ['you', 'old', 'skipped', 'refund'] as const) assert.notEqual(s.categoryOf(ids[k]), 'Eating Out', k);
  assert.equal(s.categoryOf(ids.income), 'Salary', 'an income is never given a spending category');
  assert.equal(s.src(ids.smart), 'rule');
  const why = whyCategory(s.db, ids.smart)[0];
  assert.equal(why.rule?.pattern, 'lumen');
  assert.equal(why.run?.changed, 2);
});

test('new ones only (no past) changes nothing that is already there', () => {
  const s = setup();
  const ids = lumenHistory(s);
  const r = saveRule(s.db, null, s.rule('lumen', 'Eating Out'));
  assert.equal(r.run, null);
  assert.equal(s.categoryOf(ids.smart), 'Groceries');
  assert.equal(s.categoryOf(ids.none), null);
});

test('you can untick a would-change and tick a kept one; the date range limits what is looked at', () => {
  const s = setup();
  const ids = lumenHistory(s);
  const past = { from: '2026-09-01', to: '2026-09-11', exclude: [ids.none], include: [ids.you] };
  const p = previewPast(s.db, s.rule('lumen', 'Eating Out'), past);
  assert.deepEqual(p.items.filter((i) => i.selected).map((i) => i.transactionId).sort(), [ids.smart, ids.you].sort());
  assert.equal(p.items.some((i) => i.transactionId === ids.old), false, 'the 12th is outside the range');
  saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past });
  assert.equal(s.categoryOf(ids.smart), 'Eating Out');
  assert.equal(s.categoryOf(ids.you), 'Eating Out');
  assert.equal(s.categoryOf(ids.none), null);
  assert.equal(s.categoryOf(ids.old), 'Shopping');
});

test('another rule that is checked first wins, and the preview says why: it is longer, newer, or set to go first', () => {
  const s = setup();
  const a = s.buy('2026-09-02', 'LUMEN EXPRESS 1', 'Groceries');
  const b = s.buy('2026-09-03', 'LUMEN 2', 'Groceries');
  const longer = createRule(s.db, s.rule('lumen express', 'Shopping'));
  let p = previewPast(s.db, s.rule('lumen', 'Eating Out'), {});
  assert.deepEqual(p.items.filter((i) => i.group === 'other').map((i) => [i.transactionId, i.otherRule!.id, i.otherRule!.why]), [[a, longer, 'longer']]);
  assert.equal(testRules(s.db, 'LUMEN EXPRESS 1').winner, longer, 'the same answer an import would give');
  assert.deepEqual(p.items.filter((i) => i.selected).map((i) => i.transactionId), [b]);

  const first = createRule(s.db, { ...s.rule('lum', 'Travel'), priority: 5 });
  p = previewPast(s.db, s.rule('lumen', 'Eating Out'), {});
  assert.deepEqual(p.items.map((i) => [i.otherRule?.id, i.otherRule?.why]).filter(([x]) => x), [[first, 'priority'], [first, 'priority']]);
  deleteRule(s.db, first);
  createRule(s.db, s.rule('lumen', 'Travel'));
  p = previewPast(s.db, { ...s.rule('lumen', 'Eating Out'), id: longer }, {});
  assert.equal(p.items.find((i) => i.transactionId === b)?.otherRule?.why, 'newer');
});

test('taking over another rule\'s transactions is named; editing a rule says what it no longer matches, and leaves them', () => {
  const s = setup();
  const a = s.buy('2026-09-02', 'LUMEN BAR', null);
  const b = s.buy('2026-09-03', 'LUMEN CAFE', null);
  const bar = saveRule(s.db, null, { ...s.rule('lumen', 'Groceries'), past: {} });
  assert.equal(s.categoryOf(a), 'Groceries');
  const narrower = previewPast(s.db, { ...s.rule('lumen bar', 'Eating Out'), id: bar.id }, {});
  assert.equal(narrower.noLongerMatch, 1, 'LUMEN CAFE no longer matches');
  saveRule(s.db, bar.id, { ...s.rule('lumen bar', 'Eating Out'), past: {} });
  assert.equal(s.categoryOf(b), 'Groceries', 'left as it is');
  assert.equal(s.categoryOf(a), 'Eating Out');

  const other = previewPast(s.db, s.rule('lumen ba', 'Travel', { priority: 9 }), {});
  assert.deepEqual(other.takesOver, [{ pattern: 'lumen bar', count: 1 }]);
});

test('Undo puts every change back as it was, source included, skips what you changed since, and only once', () => {
  const s = setup();
  const ids = lumenHistory(s);
  const r = saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  // You change one of them afterwards: Undo leaves it.
  updateTransaction(s.db, ids.none, simpleToPostings({ kind: 'expense', date: '2026-09-05', description: 'CAFE LUMEN 02', accountId: s.card, amount: 1000, categoryId: s.cat('Travel') }));
  const u = undoRun(s.db, r.run!.id);
  assert.deepEqual([u.restored, u.skipped], [1, 1]);
  assert.equal(s.categoryOf(ids.smart), 'Groceries');
  assert.equal(s.src(ids.smart), 'smart');
  assert.equal(s.categoryOf(ids.none), 'Travel');
  assert.throws(() => undoRun(s.db, r.run!.id), /already undone/);
  assert.deepEqual(ruleRuns(s.db, r.id).map((x) => [x.changed, x.undone]), [[2, true]]);
});

test('Undo still finds a change after you edit only its notes; a category deleted since is left alone', () => {
  const s = setup();
  const a = s.buy('2026-09-02', 'LUMEN 1', 'Groceries');
  const b = s.buy('2026-09-03', 'LUMEN 2', 'Travel');
  const r = saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  updateTransaction(s.db, a, { ...simpleToPostings({ kind: 'expense', date: '2026-09-02', description: 'LUMEN 1', accountId: s.card, amount: 1000, categoryId: s.cat('Eating Out') }), notes: 'lunch' });
  deleteCategory(s.db, s.cat('Travel'), null);
  const u = undoRun(s.db, r.run!.id);
  assert.deepEqual([u.restored, u.skipped], [1, 1]);
  assert.equal(s.categoryOf(a), 'Groceries');
  assert.equal(s.categoryOf(b), 'Eating Out');
});

test('a rule that makes a transfer or only renames applies to new transactions only', () => {
  const s = setup();
  s.buy('2026-09-02', 'LUMEN 1', null);
  const p = previewPast(s.db, { pattern: 'lumen', transferAccountId: s.current }, {});
  assert.equal(p.allowed, false);
  assert.throws(() => saveRule(s.db, null, { pattern: 'lumen', transferAccountId: s.current, past: {} }), /Only a rule that sets a category/);
  assert.equal(previewPast(s.db, { pattern: 'lumen', renameTo: 'Lumen' }, {}).allowed, false);
});

test('money back is never changed; pay-backs move with the purchase they pay back', () => {
  const s = setup();
  const meal = s.buy('2026-09-02', 'LUMEN DINNER', 'Groceries', SMART, 6000);
  setOwed(s.db, meal, [{ name: 'Sam', amount: 3000 }] as any);
  const owedId = (s.db.prepare('SELECT id FROM owed WHERE transaction_id = ?').get(meal) as { id: number }).id;
  const back = createTransaction(s.db, simpleToPostings({ kind: 'income', date: '2026-09-05', description: 'LUMEN SAM', accountId: s.current, amount: 3000 }));
  linkPayback(s.db, owedId, back);
  const p = previewPast(s.db, s.rule('lumen', 'Eating Out'), {});
  assert.equal(p.counts.never, 1, 'the pay-back itself');
  assert.equal(p.paybacks, 1);
  saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  assert.equal(s.categoryOf(meal), 'Eating Out');
  assert.equal(s.categoryOf(back), 'Eating Out', 'the pay-back followed');
});

test('the preview names budgets it pushes over, and saves nothing', () => {
  const s = setup();
  createBudget(s.db, { name: 'Eating Out', period: 'monthly', amount: 1500, categoryIds: [s.cat('Eating Out')] } as any, '2026-09-01');
  createBudget(s.db, { name: 'Groceries', period: 'monthly', amount: 1500, categoryIds: [s.cat('Groceries')] } as any, '2026-09-01');
  const a = s.buy('2026-09-02', 'LUMEN 1', 'Groceries', SMART, 1000);
  s.buy('2026-09-03', 'LUMEN 2', 'Groceries', SMART, 1000);
  s.buy('2026-09-04', 'PRET', 'Eating Out', SMART, 1000);
  const before = listBudgets(s.db, '2026-09', '2026-12-12').budgets.map((b) => [b.name, b.remaining]);
  const p = previewPast(s.db, s.rule('lumen', 'Eating Out'), {}, '2026-12-12');
  assert.deepEqual(p.budgets.map((b) => [b.month, b.name, b.change, b.before, b.after]), [
    ['2026-09', 'Eating Out', 'over', 500, -1500],
    ['2026-09', 'Groceries', 'under', -500, 1500],
  ]);
  assert.deepEqual(listBudgets(s.db, '2026-09', '2026-12-12').budgets.map((b) => [b.name, b.remaining]), before, 'nothing saved');
  assert.equal(s.categoryOf(a), 'Groceries');
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM rule_runs').get() as { n: number }).n, 0);
});

test('a rule limited to one account only looks at that account', () => {
  const s = setup();
  const onCard = s.buy('2026-09-02', 'LUMEN 1', null);
  const onCurrent = s.buy('2026-09-03', 'LUMEN 2', null, null, 1000, s.current);
  saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out', { accountId: s.card }), past: {} });
  assert.equal(s.categoryOf(onCard), 'Eating Out');
  assert.equal(s.categoryOf(onCurrent), null);
});

test('a deleted rule\'s changes still explain themselves, and suggested rules\' fill-in can be undone as one', () => {
  const s = setup();
  const a = s.buy('2026-09-02', 'LUMEN 1', null);
  const r = saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  deleteRule(s.db, r.id);
  const why = whyCategory(s.db, a)[0];
  assert.deepEqual([why.source, why.rule?.exists, why.rule?.pattern], ['rule', false, 'lumen']);

  const b = s.buy('2026-09-05', 'CAFE NOVA', null);
  const runs: number[] = [];
  const made = createRules(s.db, [{ pattern: 'cafe nova', categoryId: s.cat('Eating Out') }], true, (x) => runs.push(x));
  assert.deepEqual([made.filled, runs.length], [1, 1]);
  assert.equal(s.src(b), 'rule');
  undoRun(s.db, runs[0]);
  assert.equal(s.categoryOf(b), null);
});

test('a run is only categories: no transaction is added, removed or moved and no amount changes', () => {
  const s = setup();
  lumenHistory(s);
  const snap = () => s.db.prepare('SELECT t.id, t.date, t.kind, t.period, p.account_id, p.amount FROM transactions t JOIN postings p ON p.transaction_id = t.id ORDER BY p.id').all();
  const before = JSON.stringify(snap());
  const r = saveRule(s.db, null, { ...s.rule('lumen', 'Eating Out'), past: {} });
  assert.equal(JSON.stringify(snap()), before);
  undoRun(s.db, r.run!.id);
  assert.equal(JSON.stringify(snap()), before);
});
