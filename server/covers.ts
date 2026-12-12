/**
 * Cover overspending (docs/specs/covers.md, GLOSSARY.md › Cover).
 *
 * A monthly spending budget that went over can be covered, for that month only, from other monthly budgets
 * with money left, or from Unallocated (this month only). It changes the plan, never money:
 *   - no transactions or postings, and budget_amounts is never touched, so later months, % budgets and the
 *     limits you set are as they were;
 *   - what the budget gains is the sum of the parts that paid for it (budgets.ts › coversByMonth);
 *   - a source can give at most what it has left, and a cover at most what's over, checked when it's saved;
 *   - undo keeps the cover, marked undone, as history.
 *
 * Unallocated as a source: an overspend has already left your cash, so it has already lowered Unallocated.
 * Covering from it changes the plan's word for that money and leaves Unallocated as it is; only the part of the
 * overspend your spare cash absorbed can be covered from it. Covering from another budget frees what that
 * budget was holding back, so Unallocated goes up by as much.
 */
import { type DB, tx } from './db.ts';
import { ValidationError, formatPence } from './money.ts';
import { monthOf, todayIso } from './dates.ts';
import { listBudgets, type BudgetView } from './budgets.ts';
import { isEssential } from './monthfigures.ts';
import { plan } from './plan.ts';
import { unallocated } from './unallocated.ts';

export interface CoverPart { budgetId: number | null; amount: number }

export interface CoverSource {
  /** null: Unallocated. */
  budgetId: number | null;
  name: string; colour: string | null; icon: string | null;
  /** The most it can give: what's left (never more than the budget itself). */
  left: number;
  /** What it's likely not to need by the month's end: left, less what its pace and its unpaid bills say it will still spend. */
  spare: number;
  /** Bills not yet paid this month that count inside it. */
  billsDue: number;
  essential: boolean;
  suggested: number;
}

export interface CoverHistory {
  id: number; createdAt: string; undoneAt: string | null; undoReason: string | null;
  total: number;
  parts: { budgetId: number | null; name: string; amount: number }[];
}

export interface CoverOptions {
  month: string;
  current: boolean;
  budget: { id: number; name: string; colour: string; icon: string | null; limit: number; covered: number; available: number; spent: number; remaining: number };
  /** How much is over, and still to cover. */
  over: number;
  sources: CoverSource[];
  /** What the suggestion covers in all (can be less than `over` when there isn't enough to go round). */
  suggestedTotal: number;
  history: CoverHistory[];
}

const isMonth = (m: unknown): m is string => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

function monthlySpending(db: DB, month: string, today: string) {
  return (listBudgets(db, month, today).budgets as BudgetView[]).filter((b) => b.kind === 'spending' && b.period === 'monthly');
}

function target(list: BudgetView[], budgetId: number, month: string, today: string) {
  if (!isMonth(month)) throw new ValidationError('Choose a month');
  if (month > monthOf(today)) throw new ValidationError('Nothing has been spent in that month yet');
  const b = list.find((x) => x.id === budgetId);
  if (!b) throw new ValidationError('Only monthly spending budgets can be covered');
  return b;
}

/** What a budget can give: what's left, and never more than the budget itself (refunds can push "left" above it). */
const giveable = (b: BudgetView) => Math.max(0, Math.min(b.remaining, b.available));

/** How much of the overspend Unallocated can cover: the part your spare cash absorbed. Only this month. */
function unallocatedRoom(db: DB, over: number, today: string) {
  const u = unallocated(db, today);
  return { figure: u.unallocated, room: Math.max(0, Math.min(over, u.unallocated + over)) };
}

function essentialBudgets(db: DB): Set<number> {
  const rows = db.prepare(
    `SELECT bc.budget_id AS id, c.is_fixed, c.is_essential FROM budget_categories bc JOIN categories c ON c.id = bc.category_id`,
  ).all() as { id: number; is_fixed: number; is_essential: number }[];
  return new Set(rows.filter((r) => isEssential(r)).map((r) => r.id));
}

