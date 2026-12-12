import test from 'node:test';
import assert from 'node:assert/strict';
import { fillPages } from '../web/needs.ts';

test('Needs you: everything on one page when it all fits', () => {
  assert.deepEqual(fillPages([70, 95, 95], 300), [0]);
});

test('Needs you: each page holds as many rows as fit above the pager, by their real heights', () => {
  // 300px with a 46px pager leaves 254: 70 + 95 fit, a third 95 doesn’t; then 95 + 70 + 60 fit.
  assert.deepEqual(fillPages([70, 95, 95, 70, 60, 60], 300), [0, 2, 5]);
  assert.deepEqual(fillPages([60, 60, 60, 60, 95], 300), [0, 4]);
});

test('Needs you: a row taller than the room still gets a page of its own', () => {
  assert.deepEqual(fillPages([400, 60], 300), [0, 1]);
});

test('Needs you: five a page when the card is not height-bound (one column)', () => {
  assert.deepEqual(fillPages(Array(12).fill(70), null), [0, 5, 10]);
  assert.deepEqual(fillPages([70, 70], null), [0]);
});
