/**
 * Refunds for a purchase (docs/specs/refunds.md).
 *
 * - Money in (a return, a cancelled booking, an insurance payout) can be linked to the purchase it
 *   refunds. It then counts as a refund in the purchase's category, in the purchase's month, so that
 *   month's spending shows what the purchase really cost and the month the money came in isn't skewed.
 * - It follows the purchase: change the purchase's category or month and the refund moves with it.
 * - Unlinking, or deleting the purchase, puts the money back exactly as it was.
 * - A refund can be more than the purchase: the category then shows the difference as negative spending.
 * - Pay-backs from people you split a payment with are separate (owed.ts); a payment is one or the other.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, isIsoDate } from './dates.ts';
import { refile, type Kind } from './ledger.ts';

/** Purchases offered for a refund: the year before the money came in. */
export const REFUND_WINDOW_DAYS = 366;

export interface RefundFor { forTransactionId: number; forDescription: string; forDate: string }

/** For each of these transactions that's a linked refund: the purchase it refunds. */
export function refundsFor(db: DB, transactionIds: number[]): Map<number, RefundFor> {
  const out = new Map<number, RefundFor>();
  if (!transactionIds.length) return out;
  const rows = db.prepare(
    `SELECT r.transaction_id, t.id AS for_id, t.description, t.date FROM refund_links r JOIN transactions t ON t.id = r.purchase_id
     WHERE r.transaction_id IN (${transactionIds.map(() => '?').join(',')})`,
  ).all(...transactionIds) as { transaction_id: number; for_id: number; description: string; date: string }[];
  for (const r of rows) out.set(r.transaction_id, { forTransactionId: r.for_id, forDescription: r.description, forDate: r.date });
  return out;
}

/** What a purchase cost and where it's filed: refunds take its biggest part's category, in its month. */
function purchase(db: DB, id: number) {
  const t = db.prepare('SELECT id, kind, period, date, description FROM transactions WHERE id = ?').get(id) as
    { id: number; kind: string; period: string; date: string; description: string } | undefined;
  if (!t) throw new ValidationError('Purchase not found');
  const postings = db.prepare('SELECT amount, category_id FROM postings WHERE transaction_id = ?').all(id) as { amount: number; category_id: number | null }[];
  const spent = -postings.reduce((s, p) => s + p.amount, 0);
  const main = [...postings].sort((a, b) => a.amount - b.amount)[0];
  return { ...t, spent, categoryId: main?.category_id ?? null };
}

/** Money in that can be a refund: one account, not a transfer, not someone's pay-back. */
function moneyIn(db: DB, id: number) {
  const t = db.prepare('SELECT id, kind, period, date FROM transactions WHERE id = ?').get(id) as { id: number; kind: Kind; period: string; date: string } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  const postings = db.prepare('SELECT amount, category_id FROM postings WHERE transaction_id = ?').all(id) as { amount: number; category_id: number | null }[];
  if (t.kind === 'transfer' || postings.length !== 1 || postings[0].amount <= 0) throw new ValidationError('Only money coming in can be a refund');
  if (db.prepare('SELECT 1 FROM owed_payments WHERE transaction_id = ?').get(id)) throw new ValidationError('This is someone paying you back: choose Not a pay-back first');
  return { ...t, amount: postings[0].amount, categoryId: postings[0].category_id };
}

/**
 * Purchases this money could refund: spending on or before `date`, in the year before, closest in
 * amount first. `search` narrows by name.
 */
export function refundCandidates(db: DB, q: { date: string; amount?: number | null; search?: string; excludeId?: number | null }) {
  if (!isIsoDate(q.date)) throw new ValidationError('Invalid date');
  const search = (q.search ?? '').trim().toLowerCase();
  const rows = db.prepare(
    `SELECT t.id, t.date, t.period, t.description, -SUM(p.amount) AS spent,
            (SELECT c.name FROM postings x LEFT JOIN categories c ON c.id = x.category_id WHERE x.transaction_id = t.id ORDER BY x.amount LIMIT 1) AS category_name
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind = 'expense' AND t.date BETWEEN ? AND ? AND t.id <> ?
       AND NOT EXISTS (SELECT 1 FROM refund_links r WHERE r.transaction_id = t.id)
       AND (? = '' OR lower(t.description) LIKE ?)
     GROUP BY t.id HAVING spent > 0`,
  ).all(addDays(q.date, -REFUND_WINDOW_DAYS), q.date, q.excludeId ?? 0, search, `%${search}%`) as
    { id: number; date: string; period: string; description: string; spent: number; category_name: string | null }[];
  const amount = q.amount ?? 0;
  return rows
    .sort((a, b) => (amount ? Math.abs(a.spent - amount) - Math.abs(b.spent - amount) : 0) || b.date.localeCompare(a.date))
    .slice(0, 30)
    .map((r) => ({ id: r.id, date: r.date, period: r.period, description: r.description, amount: r.spent, categoryName: r.category_name }));
}

