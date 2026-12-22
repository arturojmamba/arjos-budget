import { type DB, tx, getSetting } from './db.ts';
import { incomeMonth } from './paycycle.ts';
import { assertPence, ValidationError, type Pence } from './money.ts';
import { isIsoDate, monthOf, addMonths, daysInMonth } from './dates.ts';
import { filingOf, syncFor, releaseFor, assertNotMoneyBack, assertNoMoneyBackFor } from './moneyback.ts';
import { autoMatch, movePayments, unpayLinked } from './recurring.ts';

export type Kind = 'expense' | 'income' | 'transfer';

export const ASSET_TYPES = ['current', 'savings', 'cash', 'pot', 'investment', 'other_asset'] as const;
export const LIABILITY_TYPES = ['credit_card', 'loan', 'other_liability'] as const;
export const ACCOUNT_TYPES = [...ASSET_TYPES, ...LIABILITY_TYPES] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export function isLiability(type: string): boolean {
  return (LIABILITY_TYPES as readonly string[]).includes(type);
}

/**
 * Where a posting's category came from (docs/specs/rules.md): you, a rule, how the same place was filed before,
 * Coil's built-in merchant list, the payment it pays back, or a bill. Stored with the posting; null means Coil
 * didn't record it. `basis` holds only what the explanation needs: a rule's pattern at the time, the earlier
 * transaction, the word recognised. `runId` is set when a rule changed a past transaction.
 */
export type CategorySource = 'you' | 'rule' | 'history' | 'smart' | 'payback' | 'bill';
export interface CategoryOrigin { source: CategorySource; ruleId?: number | null; basis?: Record<string, unknown> | null; runId?: number | null }
export const BY_YOU: CategoryOrigin = { source: 'you' };

/** The four stored columns for an origin, or all null when there's no category or nothing was recorded. */
export function originColumns(categoryId: number | null | undefined, o: CategoryOrigin | null | undefined): [string | null, number | null, string | null, number | null] {
  if (categoryId == null || !o) return [null, null, null, null];
  return [o.source, o.ruleId ?? null, o.basis ? JSON.stringify(o.basis) : null, o.runId ?? null];
}

/** Read a posting's stored origin back. */
export function originOf(row: { category_source: string | null; category_rule_id: number | null; category_basis: string | null; category_run_id: number | null }): CategoryOrigin | null {
  if (!row.category_source) return null;
  let basis: Record<string, unknown> | null = null;
  try { basis = row.category_basis ? JSON.parse(row.category_basis) : null; } catch { basis = null; }
  return { source: row.category_source as CategorySource, ruleId: row.category_rule_id, basis, runId: row.category_run_id };
}

const ORIGIN_COLS = 'category_source, category_rule_id, category_basis, category_run_id';

export interface PostingInput {
  accountId: number;
  /** Signed pence: + money into the account, - money out of it. */
  amount: Pence;
  categoryId?: number | null;
  importHash?: string | null;
  bankDescription?: string | null;
  /** Where its category came from. Leave out for "not recorded"; editing keeps what an unchanged category had. */
  origin?: CategoryOrigin | null;
}

export interface TransactionInput {
  date: string;
  description: string;
  kind: Kind;
  notes?: string | null;
  /** Override the month this transaction counts towards (YYYY-MM). */
  period?: string | null;
  postings: PostingInput[];
  importBatchId?: number | null;
}

/**
 * Friendlier shape used by the UI.
 *  - expense: amount is what you spent (positive). Set refund=true for money back.
 *  - income:  amount received (positive).
 *  - transfer: amount moved from accountId to toAccountId (positive). Paying a
 *    credit card or putting money in savings is a transfer.
 */
export interface SimpleTransactionInput {
  date: string;
  description: string;
  kind: Kind;
  accountId: number;
  amount: Pence;
  categoryId?: number | null;
  toAccountId?: number | null;
  refund?: boolean;
  notes?: string | null;
  period?: string | null;
  /**
   * Income or spending split across categories: two or more parts (positive pence) that add up to
   * the amount. Replaces categoryId. Each part becomes its own posting on the same account.
   */
  splits?: { categoryId: number | null; amount: Pence }[] | null;
}

function splitParts(input: SimpleTransactionInput, amount: number): { categoryId: number | null; amount: number }[] {
  if (!input.splits || input.kind === 'transfer') return [{ categoryId: input.categoryId ?? null, amount }];
  if (!Array.isArray(input.splits) || input.splits.length < 2) throw new ValidationError('A split needs at least two parts');
  const parts = input.splits.map((x) => ({ categoryId: x?.categoryId ?? null, amount: assertPence(x?.amount, 'Each part') }));
  if (parts.some((x) => x.amount <= 0)) throw new ValidationError('Each part must be more than £0');
  const total = parts.reduce((t, x) => t + x.amount, 0);
  if (total !== amount) throw new ValidationError(`The parts add up to £${(total / 100).toFixed(2)}, not £${(amount / 100).toFixed(2)}`);
  return parts;
}

