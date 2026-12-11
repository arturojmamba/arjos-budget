import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueView, inOut, longDay, stepDate, type DueLike } from '../web/billsCalendar.ts';

const due = (dueDate: string, o: Partial<DueLike> = {}): DueLike => ({ dueDate, type: 'bill', status: 'upcoming', expected: 1000, paidAmount: null, ...o });
const today = '2026-12-11';
const items = [
  due('2026-12-03', { status: 'paid', paidAmount: 3500 }),
  due('2026-12-05', { status: 'overdue' }),
  due('2026-12-29', { expected: 8500 }),
  due('2026-12-31', { type: 'income', expected: 340000 }),
  due('2027-01-29', { expected: 8500 }),
  due('2027-01-29', { type: 'income', expected: 340000 }),
];

test('the bills list follows the calendar: the rest of this month, a whole other month, or one picked day', () => {
  const rest = dueView(items, { month: '2026-12', day: null, today, current: '2026-12' });
  assert.equal(rest.mode, 'rest');
  assert.deepEqual(rest.list.map((i) => i.dueDate), ['2026-12-05', '2026-12-29', '2026-12-31'], 'from today, plus anything still unpaid');

  const jan = dueView(items, { month: '2027-01', day: null, today, current: '2026-12' });
  assert.equal(jan.mode, 'month');
  assert.equal(jan.list.length, 2, "another month shows all of it, never this month's entries");

  const payday = dueView(items, { month: '2027-01', day: '2027-01-29', today, current: '2026-12' });
  assert.equal(payday.mode, 'day');
  assert.deepEqual(inOut(payday.list), { in: 340000, out: 8500 }, 'a payday keeps the bill leaving that day');
  assert.equal(dueView(items, { month: '2027-01', day: '2027-01-12', today, current: '2026-12' }).list.length, 0);
});

test('in and out use what was paid where it is known', () => {
  assert.deepEqual(inOut([due('2026-12-03', { paidAmount: 3200 }), due('2026-12-04')]), { in: 0, out: 4200 });
});

test('calendar keys move a day, a week or a month, across month ends', () => {
  assert.equal(stepDate('2026-12-31', 'ArrowRight'), '2027-01-01');
  assert.equal(stepDate('2027-01-01', 'ArrowLeft'), '2026-12-31');
  assert.equal(stepDate('2026-12-29', 'ArrowDown'), '2027-01-05');
  assert.equal(stepDate('2027-01-05', 'ArrowUp'), '2026-12-29');
  assert.equal(stepDate('2026-12-29', 'PageDown'), '2027-01-29');
  assert.equal(stepDate('2027-01-31', 'PageDown'), '2027-02-28', 'a shorter month lands on its last day');
  assert.equal(stepDate('2028-03-31', 'PageUp'), '2028-02-29');
  assert.equal(stepDate('2026-12-29', 'Enter'), null);
});

test('a picked day is named in full, with the year only when it is not this year', () => {
  assert.equal(longDay('2026-12-29', today), 'Tuesday 29 December');
  assert.equal(longDay('2027-01-29', today), 'Friday 29 January 2027');
});
