/**
 * Unallocated: the money in your current accounts that nothing is waiting for before your next pay
 * (docs/specs/unallocated.md, GLOSSARY.md › Unallocated).
 *
 *   available cash (current accounts, less goal money in them)
 *   + money still to come in before then (expected and not yet in a statement)
 *   − what's due before payday (bills, loan repayments, card payments)
 *   − what's left of your budgets (money you've assigned to categories)
 *   − saving planned before payday (regular saving and goals' monthly amounts)
 *   − Keep at least (the safety margin you choose)
 *   = Unallocated
 *
 * Cards: a purchase on a card is already in what the card says you owe, so it's counted once. A card you clear
 * each month reserves all it owes (spending from a budget moves from "left in budgets" to "owed on the card",
 * so the total doesn't change); a card that carries a balance reserves only the payments due before payday.
 *
 * Trying a move (into a goal, an investment or a budget) is worked out here and changes nothing. Assigning
 * to a budget changes the plan; only a recorded transfer changes balances.
 */
import { type DB, getSetting, setSetting, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, addMonths, daysBetween, monthOf, todayIso } from './dates.ts';
import { loadContext, cardBaseline, pool } from './afford.ts';
import { payCycle } from './paycycle.ts';
import { listBudgets, periodFor } from './budgets.ts';
import { accountFreshness } from './freshness.ts';
import { createTransaction, simpleToPostings } from './ledger.ts';
import { moveMoney } from './goals.ts';

export interface Line { name: string; amount: number; date?: string | null; note?: string }
export interface Unallocated {
  today: string;
  /** The window: today to the day before your next pay (or the month's end with no pay set up). */
  until: string;
  nextPay: string | null;
  hasPay: boolean;
  accounts: { id: number; name: string; balance: number; withAJob: number; available: number; dataTo: string | null; source: 'import' | 'manual' | 'none' }[];
  available: number;
  incoming: { items: Line[]; total: number };
  due: { items: Line[]; total: number };
  budgets: { items: (Line & { budgetId: number })[]; total: number; usual: boolean };
  saving: { items: Line[]; total: number };
  keepAtLeast: number;
  unallocated: number;
  /** Things the figure can't see, said once. */
  notes: string[];
  /** Where a tried move could go. */
  targets: { goals: { id: number; name: string; accountId: number; accountName: string }[]; investments: { id: number; name: string }[]; budgets: { id: number; name: string; limit: number; percent: boolean }[] };
}

const KEEP = 'keep_at_least';
export function keepAtLeast(db: DB): number { return Math.max(0, Number(getSetting(db, KEEP, '0')) || 0); }
export function setKeepAtLeast(db: DB, pence: unknown) {
  const n = Number(pence);
  if (!Number.isSafeInteger(n) || n < 0 || n > 100_000_00) throw new ValidationError('Keep at least must be between £0 and £100,000');
  setSetting(db, KEEP, String(n));
}

