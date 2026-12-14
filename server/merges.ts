/**
 * One subscription under several bank descriptions (docs/specs/subscriptions.md).
 *
 * A bill or subscription can turn up as NETFLIX.COM, NETFLIX INTERNATIONAL and NETFLIX LONDON GB, and move from
 * one card to another. Coil finds payments that look like one subscription, shows what merging would do, and merges
 * only when you say so. Merging never touches the ledger: the kept item is paid as every description (each on its
 * own account), and an item merged into it stops, its payments staying linked to it. So every payment keeps its
 * description, category and account, and the subscription counts once in bills, forecasts and regular costs.
 *
 * The test for "one subscription" is pure (`oneSubscription`): the names agree, they're charged as often, and never
 * twice in one billing period. Two charges in the same period are two subscriptions (several Apple ones, a family
 * plan). A new price, a new account, or a gap before it starts again are one subscription that changed.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, todayIso } from './dates.ts';
import { aliasesFrom, compareNames, nameKey } from './matching.ts';
import { oneSubscription, priceStep, summarise, type Pay, type Stream } from './streams.ts';
import {
  allPayments, autoMatch, dueDates, expectedOn, keptItem, markPayment, mergesOf, paidAs, paidAPayment, textMatches,
  type Frequency, type PaidAs, type RecurringRow,
} from './recurring.ts';
import { listShares } from './shares.ts';
import { monthPlan } from './plan.ts';
import { freeToSpend } from './freetospend.ts';

// ---------------------------------------------------------------------------
// Streams from the database

const MERGEABLE = "type IN ('bill','subscription')";
/** How far back payments not tracked yet are looked at: a year, and a little for yearly ones. */
const LOOK_BACK = 400;

function itemRow(db: DB, id: number): RecurringRow | undefined {
  return db.prepare('SELECT * FROM recurring WHERE id = ?').get(id) as RecurringRow | undefined;
}

function paysFor(db: DB, ids: number[]): Pay[] {
  if (!ids.length) return [];
  return (db.prepare(
    `SELECT t.id AS transactionId, t.date, t.description, -SUM(p.amount) AS amount, MIN(p.account_id) AS accountId
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.id IN (${ids.map(Number).join(',')})
     GROUP BY t.id`,
  ).all() as unknown as Pay[]);
}

/** A tracked item's payments as a stream (merged items included). */
export function itemStream(db: DB, r: RecurringRow): Stream {
  const pays = paysFor(db, allPayments(db, r.id).map((h) => h.transactionId!));
  return {
    key: `r:${r.id}`, recurringId: r.id, variable: !!r.variable, frequency: r.frequency,
    names: [r.name, ...paidAs(db, r).map((n) => n.pattern)], payments: pays,
  };
}

/** Payments not tracked by anything, grouped by name and account, from the last LOOK_BACK days. */
export function untrackedStreams(db: DB, today = todayIso(), tracked = new Set<number>()): (Stream & { accountId: number; pattern: string })[] {
  const rows = db.prepare(
    `SELECT t.id, t.date, t.description, t.merchant, -SUM(p.amount) AS amount, MIN(p.account_id) AS account_id
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind = 'expense' AND t.date BETWEEN ? AND ? AND IFNULL(t.merchant, '') != '' AND NOT ${paidAPayment()}
     GROUP BY t.id HAVING -SUM(p.amount) > 0 ORDER BY t.date`,
  ).all(addDays(today, -LOOK_BACK), today) as { id: number; date: string; description: string; merchant: string; amount: number; account_id: number }[];
  const groups = new Map<string, Stream & { accountId: number; pattern: string }>();
  for (const t of rows) {
    if (tracked.has(t.id)) continue;
    const k = nameKey(t.merchant);
    if (!k) continue;
    const key = `n:${t.account_id}|${k}`;
    if (!groups.has(key)) groups.set(key, { key, recurringId: null, variable: false, frequency: null, names: [], payments: [], accountId: t.account_id, pattern: t.merchant.toLowerCase() });
    const g = groups.get(key)!;
    if (!g.names.includes(t.merchant)) g.names.push(t.merchant);
    g.pattern = t.merchant.toLowerCase();
    g.payments.push({ transactionId: t.id, date: t.date, amount: t.amount, accountId: t.account_id, description: t.description });
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------
// Suggestions

const pairKey = (a: string, b: string) => [a, b].sort().join('~');

function dismissed(db: DB): Set<string> {
  return new Set((db.prepare('SELECT a, b FROM recurring_merge_dismissed').all() as { a: string; b: string }[]).map((x) => pairKey(x.a, x.b)));
}

/** "Not the same subscription": Coil won't suggest this pair again. Kept apart from purchase matching's names. */
export function dismissMerge(db: DB, a: unknown, b: unknown) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[rn]:/.test(a) || !/^[rn]:/.test(b) || a === b) throw new ValidationError('Missing suggestion');
  const [x, y] = [a, b].sort();
  db.prepare('INSERT OR IGNORE INTO recurring_merge_dismissed (a, b) VALUES (?, ?)').run(x, y);
}

