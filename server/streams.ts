/**
 * Is it one subscription? The pure test behind merging (docs/specs/subscriptions.md), used by merge suggestions
 * and by the grouping of payments not tracked yet. Two streams of payments are one subscription when their names
 * agree, they're charged as often, and never twice in one billing period. Two charges in the same period are two
 * subscriptions (several Apple ones, a family plan); a new price, a new account or a gap are one that changed.
 */
import { addDays, addMonthsToDate, daysBetween, todayIso } from './dates.ts';
import { compareNames, type Aliases } from './matching.ts';
import type { Frequency } from './recurring.ts';

export interface Pay { transactionId: number; date: string; amount: number; accountId: number; description: string }

/** A run of payments that might be one subscription: a tracked item's, or payments not tracked yet under one name on one account. */
export interface Stream {
  key: string;
  recurringId: number | null;
  variable: boolean;
  frequency: Frequency | null;
  names: string[];
  payments: Pay[];
}

const PERIOD_DAYS: Record<Frequency, number> = { weekly: 7, fortnightly: 14, four_weekly: 28, monthly: 30, quarterly: 91, annually: 365 };
const MONTH_STEP: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, annually: 12 };

/** How often payments come, from the typical gap between them (null with fewer than two, or no steady gap). */
export function guessFrequency(dates: string[]): Frequency | null {
  const d = [...dates].sort();
  if (d.length < 2) return null;
  const gaps = d.slice(1).map((x, i) => daysBetween(d[i], x)).sort((a, b) => a - b);
  const gap = gaps[Math.floor(gaps.length / 2)];
  if (gap >= 6 && gap <= 8) return 'weekly';
  if (gap >= 13 && gap <= 15) return 'fortnightly';
  if (gap >= 26 && gap <= 35) return gap <= 29 && gaps.every((g) => g >= 27 && g <= 29) ? 'four_weekly' : 'monthly';
  if (gap >= 85 && gap <= 95) return 'quarterly';
  if (gap >= 350 && gap <= 380) return 'annually';
  return null;
}

/** Two amounts a fixed price can move between and still be one subscription (as bill matching allows). */
export function priceStep(from: number, to: number): boolean {
  return Math.abs(to - from) <= Math.max(from * 0.5, 100);
}

export interface Verdict {
  one: boolean;
  /** Why not, in words, when it isn't one subscription. */
  why: string | null;
  frequency: Frequency;
  /** Periods in which both were charged. */
  together: number;
}

/** Do two streams of payments look like one subscription? */
export function oneSubscription(a: Stream, b: Stream, aliases: Aliases = () => null): Verdict {
  const all = [...a.payments, ...b.payments].sort((x, y) => x.date.localeCompare(y.date));
  const fa = a.frequency ?? guessFrequency(a.payments.map((p) => p.date));
  const fb = b.frequency ?? guessFrequency(b.payments.map((p) => p.date));
  const frequency = fa ?? fb ?? guessFrequency(all.map((p) => p.date)) ?? 'monthly';
  const no = (why: string, together = 0): Verdict => ({ one: false, why, frequency, together });
  if (!a.names.some((x) => b.names.some((y) => { const v = compareNames(x, y, aliases); return v === 'match' || v === 'alias'; }))) {
    return no('The names are different places');
  }
  if (fa && fb && fa !== fb) return no(`One is charged ${fa.replace('_', '-')}, the other ${fb.replace('_', '-')}`);
  // Charged in the same billing period: two subscriptions, not one.
  const half = PERIOD_DAYS[frequency] / 2;
  const together = a.payments.filter((p) => b.payments.some((q) => Math.abs(daysBetween(p.date, q.date)) < half)).length;
  if (together >= 2) return no(`Both were charged in the same ${frequency === 'monthly' ? 'month' : 'period'} ${together} times`, together);
  if (!a.variable && !b.variable) {
    for (let i = 1; i < all.length; i++) {
      if (!priceStep(all[i - 1].amount, all[i].amount)) return no('The amounts are too far apart to be one price', together);
    }
    // A price that keeps going back and forth is two prices side by side, not a price change.
    const amounts = all.map((p) => p.amount);
    const changes = amounts.slice(1).filter((x, i) => x !== amounts[i]).length;
    const returns = amounts.slice(2).filter((x, i) => x !== amounts[i + 1] && x === amounts[i]).length;
    if (changes >= 3 && returns >= 2) return no('The amounts go back and forth, like two prices side by side', together);
  }
  return { one: true, why: null, frequency, together };
}

/** The next date after `date` on this schedule. */
export function stepOn(date: string, frequency: Frequency, n = 1): string {
  const months = MONTH_STEP[frequency];
  return months ? addMonthsToDate(date, months * n) : addDays(date, PERIOD_DAYS[frequency] * n);
}

export interface Summary {
  count: number;
  total: number;
  first: string | null;
  last: string | null;
  current: number | null;
  frequency: Frequency;
  /** The next payment expected, or null when it looks stopped (nothing for two periods). */
  next: string | null;
  priceChanges: { date: string; from: number; to: number }[];
  moves: { date: string; fromAccountId: number; toAccountId: number }[];
  gaps: { from: string; to: string }[];
}

/** What a run of payments comes to: the figures merging's preview shows. */
export function summarise(paymentsIn: Pay[], frequency: Frequency, today = todayIso()): Summary {
  const pays = [...paymentsIn].sort((x, y) => x.date.localeCompare(y.date) || x.transactionId - y.transactionId);
  const last = pays[pays.length - 1] ?? null;
  const priceChanges: Summary['priceChanges'] = [];
  const moves: Summary['moves'] = [];
  const gaps: Summary['gaps'] = [];
  for (let i = 1; i < pays.length; i++) {
    const [p, q] = [pays[i - 1], pays[i]];
    if (q.amount !== p.amount) priceChanges.push({ date: q.date, from: p.amount, to: q.amount });
    if (q.accountId !== p.accountId) moves.push({ date: q.date, fromAccountId: p.accountId, toAccountId: q.accountId });
    if (daysBetween(p.date, q.date) > PERIOD_DAYS[frequency] * 1.8) gaps.push({ from: p.date, to: q.date });
  }
  let next: string | null = null;
  if (last && daysBetween(last.date, today) <= PERIOD_DAYS[frequency] * 2) {
    let k = 1;
    next = stepOn(last.date, frequency);
    while (next < today && k < 400) next = stepOn(last.date, frequency, ++k);
  }
  return {
    count: pays.length,
    total: pays.reduce((n, p) => n + p.amount, 0),
    first: pays[0]?.date ?? null,
    last: last?.date ?? null,
    current: last?.amount ?? null,
    frequency,
    next,
    priceChanges,
    moves,
    gaps,
  };
}