export function unallocated(db: DB, today = todayIso()): Unallocated {
  const ctx = loadContext(db, today, 2);
  const cycle = payCycle(db, today);
  // Up to the day before the next pay: that pay is the next money in.
  const until = cycle.hasPay ? addDays(cycle.end, -1) : cycle.end;
  const notes: string[] = [];
  if (!cycle.hasPay) notes.push('No regular pay is set up, so this runs to the end of the month.');

  const fresh = new Map(accountFreshness(db, today).map((f) => [f.id, f]));
  const p = pool(ctx);
  const accounts = ctx.accounts.filter((a) => a.defaultIncluded).map((a) => {
    const f = fresh.get(a.id);
    return { id: a.id, name: a.name, balance: a.balance, withAJob: a.emergency + a.goals, available: a.defaultAmount, dataTo: f?.coversTo ?? f?.lastEntry ?? null, source: f?.source ?? 'none' as const };
  });
  for (const a of accounts) if (a.dataTo && a.dataTo < addDays(today, -7)) notes.push(`${a.name} is only up to date to ${a.dataTo}: spending since then isn’t in its balance yet.`);

  const inWindow = <T extends { date: string }>(e: T) => e.date >= today && e.date <= until;
  // Due before payday, from your current accounts. Bills on a card are paid by the card's payment.
  const due: Line[] = ctx.events.filter((e) => inWindow(e) && (e.kind === 'bill' || e.kind === 'debt') && e.cardId == null)
    .map((e) => ({ name: e.label, amount: -e.amount, date: e.date }));
  for (const c of ctx.cards) {
    const charged = ctx.events.filter((e) => e.cardId === c.accountId && inWindow(e)).reduce((n, e) => n - e.amount, 0);
    if (c.paysInFull) {
      // Cleared in full each month: everything on it is already spent, whenever the payment falls.
      const owed = c.owed + charged;
      const next = cardBaseline(c, today, addDays(today, 62)).find((x) => x.date >= today)?.date ?? null;
      if (owed > 0) due.push({ name: `${c.name}: what you owe`, amount: owed, date: next, note: 'You clear it each month, so it’s all spoken for. Purchases on it are counted here, once.' });
      continue;
    }
    const charges = new Map<string, number>();
    for (const e of ctx.events) if (e.cardId === c.accountId) charges.set(e.date, (charges.get(e.date) ?? 0) - e.amount);
    for (const x of cardBaseline(c, today, until, charges)) due.push({ name: `${c.name} payment`, amount: x.amount, date: x.date, note: 'The payment due before your pay; the rest of the balance is a debt, on Debts.' });
  }
  due.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));

  // What's left of your budgets for the days before payday. A month your pay no longer funds (pay landing on
  // the 30th funds next month) leaves its leftovers free; a later month the window reaches into counts its share.
  const month = monthOf(today);
  let budgets: (Line & { budgetId: number })[] = [];
  let spendBudgets: any[] = [];
  for (let m = month; m <= monthOf(until); m = addMonths(m, 1)) {
    const list = ((listBudgets(db, m, today) as any).budgets as any[]).filter((b) => b.kind === 'spending' && b.period === 'monthly');
    if (m === month) spendBudgets = list;
    if (m < cycle.fundedMonth) continue;
    // This month's budgets are this cash's to cover in full; a later month only for its days before payday.
    const last = addDays(`${addMonths(m, 1)}-01`, -1);
    const share = m === month ? 1 : (daysBetween(`${m}-01`, until < last ? until : last) + 1) / (daysBetween(`${m}-01`, last) + 1);
    for (const b of list) {
      const amount = Math.round(Math.max(0, b.remaining) * share);
      if (amount <= 0) continue;
      const had = budgets.find((x) => x.budgetId === b.id);
      // Covers change what a budget holds back this month (docs/specs/covers.md). Words only: amounts go through money().
      const note = m === month && b.covered > 0 ? 'Includes money covered from elsewhere this month'
        : m === month && b.covered < 0 ? 'Less what it gave to cover another budget this month' : undefined;
      if (had) had.amount += amount; else budgets.push({ budgetId: b.id, name: b.name, amount, ...(note ? { note } : {}) });
    }
    if (!spendBudgets.length) spendBudgets = list;
  }
  let usual = false;
  if (!spendBudgets.length) {
    // No budgets: your usual everyday spending for the rest of the window stands in.
    const days = daysBetween(today, until) + 1;
    const amount = Math.round(ctx.everyday.monthly * days / 30.4);
    if (amount > 0) budgets = [{ budgetId: 0, name: 'Everyday spending (your usual)', amount }];
    usual = true;
    notes.push('You have no monthly budgets, so your usual everyday spending stands in for them.');
  }

  // Money still to come in before then (pay due today that isn't in a statement yet, say).
  const incoming: Line[] = ctx.events.filter((e) => inWindow(e) && e.kind === 'income').map((e) => ({ name: e.label, amount: e.amount, date: e.date, note: 'Expected, not in your balance yet' }));

  const saving: Line[] = ctx.events.filter((e) => inWindow(e) && e.kind === 'saving').map((e) => ({ name: e.label, amount: -e.amount, date: e.date }));
  const keep = keepAtLeast(db);
  const sum = (l: Line[]) => l.reduce((s, x) => s + x.amount, 0);
  const result = p.start + sum(incoming) - sum(due) - sum(budgets) - sum(saving) - keep;

  const goals = (db.prepare(
    `SELECT g.id, g.name, g.account_id, a.name AS account_name FROM goals g JOIN accounts a ON a.id = g.account_id
     WHERE g.archived = 0 AND g.completed_at IS NULL ORDER BY g.sort_order, g.id`,
  ).all() as any[]).map((g) => ({ id: g.id as number, name: g.name as string, accountId: g.account_id as number, accountName: g.account_name as string }));
  const investments = db.prepare("SELECT id, name FROM accounts WHERE type = 'investment' AND archived = 0 ORDER BY sort_order, id").all() as any[];

  return {
    today, until, nextPay: cycle.hasPay ? cycle.end : null, hasPay: cycle.hasPay,
    accounts, available: p.start,
    incoming: { items: incoming, total: sum(incoming) },
    due: { items: due, total: sum(due) },
    budgets: { items: budgets, total: sum(budgets), usual },
    saving: { items: saving, total: sum(saving) },
    keepAtLeast: keep,
    unallocated: result,
    notes,
    targets: {
      goals,
      investments: investments.map((i) => ({ id: i.id, name: i.name })),
      budgets: spendBudgets.map((b) => ({ id: b.id, name: b.name, limit: b.limit, percent: b.percent != null })),
    },
  };
}