export interface MergeRequest { into: number; from?: number | null; names?: PaidAs[] | null; name?: string | null }

export interface MergeSuggestion {
  key: string;
  /** For "Not the same subscription". */
  a: string;
  b: string;
  kind: 'items' | 'names';
  request: MergeRequest;
  into: { id: number; name: string; accountName: string; active: boolean };
  from: { id: number; name: string; accountName: string; active: boolean } | null;
  /** The descriptions it would add, each on its account. */
  names: { pattern: string; description: string; accountId: number; accountName: string }[];
  /** Payments the merge brings in (not yet tracked, or the other item's). */
  count: number;
  total: number;
  first: string;
  last: string;
  /** The other payments are on another account than the kept item's. */
  otherAccount: boolean;
  /** The other one stopped, and this one started after it. */
  resumed: boolean;
}

const lastDate = (s: Stream) => s.payments.reduce((m, p) => (p.date > m ? p.date : m), '');

function accountName(db: DB, id: number): string {
  return (db.prepare('SELECT name FROM accounts WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '';
}

/** Payments Coil thinks are one subscription with something you track, newest first. Nothing is merged until you say. */
export function mergeSuggestions(db: DB, today = todayIso()): MergeSuggestion[] {
  const aliases = aliasesFrom(db);
  const no = dismissed(db);
  const items = db.prepare(`SELECT * FROM recurring WHERE ${MERGEABLE} AND merged_into IS NULL AND NOT (frequency = 'annually' AND IFNULL(end_date, '') = start_date) ORDER BY id`).all() as unknown as RecurringRow[];
  const streams = new Map(items.map((r) => [r.id, itemStream(db, r)]));
  const out: MergeSuggestion[] = [];

  // Two items you track that are one subscription.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const [x, y] = [items[i], items[j]];
      if (!x.active && !y.active) continue;
      const [sx, sy] = [streams.get(x.id)!, streams.get(y.id)!];
      if (!sx.payments.length || !sy.payments.length || no.has(pairKey(sx.key, sy.key))) continue;
      if (!oneSubscription(sx, sy, aliases).one) continue;
      const [into, from] = keepWhich(db, x, y);
      if (listShares(db, from.id).length) continue;
      const fs = streams.get(from.id)!;
      out.push({
        key: `${sx.key}~${sy.key}`, a: sx.key, b: sy.key, kind: 'items', request: { into: into.id, from: from.id },
        into: { id: into.id, name: into.name, accountName: accountName(db, into.account_id), active: !!into.active },
        from: { id: from.id, name: from.name, accountName: accountName(db, from.account_id), active: !!from.active },
        names: paidAs(db, from).map((n) => ({ pattern: n.pattern, description: n.pattern.toUpperCase(), accountId: n.accountId, accountName: accountName(db, n.accountId) })),
        count: fs.payments.length, total: fs.payments.reduce((n, p) => n + p.amount, 0),
        first: fs.payments.reduce((m, p) => (!m || p.date < m ? p.date : m), ''), last: lastDate(fs),
        otherAccount: from.account_id !== into.account_id, resumed: !from.active && lastDate(fs) < (streams.get(into.id)!.payments.map((p) => p.date).sort()[0] ?? ''),
      });
    }
  }

  // Payments not tracked yet that continue something you track under another description or on another card.
  const tracked = new Set<number>();
  for (const s of streams.values()) for (const p of s.payments) tracked.add(p.transactionId);
  const loose = untrackedStreams(db, today, tracked);
  for (const r of items) {
    if (!r.active || r.variable) continue;
    const mine = streams.get(r.id)!;
    for (const g of loose) {
      if (no.has(pairKey(mine.key, g.key))) continue;
      if (!mine.names.some((n) => { const v = compareNames(n, g.names[0], aliases); return v === 'match' || v === 'alias'; })) continue;
      // Only charges at about its price: the same name at other amounts is shopping, or another subscription.
      const fit = g.payments.filter((p) => priceStep(expectedOn(db, r, p.date), p.amount));
      if (!fit.length) continue;
      // One payment is enough only when it fills a payment Coil is still waiting for; otherwise two or more.
      const fills = fit.some((p) => dueDates(r, addDays(p.date, -7), addDays(p.date, 7)).some((d) => !db.prepare("SELECT 1 FROM recurring_payments WHERE recurring_id = ? AND due_date = ? AND status = 'paid'").get(r.id, d)));
      if (fit.length < 2 && !fills) continue;
      const cand = { ...g, payments: fit };
      if (!oneSubscription(mine, cand, aliases).one) continue;
      out.push({
        key: `${mine.key}~${g.key}`, a: mine.key, b: g.key, kind: 'names',
        request: { into: r.id, names: [{ pattern: g.pattern, accountId: g.accountId }] },
        into: { id: r.id, name: r.name, accountName: accountName(db, r.account_id), active: true },
        from: null,
        names: [{ pattern: g.pattern, description: g.names[g.names.length - 1], accountId: g.accountId, accountName: accountName(db, g.accountId) }],
        count: fit.length, total: fit.reduce((n, p) => n + p.amount, 0), first: fit[0].date, last: fit[fit.length - 1].date,
        otherAccount: g.accountId !== r.account_id, resumed: false,
      });
    }
  }
  return out.sort((a, b) => b.last.localeCompare(a.last));
}

