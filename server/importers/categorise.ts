import type { DB } from '../db.ts';
import { normaliseMerchant, type CategoryOrigin } from '../ledger.ts';
import { smartCategory } from './smart.ts';

export interface Suggestion {
  kind: 'expense' | 'income' | 'transfer';
  categoryId: number | null;
  transferAccountId: number | null;
  description: string;
  source: 'rule' | 'history' | 'none';
  ruleId?: number;
  /** What to store as the category's origin when this suggestion is used (rule: its pattern; history: the transaction). */
  origin?: CategoryOrigin;
}

export interface RuleRow {
  id: number;
  pattern: string;
  match_type: string;
  account_id: number | null;
  category_id: number | null;
  transfer_account_id: number | null;
  rename_to: string | null;
  cat_kind: string | null;
}

export function loadRules(db: DB): RuleRow[] {
  return db
    .prepare(
      `SELECT r.*, c.kind AS cat_kind FROM rules r LEFT JOIN categories c ON c.id = r.category_id
       ORDER BY r.priority DESC, LENGTH(r.pattern) DESC, r.id DESC`,
    )
    .all() as unknown as RuleRow[];
}

export function ruleMatches(rule: RuleRow, description: string): boolean {
  const d = description.toLowerCase();
  const p = rule.pattern.toLowerCase();
  switch (rule.match_type) {
    case 'exact':
      return d === p;
    case 'starts_with':
      return d.startsWith(p);
    case 'regex':
      try {
        return new RegExp(rule.pattern, 'i').test(description);
      } catch {
        return false;
      }
    default:
      return d.includes(p);
  }
}

/**
 * Suggest how to record an imported row:
 *  1. user rules (most specific first),
 *  2. how you categorised the same merchant last time,
 *  3. fall back to income/expense by sign, uncategorised.
 */
export function suggest(db: DB, rules: RuleRow[], accountId: number, description: string, amount: number, date?: string | null): Suggestion {
  const merchantForRules = normaliseMerchant(description);
  for (const rule of rules) {
    if (rule.account_id != null && rule.account_id !== accountId) continue;
    if (!ruleMatches(rule, description) && !ruleMatches(rule, merchantForRules)) continue;
    const desc = rule.rename_to || description;
    if (rule.transfer_account_id && rule.transfer_account_id !== accountId) {
      return { kind: 'transfer', categoryId: null, transferAccountId: rule.transfer_account_id, description: desc, source: 'rule', ruleId: rule.id };
    }
    if (rule.category_id && rule.cat_kind) {
      // An expense category on money coming in is a refund; still an expense.
      return { kind: rule.cat_kind as 'expense' | 'income', categoryId: rule.category_id, transferAccountId: null, description: desc, source: 'rule', ruleId: rule.id,
        origin: ruleOrigin(rule) };
    }
    if (rule.rename_to) description = rule.rename_to;
  }

  const merchant = normaliseMerchant(description);
  if (merchant) {
    const prev = db
      .prepare(
        `SELECT t.id, t.date, t.kind, p.category_id, t.description,
                (SELECT p2.account_id FROM postings p2 WHERE p2.transaction_id = t.id AND p2.account_id != ? LIMIT 1) AS other_account
         FROM transactions t JOIN postings p ON p.transaction_id = t.id
         WHERE t.merchant = ? AND p.account_id = ? AND (p.category_id IS NOT NULL OR t.kind = 'transfer')
         ORDER BY t.date DESC, t.id DESC LIMIT 1`,
      )
      .get(accountId, merchant, accountId) as { id: number; date: string; description: string; kind: string; category_id: number | null; other_account: number | null } | undefined;
    if (prev) {
      if (prev.kind === 'transfer' && prev.other_account) {
        // The same description has paid more than one account before (both Amex cards show as "AMERICAN EXPRESS"):
        // pick the card whose payment is due around this date, or ask rather than guess.
        const others = (db.prepare(
          `SELECT DISTINCT p2.account_id AS id, d.due_day FROM transactions t JOIN postings p ON p.transaction_id = t.id
           JOIN postings p2 ON p2.transaction_id = t.id AND p2.account_id != p.account_id
           JOIN accounts a ON a.id = p2.account_id AND a.archived = 0
           LEFT JOIN debts d ON d.account_id = p2.account_id
           WHERE t.merchant = ? AND p.account_id = ? AND t.kind = 'transfer'`,
        ).all(merchant, accountId) as { id: number; due_day: number | null }[]);
        if (others.length > 1) {
          const day = date ? Number(date.slice(8, 10)) : null;
          const near = (d: number | null) => (day == null || d == null ? 99 : Math.min(Math.abs(day - d), 31 - Math.abs(day - d)));
          const close = others.filter((o) => near(o.due_day) <= 3);
          if (close.length === 1) return { kind: 'transfer', categoryId: null, transferAccountId: close[0].id, description, source: 'history' };
          return { kind: 'transfer', categoryId: null, transferAccountId: null, description, source: 'none' };
        }
        return { kind: 'transfer', categoryId: null, transferAccountId: prev.other_account, description, source: 'history' };
      }
      if (prev.category_id) {
        return { kind: prev.kind as 'expense' | 'income', categoryId: prev.category_id, transferAccountId: null, description, source: 'history', origin: historyOrigin(prev) };
      }
    }
    // Same merchant on a different account (e.g. a supermarket on a card, then on the current account).
    const any = db
      .prepare(
        `SELECT t.id, t.date, t.description, t.kind, p.category_id FROM transactions t JOIN postings p ON p.transaction_id = t.id
         WHERE t.merchant = ? AND p.category_id IS NOT NULL AND t.kind = ? ORDER BY t.date DESC LIMIT 1`,
      )
      .get(merchant, amount < 0 ? 'expense' : 'income') as { id: number; date: string; description: string; kind: string; category_id: number } | undefined;
    if (any) return { kind: any.kind as 'expense' | 'income', categoryId: any.category_id, transferAccountId: null, description, source: 'history', origin: historyOrigin(any) };
  }

  return { kind: amount < 0 ? 'expense' : 'income', categoryId: null, transferAccountId: null, description, source: 'none' };
}

