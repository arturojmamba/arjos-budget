import crypto from 'node:crypto';
import { type DB, tx } from '../db.ts';
import { ValidationError } from '../money.ts';
import { isIsoDate } from '../dates.ts';
import { createTransaction, isLiability, normaliseMerchant, attachImport, movePosting, makeTransfer, undoImportBatch, BY_YOU, type Kind, type CategoryOrigin } from '../ledger.ts';
import { categorise, loadRules, type RuleRow } from './categorise.ts';
import { parseStatement } from './csv.ts';
import { PRESETS, applyMapping, detectPreset, findHeaderRow, guessMapping, type Mapping, type RawRow } from './presets.ts';
import { lateArrivals } from '../debts.ts';
import { linkPayback } from '../owed.ts';
import { autoMatch } from '../recurring.ts';
import { attachToCapture, isCapturePosting, rowCandidates, resettleOrphans, resettleWaiting } from '../captures.ts';
import { rememberNames } from '../matching.ts';
import { classifyStatement, stillMatches, type LooseMatch, type MatchType, type RowSuggestion, type StatementRow } from './classify.ts';

export type RowStatus = 'new' | 'duplicate' | 'possible_duplicate' | 'transfer_match' | 'error';
export type RowAction = 'create' | 'skip' | 'link' | 'merge_transfer' | 'move';

export interface PreviewRow {
  index: number;
  date: string | null;
  description: string;
  bankDescription: string;
  amount: number | null;
  balance: number | null;
  hash: string | null;
  status: RowStatus;
  error?: string;
  /** Existing transaction this row duplicates / should link to / pairs with. */
  match?: { transactionId: number; postingId: number; date: string; description: string; accountName: string;
    /** 'move': a payment from your bank filed to another card; this row says it was this one. */
    fromAccountName?: string;
    /** An Apple Pay capture this row confirms, or might (review: why it needs checking). */
    capture?: { captureId: number; review?: 'tip' | 'several' | 'name'; tip?: number; others?: number; why?: string } };
  action: RowAction;
  kind: Kind;
  categoryId: number | null;
  transferAccountId: number | null;
  suggestionSource: RowSuggestion['source'];
  smartMatch?: RowSuggestion['smartMatch'];
  paysBack?: RowSuggestion['paysBack'];
}

/** How each kind of match shows in the preview, and what Import does with it by default. */
const MATCHED_AS: Record<MatchType, { status: RowStatus; action: RowAction; kind: Kind; source: PreviewRow['suggestionSource'] }> = {
  already: { status: 'duplicate', action: 'skip', kind: 'expense', source: 'none' },
  other_download: { status: 'duplicate', action: 'skip', kind: 'expense', source: 'none' },
  hand_entered: { status: 'possible_duplicate', action: 'link', kind: 'expense', source: 'match' },
  wrong_card: { status: 'possible_duplicate', action: 'move', kind: 'transfer', source: 'match' },
  transfer_side: { status: 'transfer_match', action: 'merge_transfer', kind: 'transfer', source: 'match' },
  capture: { status: 'possible_duplicate', action: 'link', kind: 'expense', source: 'match' },
  // Set aside for you to check against your captures after the import (Import › Payments to check).
  capture_review: { status: 'possible_duplicate', action: 'skip', kind: 'expense', source: 'match' },
};

export interface PreviewResult {
  presetId: string | null;
  presetLabel: string;
  presetNote?: string;
  mapping: Mapping | null;
  headers: string[];
  rows: PreviewRow[];
  anchor: { date: string; balance: number } | null;
  summary: Record<RowStatus, number>;
  dateRange: { from: string; to: string } | null;
}

export interface PreviewInput {
  accountId: number;
  csv: string;
  presetId?: string | null;
  mapping?: Mapping | null;
  flip?: boolean;
}