/** Which of two items is kept: the one still running, then the one paid most recently. */
function keepWhich(db: DB, x: RecurringRow, y: RecurringRow): [RecurringRow, RecurringRow] {
  if (!!x.active !== !!y.active) return x.active ? [x, y] : [y, x];
  const lx = lastDate(itemStream(db, x)), ly = lastDate(itemStream(db, y));
  if (lx !== ly) return lx > ly ? [x, y] : [y, x];
  return x.id < y.id ? [x, y] : [y, x];
}

// ---------------------------------------------------------------------------
// Merging, its preview, and Undo

interface Plan { into: RecurringRow; from: RecurringRow | null; names: PaidAs[]; name: string | null }

/** Check a request, and settle which item is kept. */
function check(db: DB, req: MergeRequest): Plan {
  const a = itemRow(db, Number(req?.into));
  if (!a) throw new ValidationError('Choose the bill or subscription to merge into');
  if (a.type !== 'bill' && a.type !== 'subscription') throw new ValidationError('Only bills and subscriptions can be merged');
  if (a.merged_into) throw new ValidationError(`${a.name} was merged into another item already`);
  const name = typeof req.name === 'string' && req.name.trim() ? req.name.trim().slice(0, 80) : null;
  if (req.from != null) {
    const b = itemRow(db, Number(req.from));
    if (!b || b.id === a.id) throw new ValidationError('Choose another bill or subscription to merge');
    if (b.type !== 'bill' && b.type !== 'subscription') throw new ValidationError('Only bills and subscriptions can be merged');
    if (b.merged_into) throw new ValidationError(`${b.name} was merged into another item already`);
    if (keptItem(db, a.id) === b.id) throw new ValidationError('These are already merged');
    const [into, from] = keepWhich(db, a, b);
    if (listShares(db, from.id).length) throw new ValidationError(`${from.name} is shared with people. Remove its sharing first, or set the sharing up on ${into.name}, then merge.`);
    return { into, from, names: paidAs(db, from), name };
  }
  if (!a.active) throw new ValidationError(`${a.name} has ended: start it again first`);
  const names = (Array.isArray(req.names) ? req.names : []).map((n: any) => ({ pattern: String(n?.pattern ?? '').trim(), accountId: Number(n?.accountId) }))
    .filter((n) => n.pattern);
  if (!names.length) throw new ValidationError('Choose the descriptions to add');
  for (const n of names) {
    if (n.pattern.length > 100) throw new ValidationError('A bank description is at most 100 characters');
    if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(n.accountId)) throw new ValidationError('Choose the account for each description');
  }
  return { into: a, from: null, names, name };
}

