import type { Occurrence } from './api.ts';

/** Set by Bills after you mark a payment from Needs you as paid: Overview says so and moves you to what's next. */
export const NEEDS_DONE = 'coil-needs-done';

/**
 * A payment not marked paid, due after the last date its account's statements cover: Coil can't have seen it yet
 * (server/recurring.ts notYetSeen is the same rule).
 */
export const notYetSeen = (o: Pick<Occurrence, 'status' | 'dueDate' | 'seenTo'>) =>
  o.status !== 'paid' && o.status !== 'skipped' && o.seenTo != null && o.seenTo < o.dueDate;

/** Where each page of Needs you starts: as many rows as fit `room` (with the pager under them when
 * there's more than one page), or five a page when the card isn't height-bound (one column). */
const PAGER_HEIGHT = 46; // .needs-card .card-pager: 34px buttons, 10px padding, 1px border
export function fillPages(heights: number[], room: number | null): number[] {
  const starts = [0];
  if (room == null) { for (let i = 5; i < heights.length; i += 5) starts.push(i); return starts; }
  if (heights.reduce((a, b) => a + b, 0) <= room) return starts;
  let used = 0;
  heights.forEach((h, i) => {
    if (used > 0 && used + h > room - PAGER_HEIGHT) { starts.push(i); used = 0; }
    used += h;
  });
  return starts;
}
