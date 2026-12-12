/**
 * Bills, subscriptions, regular savings and expected income.
 *
 * A recurring item never creates transactions by itself (so nothing can be
 * counted twice). Instead each due date is matched to the real transaction
 * when it appears — imported or entered by hand — and recorded in
 * recurring_payments. Due dates without a match are upcoming or overdue.
 */
import { coverage } from './freshness.ts';
import { interestCategoryId } from './monthfigures.ts';
import { type DB, tx, getSetting, setSetting } from './db.ts';
import { incomeMonth } from './paycycle.ts';
import { ValidationError, assertPence } from './money.ts';
import { addDays, addMonths, daysBetween, daysInMonth, isIsoDate, monthOf, onDay, todayIso } from './dates.ts';
import { lastWorkingDay } from './calendar.ts';
import { createTransaction, deleteTransaction, normaliseMerchant, simpleToPostings, isLiability } from './ledger.ts';
import { listShares, shareCycles } from './shares.ts';
import { syncBillShares, dropBillShare } from './owed.ts';

export type RecurringType = 'bill' | 'subscription' | 'income' | 'saving';
export type Frequency = 'weekly' | 'fortnightly' | 'four_weekly' | 'monthly' | 'quarterly' | 'annually';
export const FREQUENCIES: Frequency[] = ['weekly', 'fortnightly', 'four_weekly', 'monthly', 'quarterly', 'annually'];

const DAY_STEP: Partial<Record<Frequency, number>> = { weekly: 7, fortnightly: 14, four_weekly: 28 };
const MONTH_STEP: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, annually: 12 };

/** Overdue: not paid or skipped this many days after its due date (direct debits can take a day or two to show). */
const GRACE_DAYS = 3;
/** How long an overdue payment still counts as still to pay; older ones are taken as missed. */
export const STILL_TO_PAY_DAYS = 31;
/** How far either side of the due date a payment can land and still be matched. */
const MATCH_BEFORE = 5;
const MATCH_AFTER = 7;

export interface RecurringRow {
  id: number;
  name: string;
  type: RecurringType;
  amount: number;
  variable: number;
  frequency: Frequency;
  start_date: string;
  schedule: 'fixed' | 'last_working_day';
  end_date: string | null;
  contract_end: string | null;
  to_cancel: number;
  account_id: number;
  category_id: number | null;
  transfer_account_id: number | null;
  match_pattern: string | null;
  notes: string | null;
  active: number;
}

// ---------------------------------------------------------------------------
// Schedules

/** All due dates between from and to (inclusive). */
export function dueDates(r: Pick<RecurringRow, 'frequency' | 'start_date' | 'schedule' | 'end_date'>, from: string, to: string): string[] {
  const out: string[] = [];
  const end = r.end_date && r.end_date < to ? r.end_date : to;
  if (end < r.start_date) return out;
  const dayStep = DAY_STEP[r.frequency];
  if (dayStep) {
    let k = Math.max(0, Math.floor(daysBetween(r.start_date, from) / dayStep));
    for (let d = addDays(r.start_date, k * dayStep); d <= end; d = addDays(r.start_date, ++k * dayStep)) {
      if (d >= from) out.push(d);
    }
    return out;
  }
  const step = MONTH_STEP[r.frequency]!;
  const startMonth = monthOf(r.start_date);
  const startDay = Number(r.start_date.slice(8, 10));
  const monthsFrom = monthDiff(startMonth, monthOf(from));
  let k = Math.max(0, Math.floor(monthsFrom / step) - 1);
  for (;;) {
    const m = addMonths(startMonth, k * step);
    const d = dateInMonth(r, m);
    if (d > end) break;
    // "Last working day" starts in the start date's month, even if that day is earlier than the date picked.
    const started = r.schedule === 'last_working_day' ? monthOf(d) >= startMonth : d >= r.start_date;
    if (d >= from && started) out.push(d);
    k++;
  }
  return out;
}

/** A monthly-style item's date in a month: its day of the month (short months use their last day), or the last working day. */
export function dateInMonth(r: Pick<RecurringRow, 'start_date' | 'schedule'>, month: string): string {
  return r.schedule === 'last_working_day' ? lastWorkingDay(month) : onDay(month, Number(r.start_date.slice(8, 10)));
}

function monthDiff(a: string, b: string): number {
  const [ay, am] = a.split('-').map(Number);
  const [by, bm] = b.split('-').map(Number);
  return (by - ay) * 12 + (bm - am);
}

/** A one-off item (e.g. an expected bonus) is stored as yearly with the same start and end date. */
export function isOneOff(r: { frequency: string; start_date: string; end_date: string | null }): boolean {
  return r.frequency === 'annually' && r.end_date === r.start_date;
}

/** What a payment costs per month on average (annual £120 → £10/month). */
export function monthlyEquivalent(amount: number, frequency: Frequency): number {
  const perYear = { weekly: 52, fortnightly: 26, four_weekly: 13, monthly: 12, quarterly: 4, annually: 1 }[frequency];
  return Math.round((amount * perYear) / 12);
}

/** Month a payment counts towards: its due month, or for income the month the pay module says (see incomeMonth). */
function incomePeriod(db: DB, r: RecurringRow, due: string): string {
  return r.type === 'income' ? incomeMonth(db, due, { recurringId: r.id, categoryIds: [r.category_id] }) : monthOf(due);
}

// ---------------------------------------------------------------------------
// CRUD

export interface RecurringInput {
  name: string;
  type: RecurringType;
  amount: number;
  variable?: boolean;
  frequency: Frequency;
  startDate: string;
  schedule?: 'fixed' | 'last_working_day';
  endDate?: string | null;
  /** When the contract ends (bills and subscriptions). Left out on update: kept as it is. */
  contractEnd?: string | null;
  accountId: number;
  categoryId?: number | null;
  transferAccountId?: number | null;
  matchPattern?: string | null;
  notes?: string | null;
  active?: boolean;
}

