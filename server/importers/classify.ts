/**
 * Classifies a bank statement against the ledger: for each row, whether it's already there
 * (imported, entered by hand, filed to another card, or the other side of a transfer) and which entry,
 * and for a row that isn't, how to record it.
 *
 * It works on a whole statement because rows compete for entries: two identical rows can't both
 * link to one hand-entered payment, and an exact fingerprint beats a loose match. See docs/specs/import-classify.md.
 */
import { type DB } from '../db.ts';
import { addDays, daysBetween } from '../dates.ts';
import { isLiability, type Kind } from '../ledger.ts';
import { loadRules, suggest, type Suggestion as RuleOrHistory } from './categorise.ts';
import { smartCategory } from './smart.ts';
import { guessPayback } from '../owed.ts';
import { captureCandidates, judge, type CaptureCandidate } from '../captures.ts';
import { aliasesFrom, compareNames, sentence } from '../matching.ts';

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
  | 'transfer_side'
  /** An Apple Pay capture awaiting this statement: the same amount and place, the nearest one. */
  | 'capture'
  /** Might be a capture, but Coil can't tell: which one, a name it doesn't know, or a tip. For you to check. */
  | 'capture_review';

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
  /** 'capture' and 'capture_review': the capture, why it needs checking, how much more the card charged, and why in words. */
  capture?: { captureId: number; review?: 'tip' | 'several' | 'name'; tip?: number; others?: number; why?: string };
}

interface Account { id: number; name: string; type: string }

/** How to record a row that isn't in the ledger yet. */
export interface RowSuggestion {
  kind: Kind;
  categoryId: number | null;
  transferAccountId: number | null;
  /** The description to use: a rule can rename it. */
  description: string;
  /** Where the suggestion came from; 'match' is a pay-back. */
  source: 'rule' | 'history' | 'smart' | 'match' | 'none';
  /** For smart suggestions: the word that matched (e.g. "mcdonald"). */
  smartMatch?: string;
  /** Money in that looks like someone paying back their share of a payment. */
  paysBack?: { owedId: number; name: string; forDescription: string; forDate: string };
}

/** Each row is either in the ledger already (and which entry), or new (and how to record it). */
export type Decision = { match: Match; suggestion?: undefined } | { match: null; suggestion: RowSuggestion };

/**
 * The whole classification, one decision per row in the same order. A row that matches the ledger
 * gets no suggestion. For the rest, in order of strength:
 *   1. a rule you made, 2. how you recorded the same merchant before, 3. the name of one of your
 *   accounts in it (a transfer), 4. a well-known merchant or tell-tale word.
 * Money in that fits what someone owes you is their pay-back, whatever 1–4 said.
 */