/** What moving an amount would do, without doing it. */
export function tryMove(u: Pick<Unallocated, 'unallocated' | 'keepAtLeast'>, amount: number) {
  const after = u.unallocated - amount;
  // Once Unallocated is used up, the move comes out of Keep at least, then leaves you short.
  const keepLeft = Math.max(0, Math.min(u.keepAtLeast, u.keepAtLeast + after));
  return { after, keepLeft, intoKeep: Math.max(0, u.keepAtLeast - keepLeft), short: Math.max(0, -(after + u.keepAtLeast)) };
}

/**
 * Assign money to a budget: its limit goes up by the amount from this month on. The plan changes;
 * balances don't (money only moves when you record a transfer).
 */
export function assignToBudget(db: DB, budgetId: number, amount: number, today = todayIso()) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new ValidationError('Enter an amount to assign');
  return tx(db, () => {
    const b = (listBudgets(db, monthOf(today), today) as any).budgets.find((x: any) => x.id === budgetId);
    if (!b) throw new ValidationError('Budget not found');
    if (b.percent != null) throw new ValidationError(`${b.name} is a percentage of your pay. Change it on Budgets.`);
    const start = periodFor(b.period, today).start;
    const from = (db.prepare('SELECT start_date FROM budgets WHERE id = ?').get(budgetId) as { start_date: string }).start_date;
    db.prepare('INSERT INTO budget_amounts (budget_id, effective_date, amount) VALUES (?, ?, ?) ON CONFLICT(budget_id, effective_date) DO UPDATE SET amount = excluded.amount')
      .run(budgetId, start < from ? from : start, b.limit + amount);
    return { name: b.name, before: b.limit, after: b.limit + amount };
  });
}

/**
 * Record a move you've made at your bank: a transfer from a current account into a goal's account or an
 * investment account. This is the only step here that changes balances. A goal that shares its account
 * also gets the money set aside for it; a goal kept inside the current account is only set aside.
 */
export function recordMove(db: DB, m: { goalId?: number; accountId?: number; fromAccountId: number; amount: number; date?: string }, today = todayIso()) {
  if (!Number.isSafeInteger(m.amount) || m.amount <= 0) throw new ValidationError('Enter an amount to move');
  const date = m.date ?? today;
  const from = db.prepare("SELECT id, name, type FROM accounts WHERE id = ? AND archived = 0").get(m.fromAccountId) as { id: number; name: string; type: string } | undefined;
  if (!from || !['current', 'cash'].includes(from.type)) throw new ValidationError('Choose the current account the money leaves');
  return tx(db, () => {
    let toId: number, label: string, goal: { id: number; mode: string } | null = null;
    if (m.goalId) {
      const g = db.prepare('SELECT g.id, g.name, g.mode, g.account_id FROM goals g WHERE g.id = ? AND g.archived = 0').get(m.goalId) as { id: number; name: string; mode: string; account_id: number } | undefined;
      if (!g) throw new ValidationError('Goal not found');
      toId = g.account_id; label = g.name; goal = g;
    } else {
      const a = db.prepare("SELECT id, name FROM accounts WHERE id = ? AND type = 'investment' AND archived = 0").get(m.accountId ?? -1) as { id: number; name: string } | undefined;
      if (!a) throw new ValidationError('Choose where the money goes');
      toId = a.id; label = a.name;
    }
    let transactionId: number | null = null;
    if (toId !== from.id) {
      transactionId = createTransaction(db, simpleToPostings({ kind: 'transfer', date, description: `To ${label}`, amount: m.amount, accountId: from.id, toAccountId: toId } as any));
    }
    if (goal?.mode === 'share') moveMoney(db, goal.id, { amount: m.amount, date, note: 'From Unallocated' });
    return { transactionId, to: label, transferred: transactionId != null };
  });
}
