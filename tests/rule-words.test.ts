import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newPastChoice, pastScope, pastSummary, undoneMessage, whyWords, type PastPreview } from '../web/ruleWords.ts';

const preview = (counts: Partial<PastPreview['counts']>): PastPreview => ({
  allowed: true, counts: { change: 0, right: 0, kept: 0, other: 0, never: 0, matched: 0, selected: 0, ...counts },
  items: [], noLongerMatch: 0, takesOver: [], paybacks: 0, budgets: [],
});

test('the past summary names each group that has something in it', () => {
  assert.equal(pastSummary(preview({ matched: 24, change: 12, right: 8, kept: 2, other: 2 }), '12m'),
    '24 match in the last 12 months: 12 would change, 8 are already right, 2 are kept as they are and another rule handles 2.');
  assert.equal(pastSummary(preview({ matched: 1, kept: 1 }), 'all'), '1 match in all your transactions: 1 is kept as it is.');
  assert.equal(pastSummary(preview({}), '12m'), 'Nothing you already have matches in the last 12 months.');
});

test('the range sent to the server: last 12 months, all time, or the dates chosen', () => {
  const c = newPastChoice();
  assert.deepEqual(pastScope(c, '2026-12-12'), { from: '2025-12-12', to: '2026-12-12', exclude: [], include: [] });
  assert.deepEqual(pastScope({ ...c, range: 'all', exclude: new Set([4]) }, '2026-12-12'), { from: null, to: null, exclude: [4], include: [] });
  assert.deepEqual(pastScope({ ...c, range: 'custom', from: '2026-03-01' }, '2026-12-12'), { from: '2026-03-01', to: null, exclude: [], include: [] });
});

test('Undo says what it put back and what it left', () => {
  assert.equal(undoneMessage({ restored: 12, skipped: 0 }), '12 put back');
  assert.equal(undoneMessage({ restored: 3, skipped: 1 }), '3 put back. 1 you’ve changed since was left as it is');
});

test('"Why this category?" says only what Coil stored', () => {
  const base = { postingId: 1, categoryName: 'Eating Out' };
  assert.equal(whyWords({ ...base, source: null }), 'Coil didn’t record how this got its category.');
  assert.equal(whyWords({ ...base, source: 'you' }), 'You chose it.');
  assert.equal(whyWords({ ...base, source: 'you', movedFrom: 'Lunch' }), 'You moved it here from Lunch when you deleted that category.');
  assert.equal(whyWords({ ...base, source: 'rule', rule: { id: 6, pattern: 'greenleaf', matchType: 'contains', exists: true } }),
    'Your rule: the description contains “greenleaf” › Eating Out.');
  assert.equal(whyWords({ ...base, source: 'rule', rule: { id: null, pattern: 'greenleaf', matchType: 'starts_with', exists: false } }),
    'Your rule: the description starts with “greenleaf” › Eating Out, a rule you’ve since deleted.');
  assert.match(whyWords({ ...base, source: 'rule', rule: { id: 6, pattern: 'g', matchType: 'contains', exists: true }, run: { id: 2, createdAt: '2026-12-12 21:32:10', changed: 12, undone: false } }),
    /It changed this past transaction 12 Dec 2026, with 11 others\.$/);
  assert.equal(whyWords({ ...base, source: 'smart', smart: { matched: 'salads' } }), 'Coil recognised “salads” in its list of well-known places.');
  assert.equal(whyWords({ ...base, source: 'bill', bill: { name: 'Gym' } }), 'It’s the category of your bill Gym.');
  assert.equal(whyWords({ ...base, source: 'payback', payback: { forDescription: 'Dinner' } }), 'It’s money back for Dinner, so it follows that payment.');
});