export function classifyStatement(db: DB, accountId: number, rows: StatementRow[]): Decision[] {
  const account = accountFor(db, accountId);
  const rules = loadRules(db);
  const ruleOrHistory = new Map<StatementRow, RuleOrHistory>();
  const firstGuess = (r: StatementRow) => {
    if (!ruleOrHistory.has(r)) ruleOrHistory.set(r, suggest(db, rules, accountId, r.description, r.amount, r.date));
    return ruleOrHistory.get(r)!;
  };
  const matches = findMatches(db, account, rows, (r) => firstGuess(r).kind);
  const others = db.prepare('SELECT id, name, type, institution FROM accounts WHERE id != ? AND archived = 0').all(accountId) as unknown as OtherAccount[];

  const decisions = rows.map((r, i): Decision => {
    const match = matches[i];
    if (match) return { match };
    const guess = firstGuess(r);
    let { kind, categoryId, transferAccountId } = guess;
    let source: RowSuggestion['source'] = guess.source;
    // (A transfer with no account means past payments went to more than one account: ask, don't guess.)
    if (source === 'none' && !(kind === 'transfer' && transferAccountId == null)) {
      const hinted = transferHint(r.description, r.amount, account, others);
      if (hinted !== undefined) { kind = 'transfer'; transferAccountId = hinted; }
    }
    let smartMatch: string | undefined;
    if (source === 'none' && kind !== 'transfer' && !categoryId) {
      const smart = smartCategory(db, guess.description, r.amount);
      if (smart) { kind = smart.kind; categoryId = smart.categoryId; source = 'smart'; smartMatch = smart.matched; }
    }
    return { match: null, suggestion: { kind, categoryId, transferAccountId, description: guess.description, source, smartMatch } };
  });

  // Pay-backs: their name in it, no more than they still owe. Oldest first, so a part payment
  // doesn't take what an earlier, fuller one pays. Not on a card: money in there is a repayment or refund.
  if (!isLiability(account.type)) {
    const owedTaken = new Map<number, number>();
    const incoming = rows.map((r, i) => ({ r, d: decisions[i] }))
      .filter(({ r, d }) => d.suggestion && d.suggestion.kind !== 'transfer' && r.amount > 0)
      .sort((x, y) => x.r.date.localeCompare(y.r.date) || x.r.index - y.r.index);
    for (const { r, d } of incoming) {
      const s = d.suggestion!;
      const back = guessPayback(db, `${s.description} ${r.bankDescription}`, r.amount, r.date, accountId, owedTaken);
      if (!back) continue;
      Object.assign(s, { kind: 'expense', categoryId: back.categoryId, transferAccountId: null, source: 'match', smartMatch: undefined,
        paysBack: { owedId: back.owedId, name: back.name, forDescription: back.forDescription, forDate: back.forDate } });
    }
  }
  return decisions;
}

function accountFor(db: DB, accountId: number): Account {
  const account = db.prepare('SELECT id, name, type FROM accounts WHERE id = ?').get(accountId) as unknown as Account | undefined;
  if (!account) throw new Error(`No account ${accountId}`);
  return account;
}

