/**
 * Pay cycle: your pay, take-home, its paydays, the month each payday funds, and how far through
 * the cycle today is (see GLOSSARY.md: Your pay, Payday, Pay cycle, Funded month).
 *
 * Every screen and rule that needs a payday asks here; nothing else works one out.
 *   - Your pay: the biggest active monthly income in Bills and income.
 *   - Payday: the last working day (bank holidays included) or a fixed day of the month.
 *   - Funded month: pay in the last few days of a month (Settings → Budgeting, 5 by default)
 *     funds the next month; otherwise it funds the month it lands in.
 *   - Paid early (December's pay before Christmas): it's still that month's payday, so it funds what
 *     the payday would have, and the cycle starts the day it landed (EARLY_PAY_DAYS).
 *   - No pay set up: the cycle is the calendar month.
 */
import { type DB, getSetting } from './db.ts';
import { addDays, addMonths, daysBetween, daysInMonth, monthOf, todayIso } from './dates.ts';
import { lastWorkingDay } from './calendar.ts';
import { dateInMonth, dueDates, expectedOn, type RecurringRow } from './recurring.ts';
import { figures } from './monthfigures.ts';

export interface YourPay { id: number; name: string; amount: number; schedule: 'fixed' | 'last_working_day'; start_date: string; account_id: number; category_id: number | null }

/** Your pay: the biggest active monthly income item by its expected amount on `today` (its `amount`), if you've set one up. */
export function yourPay(db: DB, today = todayIso()): YourPay | null {
  const rows = db.prepare(
    "SELECT id, name, amount, schedule, start_date, account_id, category_id FROM recurring WHERE type = 'income' AND active = 1 AND frequency = 'monthly' ORDER BY id",
  ).all() as unknown as YourPay[];
  let best: YourPay | null = null;
  for (const r of rows) {
    const amount = expectedOn(db, r, today);
    if (!best || amount > best.amount) best = { ...r, amount };
  }
  return best;
}

/** The payday in a month (YYYY-MM): your pay's date that month, by Bills' own rule (the last working day if you have no pay set up). */
export function paydayIn(month: string, pay: YourPay | null): string {
  return pay ? dateInMonth(pay, month) : lastWorkingDay(month);
}

/** How long before its payday your pay can land and still be that payday's: December's often comes a week or two early. */
export const EARLY_PAY_DAYS = 14;
/** Pay further ahead of its payday than the usual few days must be at least this share of the usual amount. */
export const EARLY_PAY_SHARE = 0.8;

/** The day a month's pay landed when that was before its payday (as linked in Bills and income); else its payday. */
export function landedIn(db: DB, month: string, pay: YourPay | null): string {
  const due = paydayIn(month, pay);
  if (!pay) return due;
  const p = db.prepare("SELECT paid_date FROM recurring_payments WHERE recurring_id = ? AND due_date = ? AND status = 'paid' AND transaction_id IS NOT NULL")
    .get(pay.id, due) as { paid_date: string | null } | undefined;
  return p?.paid_date && p.paid_date < due && monthOf(p.paid_date) === month ? p.paid_date : due;
}

/** The latest payday on or before a date (the day it landed, if early). */
export function paydayOnOrBefore(db: DB, date = todayIso(), pay = yourPay(db)): string {
  const here = landedIn(db, monthOf(date), pay);
  return here <= date ? here : landedIn(db, addMonths(monthOf(date), -1), pay);
}

/** The month funded by the payday in a date's month, whether or not it landed early. */
export function fundedByPayday(db: DB, date: string, pay = yourPay(db)): string {
  return fundedMonth(db, paydayIn(monthOf(date), pay));
}

/** True when income landing on this date counts towards the next month (the last few days of a month). */
export function landsLate(db: DB, date: string): boolean {
  const days = parseInt(getSetting(db, 'rollforward_days', '5'), 10);
  if (!days) return false;
  return Number(date.slice(8, 10)) > daysInMonth(monthOf(date)) - days;
}

