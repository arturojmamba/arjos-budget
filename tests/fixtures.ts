/**
 * Test database with entirely fictional banks and accounts.
 * Real bank CSV formats (Lloyds, Amex…) are still exercised by the importer
 * tests, but every account, merchant, person and amount here is made up.
 */
import { openDb } from '../server/db.ts';
import { todayIso } from '../server/dates.ts';

export const TEST_ACCOUNTS = [
  { name: 'Northbank Current', type: 'current', institution: 'Northbank', colour: '#1d4ed8' },
  { name: 'Northbank Credit Card', type: 'credit_card', institution: 'Northbank', colour: '#3b82f6' },
  { name: 'Crest Card 1', type: 'credit_card', institution: 'Crest', colour: '#7c3aed' },
  { name: 'Crest Card 2', type: 'credit_card', institution: 'Crest', colour: '#a78bfa' },
  { name: 'Harbour Savings', type: 'savings', institution: 'Harbour', colour: '#0d9488' },
  { name: 'Lark', type: 'current', institution: 'Lark', colour: '#db2777' },
];

export function testDb() {
  const db = openDb(':memory:');
  db.exec("DELETE FROM accounts WHERE institution IS NULL OR institution != 'Trading 212'");
  const ins = db.prepare('INSERT INTO accounts(name, type, institution, colour, anchor_balance, anchor_date, sort_order) VALUES (?, ?, ?, ?, 0, ?, ?)');
  TEST_ACCOUNTS.forEach((a, i) => ins.run(a.name, a.type, a.institution, a.colour, todayIso(), i));
  return db;
}

/** For tests that rewind past version 36: undo v41 (covers), v40 (notifications), v39 (matching), v38 (Trading 212 exports), v37 (documents) and v36 (captures). */
// v40's new columns go with the captures and match_decisions tables dropped below.
export const UNDO_CAPTURES = `DROP TABLE recurring_merge_dismissed; DROP TABLE recurring_merge_links; DROP TABLE recurring_names; DROP TABLE recurring_merges; ALTER TABLE recurring DROP COLUMN merged_into;
  DROP TABLE rule_run_changes; DROP TABLE rule_runs; ALTER TABLE postings DROP COLUMN category_source; ALTER TABLE postings DROP COLUMN category_rule_id;
  ALTER TABLE postings DROP COLUMN category_basis; ALTER TABLE postings DROP COLUMN category_run_id; DROP TABLE budget_cover_parts; DROP TABLE budget_covers; DROP TABLE notification_formats; DROP TABLE capture_failures; DROP TABLE match_decisions; DROP TABLE merchant_aliases; ALTER TABLE import_skipped DROP COLUMN later_until;
  ALTER TABLE t212_positions DROP COLUMN from_csv; ALTER TABLE t212_cash DROP COLUMN csv_import_id; ALTER TABLE t212_dividends DROP COLUMN csv_import_id;
  ALTER TABLE t212_orders DROP COLUMN csv_import_id; DROP TABLE t212_csv_imports; DROP TABLE documents; DROP TABLE captures; DROP TABLE capture_cards; DROP TABLE capture_keys;`;

/**
 * For tests that rewind a database to before version 29: undo v31 (category_skipped), v30 (money_back
 * replaced owed_payments and refund_links) and v29 (refund_links), leaving owed_payments as version 21 made it.
 */
export const UNDO_MONEY_BACK = `${UNDO_CAPTURES} ALTER TABLE import_batches DROP COLUMN covers_to; DROP TABLE transaction_pictures; DROP TABLE inbox; ALTER TABLE transactions DROP COLUMN category_skipped;
  DROP TABLE money_back;
  CREATE TABLE owed_payments (
    id INTEGER PRIMARY KEY,
    owed_id INTEGER NOT NULL REFERENCES owed(id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    was_kind TEXT NOT NULL,
    was_category_id INTEGER,
    was_period TEXT NOT NULL
  );
  CREATE INDEX owed_payments_owed ON owed_payments(owed_id);`;
