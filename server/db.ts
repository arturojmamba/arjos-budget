import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { seed, ensureDefaults } from './seed.ts';

export type DB = DatabaseSync;

/**
 * Schema notes
 * ------------
 * - Money is INTEGER pence everywhere.
 * - A transaction is a header + one or more postings. A posting moves money
 *   into (+) or out of (-) one of YOUR accounts.
 * - Only postings that carry a category count as income or spending.
 *   Transfers (incl. credit card repayments and savings contributions) are
 *   two postings between your own accounts with no category, so they can
 *   never be counted as income or expenses.
 * - Liability accounts (credit cards, loans) carry negative balances: a card
 *   purchase is an expense posting on the card account (debt goes up), a
 *   repayment is a transfer from the bank to the card (debt goes down).
 * - `period` is the month a transaction counts towards in reports/budgets.
 *   It defaults to the date's month, but salary paid on the last working day
 *   rolls forward to the month it is meant to fund.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('current','savings','credit_card','loan','cash','pot','other_asset','other_liability')),
    institution TEXT,
    parent_id INTEGER REFERENCES accounts(id),
    currency TEXT NOT NULL DEFAULT 'GBP',
    anchor_balance INTEGER NOT NULL DEFAULT 0,
    anchor_date TEXT NOT NULL,
    colour TEXT NOT NULL DEFAULT '#64748b',
    archived INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
    parent_id INTEGER REFERENCES categories(id),
    colour TEXT NOT NULL DEFAULT '#64748b',
    icon TEXT,
    is_fixed INTEGER NOT NULL DEFAULT 0,
    roll_forward INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX categories_unique ON categories(kind, IFNULL(parent_id, 0), name COLLATE NOCASE);

  CREATE TABLE import_batches (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    filename TEXT,
    preset TEXT,
    imported_at TEXT NOT NULL DEFAULT (datetime('now')),
    row_count INTEGER NOT NULL DEFAULT 0,
    created_count INTEGER NOT NULL DEFAULT 0,
    matched_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    period TEXT NOT NULL,
    description TEXT NOT NULL,
    merchant TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('expense','income','transfer')),
    notes TEXT,
    import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX transactions_date ON transactions(date);
  CREATE INDEX transactions_period ON transactions(period);

  CREATE TABLE postings (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    amount INTEGER NOT NULL,
    category_id INTEGER REFERENCES categories(id),
    import_hash TEXT,
    bank_description TEXT
  );
  CREATE INDEX postings_txn ON postings(transaction_id);
  CREATE INDEX postings_account ON postings(account_id);
  CREATE INDEX postings_category ON postings(category_id);
  CREATE INDEX postings_hash ON postings(account_id, import_hash);

  CREATE TABLE rules (
    id INTEGER PRIMARY KEY,
    pattern TEXT NOT NULL,
    match_type TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains','starts_with','exact','regex')),
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
    transfer_account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    rename_to TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    hits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // v2 — investment accounts, valuations, recurring payments.
  // SQLite can't alter a CHECK constraint, so accounts is rebuilt.
  `
  CREATE TABLE accounts_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('current','savings','credit_card','loan','cash','pot','investment','other_asset','other_liability')),
    institution TEXT,
    parent_id INTEGER REFERENCES accounts(id),
    currency TEXT NOT NULL DEFAULT 'GBP',
    anchor_balance INTEGER NOT NULL DEFAULT 0,
    anchor_date TEXT NOT NULL,
    colour TEXT NOT NULL DEFAULT '#64748b',
    archived INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    wrapper TEXT CHECK (wrapper IS NULL OR wrapper IN ('isa','lisa','sipp')),
    funding_account_id INTEGER REFERENCES accounts(id),
    sync_provider TEXT CHECK (sync_provider IS NULL OR sync_provider IN ('trading212')),
    last_synced_at TEXT,
    sync_error TEXT
  );
  INSERT INTO accounts_new (id, name, type, institution, parent_id, currency, anchor_balance, anchor_date, colour, archived, sort_order, created_at)
    SELECT id, name, type, institution, parent_id, currency, anchor_balance, anchor_date, colour, archived, sort_order, created_at FROM accounts;
  DROP TABLE accounts;
  ALTER TABLE accounts_new RENAME TO accounts;

  CREATE TABLE valuations (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    value INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    details TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (account_id, date)
  );

  CREATE TABLE recurring (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('bill','subscription','income','saving')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    variable INTEGER NOT NULL DEFAULT 0,
    frequency TEXT NOT NULL CHECK (frequency IN ('weekly','fortnightly','four_weekly','monthly','quarterly','annually')),
    start_date TEXT NOT NULL,
    schedule TEXT NOT NULL DEFAULT 'fixed' CHECK (schedule IN ('fixed','last_working_day')),
    end_date TEXT,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    transfer_account_id INTEGER REFERENCES accounts(id),
    match_pattern TEXT,
    notes TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE recurring_payments (
    id INTEGER PRIMARY KEY,
    recurring_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('paid','skipped')),
    transaction_id INTEGER REFERENCES transactions(id) ON DELETE CASCADE,
    amount INTEGER,
    paid_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (recurring_id, due_date)
  );
  CREATE INDEX recurring_payments_txn ON recurring_payments(transaction_id);

  -- Expected amount over time; a new row is added when a price changes.
  CREATE TABLE recurring_amounts (
    id INTEGER PRIMARY KEY,
    recurring_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    amount INTEGER NOT NULL,
    detected INTEGER NOT NULL DEFAULT 0
  );
  `,
  // v3 — budgets.
  `
  CREATE TABLE budgets (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    period TEXT NOT NULL CHECK (period IN ('weekly','monthly','annual')),
    rollover INTEGER NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL,
    colour TEXT NOT NULL DEFAULT '#64748b',
    icon TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE budget_categories (
    budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    PRIMARY KEY (budget_id, category_id)
  );
  -- Limit over time, so changing a budget doesn't rewrite past months.
  CREATE TABLE budget_amounts (
    id INTEGER PRIMARY KEY,
    budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    UNIQUE (budget_id, effective_date)
  );
  `,
  // v4 — budgets as a % of take-home pay; debt details for card and loan accounts.
  `
  ALTER TABLE budgets ADD COLUMN percent INTEGER CHECK (percent IS NULL OR (percent > 0 AND percent <= 10000));

  CREATE TABLE debts (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    debt_type TEXT NOT NULL CHECK (debt_type IN ('credit_card','personal_loan','student_loan','bnpl','personal','car_finance','overdraft','other')),
    original_balance INTEGER NOT NULL CHECK (original_balance >= 0),
    apr INTEGER NOT NULL DEFAULT 0 CHECK (apr >= 0 AND apr <= 20000),
    promo_apr INTEGER CHECK (promo_apr IS NULL OR (promo_apr >= 0 AND promo_apr <= 20000)),
    promo_end TEXT,
    min_type TEXT NOT NULL DEFAULT 'fixed' CHECK (min_type IN ('fixed','card')),
    min_fixed INTEGER NOT NULL DEFAULT 0 CHECK (min_fixed >= 0),
    min_percent INTEGER NOT NULL DEFAULT 100 CHECK (min_percent >= 0 AND min_percent <= 10000),
    min_floor INTEGER NOT NULL DEFAULT 2500 CHECK (min_floor >= 0),
    due_day INTEGER CHECK (due_day IS NULL OR (due_day BETWEEN 1 AND 31)),
    frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly','fortnightly','four_weekly','monthly')),
    pays_in_full INTEGER NOT NULL DEFAULT 0,
    payment_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v5 — bonuses paid with end-of-month pay count towards the same month as the salary.
  `
  UPDATE categories SET roll_forward = 1 WHERE kind = 'income' AND name = 'Bonuses' AND parent_id IS NULL;
  `,
  // v6 — emoji category icons and ranking, savings-goal budgets, pay-in-3 debts.
  `
  UPDATE categories SET icon = CASE icon WHEN 'shopping-cart' THEN '🛒' WHEN 'tools-kitchen-2' THEN '🍽️' WHEN 'coffee' THEN '☕' WHEN 'bus' THEN '🚌' WHEN 'car' THEN '🚗' WHEN 'shopping-bag' THEN '🛍️' WHEN 'device-tv' THEN '📺' WHEN 'repeat' THEN '🔁' WHEN 'bolt' THEN '⚡' WHEN 'home' THEN '🏠' WHEN 'heartbeat' THEN '💪' WHEN 'plane' THEN '✈️' WHEN 'sparkles' THEN '💅' WHEN 'school' THEN '🎓' WHEN 'book' THEN '📚' WHEN 'percentage' THEN '💸' WHEN 'briefcase' THEN '💼' WHEN 'code' THEN '💻' WHEN 'gift' THEN '🎁' WHEN 'heart' THEN '💝' WHEN 'trending-up' THEN '📈' WHEN 'cash' THEN '💵' WHEN 'piggy-bank' THEN '🐷' WHEN 'phone' THEN '📱' WHEN 'shield' THEN '🛡️' WHEN 'paw' THEN '🐾' WHEN 'baby' THEN '🍼' WHEN 'dots' THEN '📦' ELSE icon END;
  UPDATE budgets SET icon = CASE icon WHEN 'shopping-cart' THEN '🛒' WHEN 'tools-kitchen-2' THEN '🍽️' WHEN 'coffee' THEN '☕' WHEN 'bus' THEN '🚌' WHEN 'car' THEN '🚗' WHEN 'shopping-bag' THEN '🛍️' WHEN 'device-tv' THEN '📺' WHEN 'repeat' THEN '🔁' WHEN 'bolt' THEN '⚡' WHEN 'home' THEN '🏠' WHEN 'heartbeat' THEN '💪' WHEN 'plane' THEN '✈️' WHEN 'sparkles' THEN '💅' WHEN 'school' THEN '🎓' WHEN 'book' THEN '📚' WHEN 'percentage' THEN '💸' WHEN 'briefcase' THEN '💼' WHEN 'code' THEN '💻' WHEN 'gift' THEN '🎁' WHEN 'heart' THEN '💝' WHEN 'trending-up' THEN '📈' WHEN 'cash' THEN '💵' WHEN 'piggy-bank' THEN '🐷' WHEN 'phone' THEN '📱' WHEN 'shield' THEN '🛡️' WHEN 'paw' THEN '🐾' WHEN 'baby' THEN '🍼' WHEN 'dots' THEN '📦' ELSE icon END;
  UPDATE categories SET sort_order = (
    SELECT COUNT(*) FROM categories c2 WHERE c2.kind = categories.kind AND IFNULL(c2.parent_id, 0) = IFNULL(categories.parent_id, 0)
      AND (CASE WHEN categories.parent_id IS NULL THEN c2.id < categories.id ELSE (c2.name < categories.name OR (c2.name = categories.name AND c2.id < categories.id)) END));

  ALTER TABLE budgets ADD COLUMN kind TEXT NOT NULL DEFAULT 'spending' CHECK (kind IN ('spending','saving'));
  ALTER TABLE budgets ADD COLUMN account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE;

  CREATE TABLE debts_new (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    debt_type TEXT NOT NULL CHECK (debt_type IN ('credit_card','personal_loan','student_loan','bnpl','pay_in_3','personal','car_finance','overdraft','other')),
    original_balance INTEGER NOT NULL CHECK (original_balance >= 0),
    apr INTEGER NOT NULL DEFAULT 0 CHECK (apr >= 0 AND apr <= 20000),
    promo_apr INTEGER CHECK (promo_apr IS NULL OR (promo_apr >= 0 AND promo_apr <= 20000)),
    promo_end TEXT,
    min_type TEXT NOT NULL DEFAULT 'fixed' CHECK (min_type IN ('fixed','card')),
    min_fixed INTEGER NOT NULL DEFAULT 0 CHECK (min_fixed >= 0),
    min_percent INTEGER NOT NULL DEFAULT 100 CHECK (min_percent >= 0 AND min_percent <= 10000),
    min_floor INTEGER NOT NULL DEFAULT 2500 CHECK (min_floor >= 0),
    due_day INTEGER CHECK (due_day IS NULL OR (due_day BETWEEN 1 AND 31)),
    frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly','fortnightly','four_weekly','monthly')),
    pays_in_full INTEGER NOT NULL DEFAULT 0,
    payment_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    start_date TEXT,
    instalments INTEGER CHECK (instalments IS NULL OR (instalments BETWEEN 2 AND 60)),
    provider TEXT
  );
  INSERT INTO debts_new (account_id, debt_type, original_balance, apr, promo_apr, promo_end, min_type, min_fixed, min_percent, min_floor, due_day, frequency, pays_in_full, payment_account_id, notes, created_at) SELECT account_id, debt_type, original_balance, apr, promo_apr, promo_end, min_type, min_fixed, min_percent, min_floor, due_day, frequency, pays_in_full, payment_account_id, notes, created_at FROM debts;
  DROP TABLE debts;
  ALTER TABLE debts_new RENAME TO debts;
  `,
  // v7 — credit card statement periods (the day each statement closes).
  `
  ALTER TABLE debts ADD COLUMN statement_day INTEGER CHECK (statement_day IS NULL OR (statement_day BETWEEN 1 AND 31));
  `,
  // v8 — keep rows skipped during an import so they can be brought back later.
  `
  CREATE TABLE import_skipped (
    id INTEGER PRIMARY KEY,
    batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    bank_description TEXT NOT NULL,
    amount INTEGER NOT NULL,
    hash TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'skipped' CHECK (reason IN ('skipped','possible_duplicate'))
  );
  CREATE INDEX import_skipped_account ON import_skipped(account_id, date);
  `,
  // v9 — goals. One account can hold several: "share" goals have money set aside for them,
  // and at most one "rest" goal per account gets whatever is left. Monthly savings targets
  // (previously savings budgets) move onto the goals.
  `
  CREATE TABLE goals (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT,
    colour TEXT NOT NULL DEFAULT '#0ea5e9',
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'rest' CHECK (mode IN ('rest','share')),
    target INTEGER CHECK (target IS NULL OR target > 0),
    deadline TEXT,
    monthly_target INTEGER CHECK (monthly_target IS NULL OR monthly_target > 0),
    monthly_percent INTEGER CHECK (monthly_percent IS NULL OR (monthly_percent > 0 AND monthly_percent <= 10000)),
    is_emergency INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX goals_one_rest ON goals(account_id) WHERE mode = 'rest' AND archived = 0;
  CREATE TABLE goal_moves (
    id INTEGER PRIMARY KEY,
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount != 0),
    note TEXT,
    -- Money already in the account when the goal started: not counted as "added" that month.
    opening INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX goal_moves_goal ON goal_moves(goal_id, date);

  INSERT INTO goals (name, icon, colour, account_id, mode, monthly_target, monthly_percent, is_emergency, sort_order)
  SELECT b.name, b.icon, b.colour, b.account_id,
    CASE WHEN b.id = (SELECT MIN(b2.id) FROM budgets b2 WHERE b2.kind = 'saving' AND b2.archived = 0 AND b2.account_id = b.account_id) THEN 'rest' ELSE 'share' END,
    (SELECT ba.amount FROM budget_amounts ba WHERE ba.budget_id = b.id ORDER BY ba.effective_date DESC, ba.id DESC LIMIT 1),
    b.percent,
    CASE WHEN lower(b.name) LIKE '%emergency%' THEN 1 ELSE 0 END,
    b.sort_order
  FROM budgets b WHERE b.kind = 'saving' AND b.archived = 0 AND b.account_id IS NOT NULL;
  DELETE FROM budget_amounts WHERE budget_id IN (SELECT id FROM budgets WHERE kind = 'saving');
  DELETE FROM budget_categories WHERE budget_id IN (SELECT id FROM budgets WHERE kind = 'saving');
  DELETE FROM budgets WHERE kind = 'saving';
  `,
  // v10 — remember when an account's confirmed balance was set, so repayments linked or added
  // afterwards but dated on/before that day can be offered as "not yet taken off".
  `
  ALTER TABLE accounts ADD COLUMN anchor_set_at TEXT;
  UPDATE accounts SET anchor_set_at = created_at;
  CREATE TRIGGER accounts_anchor_insert AFTER INSERT ON accounts WHEN NEW.anchor_set_at IS NULL
  BEGIN UPDATE accounts SET anchor_set_at = datetime('now') WHERE id = NEW.id; END;
  CREATE TRIGGER accounts_anchor_update AFTER UPDATE OF anchor_balance, anchor_date ON accounts
    WHEN NEW.anchor_balance IS NOT OLD.anchor_balance OR NEW.anchor_date IS NOT OLD.anchor_date
  BEGIN UPDATE accounts SET anchor_set_at = datetime('now') WHERE id = NEW.id; END;
  CREATE TABLE debt_reviewed (
    posting_id INTEGER PRIMARY KEY REFERENCES postings(id) ON DELETE CASCADE,
    applied INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v11 — Trading 212 data kept locally (read-only copy of what the API returns).
  // Money is pence in the account currency; share quantities and prices are REAL as T212 sends them.
  `
  CREATE TABLE t212_sync (
    endpoint TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'never' CHECK (status IN ('never','ok','denied','error','unavailable')),
    message TEXT,
    last_ok_at TEXT,
    last_try_at TEXT,
    items INTEGER NOT NULL DEFAULT 0,
    backfilled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE t212_instruments (
    ticker TEXT PRIMARY KEY,
    name TEXT, short_name TEXT, isin TEXT, currency TEXT, type TEXT, added_on TEXT
  );
  CREATE TABLE t212_positions (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ticker TEXT NOT NULL,
    name TEXT, isin TEXT, currency TEXT,
    quantity REAL NOT NULL,
    quantity_in_pies REAL,
    average_price REAL,
    current_price REAL,
    value INTEGER,
    cost INTEGER,
    unrealised INTEGER,
    fx_impact INTEGER,
    opened_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (account_id, ticker)
  );
  CREATE TABLE t212_orders (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    order_id TEXT,
    ticker TEXT, name TEXT, isin TEXT,
    side TEXT, type TEXT, status TEXT,
    quantity REAL, price REAL, instrument_currency TEXT,
    net_value INTEGER, realised INTEGER, taxes INTEGER, fx_rate REAL,
    created_at TEXT, filled_at TEXT,
    initiated_from TEXT
  );
  CREATE INDEX t212_orders_date ON t212_orders(account_id, filled_at);
  CREATE TABLE t212_pending (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ticker TEXT, name TEXT, side TEXT, type TEXT, status TEXT,
    quantity REAL, value INTEGER, limit_price REAL, stop_price REAL, created_at TEXT
  );
  CREATE TABLE t212_dividends (
    reference TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ticker TEXT, name TEXT, isin TEXT,
    amount INTEGER NOT NULL, currency TEXT,
    gross_per_share REAL, quantity REAL, type TEXT,
    paid_on TEXT
  );
  CREATE INDEX t212_dividends_date ON t212_dividends(account_id, paid_on);
  CREATE TABLE t212_cash (
    reference TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    amount INTEGER NOT NULL, currency TEXT,
    date_time TEXT
  );
  CREATE INDEX t212_cash_date ON t212_cash(account_id, date_time);
  CREATE TABLE t212_pies (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT, cash INTEGER, invested INTEGER, value INTEGER, result INTEGER,
    dividends_gained INTEGER, status TEXT, goal INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v12 — people who pay you back for a shared bill or subscription (e.g. a family plan).
  `
  CREATE TABLE recurring_shares (
    id INTEGER PRIMARY KEY,
    recurring_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    match_pattern TEXT,
    amount INTEGER NOT NULL CHECK (amount > 0),
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX recurring_shares_r ON recurring_shares(recurring_id);
  `,
  // v13 — which holdings are in which Trading 212 pie, with target and current share.
  `
  CREATE TABLE t212_pie_instruments (
    pie_id TEXT NOT NULL REFERENCES t212_pies(id) ON DELETE CASCADE,
    ticker TEXT NOT NULL,
    owned_quantity REAL,
    expected_share REAL,
    current_share REAL,
    invested INTEGER, value INTEGER, result INTEGER,
    PRIMARY KEY (pie_id, ticker)
  );
  `,
  // v14 — the payday routine: your own extra steps, what's ticked off each payday, and a log of each one.
  `
  CREATE TABLE payday_items (
    id INTEGER PRIMARY KEY,
    text TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE payday_checks (
    cycle TEXT NOT NULL,
    key TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (cycle, key)
  );
  CREATE TABLE payday_logs (
    cycle TEXT PRIMARY KEY,
    period TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT (datetime('now')),
    snapshot TEXT NOT NULL
  );
  `,
  // v15 — the app is now Coil, in navy and champagne gold: the old default accent (coral) and the
  // old default name become the new ones. A colour or name you chose yourself is kept.
  `
  UPDATE settings SET value = replace(value, '"accent":"#ff5b45"', '"accent":"#d9c08e"') WHERE key = 'appearance';
  UPDATE settings SET value = replace(value, '"appName":"Ledger"', '"appName":""') WHERE key = 'profile';
  `,
  // v16 — "Debt Repayment" (money given back to friends and family) read like the Plan's "Debt repayments",
  // which are tracked loans and cards. Renamed, at your request, to say what it is.
  `
  UPDATE categories SET name = 'Paying people back'
   WHERE name = 'Debt Repayment' AND kind = 'expense'
     AND NOT EXISTS (SELECT 1 FROM categories c2 WHERE c2.name = 'Paying people back' AND c2.kind = 'expense');
  `,
  // v17 — Can I afford it?: saved purchase simulations, and credit limits on cards.
  // A simulation is only inputs: nothing in your accounts changes until you confirm a purchase, and
  // then the links say which debt, goal and Bills & income items it created.
  `
  ALTER TABLE debts ADD COLUMN credit_limit INTEGER CHECK (credit_limit IS NULL OR credit_limit >= 0);
  CREATE TABLE purchase_plans (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0),
    purchase_date TEXT NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    description TEXT,
    priority TEXT NOT NULL DEFAULT 'important' CHECK (priority IN ('essential','important','non_essential')),
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','bought','dropped')),
    inputs TEXT NOT NULL,
    chosen_option TEXT,
    bought_at TEXT,
    debt_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    goal_id INTEGER REFERENCES goals(id) ON DELETE SET NULL,
    recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL,
    created_ids TEXT,
    schedule TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v18 — Repayments made outside your accounts (cash, or paying for something instead). They're a
  // transfer into the debt with only that one side: the money's other side was already counted when
  // you withdrew the cash or bought the thing, so it isn't spending again.
  `
  ALTER TABLE transactions ADD COLUMN paid_outside TEXT CHECK (paid_outside IS NULL OR paid_outside IN ('cash','in_kind','other'));
  `,
  // v19 — When a bill's contract (broadband, mobile, insurance, energy) ends. Payments carry on after
  // it, usually at a higher price, so it's separate from end_date; it's only used to remind you.
  `
  ALTER TABLE recurring ADD COLUMN contract_end TEXT;
  `,
  // v20 — Subscriptions you've ticked to cancel in the review, until you mark them cancelled.
  `
  ALTER TABLE recurring ADD COLUMN to_cancel INTEGER NOT NULL DEFAULT 0;
  `,
  // v21 — People who owe you part of a payment, and their payments back. A pay-back becomes a
  // refund in the payment's category and month; what it was before is kept so it can be unlinked.
  `
  CREATE TABLE owed (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    forgiven_at TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX owed_txn ON owed(transaction_id);
  CREATE TABLE owed_payments (
    id INTEGER PRIMARY KEY,
    owed_id INTEGER NOT NULL REFERENCES owed(id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    was_kind TEXT NOT NULL,
    was_category_id INTEGER,
    was_period TEXT NOT NULL
  );
  CREATE INDEX owed_payments_owed ON owed_payments(owed_id);
  `,
  // v22: what an import changed besides creating transactions (a fingerprint on a hand-entered
  // one, a payment moved to another card, a one-sided payment made a transfer), so Undo can put it back.
  `
  CREATE TABLE import_changes (
    id INTEGER PRIMARY KEY,
    batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('attach', 'move', 'make_transfer')),
    transaction_id INTEGER NOT NULL,
    posting_id INTEGER NOT NULL,
    before TEXT NOT NULL
  );
  CREATE INDEX import_changes_batch ON import_changes(batch_id);
  `,
  // v23: a shared bill's cycle is owed like a split payment: each person sharing the bill is owed
  // their amount on the payment matched to that due date (docs/specs/paybacks.md).
  `
  ALTER TABLE owed ADD COLUMN recurring_share_id INTEGER REFERENCES recurring_shares(id) ON DELETE SET NULL;
  CREATE UNIQUE INDEX owed_share_txn ON owed(recurring_share_id, transaction_id) WHERE recurring_share_id IS NOT NULL;
  `,
  // v24: shared-bill pay-backs linked while they were still filed in the bill's category (the old
  // way) are plain money in once unlinked.
  `
  UPDATE owed_payments SET was_kind = 'income', was_category_id = NULL
  WHERE was_kind = 'expense' AND was_category_id IS NOT NULL AND was_category_id = (
    SELECT r.category_id FROM owed o JOIN recurring_shares s ON s.id = o.recurring_share_id JOIN recurring r ON r.id = s.recurring_id
    WHERE o.id = owed_payments.owed_id);
  `,
  // v25: categories the app relies on are found by role, not name, so renaming them breaks nothing.
  // 'interest' is Interest & Fees: card and loan interest, given on its own line in a month's figures.
  `
  ALTER TABLE categories ADD COLUMN role TEXT;
  CREATE UNIQUE INDEX categories_role ON categories(role) WHERE role IS NOT NULL;
  UPDATE categories SET role = 'interest'
  WHERE id = (SELECT id FROM categories WHERE name = 'Interest & Fees' AND kind = 'expense' AND parent_id IS NULL ORDER BY id LIMIT 1);
  `,
  // v26: 'bonus' is Bonuses: it and the categories under it are bonuses, never part of Take-home (see GLOSSARY.md).
  `
  UPDATE categories SET role = 'bonus'
  WHERE id = (SELECT id FROM categories WHERE name = 'Bonuses' AND kind = 'income' AND parent_id IS NULL ORDER BY id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM categories WHERE role = 'bonus');
  `,
  // v27: 'subscriptions' is Subscriptions (Reports, Insights, Bills); 'savings_interest' is the Interest income
  // category (the Personal Savings Allowance tracker). Each covers the categories under it too.
  `
  UPDATE categories SET role = 'subscriptions'
  WHERE id = (SELECT id FROM categories WHERE name = 'Subscriptions' AND kind = 'expense' AND parent_id IS NULL ORDER BY id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM categories WHERE role = 'subscriptions');
  UPDATE categories SET role = 'savings_interest'
  WHERE id = (SELECT id FROM categories WHERE name = 'Interest' AND kind = 'income' AND parent_id IS NULL ORDER BY id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM categories WHERE role = 'savings_interest');
  `,
  // v28: Essentials are marked, not named: Groceries, Transport and Education start ticked (fixed categories
  // are always essential). See GLOSSARY.md.
  `
  ALTER TABLE categories ADD COLUMN is_essential INTEGER NOT NULL DEFAULT 0;
  UPDATE categories SET is_essential = 1
  WHERE kind = 'expense' AND parent_id IS NULL AND name IN ('Groceries', 'Transport', 'Education');
  `,
  // v29: Money in linked to the purchase it refunds: it counts against that purchase, in its category and
  // month (docs/specs/refunds.md). What it was before is kept so it can be unlinked.
  `
  CREATE TABLE refund_links (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
    purchase_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    was_kind TEXT NOT NULL,
    was_category_id INTEGER,
    was_period TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX refund_links_purchase ON refund_links(purchase_id);
  `,
  // v30: Money back, one table for both kinds: money in filed against an earlier payment, in its category and
  // month. A pay-back also says whose share it pays (owed_id); a refund for a purchase doesn't. What the money
  // in was before is kept so it can be unlinked (server/moneyback.ts).
  `
  CREATE TABLE money_back (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
    for_transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    owed_id INTEGER REFERENCES owed(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    was_kind TEXT NOT NULL,
    was_category_id INTEGER,
    was_period TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX money_back_for ON money_back(for_transaction_id);
  CREATE INDEX money_back_owed ON money_back(owed_id);
  INSERT INTO money_back (id, transaction_id, for_transaction_id, owed_id, amount, was_kind, was_category_id, was_period)
    SELECT op.id, op.transaction_id, o.transaction_id, op.owed_id, op.amount, op.was_kind, op.was_category_id, op.was_period
    FROM owed_payments op JOIN owed o ON o.id = op.owed_id;
  INSERT INTO money_back (transaction_id, for_transaction_id, amount, was_kind, was_category_id, was_period)
    SELECT r.transaction_id, r.purchase_id, (SELECT SUM(p.amount) FROM postings p WHERE p.transaction_id = r.transaction_id), r.was_kind, r.was_category_id, r.was_period
    FROM refund_links r WHERE NOT EXISTS (SELECT 1 FROM money_back m WHERE m.transaction_id = r.transaction_id);
  DROP TABLE owed_payments;
  DROP TABLE refund_links;
  `,
  // v31: a transaction without a category you've chosen to leave for now: it stops counting as needing one.
  `
  ALTER TABLE transactions ADD COLUMN category_skipped INTEGER NOT NULL DEFAULT 0;
  `,
  // v32: money in refunding several purchases is split, a part per purchase, each in its purchase's month.
  // A part split off keeps the payment it came from (split_of), so unlinking joins them back (moneyback.ts).
  `
  ALTER TABLE money_back ADD COLUMN split_of INTEGER REFERENCES transactions(id) ON DELETE SET NULL;
  CREATE INDEX money_back_split ON money_back(split_of);
  `,
  // v33: the notifications inbox on Overview: every notice, kept until you delete it (server/inbox.ts).
  // A deleted one stays as a row (deleted_at) so it isn't added again while it's still due.
  `
  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    route TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    read_at TEXT,
    deleted_at TEXT
  );
  `,
  // v34: pictures kept with a transaction, such as receipts (server/pictures.ts). They live in the database
  // so backups and restores carry them; they go when their transaction does.
  `
  CREATE TABLE transaction_pictures (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX transaction_pictures_txn ON transaction_pictures(transaction_id);
  `,
  // v35: the last date a statement covers, as well as the day it was imported (server/freshness.ts).
  // Imports from before this take the latest transaction they added.
  `
  ALTER TABLE import_batches ADD COLUMN covers_to TEXT;
  UPDATE import_batches SET covers_to = (SELECT MAX(t.date) FROM transactions t WHERE t.import_batch_id = import_batches.id);
  `,
  // v36: Apple Pay captures sent by a Shortcut on your iPhone (server/captures.ts), the cards they name and
  // which account each is, and the send-only keys a Shortcut uses (only a hash of each is kept).
  `
  CREATE TABLE captures (
    id INTEGER PRIMARY KEY,
    client_id TEXT NOT NULL UNIQUE,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_count INTEGER NOT NULL DEFAULT 1,
    key_id INTEGER,
    raw TEXT NOT NULL,
    amount INTEGER,
    currency TEXT,
    merchant TEXT,
    card TEXT,
    date TEXT,
    refund INTEGER NOT NULL DEFAULT 0,
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('test','review','posted','dismissed')),
    needs TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX captures_txn ON captures(transaction_id);
  CREATE TABLE capture_cards (
    card TEXT PRIMARY KEY COLLATE NOCASE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
  );
  CREATE TABLE capture_keys (
    id INTEGER PRIMARY KEY,
    label TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT,
    revoked_at TEXT
  );
  `,
  // v37: originals of receipts, screenshots and PDF statements Coil read (server/reader/read.ts), kept so
  // what was read can be compared with them. They go with their transaction or import.
  `
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('receipt','statement')),
    transaction_id INTEGER REFERENCES transactions(id) ON DELETE CASCADE,
    import_id INTEGER REFERENCES import_batches(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX documents_import ON documents(import_id);
  CREATE INDEX documents_txn ON documents(transaction_id);
  `,
  // v38: Trading 212 history from a CSV export (server/t212csv.ts) as well as the API. Each row says where it
  // came from; a CSV row the API also has is dropped when the API brings it, and Undo removes one import.
  `
  CREATE TABLE t212_csv_imports (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    filename TEXT,
    added INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE t212_orders ADD COLUMN csv_import_id INTEGER REFERENCES t212_csv_imports(id) ON DELETE CASCADE;
  ALTER TABLE t212_dividends ADD COLUMN csv_import_id INTEGER REFERENCES t212_csv_imports(id) ON DELETE CASCADE;
  ALTER TABLE t212_cash ADD COLUMN csv_import_id INTEGER REFERENCES t212_csv_imports(id) ON DELETE CASCADE;
  ALTER TABLE t212_positions ADD COLUMN from_csv INTEGER NOT NULL DEFAULT 0;
  `,
  // v39: matching (server/matching.ts, docs/specs/matching.md). Names you said are (or aren't) the same place,
  // each match Coil or you made with why, so it can be shown and undone on its own, and on captures the time of
  // the purchase (to spot one sent twice under two ids) and "Review later". Only additions: nothing existing changes.
  `
  CREATE TABLE merchant_aliases (
    id INTEGER PRIMARY KEY,
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    same INTEGER NOT NULL CHECK (same IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (a, b)
  );
  CREATE TABLE match_decisions (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    posting_id INTEGER NOT NULL,
    capture_id INTEGER REFERENCES captures(id) ON DELETE CASCADE,
    arrived TEXT NOT NULL CHECK (arrived IN ('capture_first', 'statement_first')),
    decided_by TEXT NOT NULL CHECK (decided_by IN ('coil', 'you')),
    reasons TEXT NOT NULL DEFAULT '[]',
    statement_hash TEXT,
    statement_date TEXT,
    statement_amount INTEGER,
    bank_description TEXT,
    batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
    before TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT
  );
  CREATE INDEX match_decisions_txn ON match_decisions(transaction_id);
  CREATE INDEX match_decisions_capture ON match_decisions(capture_id);
  ALTER TABLE captures ADD COLUMN captured_at TEXT;
  ALTER TABLE captures ADD COLUMN later_until TEXT;
  ALTER TABLE captures ADD COLUMN duplicate_of INTEGER REFERENCES captures(id) ON DELETE SET NULL;
  ALTER TABLE import_skipped ADD COLUMN later_until TEXT;
  `,
  // v40: bank notifications (server/notifications.ts, docs/specs/notifications.md). Each capture says where it came
  // from; a bank alert keeps what kind of payment it was, the bank's reference and how it was read (never its full
  // text). A capture that's a second sighting of a payment another capture already counts points at it (same_as),
  // and that match is kept with why. Alerts Coil couldn't use are listed for 30 days, digits masked; layouts you
  // confirmed are remembered so the next alert like it counts on its own. Only additions: nothing existing changes.
  `
  ALTER TABLE captures ADD COLUMN source TEXT NOT NULL DEFAULT 'apple_pay' CHECK (source IN ('apple_pay', 'notification'));
  ALTER TABLE captures ADD COLUMN app TEXT;
  ALTER TABLE captures ADD COLUMN kind TEXT CHECK (kind IN ('purchase', 'refund', 'direct_debit', 'income', 'transfer'));
  ALTER TABLE captures ADD COLUMN reference TEXT;
  ALTER TABLE captures ADD COLUMN parser TEXT;
  ALTER TABLE captures ADD COLUMN same_as INTEGER REFERENCES captures(id) ON DELETE SET NULL;
  CREATE INDEX captures_same_as ON captures(same_as);
  ALTER TABLE match_decisions ADD COLUMN other_capture_id INTEGER REFERENCES captures(id) ON DELETE CASCADE;
  CREATE TABLE capture_failures (
    id INTEGER PRIMARY KEY,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    app TEXT,
    reason TEXT NOT NULL,
    text TEXT
  );
  CREATE TABLE notification_formats (
    id INTEGER PRIMARY KEY,
    app TEXT NOT NULL COLLATE NOCASE,
    shape TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (app, shape)
  );
  `,
  // v41: covering overspending (server/covers.ts, docs/specs/covers.md). A cover moves budget money for one month
  // only: from other monthly budgets, or from Unallocated (from_budget_id NULL), to a budget that went over. What the
  // budget gains is always the sum of its parts, never stored, so the two sides can't drift apart. Undo marks it
  // undone and keeps it as history. No money moves and budget_amounts is never touched. Only additions.
  `
  CREATE TABLE budget_covers (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
    budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT,
    undo_reason TEXT
  );
  CREATE INDEX budget_covers_month ON budget_covers(month);
  CREATE TABLE budget_cover_parts (
    id INTEGER PRIMARY KEY,
    cover_id INTEGER NOT NULL REFERENCES budget_covers(id) ON DELETE CASCADE,
    from_budget_id INTEGER REFERENCES budgets(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0)
  );
  CREATE INDEX budget_cover_parts_cover ON budget_cover_parts(cover_id);
  CREATE INDEX budget_cover_parts_from ON budget_cover_parts(from_budget_id);
  `,
  // v42: where a category came from, and rules applied to past transactions (docs/specs/rules.md). Each posting
  // records how it got its category: you, a rule (its id, and its pattern at the time in category_basis), how the
  // same place was filed before (that transaction), Coil's built-in merchant list (the word it recognised), the
  // payment it pays back, or a bill. NULL means Coil didn't record it (everything categorised before v42). A rule
  // run changes past postings' categories as one operation, keeping each one's category and source before, so
  // Undo puts them back. No foreign keys from postings or from changes to postings: the ledger rebuilds a
  // transaction's postings when it's edited and points the run's changes at the new ones. Only additions.
  `
  ALTER TABLE postings ADD COLUMN category_source TEXT CHECK (category_source IS NULL OR category_source IN ('you','rule','history','smart','payback','bill'));
  ALTER TABLE postings ADD COLUMN category_rule_id INTEGER;
  ALTER TABLE postings ADD COLUMN category_basis TEXT;
  ALTER TABLE postings ADD COLUMN category_run_id INTEGER;
  CREATE TABLE rule_runs (
    id INTEGER PRIMARY KEY,
    rule_id INTEGER REFERENCES rules(id) ON DELETE SET NULL,
    pattern TEXT NOT NULL,
    match_type TEXT NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    from_date TEXT,
    to_date TEXT,
    changed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT
  );
  CREATE INDEX rule_runs_rule ON rule_runs(rule_id);
  CREATE TABLE rule_run_changes (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES rule_runs(id) ON DELETE CASCADE,
    posting_id INTEGER NOT NULL,
    transaction_id INTEGER NOT NULL,
    before_category_id INTEGER,
    before_source TEXT,
    before_rule_id INTEGER,
    before_basis TEXT,
    before_run_id INTEGER,
    after_category_id INTEGER NOT NULL
  );
  CREATE INDEX rule_run_changes_run ON rule_run_changes(run_id);
  CREATE INDEX rule_run_changes_posting ON rule_run_changes(posting_id);
  `,
  // v43: one subscription under several bank descriptions (docs/specs/subscriptions.md). A bill or subscription can be
  // paid as more than one description, each on its own account (recurring_names). Merging two items keeps the one
  // paid most recently; the other is marked merged_into it (no foreign key, so tests can drop the column) and stops,
  // its payments staying linked to it so no transaction changes between bill and everyday spending. Each merge keeps
  // what it changed so Undo can put it back: the item's name and the other's state before, and every payment the kept
  // item gained through the new names (recurring_merge_links). "Not the same subscription" is kept apart from purchase
  // matching's merchant_aliases. Only additions.
  `
  ALTER TABLE recurring ADD COLUMN merged_into INTEGER;
  CREATE TABLE recurring_merges (
    id INTEGER PRIMARY KEY,
    into_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    from_id INTEGER,
    before TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT
  );
  CREATE INDEX recurring_merges_into ON recurring_merges(into_id);
  CREATE TABLE recurring_names (
    id INTEGER PRIMARY KEY,
    recurring_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    merge_id INTEGER REFERENCES recurring_merges(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (recurring_id, pattern, account_id)
  );
  CREATE INDEX recurring_names_r ON recurring_names(recurring_id);
  CREATE TABLE recurring_merge_links (
    id INTEGER PRIMARY KEY,
    merge_id INTEGER NOT NULL REFERENCES recurring_merges(id) ON DELETE CASCADE,
    recurring_id INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    transaction_id INTEGER NOT NULL
  );
  CREATE INDEX recurring_merge_links_merge ON recurring_merge_links(merge_id);
  CREATE TABLE recurring_merge_dismissed (
    id INTEGER PRIMARY KEY,
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (a, b)
  );
  `,
];

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db, file);
  seed(db);
  ensureDefaults(db);
  return db;
}

function migrate(db: DB, file: string) {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  let version = row.user_version;
  if (version >= MIGRATIONS.length) return;
  // Snapshot an existing database before changing its structure.
  if (version > 0 && file !== ':memory:') {
    const dir = path.join(path.dirname(file), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `before-upgrade-v${version}-to-v${MIGRATIONS.length}-${Date.now()}.db`);
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    console.log(`  Database upgraded; previous version saved to ${target}`);
  }
  // Table rebuilds need foreign keys off (can only be toggled outside a transaction).
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    while (version < MIGRATIONS.length) {
      tx(db, () => {
        db.exec(MIGRATIONS[version]);
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`Migration ${version + 1} broke ${broken.length} references`);
        db.exec(`PRAGMA user_version = ${version + 1}`);
      });
      version++;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

/** Run fn inside a transaction; rolls back on error. Supports nesting via savepoints. */
let depth = 0;
export function tx<T>(db: DB, fn: () => T): T {
  const sp = `sp${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const result = fn();
    depth--;
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    depth--;
    db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

export function getSetting(db: DB, key: string, fallback: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}

export function setSetting(db: DB, key: string, value: string) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function backup(db: DB, dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // Two backups in the same second (e.g. choosing a copy folder, then Back up now) get -2, -3…
  let file = path.join(dir, `finance-${stamp}.db`);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `finance-${stamp}-${n}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}
