import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceChangesLine, span, suggestionTitle, suggestionDetail, previewLead, figureRows, figureNote, categoryNote, marks, undoneToast, mergedToast, mergeRecordLine } from '../web/mergeWords.ts';
import type { MergePreview, MergeSuggestion } from '../web/api.ts';

const base: MergeSuggestion = {
  key: 'k', a: 'r:1', b: 'n:2|netflix', kind: 'names', request: { into: 1 },
  into: { id: 1, name: 'Netflix', accountName: 'Northbank Current', active: true }, from: null,
  names: [{ pattern: 'netflix international', description: 'NETFLIX INTERNATIONAL', accountId: 2, accountName: 'Crest Card 1' }],
  count: 4, total: 5196, first: '2026-08-10', last: '2026-11-10', otherAccount: true, resumed: false,
};

test('suggestions say what Coil found, in words', () => {
  assert.equal(span('2026-08-10', '2026-11-10'), 'Aug–Nov 2026');
  assert.equal(span('2025-11-10', '2026-02-10'), 'Nov 2025–Feb 2026');
  assert.equal(span('2026-03-01', '2026-03-31'), 'Mar 2026');
  assert.equal(suggestionTitle(base), 'Netflix is also paid as NETFLIX INTERNATIONAL on Crest Card 1');
  assert.equal(suggestionDetail(base), '4 payments · £51.96 · Aug–Nov 2026 · not counted as Netflix yet');
  const items = { ...base, kind: 'items' as const, from: { id: 2, name: 'Netflix.com', accountName: 'Northbank Current', active: false } };
  assert.equal(suggestionTitle(items), 'Netflix and Netflix.com look like one subscription');
  assert.equal(suggestionTitle({ ...items, resumed: true }), 'Netflix looks like Netflix.com back again');
  assert.match(suggestionDetail(items), /^Netflix\.com \(ended\) · 4 payments/);
});

const preview = (over: Partial<MergePreview> = {}): MergePreview => ({
  request: { into: 1, names: [{ pattern: 'netflix international', accountId: 2 }] },
  kept: { id: 1, name: 'Netflix' }, merged: null, nameChoices: ['Netflix'], linked: 4, warning: null,
  before: { regular: 1099, billsRemaining: 1099, everyday: 5000, free: 10000 },
  after: { regular: 1299, billsRemaining: 0, everyday: 3701, free: 12398 },
  item: {
    id: 1, name: 'Netflix', frequency: 'monthly', names: [], categories: [{ name: 'Subscriptions', n: 9 }, { name: 'Entertainment', n: 1 }],
    payments: [{ transactionId: 7, date: '2026-08-10', amount: 1299, accountId: 2, accountName: 'Crest Card 1', description: 'NETFLIX INTERNATIONAL' }],
    summary: { count: 10, total: 11790, first: '2026-02-09', last: '2026-11-10', current: 1299, frequency: 'monthly', next: '2026-12-10',
      priceChanges: [{ date: '2026-08-10', from: 1099, to: 1299 }], moves: [{ date: '2026-08-10', fromAccountId: 1, toAccountId: 2 }], gaps: [] },
  },
  ...over,
});

test('the preview: what merging does, what changes, and what each payment marks', () => {
  assert.equal(previewLead(preview()), "4 payments become Netflix's, and new ones under that description will too.");
  assert.match(previewLead(preview({ merged: { id: 2, name: 'Netflix.com', active: true } })), /^Netflix is kept: it was paid most recently\. Netflix\.com stops/);
  assert.deepEqual(figureRows(preview()).map((r) => r.label), ['Regular costs a month', 'Bills still to pay this month', 'Everyday spending this month', 'Free to spend']);
  const same = preview({ after: { regular: 1099, billsRemaining: 1099, everyday: 5000, free: 10000 } });
  assert.deepEqual(figureRows(same).map((r) => r.label), ['Regular costs a month'], 'unchanged rows are left out');
  assert.match(figureNote(same), /Nothing you see this month changes/);
  assert.match(figureNote(preview({ after: { regular: 1000, billsRemaining: 0, everyday: 0, free: 0 } })), /counted twice/);
  assert.equal(categoryNote(preview()), 'Its payments are in Subscriptions (9) and Entertainment (1). They stay as they are; a rule can put them together.');
  assert.deepEqual(marks(preview(), 7, () => 'Northbank Current'), ['Up from £10.99', 'Moved from Northbank Current']);
  assert.equal(priceChangesLine([{ date: '2026-10-10', from: 1099, to: 1199 }]), 'Price changes: £10.99 › £11.99 in Oct 2026');
  assert.equal(priceChangesLine(Array.from({ length: 5 }, () => ({ date: '2026-10-10', from: 1, to: 2 }))), 'The price changed 5 times');
});

test('toasts and history lines', () => {
  assert.equal(mergedToast({ name: 'Netflix', merged: 'Netflix.com', linked: 0 }), 'Netflix.com merged into Netflix');
  assert.equal(mergedToast({ name: 'Netflix', merged: null, linked: 4 }), 'Netflix: 4 payments added');
  assert.equal(undoneToast({ name: 'Netflix', merged: null, unlinked: 3, kept: 1 }), 'Merge undone · 1 payment changed since was left as it was');
  assert.equal(undoneToast({ name: 'Netflix', merged: 'Netflix.com', unlinked: 0, kept: 0 }), 'Netflix.com is back on its own');
  assert.equal(mergeRecordLine({ fromName: null, names: ['netflix international'], linked: 4 }), 'Added NETFLIX INTERNATIONAL · 4 payments');
});
