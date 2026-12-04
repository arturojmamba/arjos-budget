/**
 * Refunds for a purchase (docs/specs/refunds.md): money back for something you bought (a return, a
 * cancelled booking, an insurance payout), linked to the purchase. Linking, following the purchase and
 * unlinking are money back's rules (moneyback.ts); this module chooses and checks the purchase.
 * A refund can be more than the purchase: the category then shows the difference as negative spending.
 */
import { type DB } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, isIsoDate } from './dates.ts';
import { link, moneyIn, paymentOf, notMoneyBack } from './moneyback.ts';

/** Purchases offered for a refund: the year before the money came in. */
export const REFUND_WINDOW_DAYS = 366;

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
     WHERE t.kind = 'expense' AND t.date BETWEEN ? AND ? AND t.id <> ? AND ${notMoneyBack('t.id')}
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
  const m = moneyIn(db, refundId);
  const p = paymentOf(db, purchaseId);
  if (p.kind !== 'expense' || p.spent <= 0) throw new ValidationError('Choose a purchase: spending, not money in');
  if (p.date > m.date) throw new ValidationError('The purchase has to be on or before the refund');
  link(db, refundId, purchaseId);
}
