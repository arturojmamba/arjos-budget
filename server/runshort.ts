/**
 * Run-short alerts: will your current accounts go below zero before the next payday?
 *
 * Uses the same day-by-day forecast as "Can I afford it?" (pay, bills, debt and saving transfers,
 * card payments on their due dates, and your usual day-to-day spending spread across the days), so
 * the two never disagree. Starts from the full balance of your current accounts: money set aside for
 * goals still stops you going overdrawn. Goal amounts you only plan to save are left out, as you'd
 * skip those rather than go overdrawn.
 */
import { type DB } from './db.ts';
import { addDays, todayIso } from './dates.ts';
import { forecast, loadContext } from './afford.ts';
import { payCycle } from './paycycle.ts';

/** Without pay set up, look this far ahead. */
export const HORIZON_DAYS = 30;

export interface RunShort {
  /** The current accounts counted (the alert names them when there's one). */
  accounts: string[];
  /** The first day it goes below zero, and what leaves that day. */
  date: string;
  goingOut: string[];
  /** The lowest it gets before payday (negative). */
  lowest: number;
  /** How far ahead we looked: the next payday, or 30 days. */
  until: string;
  hasPay: boolean;
  /** Spare money in savings (not set aside for a goal) that could cover it. */
  spareSavings: number;
}

export function runShort(db: DB, today = todayIso()): RunShort | null {
  const cycle = payCycle(db, today);
  const until = cycle.hasPay && cycle.end > today ? cycle.end : addDays(today, HORIZON_DAYS);
  const ctx = loadContext(db, today, 2);
  const current = ctx.accounts.filter((a) => a.defaultIncluded);
  if (!current.length) return null;
  const start = current.reduce((s, a) => s + a.balance, 0);
  const committed = { ...ctx, events: ctx.events.filter((e) => !e.goal) };
  const f = forecast(committed, start, until, []);
  if (f.lowest.balance >= 0) return null;
  const first = f.days.find((d) => d.balance < 0)!;
  return {
    // Named by the accounts with money in (an empty spare current account isn't the one running short).
    accounts: (current.some((a) => a.balance !== 0) ? current.filter((a) => a.balance !== 0) : current).map((a) => a.name),
    date: first.date,
    goingOut: committed.events.filter((e) => e.date === first.date && e.amount < 0 && e.cardId == null).map((e) => e.label),
    lowest: f.lowest.balance,
    until,
    hasPay: cycle.hasPay && cycle.end > today,
    spareSavings: ctx.savings.spare.reduce((s, x) => s + Math.max(0, x.amount), 0),
  };
}