/** The month a payday (or any pay landing on this date) funds. */
export function fundedMonth(db: DB, date: string): string {
  return landsLate(db, date) ? addMonths(monthOf(date), 1) : monthOf(date);
}

/**
 * The month income landing on `date` counts towards. Income in the last few days of a month funds the next month
 * when it's your pay (its Bills item, or your pay's category) or its category is marked "counts next month if paid
 * late"; otherwise it counts in the month it lands. Your pay landing early (`landed`) counts where its payday would
 * have. Transactions and Bills' expected income both use this.
 */
export function incomeMonth(db: DB, date: string, by: { recurringId?: number | null; categoryIds?: (number | null | undefined)[]; landed?: Landed }, pay = yourPay(db)): string {
  const month = monthOf(date);
  const cats = (by.categoryIds ?? []).filter((c): c is number => c != null);
  if (!landsLate(db, date)) return pay && by.landed && isEarlyPay(db, date, cats, by.landed, pay) ? fundedByPayday(db, date, pay) : month;
  if (pay && (by.recurringId === pay.id || (pay.category_id != null && cats.includes(pay.category_id)))) return addMonths(month, 1);
  const marked = db.prepare('SELECT 1 FROM categories WHERE id = ? AND roll_forward = 1');
  return cats.some((id) => marked.get(id)) ? addMonths(month, 1) : month;
}

/** Money that has landed: how much, where, and its transaction once it has one. */
export interface Landed { amount: number; accountId: number; transactionId?: number | null }

/**
 * Is this your pay, landed before this month's payday? In your pay's category and account, about the usual amount,
 * no more than EARLY_PAY_DAYS early, not another income due about then, and nothing else has paid that payday.
 */
function isEarlyPay(db: DB, date: string, cats: number[], landed: Landed, pay: YourPay): boolean {
  if (pay.category_id == null || !cats.includes(pay.category_id) || landed.accountId !== pay.account_id) return false;
  const due = paydayIn(monthOf(date), pay);
  const early = daysBetween(date, due);
  if (early <= 0 || early > EARLY_PAY_DAYS || monthOf(due) < monthOf(pay.start_date)) return false;
  if (landed.amount < expectedOn(db, pay, due) * EARLY_PAY_SHARE) return false;
  const paid = db.prepare('SELECT status, transaction_id FROM recurring_payments WHERE recurring_id = ? AND due_date = ?').get(pay.id, due) as { status: string; transaction_id: number | null } | undefined;
  if (paid && (paid.status === 'skipped' || (paid.transaction_id != null && paid.transaction_id !== landed.transactionId))) return false;
  const others = db.prepare("SELECT * FROM recurring WHERE type = 'income' AND active = 1 AND id <> ? AND category_id = ?").all(pay.id, pay.category_id) as unknown as RecurringRow[];
  return !others.some((r) => dueDates(r, addDays(date, -5), addDays(date, 5)).length > 0);
}

/** Is this income your pay? (Your pay always follows the late-in-the-month rule, whatever its category says.) */
export function isYourPay(db: DB, by: { recurringId?: number | null; categoryId?: number | null }, pay = yourPay(db)): boolean {
  if (!pay) return false;
  if (by.recurringId != null) return by.recurringId === pay.id;
  return by.categoryId != null && by.categoryId === pay.category_id;
}

export interface PayCycle {
  /** False when no pay is set up: the cycle is then the calendar month. */
  hasPay: boolean;
  /** The payday that started this cycle (or the 1st of the month). */
  start: string;
  /** The next payday (or the last day of the month). */
  end: string;
  /** The payday before `start`, for stepping back. */
  previous: string;
  fundedMonth: string;
  daysIn: number;
  daysLeft: number;
  /** How far through the cycle today is, 0–1 (counting today as half done). */
  progress: number;
}