export function simpleToPostings(input: SimpleTransactionInput): TransactionInput {
  const amount = assertPence(input.amount);
  if (amount <= 0) throw new ValidationError('Amount must be greater than zero');
  const base = {
    date: input.date,
    description: input.description,
    kind: input.kind,
    notes: input.notes ?? null,
    period: input.period ?? null,
  };
  switch (input.kind) {
    case 'expense':
      return {
        ...base,
        postings: splitParts(input, amount).map((x) => ({ accountId: input.accountId, amount: input.refund ? x.amount : -x.amount, categoryId: x.categoryId })),
      };
    case 'income':
      return {
        ...base,
        postings: splitParts(input, amount).map((x) => ({ accountId: input.accountId, amount: input.refund ? -x.amount : x.amount, categoryId: x.categoryId })),
      };
    case 'transfer':
      if (!input.toAccountId) throw new ValidationError('Choose the account the money is going to');
      return {
        ...base,
        postings: [
          { accountId: input.accountId, amount: -amount },
          { accountId: input.toAccountId, amount },
        ],
      };
    default:
      throw new ValidationError('Unknown transaction type');
  }
}

interface AccountRow { id: number; type: string; archived: number; name: string }
interface CategoryRow { id: number; kind: string; roll_forward: number }

function validate(db: DB, input: TransactionInput) {
  if (!isIsoDate(input.date)) throw new ValidationError('Date must be a valid YYYY-MM-DD date');
  if (typeof input.description !== 'string' || input.description.trim() === '') {
    throw new ValidationError('Description is required');
  }
  if (!['expense', 'income', 'transfer'].includes(input.kind)) throw new ValidationError('Unknown transaction type');
  if (input.period != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period)) {
    throw new ValidationError('Period must be YYYY-MM');
  }
  if (!Array.isArray(input.postings) || input.postings.length === 0) {
    throw new ValidationError('A transaction needs at least one posting');
  }

  const getAcc = db.prepare('SELECT id, type, archived, name FROM accounts WHERE id = ?');
  const getCat = db.prepare('SELECT id, kind, roll_forward FROM categories WHERE id = ?');
  for (const p of input.postings) {
    assertPence(p.amount);
    if (p.amount === 0) throw new ValidationError('Amounts cannot be zero');
    const acc = getAcc.get(p.accountId) as AccountRow | undefined;
    if (!acc) throw new ValidationError(`Account ${p.accountId} does not exist`);
    if (p.categoryId != null) {
      const cat = getCat.get(p.categoryId) as CategoryRow | undefined;
      if (!cat) throw new ValidationError(`Category ${p.categoryId} does not exist`);
      if (input.kind === 'transfer') throw new ValidationError("Transfers can't have a category, because they aren't income or spending");
      if (cat.kind !== input.kind) throw new ValidationError(`That is an ${cat.kind} category, but this is an ${input.kind}`);
    }
  }

  if (input.kind === 'transfer') {
    if (input.postings.length !== 2) throw new ValidationError('A transfer moves money between exactly two accounts');
    const [a, b] = input.postings;
    if (a.accountId === b.accountId) throw new ValidationError('A transfer needs two different accounts');
    if (a.amount + b.amount !== 0) throw new ValidationError('Transfer amounts must balance');
  } else {
    const accounts = new Set(input.postings.map((p) => p.accountId));
    if (accounts.size !== 1) throw new ValidationError('Split income/expenses must all come from one account');
  }
}

/**
 * Work out the reporting month. Income landing late in a month funds the next one when it's
 * your pay, or its category is marked "counts next month if paid late" (see paycycle.ts).
 */
export function resolvePeriod(db: DB, input: TransactionInput, id: number | null = null): string {
  if (input.period) return input.period;
  if (input.kind !== 'income') return monthOf(input.date);
  const amount = input.postings.reduce((n, p) => n + p.amount, 0);
  return incomeMonth(db, input.date, { categoryIds: input.postings.filter((p) => p.amount > 0).map((p) => p.categoryId),
    landed: { amount, accountId: input.postings[0].accountId, transactionId: id } });
}