/** `suggestedKind` is only asked for rows that might be the other side of a transfer. */
function findMatches(db: DB, account: Account, rows: StatementRow[], suggestedKind: (r: StatementRow) => Kind): (Match | null)[] {
  const accountId = account.id;
  const fileHashes = new Set(rows.map((r) => r.hash));
  const taken = new Set<number>();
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
  const loose = {
    hand_entered: db.prepare(LOOSE_SQL.hand_entered(false)),
    wrong_card: db.prepare(LOOSE_SQL.wrong_card(false)),
    transfer_side: db.prepare(LOOSE_SQL.transfer_side(false)),
  };
  const candidates = (type: LooseMatch, r: StatementRow) => loose[type].all(...looseParams(type, accountId, r), r.date) as any[];

  const at = (x: any, type: MatchType, accountName = account.name): Match =>
    ({ type, transactionId: x.id, postingId: x.posting_id, date: x.date, description: x.description, accountName });
  const result: (Match | null | undefined)[] = rows.map(() => undefined);
  const fingerprinted = rows.map((r) => sameFingerprint.get(accountId, r.hash) as any);
  rows.forEach((r, i) => { if (fingerprinted[i]) result[i] = at(fingerprinted[i], 'already'); });
  const fromCapture = (c: CaptureCandidate, capture: Match['capture']): Match => ({
    type: capture!.review ? 'capture_review' : 'capture', transactionId: c.transactionId, postingId: c.postingId, date: c.date, description: c.description,
    accountName: account.name, kind: 'expense', capture });

  // Apple Pay captures first, nearest date first across the whole statement, so the closest row gets each one.
  // Only captures the matcher is sure of are paired here: same amount, place and account, close in date.
  // Two captures equally near on different days: Coil can't tell which, so it asks.
  const aliases = aliasesFrom(db);
  const ctx = { aliases, accountName: account.name };
  const pairs: { i: number; c: CaptureCandidate; d: number; why: string }[] = [];
  const byRow = new Map<number, CaptureCandidate[]>();
  const unsureByRow = new Map<number, { c: CaptureCandidate; why: string }[]>();
  rows.forEach((r, i) => {
    if (result[i]) return;
    const sure: CaptureCandidate[] = [], unsure: { c: CaptureCandidate; why: string }[] = [];
    for (const c of captureCandidates(db, accountId, r, 'exact')) {
      const cmp = judge(db, accountId, r, c, ctx);
      if (cmp.verdict === 'same') { sure.push(c); pairs.push({ i, c, d: Math.abs(cmp.days), why: sentence(cmp) }); }
      else if (cmp.verdict === 'unsure') unsure.push({ c, why: sentence(cmp) });
    }
    byRow.set(i, sure);
    unsureByRow.set(i, unsure);
  });
  pairs.sort((a, b) => a.d - b.d || a.i - b.i);
  for (const { i, c, d, why } of pairs) {
    if (result[i] !== undefined || taken.has(c.postingId)) continue;
    const tied = byRow.get(i)!.filter((x) => !taken.has(x.postingId) && Math.abs(daysBetween(rows[i].date, x.date)) === d);
    if (tied.length > 1 && new Set(tied.map((x) => x.date)).size > 1) {
      result[i] = fromCapture(c, { captureId: c.captureId, review: 'several', others: tied.length - 1, why: `${tied.length} purchases from your iPhone are as close to this row` });
      continue;
    }
    taken.add(c.postingId);
    result[i] = fromCapture(c, { captureId: c.captureId, why });
  }

  return rows.map((r, i): Match | null => {
    if (result[i] !== undefined) return result[i]!;

    // Not one this file has an exact match for: a loose match never takes an entry another row matches exactly.
    const earlier = free(sameDayAndAmount.all(accountId, r.amount, r.date) as any[], (x) => !fileHashes.has(x.import_hash));
    if (earlier) return at(earlier, 'other_download');

    // Entered by hand: never one whose name says it's somewhere else.
    const manual = free(candidates('hand_entered', r), (x) => compareNames(x.description, r.bankDescription || r.description, aliases) !== 'conflict');
    if (manual) return { ...at(manual, 'hand_entered'), kind: manual.kind };

    // A capture that could be this row, but Coil isn't sure (a name it doesn't know, a date that's off). You say.
    const maybe = unsureByRow.get(i)?.find((x) => !taken.has(x.c.postingId));
    if (maybe) return fromCapture(maybe.c, { captureId: maybe.c.captureId, review: 'name', why: maybe.why });

    // The card charged more than Wallet showed: a tip, perhaps. Never taken for granted, and never somewhere else.
    for (const tipped of captureCandidates(db, accountId, r, 'tip')) {
      if (taken.has(tipped.postingId)) continue;
      const cmp = judge(db, accountId, r, tipped, ctx);
      if (cmp.verdict !== 'distinct') return fromCapture(tipped, { captureId: tipped.captureId, review: 'tip', tip: tipped.amount - r.amount, why: sentence(cmp) });
    }

    // Both Amex cards look the same on a bank statement, so a payment can be filed to the wrong one.
    if (couldBeOnWrongCard(account, r)) {
      const wrong = free(candidates('wrong_card', r));
      if (wrong) return { ...at(wrong, 'wrong_card', wrong.account_name), fromAccountName: wrong.from_name };
    }

    // E.g. the card's "PAYMENT RECEIVED" ↔ the current account's card-payment debit.
    const sides = candidates('transfer_side', r);
    const other = sides.length ? free(sides, (x) => looksLikeTransfer(r, suggestedKind(r), account, x)) : undefined;
    if (other) return at(other, 'transfer_side', other.account_name);
    return null;
  });
}

/** The matches that aren't certain: you choose whether to use them, and Import checks they still hold. */
export type LooseMatch = 'hand_entered' | 'wrong_card' | 'transfer_side';

/**
 * What each loose match is, written once. With `onePosting` false: a row's candidates, nearest first
 * (the row's date is the last parameter). With it true: whether one entry still qualifies (its posting id last).
 */
