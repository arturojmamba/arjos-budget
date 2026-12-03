/**
 * What a month's figures mean: spending, income and Saved, for a month or a range of dates
 * (docs/specs/month-figures.md). Every screen asks here instead of writing its own SQL, so they
 * agree (ADR 0001).
 *
 * - A month is the month a transaction counts towards (`period`): pay that lands a few days early
 *   counts in the month it's for, a pay-back in the month of what it pays back, a transfer in the
 *   month the money left. A range of whole months goes the same way; any other range (the tax
 *   year, a week) goes by date.
 * - Spending is what expenses took out, net of refunds and pay-backs. Income is money in that
 *   isn't a transfer. Transfers are neither.
 * - Saved is new money into savings or investments from an everyday account, less any taken back
 *   out. Moving between two savings or investment accounts is neither.
 */
import { type DB } from './db.ts';
import { ValidationError } from './money.ts';
import { daysInMonth, isIsoDate, monthOf } from './dates.ts';

/** Accounts where money counts as saved: savings, pots and investments (savings accounts, pots, ISAs). */
export const SAVINGS_TYPES = ['savings', 'pot', 'investment'];
const SAV = SAVINGS_TYPES.map((t) => `'${t}'`).join(',');

/**
 * Money saved by a transfer (on alias t): what goes from an everyday account into savings counts as
 * saved, and what comes back out counts against it. Moving between two savings accounts is neither.
 */
export const SAVED_SQL = `(SELECT IFNULL(SUM(CASE WHEN a.type IN (${SAV}) THEN p.amount ELSE 0 END), 0)
  FROM postings p JOIN accounts a ON a.id = p.account_id WHERE p.transaction_id = t.id)
  * (t.kind = 'transfer' AND EXISTS (SELECT 1 FROM postings p2 JOIN accounts a2 ON a2.id = p2.account_id
       WHERE p2.transaction_id = t.id AND a2.type NOT IN (${SAV})))`;

/** A month (YYYY-MM), or a range of dates (inclusive). */
export type Span = string | { from: string; to: string };

const monthEnd = (m: string) => `${m}-${String(daysInMonth(m)).padStart(2, '0')}`;

/** SQL condition (on alias t) picking a span's transactions, plus its parameters. */
export function spanWhere(span: Span): { sql: string; params: string[] } {
  if (typeof span === 'string') {
    if (!/^\d{4}-\d{2}$/.test(span)) throw new ValidationError('Choose a valid month');
    return { sql: 't.period = ?', params: [span] };
  }
  if (!isIsoDate(span.from) || !isIsoDate(span.to) || span.from > span.to) throw new ValidationError('Choose a valid date range');
  const whole = span.from.endsWith('-01') && span.to === monthEnd(monthOf(span.to));
  return whole ? { sql: 't.period BETWEEN ? AND ?', params: [monthOf(span.from), monthOf(span.to)] } : { sql: 't.date BETWEEN ? AND ?', params: [span.from, span.to] };
}

export interface MonthFigures {
  income: number;
  spending: number;
  saved: number;
  /** Income less spending. */
  net: number;
  /** Saved as a share of income; null with no income. */
  savingsRate: number | null;
}

/** Spending, income and Saved for a month or a range. */
export function figures(db: DB, span: Span): MonthFigures {
  const w = spanWhere(span);
  const x = db.prepare(
    `SELECT IFNULL(SUM(CASE WHEN t.kind = 'income' THEN p.amount END), 0) AS income,
            IFNULL(SUM(CASE WHEN t.kind = 'expense' THEN -p.amount END), 0) AS spending
     FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE ${w.sql}`,
  ).get(...w.params) as { income: number; spending: number };
  const saved = (db.prepare(`SELECT IFNULL(SUM(${SAVED_SQL}), 0) AS n FROM transactions t WHERE t.kind = 'transfer' AND ${w.sql}`).get(...w.params) as { n: number }).n;
  return { income: x.income, spending: x.spending, saved, net: x.income - x.spending, savingsRate: x.income > 0 ? saved / x.income : null };
}