export function previewImport(db: DB, input: PreviewInput): PreviewResult {
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(input.accountId) as any;
  if (!account) throw new ValidationError('Choose an account to import into');
  const all = parseStatement(input.csv ?? '');
  if (all.length < 2) throw new ValidationError('That file has no rows');
  const headerIdx = findHeaderRow(all);
  const headers = all[headerIdx];
  const body = all.slice(headerIdx + 1);

  let preset = input.presetId ? PRESETS.find((p) => p.id === input.presetId) ?? null : null;
  let mapping: Mapping | null = input.mapping ?? null;
  if (!mapping) {
    if (!preset && input.presetId !== 'custom') preset = detectPreset(headers, account.institution);
    mapping = preset?.mapping ?? guessMapping(headers);
  }
  if (!mapping) {
    return {
      presetId: null, presetLabel: 'Unknown format', mapping: null, headers, rows: [], anchor: null,
      summary: { new: 0, duplicate: 0, possible_duplicate: 0, transfer_match: 0, error: 0 }, dateRange: null,
    };
  }

  let raw: RawRow[];
  try {
    raw = applyMapping(headers, body, mapping, !!input.flip);
  } catch (e: any) {
    throw new ValidationError(e.message);
  }

  const occurrences = new Map<string, number>();
  const rows: PreviewRow[] = [];
  // Each row's fingerprint, then what it is: in the ledger already, or new and how to record it.
  const hashes = new Map<number, string>();
  for (const r of raw) if (!r.error && r.date !== null && r.amount !== null) hashes.set(r.index, rowHash(input.accountId, r, occurrences));
  const statement: StatementRow[] = raw.filter((r) => hashes.has(r.index))
    .map((r) => ({ index: r.index, date: r.date!, amount: r.amount!, description: r.description, bankDescription: r.bankDescription, hash: hashes.get(r.index)! }));
  const decisions = classifyStatement(db, input.accountId, statement);
  let i = 0;

  for (const r of raw) {
    const base = {
      index: r.index,
      date: r.date,
      description: r.description,
      bankDescription: r.bankDescription,
      amount: r.amount,
      balance: r.balance,
    };
    if (r.error || r.date === null || r.amount === null) {
      rows.push({ ...base, hash: null, status: 'error', error: r.error ?? 'Invalid row', action: 'skip', kind: 'expense', categoryId: null, transferAccountId: null, suggestionSource: 'none' });
      continue;
    }
    const hash = hashes.get(r.index)!;
    const { match: m, suggestion: s } = decisions[i++];
    if (m) {
      const match = { transactionId: m.transactionId, postingId: m.postingId, date: m.date, description: m.description, accountName: m.accountName,
        ...(m.fromAccountName ? { fromAccountName: m.fromAccountName } : {}), ...(m.capture ? { capture: m.capture } : {}) };
      const as = MATCHED_AS[m.type];
      rows.push({ ...base, hash, status: as.status, action: as.action, kind: m.kind ?? as.kind, categoryId: null, transferAccountId: null, suggestionSource: as.source, match });
    } else {
      rows.push({ ...base, description: s.description, hash, status: 'new', action: 'create', kind: s.kind, categoryId: s.categoryId, transferAccountId: s.transferAccountId,
        suggestionSource: s.source, smartMatch: s.smartMatch, paysBack: s.paysBack });
    }
  }

  const summary = { new: 0, duplicate: 0, possible_duplicate: 0, transfer_match: 0, error: 0 };
  for (const r of rows) summary[r.status]++;
  const dated = raw.filter((r) => r.date) as (RawRow & { date: string })[];
  const dates = dated.map((r) => r.date).sort();
  return {
    presetId: preset?.id ?? (input.mapping ? 'custom' : null),
    presetLabel: preset?.label ?? 'Custom columns',
    presetNote: preset?.note,
    mapping,
    headers,
    rows,
    anchor: latestBalance(dated),
    summary,
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
  };
}

