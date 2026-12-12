/**
 * The Coil score: one number out of 100 for each Monday-to-Sunday week, made of three parts.
 *
 *   Spending (50)    Day-to-day spending against your usual week. Full marks at or under usual; it
 *                    falls as you go over and reaches 0 at 75% more than usual.
 *   Steadiness (30)  Days that stayed under twice a usual day, as a share of the days counted.
 *   Surprises (20)   Starts at 20 and loses 5 for each thing that knocked the plan: a budget going
 *                    over that week, a one-off purchase of £250 or more, a bill still overdue, interest or fees.
 *                    A purchase you confirmed in Can I afford it? and that matched its payment was planned,
 *                    so it costs nothing (a simulation you never confirmed doesn't count).
 *
 * "Day-to-day" leaves out fixed categories (rent, bills) and one-offs, as the weekly summary does,
 * so a week isn't marked down for rent landing in it. A usual week is the median of the 8 full weeks
 * before (at least 2 are needed); scores are worked out from the transactions, so history is there
 * from the start and changes if you recategorise.
 */
import { type DB } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, daysBetween, isIsoDate, monthOf, todayIso } from './dates.ts';
import { monthEnd } from './reports.ts';
import { spendingRows, type SpendingRow } from './monthfigures.ts';
import { occurrences } from './recurring.ts';
import { budgetCategoryIds, listBudgets } from './budgets.ts';
import { ONE_OFF, weekStart } from './insights.ts';

export const SCORE_PARTS = { spending: 50, steadiness: 30, surprises: 20 } as const;
/** Points lost from Surprises for each one. */
export const SURPRISE_COST = 5;
/** Spending is worth nothing at this much over a usual week (0.75 = 75% more). */
const OVER_AT_ZERO = 0.75;
/** A day is steady below this many usual days' spending, and never below this floor (pence). */
const STEADY_TIMES = 2;
const STEADY_FLOOR = 1000;

export type Band = 'Very low' | 'Low' | 'OK' | 'High' | 'Very high';
export function band(score: number): Band {
  return score <= 40 ? 'Very low' : score <= 60 ? 'Low' : score <= 80 ? 'OK' : score <= 95 ? 'High' : 'Very high';
}

export interface Surprise { kind: 'budget' | 'one-off' | 'overdue' | 'interest'; label: string; date?: string; amount?: number }
/** A one-off of £250 or more that wasn't a surprise: a purchase you confirmed in Can I afford it?, matched to its payment. */
export interface Planned { label: string; date: string; amount: number; plan: string; boughtAt: string | null }

export interface WeekScore {
  from: string; to: string; upTo: string; current: boolean; days: number;
  score: number; band: Band;
  parts: { spending: number; steadiness: number; surprises: number };
  spending: { dayToDay: number; usual: number; usualWeeks: number };
  steadiness: { steadyDays: number; days: number; limit: number };
  surprises: Surprise[];
  /** Big one-offs that cost nothing because you planned them. */
  planned: Planned[];
}

/** Day-to-day spending: not fixed, not a one-off, not interest (that's a surprise of its own). */
const everyday = (r: SpendingRow) => !r.fixed && r.amount < ONE_OFF && r.topRole !== 'interest';
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Everything the scores for a span of weeks need, read once. */
function load(db: DB, firstWeek: string, lastWeek: string, today: string) {
  const from = addDays(firstWeek, -56);
  const to = addDays(lastWeek, 6) > today ? today : addDays(lastWeek, 6);
  const rows = spendingRows(db, { from, to });
  const firstTx = (db.prepare("SELECT MIN(date) AS d FROM transactions WHERE kind = 'expense'").get() as { d: string | null }).d;
  const bills = occurrences(db, firstWeek, addDays(lastWeek, 6), today);
  return { rows, firstTx, bills, planned: plannedPurchases(db) };
}

/**
 * Transactions that paid for a purchase you confirmed in Can I afford it? ("I've bought it"): the payment
 * matched to one of the entries that confirming created. A simulation you never confirmed isn't a plan.
 */
export function plannedPurchases(db: DB): Map<number, { plan: string; boughtAt: string | null }> {
  const plans = db.prepare("SELECT name, bought_at, recurring_id, created_ids FROM purchase_plans WHERE status = 'bought'").all() as { name: string; bought_at: string | null; recurring_id: number | null; created_ids: string | null }[];
  const out = new Map<number, { plan: string; boughtAt: string | null }>();
  const paidBy = db.prepare('SELECT transaction_id AS id FROM recurring_payments WHERE recurring_id = ? AND transaction_id IS NOT NULL');
  for (const p of plans) {
    let created: { recurring?: number[]; transactions?: number[] } = {};
    try { created = p.created_ids ? JSON.parse(p.created_ids) : {}; } catch { /* an old shape: use recurring_id alone */ }
    const recurring = new Set([...(created.recurring ?? []), ...(p.recurring_id != null ? [p.recurring_id] : [])]);
    for (const r of recurring) for (const { id } of paidBy.all(r) as { id: number }[]) out.set(id, { plan: p.name, boughtAt: p.bought_at });
    for (const id of created.transactions ?? []) out.set(id, { plan: p.name, boughtAt: p.bought_at });
  }
  return out;
}