const LOOSE_SQL: Record<LooseMatch, (onePosting: boolean) => string> = {
  // Entered by hand (or created as the other side of a transfer), not yet imported, not paid outside your accounts.
  // Apple Pay captures are matched as captures, by the matcher, never as this.
  hand_entered: (one) =>
    `SELECT MIN(p.id) AS posting_id, t.id, t.date, t.description, t.kind FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND ${TOTAL_ON_ACCOUNT} = ? AND p.import_hash IS NULL AND t.date BETWEEN ? AND ? AND t.paid_outside IS NULL
       AND NOT EXISTS (SELECT 1 FROM captures c WHERE c.transaction_id = t.id AND c.status = 'posted')
     GROUP BY t.id ${one ? 'HAVING MIN(p.id) = ?' : 'ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5'}`,
  // A transfer your bank statement recorded (its side imported) to another card, whose side isn't imported.
  wrong_card: (one) =>
    `SELECT p.id AS posting_id, t.id, t.date, t.description, a.name AS account_name, oa.name AS from_name
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
     JOIN postings o ON o.transaction_id = t.id AND o.id != p.id AND o.import_hash IS NOT NULL
     JOIN accounts oa ON oa.id = o.account_id
     WHERE t.kind = 'transfer' AND p.account_id != ? AND p.amount = ? AND p.import_hash IS NULL
       AND a.type IN ('credit_card','loan','other_liability') AND t.date BETWEEN ? AND ?
       AND (SELECT COUNT(*) FROM postings x WHERE x.transaction_id = t.id) = 2
     ${one ? 'AND p.id = ?' : 'ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5'}`,
  // Spending or income on another account, on its own: not yet a transfer.
  transfer_side: (one) =>
    `SELECT p.id AS posting_id, t.id, t.date, t.description, a.name AS account_name
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
     WHERE p.account_id != ? AND p.amount = ? AND t.kind != 'transfer' AND t.date BETWEEN ? AND ?
       AND (SELECT COUNT(*) FROM postings p2 WHERE p2.transaction_id = t.id) = 1
     ${one ? 'AND p.id = ?' : 'ORDER BY ABS(julianday(t.date) - julianday(?)) LIMIT 5'}`,
};

function looseParams(type: LooseMatch, accountId: number, r: { date: string; amount: number }): (string | number)[] {
  const from = addDays(r.date, -MATCH_WINDOW_DAYS), to = addDays(r.date, MATCH_WINDOW_DAYS);
  if (type === 'hand_entered') return [accountId, r.amount, from, to];
  if (type === 'wrong_card') return [accountId, r.amount, addDays(from, -1), addDays(to, 1)];
  return [accountId, -r.amount, from, to];
}

/** Money in on a card or loan: a payment that may have been filed to another card. */
const couldBeOnWrongCard = (account: Account, r: { amount: number }) => r.amount > 0 && isLiability(account.type);

/**
 * Does a loose match the preview offered still hold? The ledger may have changed since:
 * the entry edited, imported by another row, or paired already.
 */
export function stillMatches(db: DB, accountId: number, row: { date: string; amount: number }, type: LooseMatch, postingId: number): boolean {
  if (type === 'wrong_card' && !couldBeOnWrongCard(accountFor(db, accountId), row)) return false;
  return !!db.prepare(LOOSE_SQL[type](true)).get(...looseParams(type, accountId, row), postingId);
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

interface OtherAccount { id: number; name: string; type: string; institution: string | null }

/** One of your other accounts named in the description: the account a transfer is with (null: one of them, can't tell which). */
function transferHint(description: string, amount: number, account: Account, others: OtherAccount[]): number | null | undefined {
  const d = description.toLowerCase();
  // Money arriving on a card is almost always a repayment from one of your accounts.
  if (isLiability(account.type) && amount > 0 && TRANSFER_WORDS.test(description)) return null;
  for (const o of others) {
    const words = [o.institution, o.name].filter(Boolean).map((s) => s!.toLowerCase());
    if (o.institution?.toLowerCase().includes('american express')) words.push('amex', 'american exp');
    if (o.institution?.toLowerCase().includes('trading 212')) words.push('trading212', 'trading 212');
    const savingsLike = ['savings', 'investment', 'pot'].includes(o.type) && amount < 0;
    if (words.some((w) => w.length >= 4 && d.includes(w)) && (isLiability(o.type) || savingsLike || TRANSFER_WORDS.test(description))) {
      return o.id;
    }
  }
  return undefined;
}
