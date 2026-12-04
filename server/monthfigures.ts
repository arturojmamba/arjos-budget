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
import { paidAPayment } from './recurring.ts';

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

const SAVED_INTO = `SELECT substr(t.date, 1, 7) AS m, IFNULL(SUM(p.amount), 0) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id
  WHERE p.account_id = ? AND t.kind = 'transfer' AND t.date BETWEEN ? AND ?
    AND EXISTS (SELECT 1 FROM postings p2 JOIN accounts a2 ON a2.id = p2.account_id
                WHERE p2.transaction_id = t.id AND p2.account_id != p.account_id AND a2.type NOT IN (${SAV}))`;

/**
 * Saved into one account between two dates, the same rule as SAVED_SQL: money moved in from an everyday
 * account (current, cash, a card) less what goes back out to one. Moving between your own savings and
 * investment accounts (say Chase to Trading 212) is neither. Negative when more went back than came in.
 */
export function savedInto(db: DB, accountId: number, from: string, to: string): number {
  return (db.prepare(`SELECT IFNULL(SUM(n), 0) AS n FROM (${SAVED_INTO})`).get(accountId, from, to) as { n: number }).n;
}

/** Saved into one account in each calendar month from `fromMonth` to `toMonth`, keyed by month. */
export function savedIntoByMonth(db: DB, accountId: number, fromMonth: string, toMonth: string): Map<string, number> {
  const rows = db.prepare(`${SAVED_INTO} GROUP BY m`).all(accountId, `${fromMonth}-01`, monthEnd(toMonth)) as { m: string; n: number }[];
  return new Map(rows.map((r) => [r.m, r.n]));
}

/** Joins `c` (a posting's category) and `top` (its top-level category) for a query on postings `p`. */
export const TOP_JOIN = 'LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN categories top ON top.id = IFNULL(c.parent_id, c.id)';

/** Interest & Fees, found by its role (renaming it changes nothing): as SQL on alias `top`, and its id. */
export const IS_INTEREST_SQL = "IFNULL(top.role, '') = 'interest'";
export function interestCategoryId(db: DB): number | null {
  return (db.prepare("SELECT id FROM categories WHERE role = 'interest'").get() as { id: number } | undefined)?.id ?? null;
}

/** A month (YYYY-MM), or a range of dates (inclusive). */
export type Span = string | { from: string; to: string };

export const monthEnd = (m: string) => `${m}-${String(daysInMonth(m)).padStart(2, '0')}`;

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
  /** Interest and fees: part of spending, given on its own line. */
  interest: number;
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
  const interest = (db.prepare(
    `SELECT IFNULL(SUM(-p.amount), 0) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id ${TOP_JOIN}
     WHERE t.kind = 'expense' AND ${IS_INTEREST_SQL} AND ${w.sql}`,
  ).get(...w.params) as { n: number }).n;
  return { income: x.income, spending: x.spending, saved, net: x.income - x.spending, savingsRate: x.income > 0 ? saved / x.income : null, interest };
}

/**
 * What the bills and subscriptions you've set up took in a month: the payments matched to them, less
 * what people sharing them paid you back (a shared bill is planned at your share).
 */
export function billSpending(db: DB, month: string): number {
  const paid = (db.prepare(
    `SELECT IFNULL(SUM(-p.amount), 0) AS n FROM recurring_payments rp
     JOIN recurring r ON r.id = rp.recurring_id
     JOIN transactions t ON t.id = rp.transaction_id
     JOIN postings p ON p.transaction_id = t.id
     WHERE r.type IN ('bill','subscription') AND t.kind = 'expense' AND t.period = ?`,
  ).get(month) as { n: number }).n;
  const sharedBack = (db.prepare(
    `SELECT IFNULL(SUM(p.amount), 0) AS n FROM owed_payments op
     JOIN owed o ON o.id = op.owed_id AND o.recurring_share_id IS NOT NULL
     JOIN transactions t ON t.id = op.transaction_id JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind = 'expense' AND t.period = ?
       AND ${paidAPayment('o.transaction_id', ['bill', 'subscription'])}`,
  ).get(month) as { n: number }).n;
  return paid - sharedBack;
}

/**
 * Everyday spending: spending that isn't on a bill or subscription you've set up (GLOSSARY.md). What
 * people sharing a bill pay you back belongs to the bill, not here. Plan, Free to spend and Can I afford
 * it? use it.
 */
export function everydaySpending(db: DB, month: string): number {
  return figures(db, month).spending - billSpending(db, month);
}

/**
 * Budgeted categories: every spending category except fixed ones (planned on Bills) and Interest & Fees.
 * As SQL on alias `top` (the top-level category, NULL when uncategorised), or for one category.
 */
export const BUDGETED_SQL = `(IFNULL(top.is_fixed, 0) = 0 AND NOT ${IS_INTEREST_SQL})`;
export const isBudgeted = (c: { is_fixed: number | boolean | null; role: string | null }) => !c.is_fixed && c.role !== 'interest';

/**
 * Essentials: what you'd still pay in a lean month: fixed categories plus those marked Essential in Categories
 * (Groceries, Transport and Education to start with). The emergency fund is sized on them, and they're the
 * "needs" of a 50/30/20 split.
 */
export const ESSENTIALS_SQL = '(top.is_fixed = 1 OR top.is_essential = 1)';
export const isEssential = (c: { is_fixed: number | boolean | null; is_essential: number | boolean | null }) => !!c.is_fixed || !!c.is_essential;