function scoreWeek(db: DB, data: ReturnType<typeof load>, from: string, today: string): WeekScore | null {
  const thisWeek = weekStart(today);
  const current = from === thisWeek;
  const to = addDays(from, 6);
  const upTo = current ? today : to;
  const days = daysBetween(from, upTo) + 1;
  const inRange = (r: SpendingRow, a: string, b: string) => r.date >= a && r.date <= b;

  // A usual week: the median of up to 8 full weeks before this one that have spending history.
  if (!data.firstTx) return null;
  const firstFull = weekStart(addDays(data.firstTx, 6)) > data.firstTx ? weekStart(addDays(data.firstTx, 6)) : weekStart(data.firstTx);
  const before: number[] = [];
  for (let i = 1; i <= 8; i++) {
    const w = addDays(from, -7 * i);
    if (w < firstFull) break;
    before.push(sum(data.rows.filter((r) => inRange(r, w, addDays(w, 6)) && everyday(r)).map((r) => r.amount)));
  }
  if (before.length < 2) return null;
  const usualWeek = Math.max(0, median(before));

  const rows = data.rows.filter((r) => inRange(r, from, upTo));
  const daily = Array.from({ length: days }, (_, i) => sum(rows.filter((r) => r.date === addDays(from, i) && everyday(r)).map((r) => r.amount)));
  const dayToDay = sum(daily);

  // Spending: against a usual week, scaled to the days so far in the current week.
  const usual = Math.round((usualWeek * days) / 7);
  const over = usual > 0 ? dayToDay / usual - 1 : dayToDay > 0 ? 1 : 0;
  const spending = Math.round(SCORE_PARTS.spending * Math.min(1, Math.max(0, 1 - over / OVER_AT_ZERO)));

  // Steadiness: days under twice a usual day.
  const limit = Math.max(STEADY_FLOOR, Math.round((STEADY_TIMES * usualWeek) / 7));
  const steadyDays = daily.filter((d) => d < limit).length;
  const steadiness = Math.round((SCORE_PARTS.steadiness * steadyDays) / days);

  // Surprises.
  const surprises: Surprise[] = [];
  const planned: Planned[] = [];
  for (const r of rows.filter((x) => !x.fixed && x.topRole !== 'interest' && x.amount >= ONE_OFF)) {
    const p = data.planned.get(r.id);
    if (p) planned.push({ label: r.description, date: r.date, amount: r.amount, plan: p.plan, boughtAt: p.boughtAt });
    else surprises.push({ kind: 'one-off', label: r.description, date: r.date, amount: r.amount });
  }
  const interest = sum(rows.filter((r) => r.topRole === 'interest').map((r) => r.amount));
  if (interest > 0) surprises.push({ kind: 'interest', label: 'Interest or fees', amount: interest });
  for (const o of data.bills.filter((b) => b.type !== 'income' && b.status === 'overdue' && b.dueDate >= from && b.dueDate <= upTo)) {
    surprises.push({ kind: 'overdue', label: o.name, date: o.dueDate, amount: o.expected });
  }
  // Budgets as they stood at the end of the week (or today), that this week's spending went into.
  // Covers are left out: covering an overspend changes the plan, not the fact that the week went over.
  const thursday = addDays(from, 3);
  const ref = current ? today : monthOf(to) === monthOf(thursday) ? to : monthEnd(monthOf(thursday));
  for (const b of listBudgets(db, monthOf(ref), ref, { covers: false }).budgets.filter((x) => x.kind === 'spending' && !x.archived && x.status === 'over')) {
    const ids = new Set(budgetCategoryIds(db, b.id));
    const week = sum(rows.filter((r) => (r.catId != null && ids.has(r.catId)) || (r.topId != null && ids.has(r.topId))).map((r) => r.amount));
    // Only the week it went over in: a budget already over before this week isn't a new surprise.
    if (week > 0 && b.spent - week <= b.available) surprises.push({ kind: 'budget', label: b.name, amount: -b.remaining });
  }
  const surprisePoints = Math.max(0, SCORE_PARTS.surprises - SURPRISE_COST * surprises.length);

  const score = spending + steadiness + surprisePoints;
  return {
    from, to, upTo, current, days, score, band: band(score),
    parts: { spending, steadiness, surprises: surprisePoints },
    spending: { dayToDay, usual, usualWeeks: before.length },
    steadiness: { steadyDays, days, limit },
    surprises,
    planned,
  };
}

/**
 * Scores for the weeks up to and including `week` (default: this week): the chosen week in full, and
 * the history behind it (oldest first, weeks without enough history left out).
 */
export function weekScores(db: DB, opts: { week?: string | null; weeks?: number } = {}, today = todayIso()) {
  if (opts.week != null && !isIsoDate(opts.week)) throw new ValidationError('Choose a valid week');
  const thisWeek = weekStart(today);
  const last = opts.week ? weekStart(opts.week) : thisWeek;
  if (last > thisWeek) throw new ValidationError("That week hasn't started yet");
  const n = Math.max(1, Math.min(104, opts.weeks ?? 26));
  const first = addDays(last, -7 * (n - 1));
  const data = load(db, first, last, today);
  const history: { from: string; score: number; band: Band; current: boolean }[] = [];
  let chosen: WeekScore | null = null;
  let lastFull: WeekScore | null = null;
  for (let i = 0; i < n; i++) {
    const from = addDays(first, 7 * i);
    const s = scoreWeek(db, data, from, today);
    if (from === last) chosen = s;
    // The latest full week: what Overview leads with, since this week isn't over yet.
    if (s && !s.current) lastFull = s;
    if (s) history.push({ from, score: s.score, band: s.band, current: s.current });
  }
  return { week: chosen, history, lastFull, parts: SCORE_PARTS };
}