/** Make the merge. Returns its id and how many payments the kept item gained. */
function apply(db: DB, p: Plan, today: string): { id: number; linked: number } {
  const before = {
    name: p.into.name,
    newName: p.name && p.name !== p.into.name ? p.name : null,
    names: p.names,
    from: p.from ? { name: p.from.name, active: p.from.active, toCancel: p.from.to_cancel } : null,
    // Matching may pick up a new price from the payments it gains: Undo puts the price back too.
    amount: p.into.amount,
    amountsUpTo: (db.prepare('SELECT IFNULL(MAX(id), 0) AS n FROM recurring_amounts WHERE recurring_id = ?').get(p.into.id) as { n: number }).n,
    amountAfter: null as number | null,
  };
  const id = Number(db.prepare('INSERT INTO recurring_merges (into_id, from_id, before) VALUES (?, ?, ?)').run(p.into.id, p.from?.id ?? null, JSON.stringify(before)).lastInsertRowid);
  const own = paidAs(db, p.into);
  const add = db.prepare('INSERT OR IGNORE INTO recurring_names (recurring_id, pattern, account_id, merge_id) VALUES (?, ?, ?, ?)');
  for (const n of p.names) {
    if (own.some((o) => o.accountId === n.accountId && o.pattern.toLowerCase() === n.pattern.toLowerCase())) continue;
    add.run(p.into.id, n.pattern, n.accountId, id);
  }
  if (p.from) db.prepare('UPDATE recurring SET merged_into = ?, active = 0, to_cancel = 0 WHERE id = ?').run(p.into.id, p.from.id);
  if (before.newName) db.prepare('UPDATE recurring SET name = ? WHERE id = ?').run(before.newName, p.into.id);
  const paid = () => new Set((db.prepare("SELECT due_date || '|' || transaction_id AS k FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND transaction_id IS NOT NULL").all(p.into.id) as { k: string }[]).map((x) => x.k));
  const was = paid();
  autoMatch(db, p.into.id, today);
  before.amountAfter = itemRow(db, p.into.id)!.amount;
  db.prepare('UPDATE recurring_merges SET before = ? WHERE id = ?').run(JSON.stringify(before), id);
  let linked = 0;
  for (const k of paid()) {
    if (was.has(k)) continue;
    const [due, txn] = k.split('|');
    db.prepare('INSERT INTO recurring_merge_links (merge_id, recurring_id, due_date, transaction_id) VALUES (?, ?, ?, ?)').run(id, p.into.id, due, Number(txn));
    linked++;
  }
  return { id, linked };
}

/** The figures a merge changes: what regular costs come to, what's still to pay this month, and Free to spend. */
function figures(db: DB, today: string) {
  const p = monthPlan(db, today.slice(0, 7), today);
  return {
    regular: p.monthly.bills + p.monthly.subscriptions,
    billsRemaining: p.billsRemaining,
    everyday: p.otherSpending,
    free: freeToSpend(db, today).free,
  };
}

/** The kept item after merging: its descriptions, payments and what they come to. */
function after(db: DB, intoId: number, today: string) {
  const r = itemRow(db, intoId)!;
  const s = itemStream(db, r);
  const freq = r.frequency;
  const names = paidAs(db, r).map((n) => {
    const pays = s.payments.filter((p) => p.accountId === n.accountId && textMatches(n.pattern, { description: p.description, merchant: p.description }));
    return { pattern: n.pattern, accountId: n.accountId, accountName: accountName(db, n.accountId), count: pays.length, first: pays[0]?.date ?? null, last: pays[pays.length - 1]?.date ?? null };
  });
  const cats = s.payments.length
    ? (db.prepare(
      `SELECT c.name, COUNT(DISTINCT p.transaction_id) AS n FROM postings p JOIN categories c ON c.id = p.category_id
       WHERE p.transaction_id IN (${s.payments.map((x) => Number(x.transactionId)).join(',')}) GROUP BY c.id ORDER BY n DESC`,
    ).all() as { name: string; n: number }[])
    : [];
  const pays = [...s.payments].sort((a, b) => b.date.localeCompare(a.date) || b.transactionId - a.transactionId)
    .map((p) => ({ ...p, accountName: accountName(db, p.accountId) }));
  return { id: r.id, name: r.name, frequency: freq, names, payments: pays, categories: cats, summary: summarise(s.payments, freq, today) };
}

class Rollback extends Error { value: unknown; constructor(value: unknown) { super('preview'); this.value = value; } }

