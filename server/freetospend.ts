/**
 * Free to spend, as Overview leads with it (see GLOSSARY.md: Free to spend, and docs/adr/0003).
 *
 * The figure, its daily amount, its dates and the pace rings all use one window: the calendar month
 * today's spending comes out of, the same as Transactions, Budgets and Reports.
 *   - Days left count today, to the last day of the month. On the last day, it's "for today".
 *   - Pay that has landed for next month (a payday in the last few days of a month) doesn't change
 *     this month's figure: next month is given on its own, from the 1st.
 *   - Every figure comes with its sum, so it can be checked line by line.
 */
import { type DB } from './db.ts';
import { daysBetween, daysInMonth, monthOf, todayIso } from './dates.ts';
import { plan } from './plan.ts';
import { payCycle } from './paycycle.ts';

export interface SumLine { name: string; amount: number; date: string | null; done: boolean }
export interface FreeSum {
  income: { items: SumLine[]; unplanned: number; total: number };
  bills: { items: SumLine[]; total: number };
  savings: { items: SumLine[]; total: number; saved: number; planned: number };
  debts: { items: SumLine[]; total: number };
  everyday: number;
  free: number;
}
export interface MonthFree { month: string; first: string; last: string; days: number; free: number; perDay: number; sum: FreeSum }

const lastOf = (month: string) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

/** A month's plan as a sum: income, less bills, savings and debts, less everyday spending, is Free to spend. */
export function monthSum(db: DB, month: string, today = todayIso()): FreeSum {
  const p = plan(db, month, today);
  const line = (i: { name: string; amount: number; date: string | null; paid: boolean }): SumLine => ({ name: i.name, amount: i.amount, date: i.date, done: i.paid });
  return {
    income: { items: p.income.items.map((i) => ({ name: i.name, amount: i.amount, date: i.date, done: i.received })), unplanned: p.income.unplanned, total: p.income.planned },
    bills: { items: p.bills.items.map(line), total: p.bills.planned },
    // Saving more than planned still leaves your current account, so the bigger of the two counts.
    savings: { items: p.savings.items.map(line), total: Math.max(p.savings.planned, p.savings.saved), saved: p.savings.saved, planned: p.savings.planned },
    debts: { items: p.debts.items.map(line), total: p.debts.planned },
    everyday: p.spending.everyday,
    free: p.freeToSpend,
  };
}

function monthFree(db: DB, month: string, from: string, today: string): MonthFree {
  const sum = monthSum(db, month, today);
  const last = lastOf(month);
  const days = Math.max(1, daysBetween(from, last) + 1);
  return { month, first: from, last, days, free: sum.free, perDay: sum.free > 0 ? Math.floor(sum.free / days) : 0, sum };
}

export function freeToSpend(db: DB, today = todayIso()) {
  const month = monthOf(today);
  const now = monthFree(db, month, today, today);
  const day = Number(today.slice(8, 10));
  // The rings: time through the month (today half done) against the share of spending money used.
  const time = Math.min(1, (day - 0.5) / daysInMonth(month));
  const pot = now.sum.everyday + Math.max(0, now.free);
  const used = now.free < 0 ? 1 : pot > 0 ? now.sum.everyday / pot : 0;

  // Pay that has landed (or lands today) for next month: shown on its own, from the 1st.
  const cycle = payCycle(db, today);
  const next = cycle.hasPay && cycle.start <= today && monthOf(cycle.start) === month && cycle.fundedMonth > month
    ? { ...monthFree(db, cycle.fundedMonth, `${cycle.fundedMonth}-01`, today), payday: cycle.start }
    : null;

  return {
    ...now,
    today,
    daysLeft: now.days,
    lastDay: today === now.last,
    time, used,
    hasPay: cycle.hasPay,
    nextPayday: cycle.hasPay ? (cycle.start > today ? cycle.start : cycle.end) : null,
    next,
  };
}