/** The pay cycle containing a date. */
export function payCycle(db: DB, today = todayIso()): PayCycle {
  const pay = yourPay(db, today);
  if (!pay) {
    const month = monthOf(today);
    const start = `${month}-01`;
    const end = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    return shape(false, start, end, `${addMonths(month, -1)}-01`, month, today);
  }
  const start = paydayOnOrBefore(db, today, pay);
  return cycleOf(db, monthOf(start), pay, today);
}

/** The cycle that starts on the payday in a given date's month (the Payday page; without pay set up, the last working day stands in). */
export function cycleFrom(db: DB, payday: string, today = todayIso()): PayCycle {
  const pay = yourPay(db, today);
  return cycleOf(db, monthOf(payday), pay, today);
}

function cycleOf(db: DB, month: string, pay: YourPay | null, today: string): PayCycle {
  const [start, end, previous] = [month, addMonths(month, 1), addMonths(month, -1)].map((m) => landedIn(db, m, pay));
  return shape(true, start, end, previous, fundedByPayday(db, start, pay), today);
}

function shape(hasPay: boolean, start: string, end: string, previous: string, funded: string, today: string): PayCycle {
  const span = Math.max(1, daysBetween(start, end) + (hasPay ? 0 : 1));
  const daysIn = Math.max(0, daysBetween(start, today));
  const progress = Math.min(1, Math.max(0, (daysIn + 0.5) / span));
  const daysLeft = Math.max(1, daysBetween(today, end) + (hasPay ? 0 : 1));
  return { hasPay, start, end, previous, fundedMonth: funded, daysIn, daysLeft, progress };
}

// ---------------------------------------------------------------------------
// Take-home (see GLOSSARY.md): what % budgets, the 50/30/20 guide and goals' % amounts are worked out from.

export interface TakeHome { amount: number | null; source: 'manual' | 'income' | 'average' | 'none'; derived: number | null; derivedSource: 'income' | 'average' | 'none' }

const PER_YEAR: Record<string, number> = { weekly: 52, fortnightly: 26, four_weekly: 13, monthly: 12, quarterly: 4, annually: 1 };

/**
 * Take-home a month: your own figure if you set one; else every regular income in Bills and income (bonuses and
 * one-offs left out) at its expected amount today, as a monthly amount; else your average income over the last
 * three months. With two jobs it's both: Your pay is only the bigger.
 */
export function takeHome(db: DB, today = todayIso()): TakeHome {
  const manual = Number(getSetting(db, 'take_home', '0'));
  const regular = db.prepare(
    `SELECT r.id, r.amount, r.frequency FROM recurring r LEFT JOIN categories c ON c.id = r.category_id
     LEFT JOIN categories top ON top.id = IFNULL(c.parent_id, c.id)
     WHERE r.type = 'income' AND r.active = 1
       AND NOT (r.frequency = 'annually' AND IFNULL(r.end_date, '') = r.start_date)  -- a one-off isn't regular
       AND IFNULL(top.role, '') != 'bonus'`,
  ).all() as { id: number; amount: number; frequency: string }[];
  let derived: number | null = null;
  let derivedSource: TakeHome['derivedSource'] = 'none';
  if (regular.length) {
    derived = Math.round(regular.reduce((s, r) => s + (expectedOn(db, r, today) * PER_YEAR[r.frequency]) / 12, 0));
    derivedSource = 'income';
  } else {
    const months = [1, 2, 3].map((n) => addMonths(monthOf(today), -n));
    const got = months.map((m) => figures(db, m).income).filter((n) => n !== 0);
    if (got.length) { derived = Math.round(got.reduce((s, n) => s + n, 0) / got.length); derivedSource = 'average'; }
  }
  if (manual > 0) return { amount: manual, source: 'manual', derived, derivedSource };
  return { amount: derived, source: derivedSource, derived, derivedSource };
}