/** Who can cover a budget's overspend in a month, with a suggestion. */
export function coverOptions(db: DB, budgetId: number, month: string, today = todayIso()): CoverOptions {
  const list = monthlySpending(db, month, today);
  const b = target(list, budgetId, month, today);
  const current = month === monthOf(today);
  const over = Math.max(0, -b.remaining);

  const essential = essentialBudgets(db);
  // Bills still to pay this month that count inside a budget: money it will still need.
  const due = new Map<string, number>();
  if (current) for (const i of plan(db, month, today).bills.items) if (i.coveredBy && !i.paid) due.set(i.coveredBy, (due.get(i.coveredBy) ?? 0) + i.amount);

  const sources: CoverSource[] = [];
  if (current && over > 0) {
    const u = unallocatedRoom(db, over, today);
    if (u.room > 0) sources.push({ budgetId: null, name: 'Unallocated', colour: null, icon: null, left: u.room, spare: u.room, billsDue: 0, essential: false, suggested: 0 });
  }
  for (const s of list) {
    if (s.id === b.id) continue;
    const left = giveable(s);
    if (left <= 0) continue;
    const billsDue = due.get(s.name) ?? 0;
    // In the running month, what its pace says it will spend by the end (never less than it has), and its bills.
    const willSpend = current && s.pace ? Math.max(s.spent, s.pace.projected) : s.spent;
    const spare = Math.max(0, Math.min(left, s.available - willSpend - billsDue));
    sources.push({ budgetId: s.id, name: s.name, colour: s.colour, icon: s.icon, left, spare, billsDue, essential: essential.has(s.id), suggested: 0 });
  }

  // The suggestion: Unallocated first, then what budgets are likely not to need (essentials last), then, if it's
  // still short, what's left in budgets that aren't essentials. Essentials only give what they look likely to spare.
  let need = over;
  const take = (s: CoverSource, upTo: number) => { const n = Math.min(need, upTo - s.suggested); if (n > 0) { s.suggested += n; need -= n; } };
  const budgetsBy = (pred: (s: CoverSource) => boolean, key: (s: CoverSource) => number) =>
    sources.filter((s) => s.budgetId != null && pred(s)).sort((x, y) => key(y) - key(x) || x.name.localeCompare(y.name));
  for (const s of sources.filter((x) => x.budgetId == null)) take(s, s.left);
  for (const s of budgetsBy((x) => !x.essential, (x) => x.spare)) take(s, s.spare);
  for (const s of budgetsBy((x) => x.essential, (x) => x.spare)) take(s, s.spare);
  for (const s of budgetsBy((x) => !x.essential, (x) => x.left - x.spare)) take(s, s.left);

  // Shown in that order too: Unallocated, then the suggested, then the rest by what they have left.
  sources.sort((x, y) => (x.budgetId == null ? -1 : y.budgetId == null ? 1 : 0) || y.suggested - x.suggested || y.left - x.left || x.name.localeCompare(y.name));

  return {
    month, current,
    budget: { id: b.id, name: b.name, colour: b.colour, icon: b.icon, limit: b.limit, covered: b.covered, available: b.available, spent: b.spent, remaining: b.remaining },
    over, sources, suggestedTotal: over - need,
    history: coverHistory(db, b.id, month),
  };
}

/** Check a cover against the figures as they are now. Throws a ValidationError that says what changed. */
function validate(db: DB, budgetId: number, month: string, parts: unknown, today: string) {
  const list = monthlySpending(db, month, today);
  const b = target(list, budgetId, month, today);
  const over = Math.max(0, -b.remaining);
  if (over <= 0) throw new ValidationError(`${b.name} isn't over any more, so there's nothing to cover`);
  if (!Array.isArray(parts) || !parts.length) throw new ValidationError('Choose where the money comes from');
  const seen = new Set<number | null>();
  const clean: CoverPart[] = [];
  for (const raw of parts as any[]) {
    const budget = raw?.budgetId == null ? null : Number(raw.budgetId);
    const amount = Number(raw?.amount);
    if (amount === 0) continue;
    if (!Number.isSafeInteger(amount) || amount < 0) throw new ValidationError('Amounts must be whole pence above £0');
    if (seen.has(budget)) throw new ValidationError('Each source can be used once');
    seen.add(budget);
    if (budget === b.id) throw new ValidationError(`${b.name} can't cover itself`);
    if (budget == null) {
      if (month !== monthOf(today)) throw new ValidationError('Unallocated can only cover this month');
      const { room } = unallocatedRoom(db, over, today);
      if (amount > room) throw new ValidationError(room > 0 ? `Unallocated can cover ${formatPence(room)} of this now` : 'Unallocated has nothing spare to cover this now');
    } else {
      const s = list.find((x) => x.id === budget);
      if (!s) throw new ValidationError('Only other monthly spending budgets can cover it');
      const left = giveable(s);
      if (amount > left) throw new ValidationError(left > 0 ? `${s.name} has only ${formatPence(left)} left now` : `${s.name} has nothing left to give now`);
    }
    clean.push({ budgetId: budget, amount });
  }
  const total = clean.reduce((n, p) => n + p.amount, 0);
  if (total <= 0) throw new ValidationError('Enter an amount to cover');
  if (total > over) throw new ValidationError(`${b.name} is ${formatPence(over)} over, so cover at most that`);
  return { b, parts: clean, total, over };
}

function insert(db: DB, budgetId: number, month: string, parts: CoverPart[]): number {
  const id = Number(db.prepare('INSERT INTO budget_covers (month, budget_id) VALUES (?, ?)').run(month, budgetId).lastInsertRowid);
  const ins = db.prepare('INSERT INTO budget_cover_parts (cover_id, from_budget_id, amount) VALUES (?, ?, ?)');
  for (const p of parts) ins.run(id, p.budgetId, p.amount);
  return id;
}

