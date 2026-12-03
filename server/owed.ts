/**
 * Splitting a payment with people: you paid for something, others owe you part of it.
 *
 * - On the payment you list who owes what (`owed`). Nothing changes in your spending yet: money
 *   you're owed isn't money back until it arrives.
 * - When someone pays you back, that incoming payment is linked to what they owe. It becomes a
 *   refund in the payment's category, counted in the payment's month, so your spending there shows
 *   only your share (the same way a shared bill's pay-backs work, see shares.ts).
 * - Paying back in parts works: each part is linked, until nothing is left.
 * - "Forget it" stops asking: what's left stays as your spending.
 */
import { type DB, tx } from './db.ts';
import { ValidationError, assertPence } from './money.ts';
import { addDays, todayIso } from './dates.ts';
import { shareMatches, cycleWindow } from './shares.ts';
import type { RecurringRow } from './recurring.ts';
import { refile, type Kind } from './ledger.ts';

/** A pay-back is looked for this long after the payment. */
export const PAYBACK_WINDOW_DAYS = 60;

export interface OwedView {
  id: number;
  transactionId: number;
  name: string;
  amount: number;
  paid: number;
  remaining: number;
  forgiven: boolean;
  /** Set when it's this person's share of a shared bill, owed on the bill's payment for one due date. */
  fromBill: string | null;
  shareId: number | null;
  payments: { id: number; transactionId: number; date: string; amount: number }[];
}

export interface OwedInput { id?: number | null; name: string; amount: number }

interface OwedRow { id: number; transaction_id: number; name: string; amount: number; forgiven_at: string | null; sort_order: number; recurring_share_id: number | null; bill_name?: string | null }

