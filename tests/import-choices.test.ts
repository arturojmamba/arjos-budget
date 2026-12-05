import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepChoices, type ChoiceRow } from '../web/importChoices.ts';

const row = (index: number, o: Partial<ChoiceRow> = {}): ChoiceRow => ({
  index, status: 'new', action: 'create', kind: 'income', categoryId: null, transferAccountId: null, suggestionSource: 'none', ...o,
});

test('flipping signs keeps the categories and skips you chose, row by row', () => {
  const before = [
    row(0, { kind: 'expense', categoryId: 7, touched: true, remember: true }),
    row(1, { action: 'skip', touched: true }),
    row(2, { kind: 'transfer', transferAccountId: 3, touched: true }),
    row(3, { categoryId: 9, suggestionSource: 'smart' }), // a guess you didn't touch
    row(4, { kind: 'expense', categoryId: 5, touched: true }),
  ];
  const after = [
    row(0, { kind: 'expense', categoryId: null, paysBack: { owedId: 1 } }),
    row(1),
    row(2, { kind: 'expense' }),
    row(3, { kind: 'expense', categoryId: 11, suggestionSource: 'rule' }),
    row(4, { status: 'duplicate', action: 'link' }),
  ];
  const out = keepChoices(before, after);
  assert.equal(out[0].categoryId, 7);
  assert.equal(out[0].remember, true);
  assert.equal(out[0].paysBack, undefined, 'paying back depends on the sign, so it comes from the new preview');
  assert.equal(out[1].action, 'skip');
  assert.equal(out[2].kind, 'transfer');
  assert.equal(out[2].transferAccountId, 3);
  assert.equal(out[3].categoryId, 11, 'an untouched row takes the new suggestion');
  assert.equal(out[4].action, 'link', 'a row now already imported is left as the preview found it');
});
