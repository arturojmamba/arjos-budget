import type { Occurrence } from './api.ts';

/** Set by Bills after you mark a payment from Needs you as paid: Overview says so and moves you to what's next. */
export const NEEDS_DONE = 'coil-needs-done';

/**
 * A payment not marked paid, due after the last date its account's statements cover: Coil can't have seen it yet
 * (server/recurring.ts notYetSeen is the same rule).
 */
export const notYetSeen = (o: Pick<Occurrence, 'status' | 'dueDate' | 'seenTo'>) =>
  o.status !== 'paid' && o.status !== 'skipped' && o.seenTo != null && o.seenTo < o.dueDate;