export function normaliseMerchant(description: string): string {
  return description
    .toUpperCase()
    .replace(/\b(CARD PAYMENT TO|PAYMENT TO|DIRECT DEBIT TO|DD|SO|FPO|FPI|BGC|DEB|POS|CPT|VIS|CONTACTLESS|APPLEPAY|APPLE PAY|GOOGLE PAY)\b/g, ' ')
    .replace(/\bON \d{2}[A-Z]{3}\b/g, ' ')
    .replace(/\d{2}[\/\-]\d{2}([\/\-]\d{2,4})?/g, ' ')
    .replace(/[*#]/g, ' ')
    .replace(/\b[A-Z0-9]*\d[A-Z0-9]{5,}\b/g, ' ') // reference codes
    .replace(/\b(GB|GBR|UK|LONDON)\b/g, ' ')
    .replace(/[^A-Z0-9&' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * After a transaction is added or changed, bills it pays are ticked off. Pass matchBills: false when
 * the caller links it to a bill itself (recording a bill's payment, interest the app splits out), or
 * matches once for many (an import).
 */
export interface WriteOptions { matchBills?: boolean }

export function createTransaction(db: DB, input: TransactionInput, opts: WriteOptions = {}): number {
  const id = insertTransaction(db, input);
  if (opts.matchBills !== false) autoMatch(db);
  return id;
}

function insertTransaction(db: DB, input: TransactionInput): number {
  validate(db, input);
  return tx(db, () => {
    const period = resolvePeriod(db, input);
    const res = db
      .prepare(
        'INSERT INTO transactions(date, period, description, merchant, kind, notes, import_batch_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.date,
        period,
        input.description.trim(),
        normaliseMerchant(input.description),
        input.kind,
        input.notes?.trim() || null,
        input.importBatchId ?? null,
      );
    const id = Number(res.lastInsertRowid);
    insertPostings(db, id, input.postings);
    return id;
  });
}

function insertPostings(db: DB, txnId: number, postings: PostingInput[]): number[] {
  const ins = db.prepare(
    `INSERT INTO postings(transaction_id, account_id, amount, category_id, import_hash, bank_description, ${ORIGIN_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return postings.map((p) => Number(ins.run(txnId, p.accountId, p.amount, p.categoryId ?? null, p.importHash ?? null, p.bankDescription ?? null,
    ...originColumns(p.categoryId, p.origin)).lastInsertRowid));
}

/**
 * Records that point at postings by id follow them when a transaction's postings are rebuilt. Two steps
 * (through negative ids), because a new posting can reuse an old one's id.
 */
function repoint(db: DB, table: 'rule_run_changes' | 'match_decisions' | 'import_changes', moves: Map<number, number>) {
  const moved = [...moves].filter(([from, to]) => from !== to);
  if (!moved.length) return;
  const st = db.prepare(`UPDATE ${table} SET posting_id = ? WHERE posting_id = ?`);
  for (const [from, to] of moved) st.run(-to, from);
  db.prepare(`UPDATE ${table} SET posting_id = -posting_id WHERE posting_id < 0`).run();
}

/**
 * Replace a transaction's details and postings. Import hashes on existing
 * postings are kept (matched by account) so re-importing the same CSV still
 * detects duplicates after you edit something.
 */
export function updateTransaction(db: DB, id: number, input: TransactionInput, opts: WriteOptions = {}) {
  if ((db.prepare('SELECT paid_outside FROM transactions WHERE id = ?').get(id) as { paid_outside: string | null } | undefined)?.paid_outside) {
    throw new ValidationError('You made this repayment outside your accounts. Change it from its own form');
  }
  // Money back (a pay-back or a refund for a purchase): its description, date and notes can change, but it
  // stays money in on one account, filed with its payment, and a pay-back no more than they owe.
  const back = filingOf(db, id);
  if (back) {
    const p = input.postings;
    if (p.length !== 1 || p[0].amount <= 0) throw new ValidationError(`${back.what}: ${back.undo} to change what it is`);
    if (back.max != null && p[0].amount > back.max) throw new ValidationError(`${back.name} owes £${(back.max / 100).toFixed(2)} for ${back.forDescription}; this is £${(p[0].amount / 100).toFixed(2)}`);
    input = { ...input, kind: 'expense', period: back.period, postings: [{ ...p[0], categoryId: back.categoryId }] };
  }
  validate(db, input);
  tx(db, () => {
    const existing = db.prepare('SELECT id FROM transactions WHERE id = ?').get(id);
    if (!existing) throw new ValidationError('Transaction not found');
    const oldPostings = db
      .prepare(`SELECT id, account_id, import_hash, bank_description, category_id, ${ORIGIN_COLS} FROM postings WHERE transaction_id = ?`)
      .all(id) as { id: number; account_id: number; import_hash: string | null; bank_description: string | null; category_id: number | null;
        category_source: string | null; category_rule_id: number | null; category_basis: string | null; category_run_id: number | null }[];
    const period = resolvePeriod(db, input, id);
    db.prepare(
      "UPDATE transactions SET date = ?, period = ?, description = ?, merchant = ?, kind = ?, notes = ?, updated_at = datetime('now') WHERE id = ?",
    ).run(input.date, period, input.description.trim(), normaliseMerchant(input.description), input.kind, input.notes?.trim() || null, id);
    db.prepare('DELETE FROM postings WHERE transaction_id = ?').run(id);
    // Each old fingerprint goes to one new posting on its account, so splitting an imported
    // transaction keeps it recognised on re-import without copying the fingerprint to every part.
    const left = [...oldPostings];
    // A category that didn't change keeps where it came from (editing only the notes says nothing new about it);
    // a changed one is yours. Each old posting's origin goes to at most one new posting.
    const originLeft = [...oldPostings];
    const carriedFrom: (number | null)[] = [];
    const fingerprintFrom: (number | null)[] = [];
    const postings = input.postings.map((p) => {
      const i = left.findIndex((o) => o.account_id === p.accountId && o.import_hash);
      const old = i >= 0 ? left.splice(i, 1)[0] : null;
      fingerprintFrom.push(old?.id ?? null);
      const bank = oldPostings.find((o) => o.account_id === p.accountId && o.bank_description);
      let origin = p.origin;
      let from: number | null = null;
      if (origin === undefined && p.categoryId != null) {
        const j = originLeft.findIndex((o) => o.account_id === p.accountId && o.category_id === p.categoryId);
        if (j >= 0) { const o = originLeft.splice(j, 1)[0]; origin = originOf(o); from = o.id; } else origin = BY_YOU;
      }
      carriedFrom.push(from);
      return {
        ...p,
        origin,
        importHash: p.importHash ?? old?.import_hash ?? null,
        bankDescription: p.bankDescription ?? bank?.bank_description ?? null,
      };
    });
    const newIds = insertPostings(db, id, postings);
    // A rule's past change follows its posting to the new one, so Undo still finds it.
    repoint(db, 'rule_run_changes', new Map(newIds.flatMap((nid, k) => (carriedFrom[k] != null ? [[carriedFrom[k]!, nid]] : []))));
    // A match and an import's changes follow the statement's fingerprint to the posting that now carries it,
    // so "Not the same purchase" and Undo import still find it after a split. Any other old posting goes to
    // the first new one on its account.
    const follow = new Map<number, number>(newIds.flatMap((nid, k) => (fingerprintFrom[k] != null ? [[fingerprintFrom[k]!, nid]] : [])));
    for (const o of oldPostings) {
      if (follow.has(o.id)) continue;
      const k = input.postings.findIndex((p) => p.accountId === o.account_id);
      if (k >= 0) follow.set(o.id, newIds[k]);
    }
    repoint(db, 'match_decisions', follow);
    repoint(db, 'import_changes', follow);
    syncFor(db, id);
    back?.setAmount(input.postings[0].amount);
  });
  if (opts.matchBills !== false) autoMatch(db);
}

export function deleteTransaction(db: DB, id: number) {
  tx(db, () => {
    // Money back for it (pay-backs, refunds) goes back to what it was.
    releaseFor(db, id);
    // What it paid in Bills and income becomes unpaid, undoing everything paying it did.
    unpayLinked(db, id);
    const res = db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
    if (res.changes === 0) throw new ValidationError('Transaction not found');
  });
}

/**
 * Merge two single-sided transactions (e.g. an imported "CARD PAYMENT" debit on
 * the current account and the matching "PAYMENT RECEIVED" credit on the card) into one
 * transfer. This is what stops a card repayment being counted twice.
 */
export function mergeIntoTransfer(db: DB, outId: number, inId: number): number {
  return tx(db, () => {
    const getP = db.prepare('SELECT * FROM postings WHERE transaction_id = ?');
    const outP = getP.all(outId) as any[];
    const inP = getP.all(inId) as any[];
    if (outP.length !== 1 || inP.length !== 1) throw new ValidationError('Can only merge single-account transactions');
    const [o, i] = [outP[0], inP[0]];
    if (o.amount >= 0 || i.amount <= 0 || o.amount + i.amount !== 0) {
      throw new ValidationError('Amounts must be equal and opposite to merge into a transfer');
    }
    if (o.account_id === i.account_id) throw new ValidationError('Both sides are on the same account');
    for (const id of [outId, inId]) assertCanBecomeTransfer(db, id);
    const outTxn = db.prepare('SELECT * FROM transactions WHERE id = ?').get(outId) as any;
    db.prepare("UPDATE transactions SET kind = 'transfer', period = ?, updated_at = datetime('now') WHERE id = ?").run(
      monthOf(outTxn.date),
      outId,
    );
    db.prepare(`UPDATE postings SET category_id = NULL, ${NO_ORIGIN} WHERE transaction_id = ?`).run(outId);
    db.prepare(`UPDATE postings SET transaction_id = ?, category_id = NULL, ${NO_ORIGIN} WHERE id = ?`).run(outId, i.id);
    movePayments(db, inId, outId);
    // Pictures kept with either side stay with the transfer.
    db.prepare('UPDATE transaction_pictures SET transaction_id = ? WHERE transaction_id = ?').run(outId, inId);
    db.prepare('DELETE FROM transactions WHERE id = ?').run(inId);
    return outId;
  });
}

// ---------------------------------------------------------------------------
// Changes other modules make to transactions. The ledger is the only module that writes
// transactions and postings (see docs/specs/ledger.md), so the rules below hold for every caller:
// pay-backs follow their original, a transfer counts in the month the money left, and what an
// import changes can be undone.

type OutsideMethod = 'cash' | 'in_kind' | 'other';

/** An import's batch: changes made on its behalf are recorded so Undo can put them back. */
export interface ImportTrail { batchId: number }

function txnRow(db: DB, id: number) {
  const t = db.prepare('SELECT id, date, period, kind, description, paid_outside FROM transactions WHERE id = ?').get(id) as
    { id: number; date: string; period: string; kind: Kind; description: string; paid_outside: string | null } | undefined;
  if (!t) throw new ValidationError('Transaction not found');
  return t;
}

/** Spending or money in that something else depends on being what it is can't become a transfer. */
function assertCanBecomeTransfer(db: DB, id: number) {
  assertNotMoneyBack(db, id);
  assertNoOwed(db, id, 'become a transfer');
  assertNoMoneyBackFor(db, id, 'become a transfer');
}

/** Who owes part of a payment: a payment people owe you for can't stop being spending. */
function assertNoOwed(db: DB, id: number, what: string) {
  const owed = db.prepare(
    'SELECT o.name, (SELECT COUNT(*) FROM money_back mb WHERE mb.owed_id = o.id) AS paid FROM owed o WHERE o.transaction_id = ? ORDER BY o.sort_order, o.id',
  ).all(id) as { name: string; paid: number }[];
  if (!owed.length) return;
  const paid = owed.filter((o) => o.paid > 0).map((o) => o.name);
  if (paid.length) throw new ValidationError(`${listNames(paid)} paid you back for this, so it can't ${what}: unlink ${paid.length === 1 ? 'that' : 'those'} first`);
  throw new ValidationError(`${listNames(owed.map((o) => o.name))} ${owed.length === 1 ? 'owes' : 'owe'} you part of this, so it can't ${what}: remove Split with people first`);
}

const listNames = (n: string[]) => (n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

function record(db: DB, trail: ImportTrail | undefined, kind: 'attach' | 'move' | 'make_transfer', transactionId: number, postingId: number, before: unknown) {
  if (!trail) return;
  db.prepare('INSERT INTO import_changes (batch_id, kind, transaction_id, posting_id, before) VALUES (?, ?, ?, ?, ?)')
    .run(trail.batchId, kind, transactionId, postingId, JSON.stringify(before));
}

const NO_ORIGIN = 'category_source = NULL, category_rule_id = NULL, category_basis = NULL, category_run_id = NULL';
const SET_ORIGIN = 'category_source = ?, category_rule_id = ?, category_basis = ?, category_run_id = ?';

const touch = (db: DB, id: number) => db.prepare("UPDATE transactions SET updated_at = datetime('now') WHERE id = ?").run(id);

/**
 * Set the category of a whole transaction, or of one posting in a split. Pay-backs linked to it
 * follow. A linked pay-back's own category can't be set: it follows the payment it pays back.
 */
export function recategorise(db: DB, target: { transactionId: number } | { postingId: number }, categoryId: number | null, origin: CategoryOrigin | null = BY_YOU) {
  tx(db, () => {
    const id = 'transactionId' in target ? target.transactionId
      : (db.prepare('SELECT transaction_id AS id FROM postings WHERE id = ?').get(target.postingId) as { id: number } | undefined)?.id;
    if (id == null) throw new ValidationError('Transaction not found');
    const t = txnRow(db, id);
    if (t.kind === 'transfer') throw new ValidationError('Transfers have no category: they are not income or spending');
    assertNotMoneyBack(db, id);
    if (categoryId != null) {
      const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId) as { kind: string } | undefined;
      if (!cat) throw new ValidationError('Category not found');
      if (cat.kind !== t.kind) throw new ValidationError(`That is an ${cat.kind} category, but this is an ${t.kind}`);
    }
    const cols = originColumns(categoryId, origin);
    if ('postingId' in target) db.prepare(`UPDATE postings SET category_id = ?, ${SET_ORIGIN} WHERE id = ?`).run(categoryId, ...cols, target.postingId);
    else db.prepare(`UPDATE postings SET category_id = ?, ${SET_ORIGIN} WHERE transaction_id = ?`).run(categoryId, ...cols, id);
    touch(db, id);
    syncFor(db, id);
  });
}

/**
 * Move everything filed under one category to another (or to none), e.g. when a category is deleted. Pay-backs follow.
 * What moved is yours now, with the category it came from noted (pay-backs keep following their payment).
 */
export function moveCategory(db: DB, fromId: number, toId: number | null) {
  tx(db, () => {
    const ids = (db.prepare('SELECT DISTINCT transaction_id AS id FROM postings WHERE category_id = ?').all(fromId) as { id: number }[]).map((r) => r.id);
    const from = (db.prepare('SELECT name FROM categories WHERE id = ?').get(fromId) as { name: string } | undefined)?.name ?? null;
    db.prepare(`UPDATE postings SET category_id = ?, ${SET_ORIGIN} WHERE category_id = ? AND IFNULL(category_source, '') != 'payback'`)
      .run(toId, ...originColumns(toId, { source: 'you', basis: from ? { movedFrom: from } : null }), fromId);
    db.prepare(`UPDATE postings SET category_id = ?${toId == null ? `, ${NO_ORIGIN}` : ''} WHERE category_id = ?`).run(toId, fromId);
    for (const id of ids) syncFor(db, id);
  });
}

/**
 * A one-sided payment becomes a transfer by adding its other side (a card payment seen from both
 * accounts, a payment that repays a debt). It counts in the month the money left: the paying side's
 * date. Refused while people owe you part of it, or when it is itself someone's pay-back.
 * Returns the new posting.
 */
export function makeTransfer(db: DB, id: number, other: { accountId: number; date?: string; importHash?: string | null; bankDescription?: string | null }, trail?: ImportTrail): number {
  return tx(db, () => {
    const t = txnRow(db, id);
    const ps = db.prepare('SELECT id, account_id, amount, category_id FROM postings WHERE transaction_id = ?').all(id) as { id: number; account_id: number; amount: number; category_id: number | null }[];
    if (t.kind === 'transfer' || ps.length !== 1) throw new ValidationError(`"${t.description}" can't become a transfer (it's split or already one)`);
    if (ps[0].account_id === other.accountId) throw new ValidationError('Both sides are on the same account');
    assertCanBecomeTransfer(db, id);
    const paidOn = ps[0].amount < 0 ? t.date : other.date ?? t.date;
    const r = db.prepare('INSERT INTO postings (transaction_id, account_id, amount, category_id, import_hash, bank_description) VALUES (?, ?, ?, NULL, ?, ?)')
      .run(id, other.accountId, -ps[0].amount, other.importHash ?? null, other.bankDescription ?? null);
    const postingId = Number(r.lastInsertRowid);
    const origins = db.prepare(`SELECT id, ${ORIGIN_COLS} FROM postings WHERE transaction_id = ? AND id != ?`).all(id, postingId) as any[];
    record(db, trail, 'make_transfer', id, postingId, { kind: t.kind, period: t.period, categories: ps.map((p) => [p.id, p.category_id, origins.find((o) => o.id === p.id) ?? null]) });
    db.prepare("UPDATE transactions SET kind = 'transfer', period = ?, updated_at = datetime('now') WHERE id = ?").run(monthOf(paidOn), id);
    db.prepare(`UPDATE postings SET category_id = NULL, ${NO_ORIGIN} WHERE transaction_id = ? AND id != ?`).run(id, postingId);
    return postingId;
  });
}

/** Point a posting at another account (a payment filed to the wrong card, a repayment of a different debt). */
export function movePosting(db: DB, postingId: number, accountId: number, fingerprint?: { importHash: string; bankDescription: string | null }, trail?: ImportTrail) {
  tx(db, () => {
    const p = db.prepare('SELECT id, transaction_id, account_id, import_hash, bank_description FROM postings WHERE id = ?').get(postingId) as
      { id: number; transaction_id: number; account_id: number; import_hash: string | null; bank_description: string | null } | undefined;
    if (!p) throw new ValidationError('Transaction not found');
    if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) throw new ValidationError('Account not found');
    if (fingerprint && p.import_hash && p.import_hash !== fingerprint.importHash) throw new ValidationError('That payment was already imported from a statement');
    record(db, trail, 'move', p.transaction_id, p.id, { account_id: p.account_id, import_hash: p.import_hash, bank_description: p.bank_description });
    db.prepare('UPDATE postings SET account_id = ?, import_hash = ?, bank_description = ? WHERE id = ?')
      .run(accountId, fingerprint?.importHash ?? p.import_hash, fingerprint ? fingerprint.bankDescription : p.bank_description, postingId);
    touch(db, p.transaction_id);
  });
}

/**
 * Mark a posting as a bank row seen on a statement, so importing that statement again skips it. With `amount`,
 * the posting takes the statement's amount too (an Apple Pay capture whose card charged a tip); Undo puts it back.
 */
export function attachImport(db: DB, postingId: number, importHash: string, bankDescription: string | null, trail?: ImportTrail, amount?: number) {
  tx(db, () => {
    const p = db.prepare('SELECT id, transaction_id, import_hash, bank_description, amount FROM postings WHERE id = ?').get(postingId) as
      { id: number; transaction_id: number; import_hash: string | null; bank_description: string | null; amount: number } | undefined;
    if (!p) throw new ValidationError('Transaction not found');
    if (p.import_hash && p.import_hash !== importHash) throw new ValidationError('That transaction was already imported from a statement');
    record(db, trail, 'attach', p.transaction_id, p.id, { import_hash: p.import_hash, bank_description: p.bank_description, ...(amount !== undefined ? { amount: p.amount, attached: assertPence(amount) } : {}) });
    db.prepare('UPDATE postings SET import_hash = ?, bank_description = ? WHERE id = ?').run(importHash, bankDescription, postingId);
    if (amount !== undefined && amount !== p.amount) {
      db.prepare('UPDATE postings SET amount = ? WHERE id = ?').run(assertPence(amount), postingId);
      touch(db, p.transaction_id);
    }
  });
}

/**
 * Take a statement's fingerprint off a posting it was attached to (a match undone on its own), putting back
 * what the posting had before, its amount included. Refused if the posting no longer carries that fingerprint.
 */
export function detachImport(db: DB, postingId: number, importHash: string, before: { importHash: string | null; bankDescription: string | null; amount?: number; attached?: number }) {
  tx(db, () => {
    const p = db.prepare('SELECT transaction_id, import_hash FROM postings WHERE id = ?').get(postingId) as { transaction_id: number; import_hash: string | null } | undefined;
    if (!p || p.import_hash !== importHash) throw new ValidationError('That purchase has changed since it was matched: it no longer has that statement row');
    if (before.amount !== undefined) takeBackAttached(db, postingId, before.amount, before.attached);
    db.prepare('UPDATE postings SET import_hash = ?, bank_description = ? WHERE id = ?').run(before.importHash, before.bankDescription, postingId);
    touch(db, p.transaction_id);
  });
}

/**
 * Attaching a statement row can change a purchase's amount to what the card charged (a tip). Taking it off
 * again takes back only that difference, so a purchase split since keeps its parts: the difference comes off
 * the part that carries the statement row, or, if that part is too small, the others on its account, largest first.
 * `attached` is the amount the row set; matches recorded before 1.21.49 don't say, so it's read from the
 * match, or (a purchase that wasn't split) is what the posting holds now.
 */
function takeBackAttached(db: DB, postingId: number, before: number, attached?: number) {
  const p = db.prepare('SELECT transaction_id, account_id, amount, import_hash FROM postings WHERE id = ?').get(postingId) as
    { transaction_id: number; account_id: number; amount: number; import_hash: string | null } | undefined;
  if (!p) return;
  const parts = db.prepare('SELECT id, amount FROM postings WHERE transaction_id = ? AND account_id = ? ORDER BY ABS(amount) DESC, id').all(p.transaction_id, p.account_id) as { id: number; amount: number }[];
  let set = attached;
  if (set === undefined && p.import_hash) {
    const d = db.prepare('SELECT statement_amount FROM match_decisions WHERE posting_id = ? AND statement_hash = ? ORDER BY id DESC LIMIT 1').get(postingId, p.import_hash) as { statement_amount: number } | undefined;
    set = d?.statement_amount;
  }
  if (set === undefined) {
    if (parts.length > 1) return; // Can't tell what the row changed: leave the parts as they are rather than guess.
    set = p.amount;
  }
  let delta = assertPence(before) - assertPence(set);
  if (delta === 0) return;
  const sign = Math.sign(p.amount) || Math.sign(before);
  const order = [parts.find((x) => x.id === postingId)!, ...parts.filter((x) => x.id !== postingId)];
  const st = db.prepare('UPDATE postings SET amount = ? WHERE id = ?');
  for (const x of order) {
    // A part keeps its direction and stays above zero; a tip put back on (delta the other way) all goes on the first.
    const room = Math.sign(delta) === sign ? Infinity : Math.abs(x.amount) - 1;
    const take = Math.sign(delta) * Math.min(Math.abs(delta), room);
    if (take !== 0) { st.run(x.amount + take, x.id); delta -= take; }
    if (delta === 0) return;
  }
  throw new ValidationError('The parts of this split are too small to take the statement’s amount back off. Join them back first');
}

/** Undo an import: put back what it changed (newest first), then delete what it created. */
export function undoImportBatch(db: DB, batchId: number) {
  tx(db, () => {
    const changes = db.prepare('SELECT * FROM import_changes WHERE batch_id = ? ORDER BY id DESC').all(batchId) as
      { id: number; kind: 'attach' | 'move' | 'make_transfer'; transaction_id: number; posting_id: number; before: string }[];
    for (const c of changes) {
      const b = JSON.parse(c.before);
      if (c.kind === 'attach') {
        // A capture's amount follows the statement when it's attached (a tip): take that difference back off too.
        if (Number.isSafeInteger(b.amount)) takeBackAttached(db, c.posting_id, b.amount, Number.isSafeInteger(b.attached) ? b.attached : undefined);
        db.prepare('UPDATE postings SET import_hash = ?, bank_description = ? WHERE id = ?').run(b.import_hash, b.bank_description, c.posting_id);
      }
      else if (c.kind === 'move') db.prepare('UPDATE postings SET account_id = ?, import_hash = ?, bank_description = ? WHERE id = ?').run(b.account_id, b.import_hash, b.bank_description, c.posting_id);
      else {
        db.prepare('DELETE FROM postings WHERE id = ?').run(c.posting_id);
        db.prepare("UPDATE transactions SET kind = ?, period = ?, updated_at = datetime('now') WHERE id = ?").run(b.kind, b.period, c.transaction_id);
        for (const [pid, cat, o] of b.categories as [number, number | null, any][]) {
          db.prepare(`UPDATE postings SET category_id = ?, ${SET_ORIGIN} WHERE id = ?`).run(cat, ...originColumns(cat, o ? originOf(o) : null), pid);
        }
      }
    }
    db.prepare('DELETE FROM import_changes WHERE batch_id = ?').run(batchId);
    const created = db.prepare('SELECT id FROM transactions WHERE import_batch_id = ?').all(batchId) as { id: number }[];
    for (const t of created) deleteTransaction(db, t.id);
  });
}

/**
 * A one-sided entry made outside your accounts: a debt repaid in cash or in kind, or money put into
 * an investment from somewhere Coil doesn't track. It counts in the month of its date.
 */
export function createOutsideEntry(db: DB, e: { date: string; description: string; merchant?: string; accountId: number; amount: number; method: OutsideMethod; notes?: string | null }): number {
  if (!isIsoDate(e.date)) throw new ValidationError('Date must be a valid YYYY-MM-DD date');
  if (!e.description.trim()) throw new ValidationError('Description is required');
  if (assertPence(e.amount) === 0) throw new ValidationError('Amounts cannot be zero');
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(e.accountId)) throw new ValidationError('Account not found');
  return tx(db, () => {
    const r = db.prepare("INSERT INTO transactions (date, period, description, merchant, kind, notes, paid_outside) VALUES (?, ?, ?, ?, 'transfer', ?, ?)")
      .run(e.date, monthOf(e.date), e.description.trim(), e.merchant ?? normaliseMerchant(e.description), e.notes?.trim() || null, e.method);
    const id = Number(r.lastInsertRowid);
    db.prepare('INSERT INTO postings (transaction_id, account_id, amount) VALUES (?, ?, ?)').run(id, e.accountId, e.amount);
    return id;
  });
}

export function updateOutsideEntry(db: DB, id: number, e: { date: string; description: string; merchant?: string; amount: number; method?: OutsideMethod }) {
  if (!isIsoDate(e.date)) throw new ValidationError('Date must be a valid YYYY-MM-DD date');
  if (assertPence(e.amount) === 0) throw new ValidationError('Amounts cannot be zero');
  tx(db, () => {
    const t = txnRow(db, id);
    if (!t.paid_outside) throw new ValidationError('Only entries made outside your accounts can be changed here');
    db.prepare("UPDATE transactions SET date = ?, period = ?, description = ?, merchant = ?, paid_outside = ?, updated_at = datetime('now') WHERE id = ?")
      .run(e.date, monthOf(e.date), e.description.trim(), e.merchant ?? normaliseMerchant(e.description), e.method ?? t.paid_outside, id);
    db.prepare('UPDATE postings SET amount = ? WHERE transaction_id = ?').run(e.amount, id);
  });
}

/**
 * File a transaction under the kind, category and month of what it pays back (a person's share of a
 * payment, a share of a bill), or put a pay-back's own filing back. Only the pay-back modules use it.
 */
export function refile(db: DB, id: number, to: { kind: Kind; categoryId: number | null; period?: string }, origin: CategoryOrigin | null = { source: 'payback' }) {
  tx(db, () => {
    const t = txnRow(db, id);
    db.prepare("UPDATE transactions SET kind = ?, period = ?, updated_at = datetime('now') WHERE id = ?").run(to.kind, to.period ?? t.period, id);
    db.prepare(`UPDATE postings SET category_id = ?, ${SET_ORIGIN} WHERE transaction_id = ?`).run(to.categoryId, ...originColumns(to.categoryId, origin), id);
  });
}

/**
 * Split part of a one-account payment off into a new payment like it: same date, words, account, kind,
 * category and month, for `amount` of it. The bank's fingerprint stays on the original, so a re-import
 * still recognises it. Money back for several purchases uses this (refunds.ts).
 */
export function splitOff(db: DB, fromId: number, amount: number): number {
  return tx(db, () => {
    const t = txnRow(db, fromId);
    const ps = db.prepare(`SELECT account_id, amount, category_id, bank_description, ${ORIGIN_COLS} FROM postings WHERE transaction_id = ?`).all(fromId) as
      { account_id: number; amount: number; category_id: number | null; bank_description: string | null; category_source: string | null; category_rule_id: number | null; category_basis: string | null; category_run_id: number | null }[];
    if (ps.length !== 1 || amount <= 0 || amount >= Math.abs(ps[0].amount)) throw new ValidationError('Only part of a one-account payment can be split off');
    const sign = Math.sign(ps[0].amount);
    const id = Number(db.prepare('INSERT INTO transactions (date, period, description, merchant, kind, notes, import_batch_id) SELECT date, period, description, merchant, kind, notes, import_batch_id FROM transactions WHERE id = ?')
      .run(t.id).lastInsertRowid);
    db.prepare(`INSERT INTO postings (transaction_id, account_id, amount, category_id, bank_description, ${ORIGIN_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, ps[0].account_id, sign * amount, ps[0].category_id, ps[0].bank_description, ps[0].category_source, ps[0].category_rule_id, ps[0].category_basis, ps[0].category_run_id);
    db.prepare('UPDATE postings SET amount = amount - ? WHERE transaction_id = ?').run(sign * amount, fromId);
    return id;
  });
}

/** Undo splitOff: the part's amount goes back into the payment it came from, and the part is deleted. */
export function joinBack(db: DB, intoId: number, partId: number) {
  tx(db, () => {
    db.prepare('UPDATE postings SET amount = amount + (SELECT SUM(amount) FROM postings WHERE transaction_id = ?) WHERE transaction_id = ?').run(partId, intoId);
    deleteTransaction(db, partId);
  });
}

/**
 * Pay linked to a payday it landed ahead of counts in the month that payday funds. Only when it still counts
 * where it landed: a month you chose stays.
 */
export function countEarlyPay(db: DB, id: number, month: string) {
  const t = txnRow(db, id);
  if (t.kind !== 'income' || t.period !== monthOf(t.date) || t.period === month) return;
  db.prepare("UPDATE transactions SET period = ?, updated_at = datetime('now') WHERE id = ?").run(month, id);
}

/** Leave transactions without a category for now (skip), or count them as needing one again. All or none. */
export function skipCategory(db: DB, ids: number[], skip: boolean) {
  tx(db, () => {
    const st = db.prepare('UPDATE transactions SET category_skipped = ? WHERE id = ?');
    for (const id of ids) st.run(skip ? 1 : 0, id);
  });
}
