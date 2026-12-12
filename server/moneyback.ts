/**
 * Money back: money in filed against an earlier payment (GLOSSARY.md).
 *
 * Two kinds, one rule:
 * - a pay-back: someone paying you back their share of a payment (owed.ts says whose, and how much is left);
 * - a refund for a purchase: a return, a cancelled booking, an insurance payout (refunds.ts).
 *
 * Linked, the money in counts as a refund in the payment's category (its biggest part, if split) and the
 * payment's month, and follows the payment if that changes. Unlinking, or deleting the payment, puts it back
 * exactly as it was, from what the link keeps. A payment in is money back for one payment at most: a refund
 * for several purchases is split into a part for each (refunds.ts), and the parts are joined back on unlinking.
 *
 * This is the only module that writes `money_back`. The ledger calls it once for each change it makes, so
 * the rules hold however a transaction is edited, moved, merged or deleted.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { refile, joinBack, type Kind } from './ledger.ts';

/** SQL: the transaction `id` (e.g. "t.id") isn't money back for anything. */
export const notMoneyBack = (id: string) => `NOT EXISTS (SELECT 1 FROM money_back mb WHERE mb.transaction_id = ${id})`;

/** What a payment cost and where it's filed. Money back for it takes its biggest part's category, in its month. */
export function paymentOf(db: DB, id: number) {
  const t = db.prepare('SELECT id, kind, period, date, description FROM transactions WHERE id = ?').get(id) as
    { id: number; kind: Kind; period: string; date: string; description: string } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  const postings = db.prepare('SELECT amount, category_id FROM postings WHERE transaction_id = ?').all(id) as { amount: number; category_id: number | null }[];
  const spent = -postings.reduce((s, p) => s + p.amount, 0);
  const main = [...postings].sort((a, b) => a.amount - b.amount)[0];
  return { ...t, spent, categoryId: main?.category_id ?? null };
}

/** Money in that can be linked: one account, not a transfer, and not money back for anything yet. */
export function moneyIn(db: DB, id: number) {
  const t = db.prepare('SELECT id, kind, period, date, description FROM transactions WHERE id = ?').get(id) as
    { id: number; kind: Kind; period: string; date: string; description: string } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  const postings = db.prepare('SELECT amount, category_id, account_id FROM postings WHERE transaction_id = ?').all(id) as { amount: number; category_id: number | null; account_id: number }[];
  if (t.kind === 'transfer' || postings.length !== 1 || postings[0].amount <= 0) throw new ValidationError('Only money coming in can be money back');
  const linked = linkOf(db, id);
  if (linked) throw new ValidationError(`${linked.what}: ${linked.undo} first`);
  return { ...t, amount: postings[0].amount, categoryId: postings[0].category_id, accountId: postings[0].account_id };
}

/**
 * Link money in to the payment it comes off. `was` overrides what it's put back to on unlinking (a shared
 * bill's pay-back filed in the bill's category before pay-backs were linked was really money in).
 */
