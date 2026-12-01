/**
 * Money put in, recorded on an investment account (see GLOSSARY.md: Money put in).
 *
 * For accounts Coil can't read (a Moneybox ISA, say), you record what you paid in: a date and an
 * amount, from one of your accounts (a normal transfer) or from outside Coil (an entry with only the
 * investment's side, like a cash repayment). An ISA entry can be marked as not using this year's
 * allowance (money transferred in from another ISA). The account's value comes from Update value
 * (valuations); money put in is what you recorded, so growth = value − money put in.
 */
import type { DB } from './db.ts';
import { tx } from './db.ts';
import { ValidationError, assertPence } from './money.ts';
import { isIsoDate, monthOf, todayIso, addDays } from './dates.ts';
import { createTransaction, simpleToPostings, deleteTransaction } from './ledger.ts';
import { earlierYearTransfers, setEarlierYearTransfer } from './contributions.ts';
import { setValuation } from './investments.ts';

export interface PutInInput {
  date: string; amount: number;
  /** One of your accounts it came from; null = from outside Coil. */
  fromAccountId?: number | null;
  /** ISAs: transferred in from another ISA, so it doesn't use this year's allowance. */
  notThisYear?: boolean;
  note?: string | null;
}

function investment(db: DB, id: number) {
  const a = db.prepare('SELECT id, name, type, wrapper, sync_provider, anchor_balance, anchor_date FROM accounts WHERE id = ?').get(id) as
    { id: number; name: string; type: string; wrapper: string | null; sync_provider: string | null; anchor_balance: number; anchor_date: string } | undefined;
  if (!a || a.type !== 'investment') throw new ValidationError('Money put in is only for investment accounts');
  return a;
}

function check(i: PutInInput) {
  if (!isIsoDate(i.date)) throw new ValidationError('Choose a date');
  if (i.date > todayIso()) throw new ValidationError('The date can’t be in the future');
  assertPence(i.amount, 'Amount');
  if (i.amount <= 0) throw new ValidationError('Enter how much you put in');
}

const describe = (note?: string | null) => (note?.trim() ? `Money put in: ${note.trim()}` : 'Money put in').slice(0, 200);

/**
 * The account's value was typed in as its opening balance (before Coil kept values separately).
 * Before recording money put in, say whether that figure is its value or what you'd put in.
 */
export function needsOpeningChoice(db: DB, accountId: number): { amount: number; date: string } | null {
  const a = investment(db, accountId);
  if (a.sync_provider || a.anchor_balance === 0) return null;
  const vals = (db.prepare('SELECT COUNT(*) AS n FROM valuations WHERE account_id = ?').get(accountId) as { n: number }).n;
  const entries = (db.prepare(
    "SELECT COUNT(*) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.account_id = ? AND t.kind = 'transfer'",
  ).get(accountId) as { n: number }).n;
  return vals === 0 && entries === 0 ? { amount: a.anchor_balance, date: a.anchor_date } : null;
}

/** "It's the value": keep the figure as the account's value on that date; money put in starts from nothing. */
export function openingIsValue(db: DB, accountId: number) {
  const a = investment(db, accountId);
  const choice = needsOpeningChoice(db, accountId);
  if (!choice) throw new ValidationError('Nothing to change on this account');
  tx(db, () => {
    setValuation(db, accountId, choice.date > todayIso() ? todayIso() : choice.date, a.anchor_balance, 'manual');
    db.prepare('UPDATE accounts SET anchor_balance = 0 WHERE id = ?').run(accountId);
  });
}

/** "It's money I put in": record it as a payment on that date; until you update the value, it's worth what you put in. */
export function openingIsPutIn(db: DB, accountId: number) {
  const a = investment(db, accountId);
  const choice = needsOpeningChoice(db, accountId);
  if (!choice) throw new ValidationError('Nothing to change on this account');
  const date = choice.date > todayIso() ? todayIso() : choice.date;
  tx(db, () => {
    const r = db.prepare("INSERT INTO transactions (date, period, description, merchant, kind, paid_outside) VALUES (?, ?, 'Money put in: Opening balance', 'money put in', 'transfer', 'other')")
      .run(date, monthOf(date));
    db.prepare('INSERT INTO postings (transaction_id, account_id, amount) VALUES (?, ?, ?)').run(Number(r.lastInsertRowid), accountId, a.anchor_balance);
    setValuation(db, accountId, date, a.anchor_balance, 'manual');
    db.prepare('UPDATE accounts SET anchor_balance = 0 WHERE id = ?').run(accountId);
  });
}

