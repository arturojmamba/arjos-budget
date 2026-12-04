import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonthsToDate, nextOnDay, onDay, prevOnDay } from '../server/dates.ts';

/** "The next date on day N" (docs/specs/cards.md): one rule for the server and the web. */

test('a day of the month: short months use their last day', () => {
  assert.equal(onDay('2027-02', 31), '2027-02-28');
  assert.equal(onDay('2028-02', 30), '2028-02-29');
  assert.equal(onDay('2026-12', 5), '2026-12-05');
});

test('next on day N is today or later; previous is strictly before', () => {
  assert.equal(nextOnDay('2026-12-04', 5), '2026-12-05');
  assert.equal(nextOnDay('2026-12-05', 5), '2026-12-05', 'today counts');
  assert.equal(nextOnDay('2026-12-06', 5), '2027-01-05');
  assert.equal(nextOnDay('2026-11-30', 31), '2026-11-30', 'the 31st in November is the 30th');
  assert.equal(nextOnDay('2027-01-31', 31), '2027-01-31');
  assert.equal(prevOnDay('2026-12-05', 5), '2026-11-05');
  assert.equal(prevOnDay('2026-12-06', 5), '2026-12-05');
});

test('moving by months keeps the day, without drifting after a short month', () => {
  assert.equal(addMonthsToDate('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonthsToDate('2027-02-28', 1, 31), '2027-03-31');
  assert.equal(addMonthsToDate('2026-12-15', -12), '2025-12-15');
});