/**
 * Stable fingerprint for an imported row. The occurrence counter keeps two
 * genuinely identical rows (two £3.20 coffees on the same day) distinct, while
 * still matching when the same file — or an overlapping one — is re-imported.
 */
function rowHash(accountId: number, r: RawRow, occurrences: Map<string, number>): string {
  const key = `${accountId}|${r.date}|${r.amount}|${normaliseMerchant(r.bankDescription) || r.bankDescription.toUpperCase()}`;
  const n = (occurrences.get(key) ?? 0) + 1;
  occurrences.set(key, n);
  return crypto.createHash('sha1').update(`${key}|${n}`).digest('hex').slice(0, 20);
}

/** Use the bank's running balance column (if any) to anchor the account balance. */
function latestBalance(rows: (RawRow & { date: string })[]): { date: string; balance: number } | null {
  const withBal = rows.filter((r) => r.balance !== null);
  if (withBal.length === 0) return null;
  const first = withBal[0];
  const last = withBal[withBal.length - 1];
  // Banks export newest-first or oldest-first; the newest row's balance is the end-of-day balance.
  const newest = first.date > last.date ? first : first.date < last.date ? last : first;
  return { date: newest.date, balance: newest.balance! };
}

/** A rule pattern that survives store numbers and references: "TESCO STORES 3297" → "tesco stores". */
export function rulePatternFor(description: string): string {
  const cleaned = normaliseMerchant(description).replace(/\b\S*\d\S*\b/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || description.trim();
}

// ---------------------------------------------------------------------------

export interface CommitRow {
  index: number;
  date: string;
  description: string;
  bankDescription: string;
  amount: number;
  hash: string;
  action: RowAction;
  kind: Kind;
  categoryId: number | null;
  transferAccountId: number | null;
  matchTransactionId?: number | null;
  matchPostingId?: number | null;
  /** Create a rule so future rows from this merchant are handled the same way. */
  remember?: boolean;
  /** Link this row as someone paying back what they owe (from the preview's paysBack). */
  owedId?: number | null;
  /** Preview status; rows skipped by choice (not exact duplicates) are kept so they can be restored. */
  status?: RowStatus;
}

export interface CommitInput {
  accountId: number;
  filename?: string;
  presetId?: string | null;
  rows: CommitRow[];
  anchor?: { date: string; balance: number } | null;
}

/** The match each action uses, which Import checks still holds. */
const LOOSE_FOR_ACTION = { link: 'hand_entered', move: 'wrong_card', merge_transfer: 'transfer_side' } as const satisfies Partial<Record<RowAction, LooseMatch>>;

export function commitImport(db: DB, input: CommitInput) {
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(input.accountId) as any;
  if (!account) throw new ValidationError('Account not found');
  if (!Array.isArray(input.rows)) throw new ValidationError('No rows to import');

  return tx(db, () => {
    const batchId = Number(
      db.prepare('INSERT INTO import_batches(account_id, filename, preset, row_count) VALUES (?, ?, ?, ?)')
        .run(input.accountId, input.filename ?? null, input.presetId ?? null, input.rows.length).lastInsertRowid,
    );
    // Changes made to existing transactions are recorded against the batch, so Undo can put them back.
    const trail = { batchId };
    let created = 0, matched = 0, skipped = 0, rulesCreated = 0;
    const hashTaken = db.prepare('SELECT 1 FROM postings WHERE account_id = ? AND import_hash = ?');
    const keepSkipped = db.prepare('INSERT INTO import_skipped (batch_id, account_id, date, description, bank_description, amount, hash, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    // Where each new row's category came from, worked out before any row is added (so one row isn't "history" for the next).
    const rules = loadRules(db);
    const origins = new Map<CommitRow, CategoryOrigin>();
    for (const row of input.rows) {
      if (row.action === 'create' && row.kind !== 'transfer' && row.categoryId != null) origins.set(row, originOfRow(db, rules, input.accountId, row));
    }

    for (const row of input.rows) {
      if (row.action === 'skip') {
        skipped++;
        if (row.status !== 'duplicate' && row.status !== 'error' && isIsoDate(row.date) && Number.isSafeInteger(row.amount) && row.amount !== 0 && row.hash
          && !hashTaken.get(input.accountId, row.hash)) {
          keepSkipped.run(batchId, input.accountId, row.date, String(row.description || row.bankDescription || ''), String(row.bankDescription ?? ''),
            row.amount, row.hash, row.status === 'possible_duplicate' ? 'possible_duplicate' : 'skipped');
        }
        continue;
      }
      if (!isIsoDate(row.date) || !Number.isSafeInteger(row.amount) || row.amount === 0) {
        throw new ValidationError(`Row ${row.index + 1} is invalid`);
      }
      // Safety net: never import the same bank row twice, whatever the UI sent.
      if (hashTaken.get(input.accountId, row.hash)) { skipped++; continue; }

      // An Apple Pay capture: the matcher must still say it could be this row. Coil linked it if it was sure;
      // otherwise you chose to (a tip, a name it didn't know), so it remembers the names and the amount becomes the statement's.
      if (row.action === 'link' && row.matchPostingId != null && isCapturePosting(db, row.matchPostingId)) {
        const hit = rowCandidates(db, input.accountId, row).find((x) => x.c.postingId === row.matchPostingId);
        if (!hit) throw new ValidationError(`Row ${row.index + 1}: the matching Apple Pay capture changed — preview again`);
        const sure = hit.cmp.verdict === 'same' && !hit.cmp.tip;
        if (hit.cmp.names === 'unknown') rememberNames(db, hit.c.merchant, row.bankDescription || row.description, true);
        attachToCapture(db, row.matchPostingId, { hash: row.hash, bankDescription: row.bankDescription, amount: row.amount, date: row.date, batchId },
          { decidedBy: sure ? 'coil' : 'you', reasons: hit.cmp.reasons });
        matched++;
        continue;
      }

      // The match the preview offered must still be one it would offer now.
      const loose = LOOSE_FOR_ACTION[row.action as keyof typeof LOOSE_FOR_ACTION];
      if (loose && !stillMatches(db, input.accountId, row, loose, row.matchPostingId ?? -1)) {
        throw new ValidationError(`Row ${row.index + 1}: the matching ${row.action === 'move' ? 'payment' : 'transaction'} changed — preview again`);
      }

      if (row.action === 'link') {
        attachImport(db, row.matchPostingId!, row.hash, row.bankDescription, trail);
        matched++;
        continue;
      }

      if (row.action === 'move') {
        // Move the payment from the card it was filed to onto this one, and mark it as imported here.
        movePosting(db, row.matchPostingId!, input.accountId, { importHash: row.hash, bankDescription: row.bankDescription }, trail);
        matched++;
        continue;
      }

      if (row.action === 'merge_transfer') {
        const p = db.prepare('SELECT transaction_id FROM postings WHERE id = ?').get(row.matchPostingId!) as { transaction_id: number };
        // The existing one-sided transaction becomes a transfer with this row as its other side.
        try {
          makeTransfer(db, p.transaction_id, { accountId: input.accountId, date: row.date, importHash: row.hash, bankDescription: row.bankDescription }, trail);
        } catch (e) {
          throw new ValidationError(`Row ${row.index + 1}: ${(e as Error).message}`);
        }
        matched++;
        continue;
      }

      // create
      const postings =
        row.kind === 'transfer'
          ? (() => {
              if (!row.transferAccountId) throw new ValidationError(`Row ${row.index + 1}: choose which account this transfer is with`);
              return [
                { accountId: input.accountId, amount: row.amount, importHash: row.hash, bankDescription: row.bankDescription },
                { accountId: row.transferAccountId, amount: -row.amount },
              ];
            })()
          : [{ accountId: input.accountId, amount: row.amount, categoryId: row.categoryId, importHash: row.hash, bankDescription: row.bankDescription, origin: origins.get(row) ?? null }];
      // A pay-back is created as plain money in, then linked (which files it with the payment).
      const payback = row.owedId != null && row.kind !== 'transfer' && row.amount > 0;
      const txnId = createTransaction(db, {
        date: row.date,
        description: row.description || row.bankDescription,
        kind: payback ? 'income' : row.kind,
        postings: payback ? [{ ...postings[0], categoryId: null }] : postings,
        importBatchId: batchId,
      }, { matchBills: false }); // matched once, after every row is in
      created++;
      if (payback) {
        try { linkPayback(db, row.owedId!, txnId); } catch (e) {
          throw new ValidationError(`Row ${row.index + 1}: ${(e as Error).message} — preview again`);
        }
      }

      if (row.remember && !payback && (row.categoryId || row.transferAccountId)) {
        const pattern = rulePatternFor(row.bankDescription.split(' | ')[0]);
        const exists = db.prepare('SELECT 1 FROM rules WHERE pattern = ? AND IFNULL(account_id, 0) = ?').get(pattern.toLowerCase(), input.accountId);
        if (pattern && !exists) {
          db.prepare('INSERT INTO rules(pattern, match_type, account_id, category_id, transfer_account_id, rename_to) VALUES (?, ?, ?, ?, ?, ?)')
            .run(pattern.toLowerCase(), 'contains', input.accountId, row.kind === 'transfer' ? null : row.categoryId, row.kind === 'transfer' ? row.transferAccountId : null,
              row.description !== row.bankDescription.split(' | ')[0] ? row.description : null);
          rulesCreated++;
        }
      }
    }

    if (input.anchor && isIsoDate(input.anchor.date) && Number.isSafeInteger(input.anchor.balance)) {
      // Bank balances on cards are shown as amount owed; store liabilities as negative.
      const balance = isLiability(account.type) ? -Math.abs(input.anchor.balance) : input.anchor.balance;
      db.prepare('UPDATE accounts SET anchor_balance = ?, anchor_date = ? WHERE id = ?').run(balance, input.anchor.date, input.accountId);
    }

    // The statement covers to its last row, whatever was done with that row (a duplicate still says the bank had it).
    const coversTo = input.rows.map((r) => r.date).filter(isIsoDate).sort().at(-1) ?? null;
    db.prepare('UPDATE import_batches SET created_count = ?, matched_count = ?, skipped_count = ?, covers_to = ? WHERE id = ?').run(created, matched, skipped, coversTo, batchId);
    resettleWaiting(db, input.accountId); // a capture that was asking may have its own row now
    autoMatch(db); // bills these rows pay are ticked off
    // Anything dated on or before a balance you confirmed earlier: ask whether that balance already had it.
    const late = lateArrivals(db, input.accountId).length;
    return { batchId, created, matched, skipped, rulesCreated, late, accountName: account.name, accountType: account.type };
  });
}

/** Undo an import: put back what it changed in existing transactions, and delete the ones it created. */
export function undoImport(db: DB, batchId: number) {
  tx(db, () => {
    const batch = db.prepare('SELECT * FROM import_batches WHERE id = ?').get(batchId) as any;
    if (!batch) throw new ValidationError('Import not found');
    // Apple Pay captures that arrived after this statement and became one of its rows: they'd lose their purchase.
    const orphans = (db.prepare(
      "SELECT c.id FROM captures c JOIN transactions t ON t.id = c.transaction_id WHERE c.status = 'posted' AND t.import_batch_id = ?",
    ).all(batchId) as { id: number }[]).map((c) => c.id);
    // Puts back fingerprints, moves and transfers it made, then deletes what it created.
    undoImportBatch(db, batchId);
    db.prepare('DELETE FROM match_decisions WHERE batch_id = ?').run(batchId);
    db.prepare('DELETE FROM import_batches WHERE id = ?').run(batchId);
    // …so each gets its own purchase back, as if the statement had never come.
    resettleOrphans(db, orphans);
  });
}

/** Rows you skipped while importing, newest first. */
export function listSkipped(db: DB) {
  return (db.prepare(
    `SELECT s.*, a.name AS account_name, b.filename FROM import_skipped s JOIN accounts a ON a.id = s.account_id JOIN import_batches b ON b.id = s.batch_id
     ORDER BY s.date DESC, s.id DESC`,
  ).all() as any[]).map((s) => ({
    id: s.id, batchId: s.batch_id, accountId: s.account_id, accountName: s.account_name, filename: s.filename,
    date: s.date, description: s.description, bankDescription: s.bank_description, amount: s.amount, reason: s.reason,
  }));
}

/**
 * Where a row's category came from: what Coil suggested for it, if you kept that (the statement's own words or the
 * name a rule gave it), otherwise your choice in the preview.
 */
function originOfRow(db: DB, rules: RuleRow[], accountId: number, row: CommitRow): CategoryOrigin {
  for (const text of new Set([String(row.bankDescription ?? '').split(' | ')[0], String(row.description ?? '')].filter(Boolean))) {
    const c = categorise(db, rules, { accountId, description: text, amount: row.amount, date: row.date });
    if (c.categoryId === row.categoryId && c.kind === row.kind && c.origin) return c.origin;
  }
  return BY_YOU;
}

/** Import a previously skipped row as a transaction (it stays part of its original import, so undo still works). */
export function restoreSkipped(db: DB, id: number, input: { kind?: Kind; categoryId?: number | null; transferAccountId?: number | null; origin?: CategoryOrigin | null }) {
  const s = db.prepare('SELECT * FROM import_skipped WHERE id = ?').get(id) as any;
  if (!s) throw new ValidationError('That row has already been restored or dismissed');
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM postings WHERE account_id = ? AND import_hash = ?').get(s.account_id, s.hash)) {
      db.prepare('DELETE FROM import_skipped WHERE id = ?').run(id);
      throw new ValidationError('That row is already in your transactions');
    }
    const kind: Kind = input.kind ?? (s.amount < 0 ? 'expense' : 'income');
    if (kind === 'transfer' && !input.transferAccountId) throw new ValidationError('Choose which account this transfer is with');
    const postings = kind === 'transfer'
      ? [{ accountId: s.account_id, amount: s.amount, importHash: s.hash, bankDescription: s.bank_description }, { accountId: input.transferAccountId!, amount: -s.amount }]
      : [{ accountId: s.account_id, amount: s.amount, categoryId: input.categoryId ?? null, importHash: s.hash, bankDescription: s.bank_description, origin: input.origin === undefined ? BY_YOU : input.origin }];
    const txId = createTransaction(db, { date: s.date, description: s.description, kind, postings, importBatchId: s.batch_id });
    db.prepare('DELETE FROM import_skipped WHERE id = ?').run(id);
    db.prepare('UPDATE import_batches SET created_count = created_count + 1, skipped_count = MAX(0, skipped_count - 1) WHERE id = ?').run(s.batch_id);
    return txId;
  });
}

export function dismissSkipped(db: DB, id: number) {
  db.prepare('DELETE FROM import_skipped WHERE id = ?').run(id);
}

export function listImports(db: DB) {
  return (db.prepare(
    `SELECT b.*, a.name AS account_name FROM import_batches b JOIN accounts a ON a.id = b.account_id ORDER BY b.id DESC LIMIT 50`,
  ).all() as any[]).map((b) => ({
    id: b.id, accountId: b.account_id, accountName: b.account_name, filename: b.filename, preset: b.preset,
    importedAt: b.imported_at, rowCount: b.row_count, created: b.created_count, matched: b.matched_count, skipped: b.skipped_count,
  }));
}