/** Who owes what on each of these payments. */
export function owedFor(db: DB, transactionIds: number[]): Map<number, OwedView[]> {
  const out = new Map<number, OwedView[]>();
  if (!transactionIds.length) return out;
  const marks = transactionIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT o.*, r.name AS bill_name FROM owed o LEFT JOIN recurring_shares s ON s.id = o.recurring_share_id LEFT JOIN recurring r ON r.id = s.recurring_id
    WHERE o.transaction_id IN (${marks}) ORDER BY o.recurring_share_id IS NULL, o.sort_order, o.id`).all(...transactionIds) as unknown as OwedRow[];
  if (!rows.length) return out;
  const pays = db.prepare(
    `SELECT op.id, op.owed_id, op.transaction_id, op.amount, t.date FROM owed_payments op JOIN transactions t ON t.id = op.transaction_id
     WHERE op.owed_id IN (${rows.map(() => '?').join(',')}) ORDER BY t.date, op.id`,
  ).all(...rows.map((r) => r.id)) as { id: number; owed_id: number; transaction_id: number; amount: number; date: string }[];
  for (const r of rows) {
    const mine = pays.filter((p) => p.owed_id === r.id);
    const paid = mine.reduce((s, p) => s + p.amount, 0);
    const v: OwedView = {
      id: r.id, transactionId: r.transaction_id, name: r.name, amount: r.amount, paid, remaining: Math.max(0, r.amount - paid), forgiven: !!r.forgiven_at, fromBill: r.bill_name ?? null, shareId: r.recurring_share_id,
      payments: mine.map((p) => ({ id: p.id, transactionId: p.transaction_id, date: p.date, amount: p.amount })),
    };
    out.set(r.transaction_id, [...(out.get(r.transaction_id) ?? []), v]);
  }
  return out;
}

/** For incoming payments that pay someone's share back: whose, and for what. */
export function paybacksFor(db: DB, transactionIds: number[]): Map<number, { owedId: number; name: string; forTransactionId: number; forDescription: string; forDate: string }> {
  const out = new Map<number, { owedId: number; name: string; forTransactionId: number; forDescription: string; forDate: string }>();
  if (!transactionIds.length) return out;
  const rows = db.prepare(
    `SELECT op.transaction_id, o.id AS owed_id, o.name, t.id AS for_id, t.description, t.date FROM owed_payments op
     JOIN owed o ON o.id = op.owed_id JOIN transactions t ON t.id = o.transaction_id
     WHERE op.transaction_id IN (${transactionIds.map(() => '?').join(',')})`,
  ).all(...transactionIds) as any[];
  for (const r of rows) out.set(r.transaction_id, { owedId: r.owed_id, name: r.name, forTransactionId: r.for_id, forDescription: r.description, forDate: r.date });
  return out;
}

function spendingOf(db: DB, transactionId: number) {
  const t = db.prepare('SELECT id, kind, period, date, description FROM transactions WHERE id = ?').get(transactionId) as
    { id: number; kind: string; period: string; date: string; description: string } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  const postings = db.prepare('SELECT amount, category_id FROM postings WHERE transaction_id = ?').all(transactionId) as { amount: number; category_id: number | null }[];
  const spent = -postings.reduce((s, p) => s + p.amount, 0);
  // A split payment: pay-backs go to its biggest part's category.
  const main = [...postings].sort((a, b) => a.amount - b.amount)[0];
  return { ...t, spent, categoryId: main?.category_id ?? null };
}

/**
 * Set who owes what on a payment. People already paid back keep their pay-backs; someone who has
 * paid can't be removed or owe less than they've paid (unlink the pay-back first).
 */
export function setOwed(db: DB, transactionId: number, people: OwedInput[]) {
  const t = spendingOf(db, transactionId);
  if (!Array.isArray(people)) throw new ValidationError('Invalid list');
  if (people.length && (t.kind !== 'expense' || t.spent <= 0)) throw new ValidationError('Only spending can be split with people');
  const clean = people.map((p, i) => {
    if (typeof p?.name !== 'string' || !p.name.trim()) throw new ValidationError('Each person needs a name');
    const amount = assertPence(p.amount, 'Amount');
    if (amount <= 0) throw new ValidationError(`Enter how much ${p.name.trim()} owes`);
    return { id: p.id ?? null, name: p.name.trim(), amount, sort_order: i };
  });
  const all = owedFor(db, [transactionId]).get(transactionId) ?? [];
  // People sharing a bill are owed on its payment by the bill itself (syncBillShares): kept as they are here.
  const billTotal = all.filter((o) => o.fromBill).reduce((s, o) => s + o.amount, 0);
  const current = all.filter((o) => !o.fromBill);
  const total = clean.reduce((s, p) => s + p.amount, 0) + billTotal;
  if (total >= t.spent && clean.length) throw new ValidationError('Other people owe more than the whole payment: leave your own share');
  tx(db, () => {
    for (const c of current) {
      const next = clean.find((p) => p.id === c.id);
      if (!next && c.paid > 0) throw new ValidationError(`${c.name} has paid you back already: unlink that first`);
      if (next && next.amount < c.paid) throw new ValidationError(`${c.name} has paid back ${(c.paid / 100).toFixed(2)} already`);
      if (!next) db.prepare('DELETE FROM owed WHERE id = ?').run(c.id);
    }
    for (const p of clean) {
      if (all.some((o) => o.id === p.id && o.fromBill)) continue;
      if (p.id && current.some((c) => c.id === p.id)) db.prepare('UPDATE owed SET name = ?, amount = ?, sort_order = ? WHERE id = ?').run(p.name, p.amount, p.sort_order, p.id);
      else db.prepare('INSERT INTO owed (transaction_id, name, amount, sort_order) VALUES (?, ?, ?, ?)').run(transactionId, p.name, p.amount, p.sort_order);
    }
    syncPaybacks(db, transactionId);
  });
}

/** After a payment changes (its month or category): its pay-backs follow it. */
export function syncPaybacks(db: DB, transactionId: number) {
  const ids = (db.prepare('SELECT op.transaction_id AS id FROM owed_payments op JOIN owed o ON o.id = op.owed_id WHERE o.transaction_id = ?').all(transactionId) as { id: number }[]).map((r) => r.id);
  if (!ids.length) return;
  const t = spendingOf(db, transactionId);
  for (const pid of ids) refile(db, pid, { kind: 'expense', categoryId: t.categoryId, period: t.period });
}

/**
 * For editing a linked pay-back: how it must stay filed (the original's category and month) and the
 * most it can be (what that person still owes, plus this payment). Null when it isn't a pay-back.
 */
export function paybackFiling(db: DB, paybackId: number) {
  const op = db.prepare(
    `SELECT op.id, op.owed_id, o.name, o.amount AS owes, o.transaction_id AS original,
            (SELECT IFNULL(SUM(x.amount), 0) FROM owed_payments x WHERE x.owed_id = op.owed_id AND x.id != op.id) AS others
     FROM owed_payments op JOIN owed o ON o.id = op.owed_id WHERE op.transaction_id = ?`,
  ).get(paybackId) as { id: number; owed_id: number; name: string; owes: number; original: number; others: number } | undefined;
  if (!op) return null;
  const t = spendingOf(db, op.original);
  return { name: op.name, forDescription: t.description, max: op.owes - op.others, categoryId: t.categoryId, period: t.period,
    setAmount: (amount: number) => db.prepare('UPDATE owed_payments SET amount = ? WHERE id = ?').run(amount, op.id) };
}

/** An incoming payment that can pay someone back: money in, one account, not a transfer, not linked yet. */
function incomingPayment(db: DB, transactionId: number) {
  const t = db.prepare('SELECT id, kind, period, date FROM transactions WHERE id = ?').get(transactionId) as { id: number; kind: string; period: string; date: string } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  const postings = db.prepare('SELECT id, amount, category_id FROM postings WHERE transaction_id = ?').all(transactionId) as { id: number; amount: number; category_id: number | null }[];
  if (t.kind === 'transfer' || postings.length !== 1 || postings[0].amount <= 0) throw new ValidationError('Only money coming in can pay someone back');
  if (db.prepare('SELECT 1 FROM owed_payments WHERE transaction_id = ?').get(transactionId)) throw new ValidationError('That payment already pays someone back');
  return { ...t, posting: postings[0] };
}

/** Link an incoming payment to what someone owes: it becomes a refund on the payment they owe for. */
export function linkPayback(db: DB, owedId: number, paybackId: number) {
  const o = db.prepare('SELECT * FROM owed WHERE id = ?').get(owedId) as OwedRow | undefined;
  if (!o) throw new ValidationError('Not found');
  const view = owedFor(db, [o.transaction_id]).get(o.transaction_id)!.find((v) => v.id === owedId)!;
  const p = incomingPayment(db, paybackId);
  if (p.posting.amount > view.remaining) {
    throw new ValidationError(view.remaining === 0 ? `${o.name} has paid back everything already` : `${o.name} owes ${(view.remaining / 100).toFixed(2)}; this payment is ${(p.posting.amount / 100).toFixed(2)}`);
  }
  const target = spendingOf(db, o.transaction_id);
  // Before pay-backs were linked, money from someone sharing a bill was filed straight into the bill's
  // category. What it really was is money in: that's what "Not a pay-back" puts back.
  const billCategory = o.recurring_share_id == null ? null : (db.prepare(
    'SELECT r.category_id AS id FROM recurring_shares s JOIN recurring r ON r.id = s.recurring_id WHERE s.id = ?',
  ).get(o.recurring_share_id) as { id: number | null } | undefined)?.id ?? null;
  const filedAsTheBill = billCategory != null && p.kind === 'expense' && p.posting.category_id === billCategory;
  tx(db, () => {
    db.prepare('INSERT INTO owed_payments (owed_id, transaction_id, amount, was_kind, was_category_id, was_period) VALUES (?, ?, ?, ?, ?, ?)')
      .run(owedId, paybackId, p.posting.amount, filedAsTheBill ? 'income' : p.kind, filedAsTheBill ? null : p.posting.category_id, p.period);
    refile(db, paybackId, { kind: 'expense', categoryId: target.categoryId, period: target.period });
    if (o.forgiven_at) db.prepare('UPDATE owed SET forgiven_at = NULL WHERE id = ?').run(owedId);
  });
}

/** Undo a link: the incoming payment goes back to what it was. */
export function unlinkPayback(db: DB, paybackId: number) {
  const op = db.prepare('SELECT * FROM owed_payments WHERE transaction_id = ?').get(paybackId) as
    { id: number; was_kind: string; was_category_id: number | null; was_period: string } | undefined;
  if (!op) throw new ValidationError('That payment isn\'t linked to anyone');
  tx(db, () => restore(db, paybackId, op));
}

function restore(db: DB, paybackId: number, op: { id: number; was_kind: string; was_category_id: number | null; was_period: string }) {
  db.prepare('DELETE FROM owed_payments WHERE id = ?').run(op.id);
  refile(db, paybackId, { kind: op.was_kind as Kind, categoryId: op.was_category_id, period: op.was_period });
}

/** Before a payment is deleted: its pay-backs go back to being plain money in. */
export function releasePaybacks(db: DB, transactionId: number) {
  const ops = db.prepare(
    'SELECT op.* FROM owed_payments op JOIN owed o ON o.id = op.owed_id WHERE o.transaction_id = ?',
  ).all(transactionId) as { id: number; transaction_id: number; was_kind: string; was_category_id: number | null; was_period: string }[];
  for (const op of ops) restore(db, op.transaction_id, op);
}

/** "Forget it": they're not paying the rest, so it stays as your spending. Off again with forgive=false. */
export function forgiveOwed(db: DB, owedId: number, forgive = true) {
  const r = db.prepare('UPDATE owed SET forgiven_at = ? WHERE id = ?').run(forgive ? todayIso() : null, owedId);
  if (!r.changes) throw new ValidationError('Not found');
}

export interface OutstandingOwed { id: number; name: string; amount: number; paid: number; remaining: number; transactionId: number; date: string; description: string; categoryName: string | null }

/** Everyone who still owes you, oldest first. */
export function outstandingOwed(db: DB): OutstandingOwed[] {
  const rows = db.prepare(
    `SELECT o.id, o.name, o.amount, o.transaction_id, t.date, t.description,
            IFNULL((SELECT SUM(op.amount) FROM owed_payments op WHERE op.owed_id = o.id), 0) AS paid,
            (SELECT c.name FROM postings p JOIN categories c ON c.id = p.category_id WHERE p.transaction_id = t.id ORDER BY p.amount LIMIT 1) AS category_name
     FROM owed o JOIN transactions t ON t.id = o.transaction_id
     WHERE o.forgiven_at IS NULL ORDER BY t.date, o.id`,
  ).all() as any[];
  return rows.filter((r) => r.paid < r.amount).map((r) => ({
    id: r.id, name: r.name, amount: r.amount, paid: r.paid, remaining: r.amount - r.paid, transactionId: r.transaction_id,
    date: r.date, description: r.description, categoryName: r.category_name,
  }));
}

/**
 * How someone's pay-back is recognised, the same for a split payment and a shared bill:
 * - a split payment's is looked for from the payment's date up to PAYBACK_WINDOW_DAYS after;
 * - a shared bill's in that due date's window (it can come before the bill is paid), with the text
 *   and account set for that person on the bill.
 */
export function paybackRule(db: DB, o: { id: number; name: string; date: string }) {
  const bill = db.prepare(
    `SELECT r.*, rp.due_date, s.match_pattern AS their_text, s.account_id AS their_account FROM owed o
     JOIN recurring_shares s ON s.id = o.recurring_share_id JOIN recurring r ON r.id = s.recurring_id
     JOIN recurring_payments rp ON rp.recurring_id = r.id AND rp.transaction_id = o.transaction_id
     WHERE o.id = ?`,
  ).get(o.id) as (RecurringRow & { due_date: string; their_text: string | null; their_account: number | null }) | undefined;
  if (!bill) return { from: o.date, to: addDays(o.date, PAYBACK_WINDOW_DAYS), pattern: o.name, accountId: null as number | null };
  return { ...cycleWindow(bill, bill.due_date), pattern: bill.their_text || o.name, accountId: bill.their_account };
}

/** Their name (or text) in the description, any word order, into their account when one is set. */
function looksLikeTheirs(rule: { pattern: string; accountId: number | null }, description: string, accountId: number) {
  return (rule.accountId == null || rule.accountId === accountId) && shareMatches(rule.pattern, description);
}

/**
 * When a shared bill's cycle becomes owed: money in already there that pays it back (in its window,
 * their name, no more than they owe) is linked, oldest first.
 */
export function linkWaitingPaybacks(db: DB, owedId: number) {
  const o = outstandingOwed(db).find((x) => x.id === owedId);
  if (!o) return;
  const rule = paybackRule(db, o);
  const money = db.prepare(
    `SELECT t.id, t.description, p.amount, p.account_id FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind != 'transfer' AND t.date BETWEEN ? AND ? AND p.amount > 0
       AND (SELECT COUNT(*) FROM postings p2 WHERE p2.transaction_id = t.id) = 1
       AND NOT EXISTS (SELECT 1 FROM owed_payments op WHERE op.transaction_id = t.id)
     ORDER BY t.date, t.id`,
  ).all(rule.from, rule.to) as { id: number; description: string; amount: number; account_id: number }[];
  let left = o.remaining;
  for (const m of money) {
    if (m.amount > left || !looksLikeTheirs(rule, m.description, m.account_id)) continue;
    linkPayback(db, owedId, m.id);
    left -= m.amount;
    if (!left) break;
  }
}

/** Who an incoming payment could be paying back: everyone owed at least this much from before it, best guess first. */
export function paybackCandidates(db: DB, paybackId: number): (OutstandingOwed & { likely: boolean })[] {
  const t = db.prepare('SELECT date, description FROM transactions WHERE id = ?').get(paybackId) as { date: string; description: string } | undefined;
  const amount = (db.prepare('SELECT SUM(amount) AS n FROM postings WHERE transaction_id = ?').get(paybackId) as { n: number | null }).n ?? 0;
  if (!t || amount <= 0) return [];
  const accountId = (db.prepare('SELECT account_id FROM postings WHERE transaction_id = ? LIMIT 1').get(paybackId) as { account_id: number }).account_id;
  return outstandingOwed(db)
    .map((o) => ({ o, rule: paybackRule(db, o) }))
    .filter(({ o, rule }) => t.date >= rule.from && o.remaining >= amount)
    .map(({ o, rule }) => ({ ...o, likely: looksLikeTheirs(rule, t.description, accountId) }))
    .sort((a, b) => Number(b.likely) - Number(a.likely) || (b.date < a.date ? -1 : 1));
}

/**
 * For an import: the person this money in most likely pays back (their name in the description,
 * no more than they still owe, in the window `paybackRule` gives). `taken` holds amounts already
 * claimed by earlier rows of the same file.
 */
export function guessPayback(db: DB, description: string, amount: number, date: string, accountId: number, taken: Map<number, number>) {
  if (amount <= 0) return null;
  for (const o of outstandingOwed(db)) {
    const left = o.remaining - (taken.get(o.id) ?? 0);
    const rule = paybackRule(db, o);
    if (amount > left || date < rule.from || date > rule.to) continue;
    if (!looksLikeTheirs(rule, description, accountId)) continue;
    taken.set(o.id, (taken.get(o.id) ?? 0) + amount);
    const target = spendingOf(db, o.transactionId);
    return { owedId: o.id, name: o.name, forDescription: o.description, forDate: o.date, categoryId: target.categoryId };
  }
  return null;
}

/** For "Paid back": money in from when their pay-back is looked for, no more than they still owe, not linked to anyone; their name first. */
export function paymentsInFor(db: DB, owedId: number) {
  const o = outstandingOwed(db).find((x) => x.id === owedId);
  if (!o) return [];
  const rule = paybackRule(db, o);
  const rows = db.prepare(
    `SELECT t.id, t.date, t.description, p.amount, p.account_id, a.name AS account_name FROM transactions t
     JOIN postings p ON p.transaction_id = t.id JOIN accounts a ON a.id = p.account_id
     WHERE t.kind != 'transfer' AND t.date >= ? AND p.amount > 0 AND p.amount <= ?
       AND (SELECT COUNT(*) FROM postings p2 WHERE p2.transaction_id = t.id) = 1
       AND NOT EXISTS (SELECT 1 FROM owed_payments op WHERE op.transaction_id = t.id)
     ORDER BY t.date DESC, t.id DESC LIMIT 200`,
  ).all(rule.from, o.remaining) as { id: number; date: string; description: string; amount: number; account_id: number; account_name: string }[];
  return rows
    .map((r) => ({ id: r.id, date: r.date, description: r.description, amount: r.amount, accountName: r.account_name, likely: looksLikeTheirs(rule, r.description, r.account_id) }))
    .sort((a, b) => Number(b.likely) - Number(a.likely) || (a.date < b.date ? 1 : -1))
    .slice(0, 30);
}

/**
 * A shared bill's cycles are owed like split payments: for each due date matched to a payment, each
 * person sharing the bill is owed their amount on it. Run after the bill's matches or its people change.
 * - A cycle no longer matched to that payment: its entries go, and their pay-backs go back to plain money in.
 * - A cycle nobody has paid back yet takes the bill's current people and amounts; one paid back keeps its amount.
 * - A payment too small to leave you a share (a part payment) gets no entries.
 */
export function syncBillShares(db: DB, recurringId?: number) {
  const bills = (recurringId == null
    ? db.prepare(`SELECT id FROM recurring WHERE EXISTS (SELECT 1 FROM recurring_shares s WHERE s.recurring_id = recurring.id)
        OR EXISTS (SELECT 1 FROM owed o JOIN recurring_shares s ON s.id = o.recurring_share_id WHERE s.recurring_id = recurring.id)`).all()
    : [{ id: recurringId }]) as { id: number }[];
  for (const { id } of bills) {
    const shares = db.prepare('SELECT * FROM recurring_shares WHERE recurring_id = ? ORDER BY sort_order, id').all(id) as
      { id: number; name: string; amount: number; sort_order: number }[];
    const cycles = (db.prepare(
      `SELECT DISTINCT rp.transaction_id AS id FROM recurring_payments rp JOIN recurring r ON r.id = rp.recurring_id
       WHERE rp.recurring_id = ? AND rp.status = 'paid' AND rp.transaction_id IS NOT NULL AND r.type IN ('bill', 'subscription')`,
    ).all(id) as { id: number }[]).map((c) => c.id);
    const existing = db.prepare(
      `SELECT o.id, o.transaction_id, o.recurring_share_id, IFNULL((SELECT SUM(op.amount) FROM owed_payments op WHERE op.owed_id = o.id), 0) AS paid
       FROM owed o JOIN recurring_shares s ON s.id = o.recurring_share_id WHERE s.recurring_id = ?`,
    ).all(id) as { id: number; transaction_id: number; recurring_share_id: number; paid: number }[];
    const shareTotal = shares.reduce((n, s) => n + s.amount, 0);
    const wanted = new Set<number>();
    for (const txn of cycles) {
      const t = spendingOf(db, txn);
      const byHand = (db.prepare('SELECT IFNULL(SUM(amount), 0) AS n FROM owed WHERE transaction_id = ? AND recurring_share_id IS NULL').get(txn) as { n: number }).n;
      if (t.kind !== 'expense' || shareTotal + byHand >= t.spent) continue;
      wanted.add(txn);
    }
    for (const o of existing) {
      if (wanted.has(o.transaction_id)) continue;
      const ops = db.prepare('SELECT * FROM owed_payments WHERE owed_id = ?').all(o.id) as { id: number; transaction_id: number; was_kind: string; was_category_id: number | null; was_period: string }[];
      for (const op of ops) restore(db, op.transaction_id, op);
      db.prepare('DELETE FROM owed WHERE id = ?').run(o.id);
    }
    for (const txn of wanted) {
      for (const s of shares) {
        const o = existing.find((x) => x.transaction_id === txn && x.recurring_share_id === s.id);
        if (!o) {
          const id = Number(db.prepare('INSERT INTO owed (transaction_id, name, amount, sort_order, recurring_share_id) VALUES (?, ?, ?, ?, ?)').run(txn, s.name, s.amount, s.sort_order, s.id).lastInsertRowid);
          linkWaitingPaybacks(db, id);
        } else if (o.paid === 0) {
          db.prepare('UPDATE owed SET name = ?, amount = ?, sort_order = ? WHERE id = ?').run(s.name, s.amount, s.sort_order, o.id);
        } else {
          db.prepare('UPDATE owed SET name = ? WHERE id = ?').run(s.name, o.id);
        }
      }
    }
  }
}

/** Before someone stops sharing a bill: cycles they haven't paid back go; ones they have stay owed, as by hand. */
export function dropBillShare(db: DB, shareId: number) {
  db.prepare('DELETE FROM owed WHERE recurring_share_id = ? AND NOT EXISTS (SELECT 1 FROM owed_payments op WHERE op.owed_id = owed.id)').run(shareId);
}