export function addMoneyPutIn(db: DB, accountId: number, i: PutInInput): number {
  const a = investment(db, accountId);
  check(i);
  if (needsOpeningChoice(db, accountId)) throw new ValidationError('First say whether the balance you entered is its value or money you put in');
  if (i.notThisYear && a.wrapper !== 'isa') throw new ValidationError('Only ISAs have an allowance');
  let id = 0;
  tx(db, () => {
    if (i.fromAccountId) {
      const from = db.prepare('SELECT id, name FROM accounts WHERE id = ?').get(i.fromAccountId) as { id: number; name: string } | undefined;
      if (!from || from.id === accountId) throw new ValidationError('Choose the account it came from');
      // Already on a statement? Don't record it twice.
      const dup = db.prepare(
        `SELECT t.date FROM transactions t JOIN postings pin ON pin.transaction_id = t.id AND pin.account_id = ? AND pin.amount = ?
         JOIN postings pout ON pout.transaction_id = t.id AND pout.account_id = ? AND pout.amount = ?
         WHERE t.kind = 'transfer' AND t.date BETWEEN ? AND ?`,
      ).get(accountId, i.amount, from.id, -i.amount, addDays(i.date, -5), addDays(i.date, 5)) as { date: string } | undefined;
      if (dup) throw new ValidationError(`That's already recorded: ${from.name} → ${a.name} on ${dup.date}`);
      id = createTransaction(db, simpleToPostings({ kind: 'transfer', date: i.date, description: describe(i.note), accountId: from.id, toAccountId: accountId, amount: i.amount } as any));
    } else {
      const r = db.prepare("INSERT INTO transactions (date, period, description, merchant, kind, paid_outside) VALUES (?, ?, ?, 'money put in', 'transfer', 'other')")
        .run(i.date, monthOf(i.date), describe(i.note));
      id = Number(r.lastInsertRowid);
      db.prepare('INSERT INTO postings (transaction_id, account_id, amount) VALUES (?, ?, ?)').run(id, accountId, i.amount);
    }
    if (i.notThisYear) setEarlierYearTransfer(db, `tx:${id}`, true);
  });
  return id;
}

/** Change an entry recorded from outside Coil (a running total you update as you pay in more, say). */
export function updateMoneyPutIn(db: DB, accountId: number, txnId: number, i: PutInInput) {
  const a = investment(db, accountId);
  check(i);
  const t = db.prepare(
    "SELECT t.id, t.paid_outside FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE t.id = ? AND p.account_id = ? AND t.kind = 'transfer'",
  ).get(txnId, accountId) as { id: number; paid_outside: string | null } | undefined;
  if (!t) throw new ValidationError('Entry not found');
  if (i.notThisYear && a.wrapper !== 'isa') throw new ValidationError('Only ISAs have an allowance');
  tx(db, () => {
    if (t.paid_outside) {
      db.prepare("UPDATE transactions SET date = ?, period = ?, description = ?, updated_at = datetime('now') WHERE id = ?").run(i.date, monthOf(i.date), describe(i.note), txnId);
      db.prepare('UPDATE postings SET amount = ? WHERE transaction_id = ?').run(i.amount, txnId);
    }
    // A transfer from one of your accounts is changed on Transactions; here only its allowance setting.
    setEarlierYearTransfer(db, `tx:${txnId}`, !!i.notThisYear);
  });
}

export function deleteMoneyPutIn(db: DB, accountId: number, txnId: number) {
  investment(db, accountId);
  const t = db.prepare("SELECT t.id FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE t.id = ? AND p.account_id = ? AND t.paid_outside IS NOT NULL").get(txnId, accountId);
  if (!t) throw new ValidationError('Only entries recorded here can be deleted here; delete a transfer on Transactions');
  tx(db, () => { deleteTransaction(db, txnId); setEarlierYearTransfer(db, `tx:${txnId}`, false); });
}

/** Every payment in or out of the account, newest first, with where it came from. */
export function listMoneyPutIn(db: DB, accountId: number) {
  investment(db, accountId);
  const earlier = earlierYearTransfers(db);
  return (db.prepare(
    `SELECT t.id, t.date, t.description, p.amount, t.paid_outside IS NOT NULL AS outside,
            (SELECT a.name FROM postings p2 JOIN accounts a ON a.id = p2.account_id WHERE p2.transaction_id = t.id AND p2.account_id != ? LIMIT 1) AS other
     FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND t.kind = 'transfer' ORDER BY t.date DESC, t.id DESC`,
  ).all(accountId, accountId) as any[]).map((r) => ({
    id: r.id, date: r.date, amount: r.amount, outside: !!r.outside,
    from: r.outside ? null : r.other, note: r.description.replace(/^Money put in:?\s*/, '') || null,
    notThisYear: earlier.has(`tx:${r.id}`),
  }));
}