/** What a merge would do, worked out by making it and rolling it back, so the preview is exactly what saving does. */
export function previewMerge(db: DB, req: MergeRequest, today = todayIso()) {
  try {
    tx(db, () => {
      const p = check(db, req);
      const aliases = aliasesFrom(db);
      // Coil's own view of whether they're one subscription: shown as a warning when you merge by hand.
      const other: Stream = p.from ? itemStream(db, p.from)
        : { key: 'x', recurringId: null, variable: false, frequency: null, names: p.names.map((n) => n.pattern), payments: [] };
      const verdict = p.from ? oneSubscription(itemStream(db, p.into), other, aliases) : null;
      const before = figures(db, today);
      const { linked } = apply(db, p, today);
      const result = {
        request: { into: p.into.id, from: p.from?.id ?? null, names: p.from ? null : p.names, name: p.name },
        kept: { id: p.into.id, name: p.into.name },
        merged: p.from ? { id: p.from.id, name: p.from.name, active: !!p.from.active } : null,
        nameChoices: [...new Set([p.into.name, ...(p.from ? [p.from.name] : [])])],
        linked,
        warning: verdict && !verdict.one ? verdict.why : null,
        before,
        after: figures(db, today),
        item: after(db, p.into.id, today),
      };
      throw new Rollback(result);
    });
  } catch (e) {
    if (e instanceof Rollback) return e.value as any;
    throw e;
  }
  throw new Error('unreachable');
}

/** Merge, as previewed. */
export function mergeRecurring(db: DB, req: MergeRequest, today = todayIso()) {
  return tx(db, () => {
    const p = check(db, req);
    const { id, linked } = apply(db, p, today);
    return { id, name: itemRow(db, p.into.id)!.name, merged: p.from?.name ?? null, linked };
  });
}

/**
 * Undo a merge: the other item starts again as it was, the descriptions the merge added go, and payments the kept
 * item gained through them are unlinked. A payment linked or changed since is left as it is, and counted.
 */
export function undoMerge(db: DB, mergeId: number, today = todayIso()) {
  return tx(db, () => {
    const m = db.prepare('SELECT * FROM recurring_merges WHERE id = ?').get(mergeId) as { id: number; into_id: number; from_id: number | null; before: string; undone_at: string | null } | undefined;
    if (!m) throw new ValidationError('Merge not found');
    if (m.undone_at) throw new ValidationError('That merge was undone already');
    const before = JSON.parse(m.before);
    let unlinked = 0, kept = 0;
    for (const l of db.prepare('SELECT * FROM recurring_merge_links WHERE merge_id = ?').all(m.id) as { recurring_id: number; due_date: string; transaction_id: number }[]) {
      const still = db.prepare("SELECT 1 FROM recurring_payments WHERE recurring_id = ? AND due_date = ? AND transaction_id = ? AND status = 'paid'").get(l.recurring_id, l.due_date, l.transaction_id);
      if (still) { markPayment(db, l.recurring_id, l.due_date, { status: 'unpaid' }); unlinked++; } else kept++;
    }
    db.prepare('DELETE FROM recurring_names WHERE merge_id = ?').run(m.id);
    if (m.from_id != null && before.from) {
      const from = itemRow(db, m.from_id);
      if (from && from.merged_into === m.into_id) {
        db.prepare('UPDATE recurring SET merged_into = NULL, active = ?, to_cancel = ? WHERE id = ?').run(before.from.active ? 1 : 0, before.from.toCancel ? 1 : 0, m.from_id);
      }
    }
    const into = itemRow(db, m.into_id);
    if (into && before.newName && into.name === before.newName) db.prepare('UPDATE recurring SET name = ? WHERE id = ?').run(before.name, m.into_id);
    // The price it picked up from the payments it gained goes, unless you've changed the price since.
    if (into && before.amount != null && into.amount === before.amountAfter && before.amountAfter !== before.amount) {
      db.prepare('DELETE FROM recurring_amounts WHERE recurring_id = ? AND id > ? AND detected = 1').run(m.into_id, before.amountsUpTo ?? 0);
      db.prepare('UPDATE recurring SET amount = ? WHERE id = ?').run(before.amount, m.into_id);
    }
    db.prepare("UPDATE recurring_merges SET undone_at = datetime('now') WHERE id = ?").run(m.id);
    autoMatch(db, m.into_id, today);
    if (m.from_id != null) autoMatch(db, m.from_id, today);
    return { name: into?.name ?? before.name, merged: before.from?.name ?? null, unlinked, kept };
  });
}

export { mergesOf };
export { oneSubscription, summarise, guessFrequency, stepOn, priceStep, type Pay, type Stream, type Verdict, type Summary } from './streams.ts';