// ---------------------------------------------------------------------------
// Breakdowns: the same spending, split by category, month, week or day. They add up to `figures`.

export interface CategorySpend {
  /** The top-level category; null for uncategorised. */
  categoryId: number | null;
  name: string;
  colour: string;
  icon: string | null;
  isFixed: boolean;
  /** Marked Essential in Categories (fixed categories are essential whether marked or not). */
  isEssential: boolean;
  role: string | null;
  amount: number;
  /** How many transactions. */
  count: number;
}

const byTopCategory = (db: DB, span: Span, kind: 'expense' | 'income'): CategorySpend[] => {
  const w = spanWhere(span);
  const sign = kind === 'expense' ? '-' : '';
  return (db.prepare(
    `SELECT top.id AS id, IFNULL(top.name, 'Uncategorised') AS name, IFNULL(top.colour, '#94a3b8') AS colour, top.icon AS icon,
            IFNULL(top.is_fixed, 0) AS fixed, IFNULL(top.is_essential, 0) AS essential, top.role AS role, SUM(${sign}p.amount) AS amount, COUNT(DISTINCT t.id) AS n
     FROM postings p JOIN transactions t ON t.id = p.transaction_id ${TOP_JOIN}
     WHERE t.kind = '${kind}' AND ${w.sql} GROUP BY top.id ORDER BY amount DESC`,
  ).all(...w.params) as any[]).map((x) => ({
    categoryId: x.id, name: x.name, colour: x.colour, icon: x.icon, isFixed: !!x.fixed, isEssential: !!x.essential, role: x.role, amount: x.amount, count: x.n,
  }));
};

/** Spending by top-level category, biggest first. */
export const spendingByCategory = (db: DB, span: Span) => byTopCategory(db, span, 'expense');
/** Income by top-level category, biggest first. */
export const incomeByCategory = (db: DB, span: Span) => byTopCategory(db, span, 'income');

/** Each month's spending by top-level category (months by the month they count towards). */
export function spendingByMonthAndCategory(db: DB, span: Span): { month: string; categoryId: number | null; amount: number }[] {
  const w = spanWhere(span);
  return db.prepare(
    `SELECT t.period AS month, top.id AS categoryId, SUM(-p.amount) AS amount FROM postings p JOIN transactions t ON t.id = p.transaction_id ${TOP_JOIN}
     WHERE t.kind = 'expense' AND ${w.sql} GROUP BY t.period, top.id`,
  ).all(...w.params) as { month: string; categoryId: number | null; amount: number }[];
}

/**
 * Spending in some categories (exactly these, not their subcategories), keyed by week (the Monday it
 * starts, by date), month or year (by the month it counts towards).
 */
export function categorySpending(db: DB, categoryIds: number[], span: Span, by: 'week' | 'month' | 'year'): Map<string, number> {
  const out = new Map<string, number>();
  if (!categoryIds.length) return out;
  const w = spanWhere(span);
  const key = by === 'week' ? `date(t.date, '-' || ((CAST(strftime('%w', t.date) AS INTEGER) + 6) % 7) || ' days')`
    : by === 'month' ? 't.period' : 'substr(t.period, 1, 4)';
  const rows = db.prepare(
    `SELECT ${key} AS k, SUM(-p.amount) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE t.kind = 'expense' AND p.category_id IN (${categoryIds.map(() => '?').join(',')}) AND ${w.sql} GROUP BY k`,
  ).all(...categoryIds, ...w.params) as { k: string; n: number }[];
  for (const r of rows) out.set(r.k, r.n);
  return out;
}

/** Spending per day, oldest first. */
export function dailySpending(db: DB, span: Span): { date: string; amount: number }[] {
  const w = spanWhere(span);
  return db.prepare(
    `SELECT t.date AS date, SUM(-p.amount) AS amount FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE t.kind = 'expense' AND ${w.sql} GROUP BY t.date ORDER BY t.date`,
  ).all(...w.params) as { date: string; amount: number }[];
}

export interface SpendingRow {
  id: number; date: string; period: string; description: string; merchant: string;
  /** Spending; a refund is negative. */
  amount: number;
  catId: number | null; catName: string | null;
  topId: number | null; topName: string; topColour: string; topIcon: string | null;
  /** The top-level category's role, if the app relies on it (see db.ts v25–v27). */
  topRole: string | null;
  /** 1 when the top-level category is fixed. */
  fixed: number;
}

/** Every expense posting in a span, with its category and top-level category, for breakdowns of their own. */
export function spendingRows(db: DB, span: Span): SpendingRow[] {
  const w = spanWhere(span);
  return db.prepare(
    `SELECT t.id, t.date, t.period, t.description, IFNULL(NULLIF(t.merchant, ''), t.description) AS merchant, -p.amount AS amount,
            c.id AS catId, c.name AS catName, top.id AS topId, IFNULL(top.name, 'Uncategorised') AS topName,
            IFNULL(top.colour, '#94a3b8') AS topColour, top.icon AS topIcon, top.role AS topRole, IFNULL(top.is_fixed, 0) AS fixed
     FROM postings p JOIN transactions t ON t.id = p.transaction_id ${TOP_JOIN}
     WHERE t.kind = 'expense' AND ${w.sql}`,
  ).all(...w.params) as unknown as SpendingRow[];
}
