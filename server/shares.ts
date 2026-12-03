/**
 * Shared bills and subscriptions: people who pay you back for their part
 * (a family streaming plan, a shared phone contract…).
 *
 * - Each person has an amount they pay you per cycle and the text their
 *   payment shows on your statement (defaults to their name, in any word order).
 * - Each time the bill is paid (a due date matched to a payment), they owe you their
 *   amount on that payment, like Split with people (owed.ts). Their pay-back is linked to it
 *   and counts in that payment's month and category, so your spending shows only your share.
 * - Their payment is looked for around each due date: from halfway since the previous
 *   due date up to halfway to the next (cycleWindow).
 */
import { type DB, tx } from './db.ts';
import { syncBillShares, dropBillShare, owedFor } from './owed.ts';
import { ValidationError, assertPence } from './money.ts';
import { addDays, daysBetween, todayIso } from './dates.ts';
import { dueDates, type RecurringRow } from './recurring.ts';

export interface ShareRow { id: number; recurring_id: number; name: string; match_pattern: string | null; amount: number; account_id: number | null; sort_order: number }
export interface ShareInput { id?: number | null; name: string; matchPattern?: string | null; amount: number; accountId?: number | null }

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Every word of the pattern appears in the description, in any order ("Sam Patel" matches "PATEL SAM"). */
export function shareMatches(pattern: string, description: string): boolean {
  const want = words(pattern);
  if (!want.length) return false;
  const have = new Set(words(description));
  return want.every((w) => have.has(w));
}

export function listShares(db: DB, recurringId: number): ShareRow[] {
  return db.prepare('SELECT * FROM recurring_shares WHERE recurring_id = ? ORDER BY sort_order, id').all(recurringId) as unknown as ShareRow[];
}

/**
 * Replace the people sharing a bill. Each cycle already paid becomes owed by them, and money
 * from them already in is linked to it (syncBillShares), past cycles included.
 */
export function saveShares(db: DB, recurringId: number, input: ShareInput[]) {
  const r = db.prepare('SELECT * FROM recurring WHERE id = ?').get(recurringId) as RecurringRow | undefined;
  if (!r) throw new ValidationError('Not found');
  if (!Array.isArray(input)) throw new ValidationError('Invalid list');
  if (input.length && r.type !== 'bill' && r.type !== 'subscription') throw new ValidationError('Only bills and subscriptions can be shared');
  const clean = input.map((s, i) => {
    if (typeof s?.name !== 'string' || !s.name.trim()) throw new ValidationError('Each person needs a name');
    const amount = assertPence(s.amount, 'Amount');
    if (amount <= 0) throw new ValidationError(`Enter how much ${s.name.trim()} pays you`);
    if (s.accountId != null && !db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(s.accountId)) throw new ValidationError('Account not found');
    return { id: s.id ?? null, name: s.name.trim(), match_pattern: s.matchPattern?.trim() || null, amount, account_id: s.accountId ?? null, sort_order: i };
  });
  const total = clean.reduce((n, s) => n + s.amount, 0);
  if (total > r.amount) throw new ValidationError('Other people pay back more than the bill costs. Check the amounts.');

  tx(db, () => {
    // Kept by id, so what each person is owed on past cycles stays theirs.
    const before = listShares(db, recurringId);
    for (const old of before) {
      if (clean.some((s) => s.id === old.id)) continue;
      dropBillShare(db, old.id);
      db.prepare('DELETE FROM recurring_shares WHERE id = ?').run(old.id);
    }
    const ins = db.prepare('INSERT INTO recurring_shares (recurring_id, name, match_pattern, amount, account_id, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
    const upd = db.prepare('UPDATE recurring_shares SET name = ?, match_pattern = ?, amount = ?, account_id = ?, sort_order = ? WHERE id = ?');
    for (const s of clean) {
      if (s.id && before.some((b) => b.id === s.id)) upd.run(s.name, s.match_pattern, s.amount, s.account_id, s.sort_order, s.id);
      else ins.run(recurringId, s.name, s.match_pattern, s.amount, s.account_id, s.sort_order);
    }
    syncBillShares(db, recurringId);
  });
}

/** When a pay-back for this due date is looked for: from halfway since the previous due date up to halfway to the next. */
export function cycleWindow(r: RecurringRow, due: string) {
  const next = dueDates(r, addDays(due, 1), addDays(due, 400))[0];
  const prev = dueDates(r, addDays(due, -400), addDays(due, -1)).pop();
  const before = Math.floor(daysBetween(prev ?? addDays(due, -30), due) / 2);
  const after = Math.ceil(daysBetween(due, next ?? addDays(due, 30)) / 2);
  return { from: addDays(due, -before), to: addDays(due, after - 1) };
}

export interface ShareCycle {
  dueDate: string;
  /** Whether this due date has been matched to a payment yet: only then is anything owed for it. */
  matched: boolean;
  people: { shareId: number; name: string; expected: number; paid: number; paidDate: string | null; forgotten: boolean }[];
  paidCount: number;
  received: number;
}

/** Who paid you back for each of the last few due dates (newest first), from what's owed on each payment. */
export function shareCycles(db: DB, r: RecurringRow, count = 6, today = todayIso()): ShareCycle[] {
  const shares = listShares(db, r.id);
  if (!shares.length) return [];
  // Due dates up to a little ahead (people sometimes pay before the bill).
  const dues = dueDates(r, addDays(today, -400), addDays(today, 16)).slice(-count).reverse();
  const paidWith = new Map((db.prepare(
    "SELECT due_date, transaction_id FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND transaction_id IS NOT NULL",
  ).all(r.id) as { due_date: string; transaction_id: number }[]).map((x) => [x.due_date, x.transaction_id]));
  const owed = owedFor(db, dues.map((d) => paidWith.get(d)).filter((x): x is number => x != null));
  return dues.map((due) => {
    const txn = paidWith.get(due);
    const onIt = txn != null ? owed.get(txn) ?? [] : [];
    const people = shares.map((s) => {
      const o = onIt.find((x) => x.shareId === s.id);
      const last = o?.payments[o.payments.length - 1];
      return { shareId: s.id, name: s.name, expected: o?.amount ?? s.amount, paid: o?.paid ?? 0, paidDate: last?.date ?? null, forgotten: !!o?.forgiven };
    });
    return { dueDate: due, matched: txn != null, people, paidCount: people.filter((p) => p.paid > 0).length, received: people.reduce((n, p) => n + p.paid, 0) };
  });
}
