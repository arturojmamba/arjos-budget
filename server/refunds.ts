/**
 * Refunds for a purchase (docs/specs/refunds.md): money back for something you bought (a return, a
 * cancelled booking, an insurance payout), linked to the purchase. Linking, following the purchase and
 * unlinking are money back's rules (moneyback.ts); this module chooses and checks the purchase.
 * A refund can be more than the purchase: the category then shows the difference as negative spending.
 * A refund for several purchases (an employer paying back two expenses at once) is split into a part for
 * each, so each counts in its own purchase's month.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, isIsoDate } from './dates.ts';
import { link, moneyIn, paymentOf, notMoneyBack } from './moneyback.ts';
import { splitOff } from './ledger.ts';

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

/**
 * How money in is shared between purchases, oldest first: each gets what it cost until the money runs out,
 * and the last gets whatever is left (so a refund for more than they cost stays a refund).
 */
export function shares(total: number, costs: number[]): number[] {
  let left = total;
  const out = costs.map((c, i) => {
    const take = i === costs.length - 1 ? left : Math.min(c, left);
    left -= take;
    return take;
  });
  const short = out.findIndex((x) => x <= 0);
  if (short >= 0) throw new ValidationError(`This only covers the first ${short} of these purchases: choose fewer`);
  return out;
}

/**
 * Link money in to the purchases it refunds. With more than one, it's split: the bank's payment keeps the
 * oldest purchase's part, and a new payment is split off it for each of the others.
 */
export function linkRefunds(db: DB, refundId: number, purchaseIds: number[]) {
  const ids = [...new Set(purchaseIds.map(Number))];
  if (!ids.length || ids.some((x) => !Number.isInteger(x) || x <= 0)) throw new ValidationError('Choose a purchase');
  if (ids.length === 1) return linkRefund(db, refundId, ids[0]);
  const m = moneyIn(db, refundId);
  const ps = ids.map((id) => {
    const p = paymentOf(db, id);
    if (p.kind !== 'expense' || p.spent <= 0) throw new ValidationError('Choose purchases: spending, not money in');
    if (p.date > m.date) throw new ValidationError(`${p.description} is after the refund: the purchases have to be on or before it`);
    return p;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const parts = shares(m.amount, ps.map((p) => p.spent));
  tx(db, () => {
    // Split first, while every part is still the money in it was, so each part remembers that for unlinking.
    const partIds = parts.slice(1).map((amount) => splitOff(db, refundId, amount));
    link(db, refundId, ps[0].id);
    partIds.forEach((partId, i) => link(db, partId, ps[i + 1].id, { splitOf: refundId }));
  });
}