export function link(db: DB, moneyInId: number, forId: number, opts: { owedId?: number | null; was?: { kind: Kind; categoryId: number | null }; splitOf?: number } = {}) {
  if (moneyInId === forId) throw new ValidationError("A payment can't be money back for itself");
  const m = moneyIn(db, moneyInId);
  const p = paymentOf(db, forId);
  tx(db, () => {
  db.prepare('INSERT INTO money_back (transaction_id, for_transaction_id, owed_id, amount, was_kind, was_category_id, was_period, split_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(moneyInId, forId, opts.owedId ?? null, m.amount, opts.was?.kind ?? m.kind, opts.was ? opts.was.categoryId : m.categoryId, m.period, opts.splitOf ?? null);
  refile(db, moneyInId, { kind: 'expense', categoryId: p.categoryId, period: p.period });
  });
}

interface Row { id: number; transaction_id: number; for_transaction_id: number; owed_id: number | null; amount: number; was_kind: Kind; was_category_id: number | null; was_period: string; split_of: number | null }

const rowOf = (db: DB, moneyInId: number) => db.prepare('SELECT * FROM money_back WHERE transaction_id = ?').get(moneyInId) as Row | undefined;

/**
 * Put money in back as it was. A part of a split payment is joined back into the payment it came from, and
 * that is put back too: the parts only exist while it's a refund for several purchases.
 */
function restore(db: DB, r: Row) {
  const rootId = r.split_of ?? r.transaction_id;
  const root = rowOf(db, rootId);
  const parts = db.prepare('SELECT transaction_id FROM money_back WHERE split_of = ?').all(rootId) as { transaction_id: number }[];
  if (root && parts.length) {
    for (const x of parts) {
      db.prepare('DELETE FROM money_back WHERE transaction_id = ?').run(x.transaction_id);
      joinBack(db, rootId, x.transaction_id);
    }
    r = root;
  }
  db.prepare('DELETE FROM money_back WHERE id = ?').run(r.id);
  refile(db, r.transaction_id, { kind: r.was_kind, categoryId: r.was_category_id, period: r.was_period }, null);
}

/** Undo a link: the money in goes back to what it was (joined back into one, if it was split). */
export function unlink(db: DB, moneyInId: number) {
  const r = rowOf(db, moneyInId);
  if (!r) throw new ValidationError("That payment isn't money back for anything");
  tx(db, () => restore(db, r));
}

/** Unlink everything paying back one person's share (their share is going away). */
export function unlinkOwed(db: DB, owedId: number) {
  for (const r of db.prepare('SELECT * FROM money_back WHERE owed_id = ?').all(owedId) as unknown as Row[]) restore(db, r);
}

/** Before a payment is deleted: money back for it goes back to what it was. */
export function releaseFor(db: DB, paymentId: number) {
  // One at a time: putting back a split payment removes its other parts' links too.
  let r: Row | undefined;
  while ((r = db.prepare('SELECT * FROM money_back WHERE for_transaction_id = ? LIMIT 1').get(paymentId) as Row | undefined)) restore(db, r);
}

/** After a payment changes (its month or category): money back for it follows. */
export function syncFor(db: DB, paymentId: number) {
  const ids = (db.prepare('SELECT transaction_id AS id FROM money_back WHERE for_transaction_id = ?').all(paymentId) as { id: number }[]).map((r) => r.id);
  if (!ids.length) return;
  const p = paymentOf(db, paymentId);
  for (const id of ids) refile(db, id, { kind: 'expense', categoryId: p.categoryId, period: p.period });
}

export interface MoneyBackFor {
  forTransactionId: number; forDescription: string; forDate: string;
  /** A pay-back: whose share it pays. Null for a refund for a purchase. */
  owedId: number | null; name: string | null;
  /** A part of one payment split across several purchases: the whole payment, and how many parts. */
  split: { total: number; parts: number } | null;
}

/** For each of these transactions that's money back: what it's for. */
export function moneyBackFor(db: DB, transactionIds: number[]): Map<number, MoneyBackFor> {
  const out = new Map<number, MoneyBackFor>();
  if (!transactionIds.length) return out;
  const rows = db.prepare(
    `SELECT mb.transaction_id, mb.owed_id, o.name, t.id AS for_id, t.description, t.date FROM money_back mb
     JOIN transactions t ON t.id = mb.for_transaction_id LEFT JOIN owed o ON o.id = mb.owed_id
     WHERE mb.transaction_id IN (${transactionIds.map(() => '?').join(',')})`,
  ).all(...transactionIds) as { transaction_id: number; owed_id: number | null; name: string | null; for_id: number; description: string; date: string }[];
  const split = db.prepare(
    `SELECT COUNT(*) AS parts, SUM((SELECT SUM(p.amount) FROM postings p WHERE p.transaction_id = mb.transaction_id)) AS total
     FROM money_back mb WHERE mb.transaction_id = ? OR mb.split_of = ?`,
  );
  for (const r of rows) {
    const root = (db.prepare('SELECT split_of FROM money_back WHERE transaction_id = ?').get(r.transaction_id) as { split_of: number | null }).split_of ?? r.transaction_id;
    const s = split.get(root, root) as { parts: number; total: number };
    out.set(r.transaction_id, {
      forTransactionId: r.for_id, forDescription: r.description, forDate: r.date, owedId: r.owed_id, name: r.name,
      split: s.parts > 1 ? { total: s.total, parts: s.parts } : null,
    });
  }
  return out;
}

export interface RefundOf { id: number; description: string; date: string; amount: number }

/**
 * The other way round: for each of these purchases, the refunds linked to it, oldest first. Pay-backs
 * aren't here: a payment shows those as what each person owes and has paid (owed.ts).
 */
export function refundsOf(db: DB, transactionIds: number[]): Map<number, RefundOf[]> {
  const out = new Map<number, RefundOf[]>();
  if (!transactionIds.length) return out;
  const rows = db.prepare(
    `SELECT mb.for_transaction_id AS for_id, t.id, t.description, t.date, mb.amount FROM money_back mb
     JOIN transactions t ON t.id = mb.transaction_id
     WHERE mb.owed_id IS NULL AND mb.for_transaction_id IN (${transactionIds.map(() => '?').join(',')})
     ORDER BY t.date, t.id`,
  ).all(...transactionIds) as { for_id: number; id: number; description: string; date: string; amount: number }[];
  for (const r of rows) {
    if (!out.has(r.for_id)) out.set(r.for_id, []);
    out.get(r.for_id)!.push({ id: r.id, description: r.description, date: r.date, amount: r.amount });
  }
  return out;
}

/** How a linked money in is described, and how to undo it, in the words the app uses. */
function linkOf(db: DB, id: number) {
  const f = moneyBackFor(db, [id]).get(id);
  if (!f) return null;
  return f.owedId != null
    ? { ...f, what: `This is ${f.name} paying you back for ${f.forDescription}`, undo: 'choose Not a pay-back' }
    : { ...f, what: `This is a refund for ${f.forDescription}`, undo: 'choose Not a refund for a purchase' };
}

/**
 * For editing money back: how it must stay filed (the payment's category and month), the most it can be
 * (for a pay-back: what that person still owes, plus this payment), and how to record its new amount.
 * Null when it isn't money back.
 */
export function filingOf(db: DB, id: number) {
  const l = linkOf(db, id);
  if (!l) return null;
  const p = paymentOf(db, l.forTransactionId);
  const max = l.owedId == null ? null : (db.prepare(
    `SELECT o.amount - IFNULL((SELECT SUM(x.amount) FROM money_back x WHERE x.owed_id = o.id AND x.transaction_id != ?), 0) AS n FROM owed o WHERE o.id = ?`,
  ).get(id, l.owedId) as { n: number }).n;
  return {
    what: l.what, undo: l.undo, name: l.name, forDescription: l.forDescription, categoryId: p.categoryId, period: p.period, max,
    setAmount: (amount: number) => db.prepare('UPDATE money_back SET amount = ? WHERE transaction_id = ?').run(amount, id),
  };
}

/** Money back keeps the category and month of its payment: changing them on their own is refused. */
export function assertNotMoneyBack(db: DB, id: number) {
  const l = linkOf(db, id);
  if (l) throw new ValidationError(`${l.what}: its category follows that payment. ${l.undo[0].toUpperCase()}${l.undo.slice(1)} to change it.`);
}

/** A payment with money back linked to it can't stop being spending (become a transfer). */
export function assertNoMoneyBackFor(db: DB, id: number, what: string) {
  if (db.prepare('SELECT 1 FROM money_back WHERE for_transaction_id = ?').get(id)) {
    throw new ValidationError(`Money back is linked to this (a refund or someone paying you back), so it can't ${what}: unlink that first`);
  }
}