export const ruleOrigin = (rule: { id: number; pattern: string; match_type: string }): CategoryOrigin =>
  ({ source: 'rule', ruleId: rule.id, basis: { pattern: rule.pattern, matchType: rule.match_type } });
const historyOrigin = (t: { id: number; date: string; description: string }): CategoryOrigin =>
  ({ source: 'history', basis: { transactionId: t.id, date: t.date, description: t.description } });

export interface Categorised {
  kind: 'expense' | 'income' | 'transfer';
  categoryId: number | null;
  transferAccountId: number | null;
  /** The description to record: a rule can rename it. */
  description: string;
  source: 'rule' | 'history' | 'smart' | 'none';
  /** What to store with the category; null when there's no category. */
  origin: CategoryOrigin | null;
  ruleId?: number;
  smartMatch?: string;
}

/**
 * The one way Coil picks a category, for statement rows, Apple Pay, bank alerts, receipts and the category
 * suggested while you type (docs/specs/rules.md): a rule you made, then how the same place was filed before,
 * then (statements only) the name of one of your accounts, then the built-in merchant list.
 *
 * `only` is for a payment whose kind is already known: 'expense' or 'income' accept only a category of that
 * kind, and 'category' any category but never a transfer. An answer that doesn't fit falls through to the next.
 */
export function categorise(db: DB, rules: RuleRow[], row: { accountId: number; description: string; amount: number; date?: string | null },
  opts: { only?: 'expense' | 'income' | 'category'; transferHint?: () => number | null | undefined; guess?: Suggestion } = {}): Categorised {
  const guess = opts.guess ?? suggest(db, rules, row.accountId, row.description, row.amount, row.date);
  const fits = (kind: string) => (opts.only === 'category' ? kind !== 'transfer' : opts.only ? kind === opts.only : true);
  if (opts.only) {
    // The payment's kind is known, so a transfer rule's new name doesn't apply, and the merchant list reads its own words.
    const description = guess.kind === 'transfer' ? row.description : guess.description;
    if (guess.categoryId && fits(guess.kind)) return { ...guess, transferAccountId: null, description, origin: guess.origin ?? null };
    const smart = smartCategory(db, row.description, row.amount);
    const kind = opts.only === 'category' ? (row.amount < 0 ? 'expense' : 'income') : opts.only;
    if (smart && fits(smart.kind)) {
      return { kind: smart.kind, categoryId: smart.categoryId, transferAccountId: null, description, source: 'smart', smartMatch: smart.matched,
        origin: { source: 'smart', basis: { matched: smart.matched } } };
    }
    return { kind, categoryId: null, transferAccountId: null, description, source: 'none', origin: null };
  }
  let { kind, categoryId, transferAccountId } = guess;
  // (A transfer with no account means past payments went to more than one account: ask, don't guess.)
  if (guess.source === 'none' && !(kind === 'transfer' && transferAccountId == null) && opts.transferHint) {
    const hinted = opts.transferHint();
    if (hinted !== undefined) { kind = 'transfer'; transferAccountId = hinted; }
  }
  if (guess.source === 'none' && kind !== 'transfer' && !categoryId) {
    const smart = smartCategory(db, guess.description, row.amount);
    if (smart) {
      return { kind: smart.kind, categoryId: smart.categoryId, transferAccountId: null, description: guess.description, source: 'smart', smartMatch: smart.matched,
        origin: { source: 'smart', basis: { matched: smart.matched } } };
    }
  }
  return { kind, categoryId, transferAccountId, description: guess.description, source: guess.source, ruleId: guess.ruleId, origin: categoryId ? guess.origin ?? null : null };
}