function validate(db: DB, i: RecurringInput) {
  if (typeof i.name !== 'string' || !i.name.trim()) throw new ValidationError('Name is required');
  if (!['bill', 'subscription', 'income', 'saving'].includes(i.type)) throw new ValidationError('Unknown type');
  const amount = assertPence(i.amount, 'Amount');
  if (amount <= 0) throw new ValidationError('Amount must be more than £0');
  if (!FREQUENCIES.includes(i.frequency)) throw new ValidationError('Unknown frequency');
  if (!isIsoDate(i.startDate)) throw new ValidationError('Choose the first or next due date');
  if (i.endDate && (!isIsoDate(i.endDate) || i.endDate < i.startDate)) throw new ValidationError('End date must be after the start date');
  if (i.contractEnd && !isIsoDate(i.contractEnd)) throw new ValidationError('Choose the date the contract ends');
  if (i.contractEnd && i.type !== 'bill' && i.type !== 'subscription') throw new ValidationError('Only bills and subscriptions have a contract end date');
  if (i.schedule === 'last_working_day' && i.frequency !== 'monthly') throw new ValidationError('"Last working day" only works for monthly payments');
  const acc = db.prepare('SELECT id FROM accounts WHERE id = ?').get(i.accountId);
  if (!acc) throw new ValidationError('Choose an account');
  if (i.type === 'saving') {
    if (!i.transferAccountId || i.transferAccountId === i.accountId) throw new ValidationError('Choose the savings or investment account the money goes to');
    if (i.categoryId) throw new ValidationError('Savings are transfers, so they have no category');
  } else if (i.categoryId) {
    const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(i.categoryId) as { kind: string } | undefined;
    if (!cat) throw new ValidationError('Category not found');
    if ((i.type === 'income') !== (cat.kind === 'income')) throw new ValidationError(i.type === 'income' ? 'Choose an income category' : 'Choose a spending category');
  }
}

