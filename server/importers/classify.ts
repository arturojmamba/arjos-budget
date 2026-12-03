/**
 * Classifies a bank statement against the ledger: for each row, whether it's already there
 * (imported, entered by hand, filed to another card, or the other side of a transfer) and which entry.
 *
 * It works on a whole statement because rows compete for entries: two identical rows can't both
 * link to one hand-entered payment, and an exact fingerprint beats a loose match. See docs/specs/import-classify.md.
 */
import { type DB } from '../db.ts';
import { addDays, daysBetween } from '../dates.ts';
import { isLiability, type Kind } from '../ledger.ts';
import { loadRules, suggest } from './categorise.ts';

/** A transaction's total on one account: a split purchase is one bank row however many categories it's in. */
export const TOTAL_ON_ACCOUNT = '(SELECT SUM(p2.amount) FROM postings p2 WHERE p2.transaction_id = t.id AND p2.account_id = p.account_id)';

/** How many days either side of a row's date a hand-entered entry or a transfer's other side can be. */
export const MATCH_WINDOW_DAYS = 4;

/** A bank row to classify: parsed, valid, with its fingerprint. */
export interface StatementRow {
  index: number;
  date: string;
  amount: number;
  description: string;
  bankDescription: string;
  hash: string;
}

export type MatchType =
  /** The same row, imported before (same fingerprint). */
  | 'already'
  /** The same row from a different download of this account (a CSV, then the bank's Excel file): same date and amount. */
  | 'other_download'
  /** Entered by hand (or created as the other side of a transfer) and not yet imported. */
  | 'hand_entered'
  /** A card payment your bank statement recorded, filed to a different card. */
  | 'wrong_card'
  /** The other side of a transfer recorded on another account. */
  | 'transfer_side';

export interface Match {
  type: MatchType;
  transactionId: number;
  postingId: number;
  date: string;
  description: string;
  /** The account the matched entry is on. */
  accountName: string;
  /** 'hand_entered': the entry's kind. */
  kind?: Kind;
  /** 'wrong_card': the account that paid it. */
  fromAccountName?: string;
}

interface Account { id: number; name: string; type: string }

/** One result per row, in the same order: what it matches in the ledger, or null for a new transaction. */
export function matchStatement(db: DB, accountId: number, rows: StatementRow[]): (Match | null)[] {
  const account = db.prepare('SELECT id, name, type FROM accounts WHERE id = ?').get(accountId) as unknown as Account | undefined;
  if (!account) throw new Error(`No account ${accountId}`);
  const fileHashes = new Set(rows.map((r) => r.hash));
  const taken = new Set<number>();
  const rules = loadRules(db);
  const free = <T extends { posting_id: number }>(list: T[], ok: (x: T) => boolean = () => true) => {
    const x = list.find((c) => !taken.has(c.posting_id) && ok(c));
    if (x) taken.add(x.posting_id);
    return x;
  };

  const sameFingerprint = db.prepare(
    `SELECT p.id AS posting_id, t.id, t.date, t.description FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND p.import_hash = ?`);
  const sameDayAndAmount = db.prepare(
    `SELECT p.id AS posting_id, p.import_hash, t.id, t.date, t.description FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND ${TOTAL_ON_ACCOUNT} = ? AND t.date = ? AND p.import_hash IS NOT NULL ORDER BY p.id`);
  const handEntered = db.prepare(
    `SELECT MIN(p.id) AS posting_id, t.id, t.date, t.description, t.kind FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND ${TOTAL_ON_ACCOUNT} = ? AND p.import_hash IS NULL AND t.date BETWEEN ? AND ? AND t.paid_outside IS NULL
     GROUP BY t.id ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5`);
  const onAnotherCard = db.prepare(
    `SELECT p.id AS posting_id, t.id, t.date, t.description, a.name AS account_name, oa.name AS from_name
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
     JOIN postings o ON o.transaction_id = t.id AND o.id != p.id AND o.import_hash IS NOT NULL
     JOIN accounts oa ON oa.id = o.account_id
     WHERE t.kind = 'transfer' AND p.account_id != ? AND p.amount = ? AND p.import_hash IS NULL
       AND a.type IN ('credit_card','loan','other_liability') AND t.date BETWEEN ? AND ?
       AND (SELECT COUNT(*) FROM postings x WHERE x.transaction_id = t.id) = 2
     ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5`);
  const oneSided = db.prepare(
    `SELECT p.id AS posting_id, t.id, t.date, t.description, a.name AS account_name
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
     WHERE p.account_id != ? AND p.amount = ? AND t.kind != 'transfer' AND t.date BETWEEN ? AND ?
       AND (SELECT COUNT(*) FROM postings p2 WHERE p2.transaction_id = t.id) = 1
     ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5`);

  return rows.map((r): Match | null => {
    const at = (x: any, type: MatchType, accountName = account.name): Match =>
      ({ type, transactionId: x.id, postingId: x.posting_id, date: x.date, description: x.description, accountName });
    const exact = sameFingerprint.get(accountId, r.hash);
    if (exact) return at(exact, 'already');

    // Not one this file has an exact match for: a loose match never takes an entry another row matches exactly.
    const earlier = free(sameDayAndAmount.all(accountId, r.amount, r.date) as any[], (x) => !fileHashes.has(x.import_hash));
    if (earlier) return at(earlier, 'other_download');

    const from = addDays(r.date, -MATCH_WINDOW_DAYS), to = addDays(r.date, MATCH_WINDOW_DAYS);
    const manual = free(handEntered.all(accountId, r.amount, from, to, r.date) as any[]);
    if (manual) return { ...at(manual, 'hand_entered'), kind: manual.kind };

    // Both Amex cards look the same on a bank statement, so a payment can be filed to the wrong one.
    if (r.amount > 0 && isLiability(account.type)) {
      const wrong = free(onAnotherCard.all(accountId, r.amount, addDays(from, -1), addDays(to, 1), r.date) as any[]);
      if (wrong) return { ...at(wrong, 'wrong_card', wrong.account_name), fromAccountName: wrong.from_name };
    }

    // E.g. the card's "PAYMENT RECEIVED" ↔ the current account's card-payment debit.
    const kind = suggest(db, rules, accountId, r.description, r.amount, r.date).kind;
    const other = free(oneSided.all(accountId, -r.amount, from, to, r.date) as any[], (x) => looksLikeTransfer(r, kind, account, x));
    if (other) return at(other, 'transfer_side', other.account_name);
    return null;
  });
}

const TRANSFER_WORDS = /\b(payment|thank you|transfer|tfr|to a\/c|from a\/c|repayment|direct debit|dd|savings|pot|space|top ?up)\b/i;

/** Does the row look like it belongs with a one-sided entry on another account? */
function looksLikeTransfer(r: StatementRow, suggestedKind: Kind, account: Account, other: { description: string; date: string }): boolean {
  // Card repayments and transfers are rarely categorised as normal spending by
  // rules; accept a match when the wording looks like a transfer or one side is a card.
  if (suggestedKind === 'transfer') return true;
  if (isLiability(account.type)) return true;
  if (TRANSFER_WORDS.test(r.description) || TRANSFER_WORDS.test(other.description)) return true;
  return Math.abs(daysBetween(r.date, other.date)) <= 1;
}

/** Wording that says money moved between your own accounts. */
export const looksLikeTransferWords = (s: string) => TRANSFER_WORDS.test(s);
