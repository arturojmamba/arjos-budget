/**
 * How current the figures are, account by account (see GLOSSARY.md: Covers to).
 *
 *   - An account you import into is as current as the last date its statements cover ("covers to"),
 *     not the day you imported them: a November statement imported on 1 December has no December in it.
 *   - An account you add to by hand is as current as its latest entry; one that only has a balance,
 *     as the day you last set it.
 *   - An account with nothing in it yet says so.
 *
 * Overview's freshness line, its sheet, Needs you and whether a bill's payment can have been seen yet
 * all ask here.
 */
import { type DB } from './db.ts';
import { daysBetween, todayIso } from './dates.ts';

/** A statement this many days or more behind today is worth importing again, unless you imported it within as many days. */
export const BEHIND_DAYS = 7;
/** A statement ending longer than this before you imported it was an old one: importing it doesn't bring the account up to date. */
const OLD_STATEMENT_DAYS = 14;

export interface AccountFreshness {
  id: number; name: string; type: string;
  source: 'import' | 'manual' | 'none';
  /** Import: the day the latest statement was imported, and the last date any statement covers. */
  importedOn: string | null; coversTo: string | null;
  /** Manual: the latest transaction, or (balance only) the day the balance was last set. */
  lastEntry: string | null; balanceOnly: boolean;
  /** Import: how many days the statements are behind today. */
  behind: number | null;
  /** Import: a week or more behind, and worth importing again (what Needs you asks for). */
  due: boolean;
}

/** Everyday accounts only: the ones Free to spend counts (not pots, investments or loans). */
const TYPES = ['current', 'cash', 'credit_card', 'savings'];

/** The last date each imported account's statements cover. */
export function coverage(db: DB): Map<number, string> {
  const rows = db.prepare(
    'SELECT account_id AS id, MAX(covers_to) AS covers FROM import_batches WHERE covers_to IS NOT NULL GROUP BY account_id',
  ).all() as { id: number; covers: string }[];
  return new Map(rows.map((r) => [r.id, r.covers]));
}

/** A bank's file ends at its last transaction, often days before you downloaded it, so a recent import isn't asked for again. */
function importDue(covers: string, importedOn: string, today: string): boolean {
  if (daysBetween(covers, today) < BEHIND_DAYS) return false;
  const since = daysBetween(importedOn, today);
  return !(since >= 0 && since < BEHIND_DAYS && daysBetween(covers, importedOn) <= OLD_STATEMENT_DAYS);
}

export function accountFreshness(db: DB, today = todayIso()): AccountFreshness[] {
  const rows = db.prepare(
    `SELECT a.id, a.name, a.type, date(a.anchor_set_at) AS balance_set,
            (SELECT MAX(date(b.imported_at)) FROM import_batches b WHERE b.account_id = a.id) AS imported_on,
            (SELECT MAX(b.covers_to) FROM import_batches b WHERE b.account_id = a.id) AS covers_to,
            (SELECT date(b.imported_at) FROM import_batches b WHERE b.account_id = a.id ORDER BY b.covers_to DESC, b.imported_at DESC LIMIT 1) AS latest_on,
            (SELECT MAX(t.date) FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.account_id = a.id AND t.date <= ?) AS last_entry
     FROM accounts a
     WHERE a.archived = 0 AND a.parent_id IS NULL AND a.sync_provider IS NULL AND a.type IN (${TYPES.map((t) => `'${t}'`).join(',')})
     ORDER BY a.sort_order, a.id`,
  ).all(today) as { id: number; name: string; type: string; balance_set: string | null; imported_on: string | null; covers_to: string | null; latest_on: string | null; last_entry: string | null }[];
  return rows.map((r): AccountFreshness => {
    if (r.imported_on) {
      const covers = r.covers_to ?? r.last_entry;
      return { id: r.id, name: r.name, type: r.type, source: 'import', importedOn: r.imported_on, coversTo: covers, lastEntry: r.last_entry, balanceOnly: false,
        behind: covers ? Math.max(0, daysBetween(covers, today)) : null, due: !!covers && importDue(covers, r.latest_on ?? r.imported_on, today) };
    }
    if (r.last_entry) return { id: r.id, name: r.name, type: r.type, source: 'manual', importedOn: null, coversTo: null, lastEntry: r.last_entry, balanceOnly: false, behind: null, due: false };
    // A savings account (or similar) you keep a balance for without any transactions.
    if (r.type !== 'current' && r.balance_set) return { id: r.id, name: r.name, type: r.type, source: 'manual', importedOn: null, coversTo: null, lastEntry: r.balance_set, balanceOnly: true, behind: null, due: false };
    return { id: r.id, name: r.name, type: r.type, source: 'none', importedOn: null, coversTo: null, lastEntry: null, balanceOnly: false, behind: null, due: false };
  });
}

/** The summary Overview shows: the account furthest behind, and every one worth importing again. */
export function freshness(db: DB, today = todayIso()) {
  const accounts = accountFreshness(db, today);
  const imported = accounts.filter((a) => a.source === 'import' && a.coversTo);
  const oldest = imported.reduce<AccountFreshness | null>((o, a) => (!o || a.coversTo! < o.coversTo! ? a : o), null);
  const behind = imported.filter((a) => a.due);
  return { today, accounts, oldest, behind };
}