export function createRecurring(db: DB, i: RecurringInput): number {
  validate(db, i);
  const id = tx(db, () => {
    const res = db.prepare(
      `INSERT INTO recurring (name, type, amount, variable, frequency, start_date, schedule, end_date, contract_end, account_id, category_id, transfer_account_id, match_pattern, notes, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      i.name.trim(), i.type, i.amount, i.variable ? 1 : 0, i.frequency, i.startDate, i.schedule ?? 'fixed', i.endDate ?? null, i.contractEnd || null,
      i.accountId, i.type === 'saving' ? null : i.categoryId ?? null, i.type === 'saving' ? i.transferAccountId ?? null : null,
      i.matchPattern?.trim() || null, i.notes?.trim() || null, i.active === false ? 0 : 1,
    );
    const rid = Number(res.lastInsertRowid);
    db.prepare('INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, ?, ?, 0)').run(rid, i.startDate, i.amount);
    return rid;
  });
  autoMatch(db, id);
  return id;
}

export function updateRecurring(db: DB, id: number, i: RecurringInput) {
  validate(db, i);
  const old = db.prepare('SELECT * FROM recurring WHERE id = ?').get(id) as RecurringRow | undefined;
  if (!old) throw new ValidationError('Not found');
  tx(db, () => {
    db.prepare(
      `UPDATE recurring SET name = ?, type = ?, amount = ?, variable = ?, frequency = ?, start_date = ?, schedule = ?, end_date = ?, contract_end = ?, account_id = ?,
         category_id = ?, transfer_account_id = ?, match_pattern = ?, notes = ?, active = ? WHERE id = ?`,
    ).run(
      i.name.trim(), i.type, i.amount, i.variable ? 1 : 0, i.frequency, i.startDate, i.schedule ?? 'fixed', i.endDate ?? null,
      i.type === 'saving' || i.type === 'income' ? null : i.contractEnd === undefined ? old.contract_end : i.contractEnd || null, i.accountId,
      i.type === 'saving' ? null : i.categoryId ?? null, i.type === 'saving' ? i.transferAccountId ?? null : null,
      i.matchPattern?.trim() || null, i.notes?.trim() || null, i.active === false ? 0 : 1, id,
    );
    if (old.amount !== i.amount) {
      db.prepare('INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, ?, ?, 0)').run(id, todayIso(), i.amount);
    }
    // Schedule or matching rules changed: drop automatic matches and match again.
    if (old.start_date !== i.startDate || old.frequency !== i.frequency || old.schedule !== (i.schedule ?? 'fixed') ||
        old.account_id !== i.accountId || (old.match_pattern ?? '') !== (i.matchPattern?.trim() ?? '')) {
      const matched = db.prepare("SELECT due_date FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND transaction_id IS NOT NULL").all(id) as { due_date: string }[];
      for (const p of matched) writePayment(db, id, p.due_date, { status: 'unpaid' });
    }
  });
  autoMatch(db, id);
}

/** The subscriptions review: tick one to cancel, or mark it cancelled (stops it; history is kept). */
export function reviewRecurring(db: DB, id: number, body: { toCancel?: unknown; cancelled?: unknown }) {
  const r = db.prepare('SELECT type FROM recurring WHERE id = ?').get(id) as { type: string } | undefined;
  if (!r) throw new ValidationError('Not found');
  if (body.cancelled === true) db.prepare('UPDATE recurring SET active = 0, to_cancel = 0 WHERE id = ?').run(id);
  else if (typeof body.toCancel === 'boolean') db.prepare('UPDATE recurring SET to_cancel = ? WHERE id = ?').run(body.toCancel ? 1 : 0, id);
  else throw new ValidationError('Nothing to change');
}

export function deleteRecurring(db: DB, id: number) {
  // What people sharing it still owe goes; anything they've paid back stays owed on that payment.
  tx(db, () => {
    for (const sh of listShares(db, id)) dropBillShare(db, sh.id);
    db.prepare('DELETE FROM recurring WHERE id = ?').run(id);
  });
}

// ---------------------------------------------------------------------------
// Matching

interface Candidate { id: number; date: string; amount: number; description: string; merchant: string }

function matchesPattern(r: RecurringRow, c: Candidate): boolean {
  const pattern = (r.match_pattern || r.name).toLowerCase().trim();
  if (!pattern) return true;
  const desc = c.description.toLowerCase();
  const norm = normaliseMerchant(pattern).toLowerCase();
  return desc.includes(pattern) || (norm !== '' && c.merchant.toLowerCase().includes(norm));
}

/** Matching's rule for whose payment it is: the item's name (or match text). A saving with no match text takes any transfer between its accounts. */
function isItsPayment(r: RecurringRow, c: Candidate): boolean {
  return (r.type === 'saving' && !r.match_pattern) || matchesPattern(r, c);
}

/**
 * Matching's rule for the amount: a fixed-price item must be roughly the expected amount (allows for price
 * changes up to +/-50%). Pay can be much higher than usual when a bonus is included, so income has no upper limit.
 */
function fitsAmount(r: RecurringRow, c: Candidate, expected: number): boolean {
  return !!r.variable || (r.type === 'income'
    ? c.amount >= expected * 0.5
    : Math.abs(c.amount - expected) <= Math.max(expected * 0.5, 100));
}

/**
 * Payments of the item's kind on its account (a saving: transfers between its two accounts), before
 * the name rule is applied.
 * - `due`: only those near that due date and not linked to any item yet (matching).
 * - no `due`: any date, leaving out only those linked to another item (history).
 * - `anyAccount`: paid from any account, or from none (a debt repaid in cash or in kind).
 */
function candidates(db: DB, r: RecurringRow, o: { due?: string; anyAccount?: boolean } = {}): Candidate[] {
  const [from, to] = o.due ? [addDays(o.due, -MATCH_BEFORE), addDays(o.due, MATCH_AFTER)] : ['0000-01-01', '9999-12-31'];
  const free = o.due ? `NOT ${paidAPayment()}`
    : `NOT EXISTS (SELECT 1 FROM recurring_payments rp WHERE rp.transaction_id = t.id AND rp.recurring_id <> ${Number(r.id)})`;
  const any = o.anyAccount ? 1 : 0;
  if (r.type === 'saving') {
    return db.prepare(
      `SELECT t.id, t.date, t.description, t.merchant, pin.amount AS amount
       FROM transactions t JOIN postings pin ON pin.transaction_id = t.id AND pin.account_id = ? AND pin.amount > 0
       WHERE t.kind = 'transfer' AND t.date BETWEEN ? AND ? AND ${free}
         AND (? OR EXISTS (SELECT 1 FROM postings pout WHERE pout.transaction_id = t.id AND pout.account_id = ? AND pout.amount < 0))`,
    ).all(r.transfer_account_id, from, to, any, r.account_id) as unknown as Candidate[];
  }
  const kind = r.type === 'income' ? 'income' : 'expense';
  const sign = r.type === 'income' ? '> 0' : '< 0';
  return db.prepare(
    `SELECT t.id, t.date, t.description, t.merchant, ABS(SUM(p.amount)) AS amount
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind = ? AND (p.account_id = ? OR ?) AND p.amount ${sign} AND t.date BETWEEN ? AND ? AND ${free}
     GROUP BY t.id`,
  ).all(kind, r.account_id, any, from, to) as unknown as Candidate[];
}

/**
 * Spending in a month that was really one of today's bills or subscriptions but was never linked to it
 * (usually because the bill was set up later). Matched by name, or by category and a similar amount.
 * Used to keep bills out of a day-to-day spending average, so they aren't counted twice.
 */
export function unlinkedBillSpending(db: DB, month: string): number {
  const bills = db.prepare("SELECT * FROM recurring WHERE active = 1 AND type IN ('bill','subscription')").all() as unknown as RecurringRow[];
  if (!bills.length) return 0;
  const rows = db.prepare(
    `SELECT t.id, t.date, t.description, IFNULL(t.merchant, '') AS merchant, -SUM(p.amount) AS spent, MAX(p.category_id) AS category_id
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     WHERE t.kind = 'expense' AND t.period = ? AND NOT ${paidAPayment()}
     GROUP BY t.id HAVING spent > 0`,
  ).all(month).map((x: any) => ({ ...x, amount: x.spent })) as unknown as (Candidate & { category_id: number | null })[];
  let n = 0;
  for (const c of rows) {
    const hit = bills.some((r) => {
      const expected = r.amount;
      const near = Math.abs(c.amount - expected) <= Math.max(expected * 0.1, 100);
      return (matchesPattern(r, c) && (r.variable || Math.abs(c.amount - expected) <= Math.max(expected * 0.5, 100)))
        || (r.category_id != null && c.category_id === r.category_id && near);
    });
    if (hit) n += c.amount;
  }
  return n;
}

/**
 * Link due dates to real transactions. Runs after imports and edits, and
 * whenever bills are viewed. Also keeps the expected amount in line with
 * what you actually paid most recently, so price rises are picked up.
 */
export function autoMatch(db: DB, onlyId?: number, today = todayIso()) {
  const items = (onlyId
    ? db.prepare('SELECT * FROM recurring WHERE id = ? AND active = 1').all(onlyId)
    : db.prepare('SELECT * FROM recurring WHERE active = 1').all()) as unknown as RecurringRow[];
  for (const r of items) {
    tx(db, () => {
      // dueDates() enforces the start itself; look back a month so a last-working-day date before the picked day is included.
      const earliest = addDays(r.start_date, -31);
      const from = earliest > addDays(today, -400) ? earliest : addDays(today, -400);
      const rows = db.prepare('SELECT due_date, status, transaction_id FROM recurring_payments WHERE recurring_id = ?').all(r.id) as { due_date: string; status: string; transaction_id: number | null }[];
      const done = new Set(rows.map((x) => x.due_date));
      // Marked paid by hand, with no transaction: link the matching one once it's imported, so it isn't
      // counted twice (once as a paid bill, again as everyday spending).
      const handMarked = new Set(rows.filter((x) => x.status === 'paid' && x.transaction_id == null).map((x) => x.due_date));
      for (const due of dueDates(r, from, addDays(today, MATCH_BEFORE))) {
        if (done.has(due) && !handMarked.has(due)) continue;
        const expected = expectedAmount(db, r.id, due) ?? r.amount;
        const list = candidates(db, r, { due })
          .filter((c) => isItsPayment(r, c) && fitsAmount(r, c, expected))
          .sort((a, b) => Math.abs(daysBetween(due, a.date)) - Math.abs(daysBetween(due, b.date)) || Math.abs(a.amount - expected) - Math.abs(b.amount - expected));
        const best = list[0];
        if (!best && !handMarked.has(due)) continue;
        if (handMarked.has(due)) {
          // Marked paid by hand: link it, even if it was paid from another account than the bill is set up on,
          // as long as the name and the exact amount match.
          const r0 = db.prepare('SELECT amount FROM recurring_payments WHERE recurring_id = ? AND due_date = ?').get(r.id, due) as { amount: number | null };
          const exact = (best && best.amount === (r0.amount ?? expected)) ? best
            : candidates(db, r, { due, anyAccount: true }).filter((c) => matchesPattern(r, c) && c.amount === (r0.amount ?? expected))
              .sort((a, b) => Math.abs(daysBetween(due, a.date)) - Math.abs(daysBetween(due, b.date)))[0];
          if (!exact) continue;
          writePayment(db, r.id, due, { status: 'paid', transactionId: exact.id, amount: exact.amount, paidDate: exact.date });
          continue;
        }
        writePayment(db, r.id, due, { status: 'paid', transactionId: best!.id, amount: best!.amount, paidDate: best!.date });
      }
      syncAmountFromPayments(db, r);
      syncBillShares(db, r.id);
    });
  }
}

/**
 * A repayment on a purchase confirmed in Can I afford it?: once it's paid, the interest and fees in it
 * (from the agreement's schedule) are recorded as spending on the debt, the way a card statement shows
 * interest. So the debt goes down by exactly the part that repays it, and the interest counts once.
 */
function recordPlanInterest(db: DB, recurringId: number, due: string, date: string) {
  const plans = db.prepare(
    "SELECT id, name, debt_account_id, schedule, created_ids FROM purchase_plans WHERE status = 'bought' AND schedule IS NOT NULL AND debt_account_id IS NOT NULL",
  ).all() as { id: number; name: string; debt_account_id: number; schedule: string; created_ids: string | null }[];
  for (const p of plans) {
    const row = (JSON.parse(p.schedule) as { recurringId: number | null; date: string; interest: number; fees: number }[])
      .find((x) => x.recurringId === recurringId && x.date === due);
    if (!row || row.interest + row.fees <= 0) continue;
    const created = p.created_ids ? JSON.parse(p.created_ids) : {};
    const key = `${recurringId}:${due}`;
    created.interest = created.interest ?? {};
    if (created.interest[key] && db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(created.interest[key])) continue;
    const cat = interestCategoryId(db);
    created.interest[key] = createTransaction(db, simpleToPostings({
      kind: 'expense', date, description: `Interest and fees: ${p.name}`, accountId: p.debt_account_id, categoryId: cat, amount: row.interest + row.fees,
    } as any), { matchBills: false }); // interest the app splits out never ticks off a bill
    db.prepare('UPDATE purchase_plans SET created_ids = ? WHERE id = ?').run(JSON.stringify(created), p.id);
  }
}

/** Expected amount on a date, from the amount history. */
function expectedAmount(db: DB, recurringId: number, date: string): number | null {
  const row = db.prepare('SELECT amount FROM recurring_amounts WHERE recurring_id = ? AND effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1')
    .get(recurringId, date) as { amount: number } | undefined;
  return row?.amount ?? null;
}

/** When the latest real payment differs from the expected amount, the price has changed. */
function syncAmountFromPayments(db: DB, r: RecurringRow) {
  if (r.variable || isOneOff(r)) return;
  const recent = db.prepare("SELECT due_date, amount FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND amount IS NOT NULL ORDER BY due_date DESC LIMIT 2")
    .all(r.id) as { due_date: string; amount: number }[];
  const latest = recent[0];
  if (!latest) return;
  const current = (db.prepare('SELECT amount FROM recurring WHERE id = ?').get(r.id) as { amount: number }).amount;
  if (latest.amount === current) return;
  // Pay: one bigger month is a bonus, not a pay rise. Only a change seen twice in a row is a new salary.
  if (r.type === 'income' && (recent.length < 2 || recent[1].amount !== latest.amount)) return;
  db.prepare('UPDATE recurring SET amount = ? WHERE id = ?').run(latest.amount, r.id);
  db.prepare('INSERT INTO recurring_amounts (recurring_id, effective_date, amount, detected) VALUES (?, ?, ?, 1)').run(r.id, latest.due_date, latest.amount);
}

/** Price changes worked out from the payments actually made (fixed-price items only). */
export function priceChanges(db: DB, r: RecurringRow) {
  if (r.variable || r.type === 'income') return [];
  const pays = db.prepare("SELECT due_date, amount FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND amount IS NOT NULL ORDER BY due_date")
    .all(r.id) as { due_date: string; amount: number }[];
  const out: { date: string; from: number; to: number }[] = [];
  for (let i = 1; i < pays.length; i++) {
    if (pays[i].amount !== pays[i - 1].amount) out.push({ date: pays[i].due_date, from: pays[i - 1].amount, to: pays[i].amount });
  }
  return out;
}

/** Income payments that were more than expected (bonuses, overtime). */
export function incomeExtras(db: DB, r: RecurringRow) {
  if (r.type !== 'income') return [];
  const pays = db.prepare("SELECT due_date, amount, paid_date FROM recurring_payments WHERE recurring_id = ? AND status = 'paid' AND amount IS NOT NULL ORDER BY due_date DESC")
    .all(r.id) as { due_date: string; amount: number; paid_date: string | null }[];
  return pays
    .map((p) => ({ date: p.paid_date ?? p.due_date, expected: expectedAmount(db, r.id, p.due_date) ?? r.amount, amount: p.amount }))
    .filter((p) => p.amount > p.expected)
    .map((p) => ({ ...p, extra: p.amount - p.expected }));
}

// ---------------------------------------------------------------------------
// Manual status changes

export interface PaymentInput {
  dueDate: string;
  status: 'paid' | 'skipped' | 'unpaid';
  /** Link to an existing transaction. */
  transactionId?: number | null;
  /** Or record a new transaction now (date defaults to the due date). */
  record?: { date?: string; amount?: number } | null;
}

export function setPayment(db: DB, recurringId: number, i: PaymentInput) {
  const r = db.prepare('SELECT * FROM recurring WHERE id = ?').get(recurringId) as RecurringRow | undefined;
  if (!r) throw new ValidationError('Not found');
  if (!isIsoDate(i.dueDate)) throw new ValidationError('Invalid due date');
  if (i.status !== 'paid') { markPayment(db, recurringId, i.dueDate, { status: i.status }); return; }
  tx(db, () => {
    let txnId: number | null = null;
    let amount = r.amount;
    let paidDate = i.dueDate;
    if (i.transactionId) {
      const t = db.prepare('SELECT t.id, t.date, ABS(SUM(p.amount)) AS amount FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE t.id = ? AND p.account_id = ? GROUP BY t.id')
        .get(i.transactionId, r.account_id) as { id: number; date: string; amount: number } | undefined;
      if (!t) throw new ValidationError('That transaction is not on the account this payment comes from');
      const taken = db.prepare('SELECT 1 FROM recurring_payments WHERE transaction_id = ? AND NOT (recurring_id = ? AND due_date = ?)').get(t.id, recurringId, i.dueDate);
      if (taken) throw new ValidationError('That transaction is already linked to another payment');
      txnId = t.id; amount = t.amount; paidDate = t.date;
    } else if (i.record) {
      amount = i.record.amount ?? r.amount;
      paidDate = i.record.date ?? i.dueDate;
      if (!isIsoDate(paidDate)) throw new ValidationError('Invalid date');
      const base = { date: paidDate, description: r.name, accountId: r.account_id, amount };
      const input = simpleToPostings(
        r.type === 'saving' ? { ...base, kind: 'transfer', toAccountId: r.transfer_account_id }
          : r.type === 'income' ? { ...base, kind: 'income', categoryId: r.category_id }
          : { ...base, kind: 'expense', categoryId: r.category_id },
      );
      // Its category is the bill's, so that's what "Why this category?" says.
      const origin = { source: 'bill' as const, basis: { recurringId: r.id, name: r.name } };
      txnId = createTransaction(db, { ...input, postings: input.postings.map((p) => ({ ...p, origin })) }, { matchBills: false }); // linked to this bill just below
    }
    markPayment(db, recurringId, i.dueDate, { status: 'paid', transactionId: txnId, amount, paidDate });
  });
}

// ---------------------------------------------------------------------------
// Payments. This is the only module that writes a payment's state (docs/specs/bills-paid.md), so
// every change does the same follow-on work whoever asks: Bills, bill matching, a repayment paid
// outside your accounts, a merged card payment or a deleted transaction.

export type PaymentState =
  | { status: 'unpaid' }
  | { status: 'skipped' }
  | { status: 'paid'; transactionId: number | null; amount: number; paidDate: string };

/**
 * Mark a payment paid, skipped or unpaid. Paid splits out a finance purchase's interest and follows a
 * price change; anything else removes that interest. People sharing the bill owe their share of what's paid.
 */
export function markPayment(db: DB, recurringId: number, due: string, state: PaymentState) {
  tx(db, () => {
    writePayment(db, recurringId, due, state);
    const r = db.prepare('SELECT * FROM recurring WHERE id = ?').get(recurringId) as RecurringRow | undefined;
    if (r && state.status === 'paid') syncAmountFromPayments(db, r);
    syncBillShares(db, recurringId);
  });
}

/** The payments a transaction paid, before it's deleted: they become unpaid. */
export function unpayLinked(db: DB, transactionId: number) {
  const rows = db.prepare('SELECT recurring_id, due_date FROM recurring_payments WHERE transaction_id = ?').all(transactionId) as { recurring_id: number; due_date: string }[];
  for (const p of rows) markPayment(db, p.recurring_id, p.due_date, { status: 'unpaid' });
}

/** A transaction that paid something has been changed (a repayment paid outside your accounts): its payments follow. */
export function repaidAs(db: DB, transactionId: number, amount: number, paidDate: string) {
  const rows = db.prepare('SELECT recurring_id, due_date FROM recurring_payments WHERE transaction_id = ?').all(transactionId) as { recurring_id: number; due_date: string }[];
  for (const p of rows) markPayment(db, p.recurring_id, p.due_date, { status: 'paid', transactionId, amount, paidDate });
}

/**
 * Two copies of one payment become one: what the dropped copy paid is paid by the kept one instead.
 * If the kept one already pays something, the dropped copy's payments become unpaid.
 */
export function movePayments(db: DB, fromTransactionId: number, toTransactionId: number) {
  tx(db, () => {
    const rows = db.prepare('SELECT id, recurring_id, due_date FROM recurring_payments WHERE transaction_id = ?').all(fromTransactionId) as { id: number; recurring_id: number; due_date: string }[];
    for (const p of rows) {
      if (db.prepare('SELECT 1 FROM recurring_payments WHERE transaction_id = ?').get(toTransactionId)) {
        markPayment(db, p.recurring_id, p.due_date, { status: 'unpaid' });
      } else {
        db.prepare('UPDATE recurring_payments SET transaction_id = ? WHERE id = ?').run(toTransactionId, p.id);
        syncBillShares(db, p.recurring_id);
      }
    }
  });
}

/** Write one payment's state, with a finance purchase's interest. Callers sync the bill afterwards. */
function writePayment(db: DB, recurringId: number, due: string, state: PaymentState) {
  removePlanInterest(db, recurringId, due);
  db.prepare('DELETE FROM recurring_payments WHERE recurring_id = ? AND due_date = ?').run(recurringId, due);
  if (state.status === 'unpaid') return;
  if (state.status === 'skipped') {
    db.prepare("INSERT INTO recurring_payments (recurring_id, due_date, status) VALUES (?, ?, 'skipped')").run(recurringId, due);
    return;
  }
  db.prepare("INSERT INTO recurring_payments (recurring_id, due_date, status, transaction_id, amount, paid_date) VALUES (?, ?, 'paid', ?, ?, ?)")
    .run(recurringId, due, state.transactionId, state.amount, state.paidDate);
  recordPlanInterest(db, recurringId, due, state.paidDate);
}

/**
 * Once, after updating: repayments paid outside your accounts (cash, someone else paid) used to skip
 * splitting out a finance purchase's interest, so the debt ended in credit by it. Adds what's missing,
 * dated when each was paid. Returns how many were repaired.
 */
export function repairOutsideInterest(db: DB): number {
  if (getSetting(db, 'outside_interest_repaired', '') === '1') return 0;
  return tx(db, () => {
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description LIKE 'Interest and fees:%'").get() as { n: number }).n;
    const before = count();
    const paid = db.prepare(
      `SELECT rp.recurring_id, rp.due_date, rp.paid_date FROM recurring_payments rp JOIN transactions t ON t.id = rp.transaction_id
       WHERE rp.status = 'paid' AND t.paid_outside IS NOT NULL`,
    ).all() as { recurring_id: number; due_date: string; paid_date: string | null }[];
    for (const p of paid) recordPlanInterest(db, p.recurring_id, p.due_date, p.paid_date ?? p.due_date);
    setSetting(db, 'outside_interest_repaired', '1');
    return count() - before;
  });
}

/** Undo `recordPlanInterest` for one payment: it's no longer paid (or is about to be paid again). */
function removePlanInterest(db: DB, recurringId: number, due: string) {
  const key = `${recurringId}:${due}`;
  const plans = db.prepare("SELECT id, created_ids FROM purchase_plans WHERE created_ids LIKE ?").all(`%"${key}"%`) as { id: number; created_ids: string }[];
  for (const p of plans) {
    const created = JSON.parse(p.created_ids);
    const txnId = created.interest?.[key];
    if (txnId == null) continue;
    delete created.interest[key];
    db.prepare('UPDATE purchase_plans SET created_ids = ? WHERE id = ?').run(JSON.stringify(created), p.id);
    if (db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(txnId)) deleteTransaction(db, txnId);
  }
}

// ---------------------------------------------------------------------------
// Views

export type OccurrenceStatus = 'paid' | 'skipped' | 'upcoming' | 'due' | 'overdue';

export interface Occurrence {
  recurringId: number;
  name: string;
  type: RecurringType;
  dueDate: string;
  period: string;
  expected: number;
  status: OccurrenceStatus;
  paidAmount: number | null;
  paidDate: string | null;
  transactionId: number | null;
  accountName: string;
  categoryColour: string | null;
  categoryIcon: string | null;
  /** A regular payment towards a card or loan (a 'saving' item paying a debt account). */
  isDebt: boolean;
  accountId: number;
  /**
   * The last date the account's imported statements cover (null when you don't import into it).
   * A payment due after this can't have been seen yet: it's "not yet seen", never overdue.
   */
  seenTo: string | null;
}

/**
 * Upcoming before its date; due for a few days after; then overdue. For an account you import into,
 * overdue waits until a statement covers those few days: until then Coil can't know whether it went out.
 */
function statusFor(due: string, today: string, seenTo: string | null): OccurrenceStatus {
  if (due > today) return 'upcoming';
  if (daysBetween(due, today) <= GRACE_DAYS) return 'due';
  return seenTo != null && seenTo < addDays(due, GRACE_DAYS) ? 'due' : 'overdue';
}

/** True when a payment that isn't marked paid falls after the account's last statement: Coil can't have seen it yet. */
export function notYetSeen(o: Pick<Occurrence, 'status' | 'dueDate' | 'seenTo'>): boolean {
  return o.status !== 'paid' && o.status !== 'skipped' && o.seenTo != null && o.seenTo < o.dueDate;
}

/** Every due date in [from, to] across active items, with its status. */
export function occurrences(db: DB, from: string, to: string, today = todayIso()): Occurrence[] {
  const items = db.prepare(
    `SELECT r.*, a.name AS account_name, c.colour AS category_colour, c.icon AS category_icon, ta.type AS transfer_type
     FROM recurring r JOIN accounts a ON a.id = r.account_id LEFT JOIN categories c ON c.id = r.category_id
     LEFT JOIN accounts ta ON ta.id = r.transfer_account_id
     WHERE r.active = 1`,
  ).all() as any[];
  const seen = coverage(db);
  const out: Occurrence[] = [];
  for (const r of items) {
    const seenTo = seen.get(r.account_id) ?? null;
    const pays = new Map((db.prepare('SELECT * FROM recurring_payments WHERE recurring_id = ? AND due_date BETWEEN ? AND ?').all(r.id, from, to) as any[]).map((p) => [p.due_date, p]));
    for (const due of dueDates(r, from, to)) {
      const p = pays.get(due);
      out.push({
        recurringId: r.id,
        name: r.name,
        type: r.type,
        dueDate: due,
        period: incomePeriod(db, r, due),
        expected: expectedAmount(db, r.id, due) ?? r.amount,
        status: p ? p.status : statusFor(due, today, seenTo),
        paidAmount: p?.amount ?? null,
        paidDate: p?.paid_date ?? null,
        transactionId: p?.transaction_id ?? null,
        accountName: r.account_name,
        categoryColour: r.category_colour,
        categoryIcon: r.category_icon,
        isDebt: r.type === 'saving' && !!r.transfer_type && isLiability(r.transfer_type),
        accountId: r.account_id,
        seenTo,
      });
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name));
}

/**
 * Still to pay (see GLOSSARY.md): payments not paid or skipped from today up to `to`, plus overdue ones
 * from the last STILL_TO_PAY_DAYS days. Income whose date has passed counts as arrived. Every screen
 * that forecasts or lists what's due asks this.
 */
export function stillToPay(db: DB, to: string, today = todayIso()): Occurrence[] {
  return occurrences(db, addDays(today, -STILL_TO_PAY_DAYS), to, today)
    .filter((o) => o.status !== 'paid' && o.status !== 'skipped' && !(o.type === 'income' && o.dueDate < today));
}

/**
 * SQL condition: the transaction whose id is `txn` paid a payment in Bills and income (of one of `types`, if given).
 * The one test for "is this a bill payment?", so spending linked to a bill is never counted twice.
 */
export function paidAPayment(txn = 't.id', types?: RecurringType[]): string {
  return types
    ? `EXISTS (SELECT 1 FROM recurring_payments bp JOIN recurring br ON br.id = bp.recurring_id WHERE bp.transaction_id = ${txn} AND br.type IN (${types.map((x) => `'${x}'`).join(',')}))`
    : `EXISTS (SELECT 1 FROM recurring_payments bp WHERE bp.transaction_id = ${txn})`;
}

/** Expected amount of a payment on a date, from the price history (the item's amount if it has none). */
export function expectedOn(db: DB, r: { id: number; amount: number }, date: string): number {
  return expectedAmount(db, r.id, date) ?? r.amount;
}

/** How long before a contract ends we remind you: time to compare deals or ask for a better price. */
export const CONTRACT_NOTICE_DAYS = 30;

/** Active bills and subscriptions whose contract ends within the notice period (or ended in the last week). */
export function contractsEnding(db: DB, today = todayIso()) {
  return (db.prepare(
    `SELECT id, name, amount, frequency, contract_end FROM recurring
     WHERE active = 1 AND type IN ('bill','subscription') AND contract_end IS NOT NULL AND contract_end BETWEEN ? AND ?
     ORDER BY contract_end, name`,
  ).all(addDays(today, -7), addDays(today, CONTRACT_NOTICE_DAYS)) as { id: number; name: string; amount: number; frequency: Frequency; contract_end: string }[])
    .map((r) => ({ id: r.id, name: r.name, amount: r.amount, frequency: r.frequency, contractEnd: r.contract_end, days: daysBetween(today, r.contract_end) }));
}

/** Most payments a bill's history lists. */
const HISTORY_LIMIT = 24;

export interface HistoryEntry {
  /** The due date it paid, or null for a payment that isn't linked to one. */
  dueDate: string | null;
  status: 'paid' | 'skipped';
  amount: number | null;
  paidDate: string | null;
  transactionId: number | null;
  description: string | null;
}

/**
 * An item's history: the due dates linked to it or marked paid or skipped by hand, plus every payment
 * matching's rule says is its own, at any date (paid before you added it, or after you archived it), newest
 * first. A debt lists every repayment into it, from any account and of any amount, as Accounts does.
 * An item whose amount varies lists only its linked payments: with no amount to check, its name can't tell
 * its payments from others of the same name (several Apple subscriptions, say). Payments linked to another
 * item belong to that item. Showing them changes nothing else.
 */
function history(db: DB, r: RecurringRow, isDebt: boolean): HistoryEntry[] {
  const linked = (db.prepare(
    `SELECT rp.due_date, rp.status, rp.amount, rp.paid_date, rp.transaction_id, t.description
     FROM recurring_payments rp LEFT JOIN transactions t ON t.id = rp.transaction_id
     WHERE rp.recurring_id = ? ORDER BY rp.due_date DESC`,
  ).all(r.id) as any[]).map((h): HistoryEntry => ({ dueDate: h.due_date, status: h.status, amount: h.amount, paidDate: h.paid_date, transactionId: h.transaction_id, description: h.description }));
  const own = new Set(linked.map((h) => h.transactionId));
  const unlinked = (r.variable && !isDebt ? [] : candidates(db, r, { anyAccount: isDebt }))
    .filter((c) => !own.has(c.id) && isItsPayment(r, c) && (isDebt || fitsAmount(r, c, expectedOn(db, r, c.date))))
    .map((c): HistoryEntry => ({ dueDate: null, status: 'paid', amount: c.amount, paidDate: c.date, transactionId: c.id, description: c.description }));
  const on = (h: HistoryEntry) => h.paidDate ?? h.dueDate!;
  return [...linked, ...unlinked].sort((a, b) => on(b).localeCompare(on(a)) || (b.transactionId ?? 0) - (a.transactionId ?? 0)).slice(0, HISTORY_LIMIT);
}

export function listRecurring(db: DB) {
  const today = todayIso();
  const rows = db.prepare(
    `SELECT r.*, a.name AS account_name, ta.name AS transfer_account_name, ta.type AS transfer_account_type, c.name AS category_name, c.colour AS category_colour, c.icon AS category_icon
     FROM recurring r JOIN accounts a ON a.id = r.account_id
     LEFT JOIN accounts ta ON ta.id = r.transfer_account_id LEFT JOIN categories c ON c.id = r.category_id
     ORDER BY r.active DESC, r.type, r.name`,
  ).all() as any[];
  const allOcc = occurrences(db, addDays(today, -STILL_TO_PAY_DAYS), addDays(today, 400), today);
  const endingIds = new Map(contractsEnding(db, today).map((c) => [c.id, c.days]));
  return rows.map((r) => {
    const upcoming = r.active ? allOcc.filter((o) => o.recurringId === r.id) : [];
    const next = upcoming.find((o) => o.status !== 'paid' && o.status !== 'skipped') ?? null;
    const isDebt = r.type === 'saving' && !!r.transfer_account_type && isLiability(r.transfer_account_type);
    const changes = priceChanges(db, r);
    const oneOff = isOneOff(r);
    const extras = incomeExtras(db, r);
    const shares = listShares(db, r.id);
    const sharedBack = shares.reduce((n, x) => n + x.amount, 0);
    const cycles = shareCycles(db, r);
    return {
      id: r.id,
      name: r.name,
      type: r.type as RecurringType,
      amount: r.amount,
      variable: !!r.variable,
      frequency: r.frequency as Frequency,
      startDate: r.start_date,
      schedule: r.schedule,
      endDate: r.end_date,
      contractEnd: r.contract_end,
      /** Days until the contract ends, while it's within the reminder window (see contractsEnding). */
      contractDays: endingIds.get(r.id) ?? null,
      toCancel: !!r.to_cancel,
      accountId: r.account_id,
      accountName: r.account_name,
      transferAccountId: r.transfer_account_id,
      transferAccountName: r.transfer_account_name,
      isDebt,
      categoryId: r.category_id,
      categoryName: r.category_name,
      categoryColour: r.category_colour,
      categoryIcon: r.category_icon,
      matchPattern: r.match_pattern,
      notes: r.notes,
      active: !!r.active,
      monthly: oneOff ? 0 : monthlyEquivalent(r.amount, r.frequency),
      shares: shares.map((x) => ({ id: x.id, name: x.name, matchPattern: x.match_pattern, amount: x.amount, accountId: x.account_id })),
      sharedBack,
      yourShare: r.amount - sharedBack,
      monthlyNet: oneOff ? 0 : monthlyEquivalent(r.amount - sharedBack, r.frequency),
      shareCycles: cycles,
      oneOff,
      extras: extras.slice(0, 12),
      extrasThisYear: extras.filter((e) => e.date.slice(0, 4) === today.slice(0, 4)).reduce((s, e) => s + e.extra, 0),
      next: next ? { dueDate: next.dueDate, status: next.status, expected: next.expected } : null,
      history: history(db, r, isDebt),
      priceChanges: changes,
      lastChange: changes.length ? changes[changes.length - 1] : null,
    };
  });
}


// ---------------------------------------------------------------------------
// Suggestions: spot regular payments in your history

/** Suggestions you've said aren't regular: account|kind|merchant keys. */
const DISMISSED_KEY = 'recurring_dismissed';
export const suggestionKey = (accountId: number, kind: string, merchant: string) => `${accountId}|${kind}|${merchant}`;
export function dismissSuggestion(db: DB, key: string) {
  if (typeof key !== 'string' || !key.includes('|')) throw new ValidationError('Missing suggestion');
  const list = new Set<string>(JSON.parse(getSetting(db, DISMISSED_KEY, '[]')));
  list.add(key);
  setSetting(db, DISMISSED_KEY, JSON.stringify([...list].slice(-500)));
}
/** Income categories that are regular pay. */
const REGULAR_INCOME = /salary|wage|pay\b|pension|benefit|universal credit|stipend|allowance/i;

/**
 * Regular payments in your history that aren't tracked yet. Two ways in:
 * - a pattern: three or more payments to the same place at a steady interval;
 * - a category: anything in a Fixed category (Subscriptions, Bills & Utilities, Rent / Housing or
 *   their subcategories), or regular-pay income like Salary, even after one payment. These are
 *   recurring by nature, so you shouldn't have to wait for three of them.
 */
export function suggestRecurring(db: DB) {
  const since = addDays(todayIso(), -200);
  const rows = db.prepare(
    `SELECT t.id, t.date, t.description, t.merchant, t.kind, p.account_id, p.category_id, p.amount,
            COALESCE(c.is_fixed, 0) OR COALESCE(pc.is_fixed, 0) AS fixed, COALESCE(c.name, '') AS cat_name, COALESCE(pc.name, '') AS parent_name
     FROM transactions t JOIN postings p ON p.transaction_id = t.id
     LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN categories pc ON pc.id = c.parent_id
     WHERE t.kind IN ('expense','income') AND t.date >= ? AND t.merchant != '' AND p.category_id IS NOT NULL
     ORDER BY t.date`,
  ).all(since) as any[];
  const dismissed = new Set<string>(JSON.parse(getSetting(db, DISMISSED_KEY, '[]')));
  const existing = db.prepare('SELECT * FROM recurring').all() as unknown as RecurringRow[];
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const key = `${r.account_id}|${r.kind}|${r.merchant}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const out = [];
  for (const list of groups.values()) {
    const lastRow0 = list[list.length - 1];
    // Money the wrong way round isn't a bill or pay: a refund, or a friend paying back their share.
    if ((lastRow0.kind === 'expense' && lastRow0.amount > 0) || (lastRow0.kind === 'income' && lastRow0.amount < 0)) continue;
    if (dismissed.has(suggestionKey(lastRow0.account_id, lastRow0.kind, lastRow0.merchant))) continue;
    const byCategory = lastRow0.kind === 'income' ? REGULAR_INCOME.test(lastRow0.cat_name) || REGULAR_INCOME.test(lastRow0.parent_name) : !!lastRow0.fixed;
    // Only recent payments count for a category suggestion: something you stopped paying months ago isn't a bill now.
    if (byCategory && daysBetween(lastRow0.date, todayIso()) > 70) continue;
    if (list.length < 3 && !byCategory) continue;
    const months = new Set(list.map((r) => monthOf(r.date)));
    const gaps = list.slice(1).map((r, i) => daysBetween(list[i].date, r.date)).sort((a, b) => a - b);
    const gap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    let frequency: Frequency | null = null;
    if (gap >= 26 && gap <= 35 && (months.size >= 3 || byCategory)) frequency = 'monthly';
    else if (gap >= 6 && gap <= 8 && (list.length >= 4 || byCategory)) frequency = 'weekly';
    else if (gap >= 13 && gap <= 15 && (list.length >= 4 || byCategory)) frequency = 'fortnightly';
    else if (gap >= 350 && gap <= 380 && byCategory) frequency = 'annually';
    else if (byCategory) frequency = 'monthly'; // one payment so far: most bills are monthly; you can change it
    if (!frequency) continue;
    // Regular payments have stable amounts; groceries don't.
    const amounts = list.map((r) => Math.abs(r.amount));
    const lastAmount = amounts[amounts.length - 1];
    const spread = (Math.max(...amounts) - Math.min(...amounts)) / Math.max(1, lastAmount);
    const variable = spread > 0.25;
    if (variable && frequency !== 'monthly') continue;
    // Visiting the same shop or restaurant often, at different amounts, is habit, not a bill.
    if (variable && !byCategory && lastRow0.kind === 'expense') continue;
    if (variable && list.length > months.size + 1) continue; // several per month at varying amounts = everyday spending
    const lastRow = list[list.length - 1];
    if (existing.some((e) => e.account_id === lastRow.account_id && matchesPattern(e, lastRow))) continue;
    const accType = (db.prepare('SELECT type FROM accounts WHERE id = ?').get(lastRow.account_id) as { type: string }).type;
    const cat = lastRow.category_id ? (db.prepare('SELECT c.name, c.is_fixed, top.role FROM categories c JOIN categories top ON top.id = IFNULL(c.parent_id, c.id) WHERE c.id = ?').get(lastRow.category_id) as any) : null;
    // Pay that lands in the last few days of the month is paid on the last working day.
    const monthEnd = lastRow.kind === 'income' && frequency === 'monthly' && list.every((r) => {
      const d = new Date(r.date + 'T00:00:00Z'); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      return last - d.getUTCDate() <= 4;
    });
    out.push({
      key: suggestionKey(lastRow.account_id, lastRow.kind, lastRow.merchant),
      source: (list.length >= 3 && !byCategory ? 'pattern' : 'category') as 'pattern' | 'category',
      schedule: monthEnd ? 'last_working_day' : 'fixed',
      name: titleCase(lastRow.merchant),
      matchPattern: lastRow.merchant.toLowerCase(),
      type: (lastRow.kind === 'income' ? 'income' : cat?.role === 'subscriptions' ? 'subscription' : 'bill') as RecurringType,
      amount: lastAmount,
      variable,
      frequency,
      // Start from the first payment seen so its history is matched straight away.
      startDate: list[0].date,
      accountId: lastRow.account_id,
      accountIsCard: isLiability(accType),
      categoryId: lastRow.category_id,
      categoryName: cat?.name ?? null,
      count: list.length,
      lastDate: lastRow.date,
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bLtd\b/, 'Ltd').trim();
}