/** The month's budgets and Unallocated, as they stand: for showing before and after. */
function snapshot(db: DB, month: string, today: string, ids: number[]) {
  const all = listBudgets(db, month, today);
  const by = new Map((all.budgets as BudgetView[]).map((x) => [x.id, x]));
  return {
    budgets: ids.map((id) => { const x = by.get(id)!; return { id, name: x.name, available: x.available, spent: x.spent, remaining: x.remaining }; }),
    total: all.summary.total, remaining: all.summary.remaining, over: all.summary.over,
    unallocated: month === monthOf(today) ? unallocated(db, today).unallocated : null,
  };
}

class Rollback<T> extends Error { value: T; constructor(value: T) { super('preview'); this.value = value; } }

/**
 * What a cover would do, worked out by making it and rolling it back, so the preview is exactly what saving does.
 * Changes nothing.
 */
export function previewCover(db: DB, budgetId: number, month: string, parts: unknown, today = todayIso()) {
  try {
    tx(db, () => {
      const v = validate(db, budgetId, month, parts, today);
      const ids = [budgetId, ...v.parts.filter((p) => p.budgetId != null).map((p) => p.budgetId!)];
      const before = snapshot(db, month, today, ids);
      insert(db, budgetId, month, v.parts);
      const after = snapshot(db, month, today, ids);
      throw new Rollback({ total: v.total, over: v.over, stillOver: v.over - v.total, before, after });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.value as { total: number; over: number; stillOver: number; before: ReturnType<typeof snapshot>; after: ReturnType<typeof snapshot> };
    throw e;
  }
  throw new Error('unreachable');
}

/** Cover a budget's overspend for one month. Checked against the figures as they are when it's saved. */
export function coverOverspend(db: DB, body: { budgetId: number; month: string; parts: unknown }, today = todayIso()) {
  return tx(db, () => {
    const v = validate(db, Number(body.budgetId), body.month, body.parts, today);
    const id = insert(db, v.b.id, body.month, v.parts);
    return { id, name: v.b.name, total: v.total, stillOver: v.over - v.total, from: coverHistory(db, v.b.id, body.month).find((h) => h.id === id)!.parts };
  });
}

/** Undo a cover: both sides go back to what they were. Kept, marked undone. */
export function undoCover(db: DB, coverId: number) {
  return tx(db, () => {
    const c = db.prepare('SELECT c.id, c.month, c.budget_id, c.undone_at, b.name FROM budget_covers c JOIN budgets b ON b.id = c.budget_id WHERE c.id = ?').get(coverId) as
      { id: number; month: string; budget_id: number; undone_at: string | null; name: string } | undefined;
    if (!c) throw new ValidationError('Cover not found');
    if (c.undone_at) throw new ValidationError('That cover was already undone');
    db.prepare("UPDATE budget_covers SET undone_at = datetime('now'), undo_reason = 'you' WHERE id = ?").run(coverId);
    return { id: c.id, budgetId: c.budget_id, month: c.month, name: c.name };
  });
}

/** Covers a budget was part of in a month, either side, newest first. */
export function coverHistory(db: DB, budgetId: number, month: string): CoverHistory[] {
  const covers = db.prepare(
    `SELECT DISTINCT c.id, c.budget_id, c.created_at, c.undone_at, c.undo_reason, b.name FROM budget_covers c
       JOIN budgets b ON b.id = c.budget_id LEFT JOIN budget_cover_parts p ON p.cover_id = c.id
     WHERE c.month = ? AND (c.budget_id = ? OR p.from_budget_id = ?) ORDER BY c.created_at DESC, c.id DESC`,
  ).all(month, budgetId, budgetId) as { id: number; budget_id: number; created_at: string; undone_at: string | null; undo_reason: string | null; name: string }[];
  const parts = db.prepare(
    `SELECT p.from_budget_id AS budgetId, IFNULL(b.name, 'Unallocated') AS name, p.amount FROM budget_cover_parts p
       LEFT JOIN budgets b ON b.id = p.from_budget_id WHERE p.cover_id = ? ORDER BY p.amount DESC, p.id`,
  );
  return covers.map((c) => {
    const ps = parts.all(c.id) as { budgetId: number | null; name: string; amount: number }[];
    // From the point of view of the budget asked about: what covered it (+), or what it gave and to which budget (−).
    const shown = c.budget_id === budgetId ? ps : ps.filter((p) => p.budgetId === budgetId).map((p) => ({ budgetId: c.budget_id, name: `To ${c.name}`, amount: -p.amount }));
    return {
      id: c.id, createdAt: c.created_at, undoneAt: c.undone_at, undoReason: c.undo_reason,
      total: shown.reduce((n, p) => n + p.amount, 0),
      parts: shown,
    };
  }).filter((c) => c.parts.length > 0);
}