/** Link money in to the purchase it refunds: it counts against that purchase, in its category and month. */
export function linkRefund(db: DB, refundId: number, purchaseId: number) {
  if (refundId === purchaseId) throw new ValidationError('A payment can\'t refund itself');
  const m = moneyIn(db, refundId);
  const p = purchase(db, purchaseId);
  if (p.kind !== 'expense' || p.spent <= 0) throw new ValidationError('Choose a purchase: spending, not money in');
  if (p.date > m.date) throw new ValidationError('The purchase has to be on or before the refund');
  if (db.prepare('SELECT 1 FROM refund_links WHERE transaction_id = ?').get(purchaseId)) throw new ValidationError('That is a refund itself');
  tx(db, () => {
    const was = db.prepare('SELECT * FROM refund_links WHERE transaction_id = ?').get(refundId) as LinkRow | undefined;
    if (was) db.prepare('UPDATE refund_links SET purchase_id = ? WHERE id = ?').run(purchaseId, was.id);
    else {
      db.prepare('INSERT INTO refund_links (transaction_id, purchase_id, was_kind, was_category_id, was_period) VALUES (?, ?, ?, ?, ?)')
        .run(refundId, purchaseId, m.kind, m.categoryId, m.period);
    }
    refile(db, refundId, { kind: 'expense', categoryId: p.categoryId, period: p.period });
  });
}

interface LinkRow { id: number; transaction_id: number; purchase_id: number; was_kind: Kind; was_category_id: number | null; was_period: string }

function restore(db: DB, link: LinkRow) {
  db.prepare('DELETE FROM refund_links WHERE id = ?').run(link.id);
  refile(db, link.transaction_id, { kind: link.was_kind, categoryId: link.was_category_id, period: link.was_period });
}

/** Undo a link: the money goes back to what it was before. */
export function unlinkRefund(db: DB, refundId: number) {
  const link = db.prepare('SELECT * FROM refund_links WHERE transaction_id = ?').get(refundId) as LinkRow | undefined;
  if (!link) throw new ValidationError("That payment isn't a refund for a purchase");
  tx(db, () => restore(db, link));
}

/** After a purchase changes (its month or category): its refunds follow it. */
export function syncRefunds(db: DB, purchaseId: number) {
  const ids = (db.prepare('SELECT transaction_id AS id FROM refund_links WHERE purchase_id = ?').all(purchaseId) as { id: number }[]).map((r) => r.id);
  if (!ids.length) return;
  const p = purchase(db, purchaseId);
  for (const id of ids) refile(db, id, { kind: 'expense', categoryId: p.categoryId, period: p.period });
}

/** Before a purchase is deleted: its refunds go back to what they were. */
export function releaseRefunds(db: DB, purchaseId: number) {
  for (const link of db.prepare('SELECT * FROM refund_links WHERE purchase_id = ?').all(purchaseId) as unknown as LinkRow[]) restore(db, link);
}

/** For editing a linked refund: how it must stay filed (the purchase's category and month). Null when it isn't one. */
export function refundFiling(db: DB, refundId: number) {
  const link = db.prepare('SELECT purchase_id FROM refund_links WHERE transaction_id = ?').get(refundId) as { purchase_id: number } | undefined;
  if (!link) return null;
  const p = purchase(db, link.purchase_id);
  return { forDescription: p.description, categoryId: p.categoryId, period: p.period };
}

/** Is it a linked refund, or a purchase with refunds linked to it? Such a payment can't become a transfer. */
export function refundLinked(db: DB, id: number): string | null {
  const asRefund = refundFiling(db, id);
  if (asRefund) return `This is a refund for ${asRefund.forDescription}: choose Not a refund for a purchase first`;
  if (db.prepare('SELECT 1 FROM refund_links WHERE purchase_id = ?').get(id)) return 'This purchase has a refund linked to it: unlink the refund first';
  return null;
}
