/**
 * Apple Pay captures: a Shortcut on your iPhone sends each Wallet purchase here as it happens (see
 * docs/specs/captures.md). A usable capture becomes an ordinary purchase on that card's account straight
 * away, so budgets and Free to spend move at once; it stays "awaiting statement" until a statement row
 * is attached to it on import, which keeps your category, notes and pictures.
 *
 * The money rules, in the glossary's words:
 *  - A capture is never a second copy of a purchase. Sent twice (the same id), it's the same capture;
 *    arriving after the statement already has the purchase, it attaches to that row instead.
 *  - Only a statement confirms a purchase. Until then it's the card's word, not the bank's.
 *  - When Coil can't tell (an amount it can't read, a currency other than pounds, a card it doesn't
 *    know, a tip, two captures that could be one row), it asks rather than guesses.
 */
import crypto from 'node:crypto';
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, isIsoDate, ukDate } from './dates.ts';
import { createTransaction, attachImport } from './ledger.ts';
import { loadRules, suggest } from './importers/categorise.ts';
import { smartCategory } from './importers/smart.ts';
import { MATCH_WINDOW_DAYS, TOTAL_ON_ACCOUNT } from './importers/classify.ts';

/** What a capture still needs before it can be a purchase. */
export type Need = 'amount' | 'pounds' | 'card' | 'merchant';
/** How a capture stands, as shown. 'awaiting': a purchase the statement hasn't confirmed yet. */
export type CaptureState = 'test' | 'review' | 'awaiting' | 'confirmed' | 'dismissed' | 'deleted';

/** A tip can make the card charge more than Wallet showed: up to this share more is offered as the same purchase. */
export const TIP_LIMIT = 0.3;

// ---------------------------------------------------------------------------
// Send-only keys

const KEY_PREFIX = 'coilcap_';
const hashKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

/** A new key for a Shortcut. The key itself is shown once; only its hash is kept. */
export function createKey(db: DB, label: unknown): { id: number; key: string; label: string } {
  const name = (typeof label === 'string' && label.trim() ? label.trim() : 'iPhone').slice(0, 60);
  const key = KEY_PREFIX + crypto.randomBytes(24).toString('base64url');
  const id = Number(db.prepare('INSERT INTO capture_keys (label, hash) VALUES (?, ?)').run(name, hashKey(key)).lastInsertRowid);
  return { id, key, label: name };
}

export function revokeKey(db: DB, id: number) {
  const r = db.prepare("UPDATE capture_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").run(id);
  if (!r.changes) throw new ValidationError('That key is already revoked');
}

export function listKeys(db: DB) {
  return (db.prepare('SELECT id, label, created_at, last_used_at, revoked_at FROM capture_keys ORDER BY id DESC').all() as any[])
    .map((k) => ({ id: k.id, label: k.label, createdAt: k.created_at, lastUsedAt: k.last_used_at, revoked: !!k.revoked_at }));
}

/** The key a request carries ("Authorization: Bearer coilcap_…"), if it's one that's still allowed. */
export function keyFromHeader(db: DB, header: string | undefined): number | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!m || !m[1].startsWith(KEY_PREFIX)) return null;
  const k = db.prepare('SELECT id FROM capture_keys WHERE hash = ? AND revoked_at IS NULL').get(hashKey(m[1])) as { id: number } | undefined;
  if (!k) return null;
  db.prepare("UPDATE capture_keys SET last_used_at = datetime('now') WHERE id = ?").run(k.id);
  return k.id;
}

// ---------------------------------------------------------------------------
// Reading what Wallet sends

const SYMBOLS: [RegExp, string][] = [[/£/, 'GBP'], [/€/, 'EUR'], [/US\$|\$/, 'USD'], [/¥/, 'JPY'], [/CHF/i, 'CHF']];

/**
 * An amount as Shortcuts sends it: a number, or text such as "£24.00", "24,00 €", "GBP 24.00" or "-£3.50".
 * Pence, always positive, the currency if it says one, and whether it was negative (money back).
 */
export function readAmount(input: unknown, currencyHint?: unknown): { pence: number; currency: string | null; negative: boolean } | null {
  let currency = typeof currencyHint === 'string' && /^[A-Za-z]{3}$/.test(currencyHint.trim()) ? currencyHint.trim().toUpperCase() : null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input === 0) return null;
    return { pence: Math.round(Math.abs(input) * 100), currency, negative: input < 0 };
  }
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  const iso = /\b([A-Z]{3})\b/.exec(s);
  if (iso && !currency) currency = iso[1];
  for (const [re, code] of SYMBOLS) if (!currency && re.test(s)) currency = code;
  const negative = /^\s*[-−(]/.test(s) || /[-−]\s*[£€$]/.test(s);
  s = s.replace(/[A-Za-z£€$¥\s()−-]/g, '');
  // "1.234,56" or "24,00" (a comma for pence) against "1,234.56".
  if (/,\d{2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const pence = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(pence) || pence === 0) return null;
  return { pence, currency, negative };
}

/** The UK date of a purchase from what the Shortcut sent (an ISO date and time, or a plain date), else the day it arrived. */
export function readDate(input: unknown, receivedAt: Date): string {
  if (typeof input === 'string' && input.trim()) {
    const s = input.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && isIsoDate(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const d = ukDate(s);
      if (isIsoDate(d)) return d;
    }
    const t = Date.parse(s.replace(/\bat\b/, ''));
    if (!Number.isNaN(t)) return ukDate(new Date(t).toISOString());
  }
  return ukDate(receivedAt.toISOString());
}

const clean = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// ---------------------------------------------------------------------------
// Receiving

export interface Received { clientId: string; captureId: number; state: CaptureState; needs: Need[]; repeat: boolean; message: string }

/**
 * What a Shortcut sends: one capture, a list of them ({ captures: [...] }), or the lines of its
 * waiting file ({ batch: "…\n…" }), each a capture as JSON. Every capture is kept before anything else,
 * and sending one again changes nothing.
 */
export function receive(db: DB, body: any, keyId: number | null, now = new Date()): { ok: true; sent: 'yes'; received: number; results: Received[]; message: string } {
  const items = parseBody(body);
  // Run by hand with nothing waiting: a test that the Shortcut reaches Coil.
  if (!items.length && body && typeof body.batch === 'string') items.push({ id: `test-${now.getTime()}`, test: true });
  if (!items.length) throw new ValidationError('Nothing to capture');
  if (items.length > 200) throw new ValidationError('Send up to 200 captures at a time');
  const results = items.map((item) => receiveOne(db, item, keyId, now));
  const purchases = results.filter((r) => r.state !== 'test');
  const message = results.length === 1 ? results[0].message
    : `${purchases.length} purchase${purchases.length === 1 ? '' : 's'} received${results.some((r) => r.state === 'review') ? ': some need you in Coil' : ''}`;
  // 'sent' is text, so the Shortcut can check it with a plain If.
  return { ok: true, sent: 'yes', received: results.length, results, message };
}

function parseBody(body: any): any[] {
  if (!body || typeof body !== 'object') return [];
  if (typeof body.batch === 'string') {
    return body.batch.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean).map((l: string, i: number) => {
      try { return JSON.parse(l); } catch { throw new ValidationError(`Line ${i + 1} of the waiting captures isn't JSON`); }
    });
  }
  if (Array.isArray(body.captures)) return body.captures;
  return [body];
}

function receiveOne(db: DB, item: any, keyId: number | null, now: Date): Received {
  if (!item || typeof item !== 'object') throw new ValidationError('A capture must be an object');
  const amountRaw = item.amount ?? item.Amount;
  const merchant = clean(item.merchant ?? item.Merchant);
  const card = clean(item.card ?? item.Card ?? item['Card or Pass'], 80);
  // A capture with no amount, merchant or card is the Shortcut being run by hand: a test.
  const test = item.test === true || (!clean(String(amountRaw ?? '')) && !merchant && !card);
  const clientId = clean(item.id ?? item.clientId, 80) || fallbackId(item, now);

  return tx(db, () => {
    const existing = db.prepare('SELECT id FROM captures WHERE client_id = ?').get(clientId) as { id: number } | undefined;
    if (existing) {
      db.prepare('UPDATE captures SET sent_count = sent_count + 1 WHERE id = ?').run(existing.id);
      const v = captureView(db, existing.id);
      return { clientId, captureId: existing.id, state: v.state, needs: v.needs, repeat: true, message: `Already in Coil: ${describe(v)}` };
    }
    const amount = readAmount(amountRaw, item.currency ?? item.currencyCode ?? item['Currency Code']);
    const date = readDate(item.date ?? item.Date, now);
    const refund = item.refund === true || item.type === 'refund' || !!amount?.negative;
    const id = Number(db.prepare(
      `INSERT INTO captures (client_id, key_id, raw, amount, currency, merchant, card, date, refund, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(clientId, keyId, JSON.stringify(item).slice(0, 4000), amount?.pence ?? null, amount?.currency ?? (amount ? 'GBP' : null),
      merchant || null, card || null, date, refund ? 1 : 0, test ? 'test' : 'review').lastInsertRowid);
    if (!test) settle(db, id);
    const v = captureView(db, id);
    return { clientId, captureId: id, state: v.state, needs: v.needs, repeat: false, message: test ? 'Test received. Coil is ready for your purchases' : describe(v) };
  });
}

/** Without an id from the Shortcut, the same purchase sent again still finds itself. */
function fallbackId(item: any, now: Date) {
  const key = JSON.stringify([item.amount ?? item.Amount, item.merchant ?? item.Merchant, item.card ?? item.Card, item.date ?? item.Date ?? now.toISOString().slice(0, 16)]);
  return 'h' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 24);
}

/** What the Shortcut shows as a notification: what happened, never how much (DESIGN.md › Privacy). */
function describe(v: CaptureView): string {
  const what = v.merchant ?? 'Purchase';
  if (v.state === 'awaiting') return `${what} added to ${v.accountName}. Awaiting statement`;
  if (v.state === 'confirmed') return `${what} is already on your ${v.accountName} statement`;
  if (v.state === 'review') return `${what} saved. Coil needs ${v.needs.map(needLabel).join(' and ')} before it counts`;
  return what;
}

export const needLabel = (n: Need) => ({ amount: 'the amount', pounds: 'the amount in pounds', card: 'which account the card is', merchant: 'where you bought it' }[n]);

// ---------------------------------------------------------------------------
// Becoming a purchase

/**
 * Turn a capture into a purchase if it has everything it needs: the amount in pounds, an account for
 * its card, and a merchant. If the statement already has it (the capture arrived late), attach to that.
 */
function settle(db: DB, id: number) {
  const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow;
  if (c.status !== 'review') return;
  const accountId = c.account_id ?? (c.card ? (db.prepare('SELECT account_id FROM capture_cards WHERE card = ?').get(c.card) as { account_id: number } | undefined)?.account_id ?? null : null);
  const needs: Need[] = [];
  if (c.amount == null) needs.push('amount');
  else if (c.currency && c.currency !== 'GBP') needs.push('pounds');
  if (!accountId) needs.push('card');
  if (!c.merchant) needs.push('merchant');
  db.prepare('UPDATE captures SET account_id = ?, needs = ? WHERE id = ?').run(accountId, JSON.stringify(needs), id);
  if (needs.length) return;

  const signed = c.refund ? c.amount! : -c.amount!;
  // Already on a statement? Attach rather than add a second copy.
  const imported = db.prepare(
    `SELECT t.id, t.date FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND p.import_hash IS NOT NULL AND ${TOTAL_ON_ACCOUNT} = ? AND t.date BETWEEN ? AND ?
       AND NOT EXISTS (SELECT 1 FROM captures x WHERE x.transaction_id = t.id)
     GROUP BY t.id ORDER BY ABS(julianday(t.date) - julianday(?)), t.id`,
  ).all(accountId, signed, addDays(c.date!, -1), addDays(c.date!, MATCH_WINDOW_DAYS), c.date) as { id: number; date: string }[];
  if (imported.length) {
    db.prepare("UPDATE captures SET status = 'posted', transaction_id = ? WHERE id = ?").run(imported[0].id, id);
    return;
  }
  const rules = loadRules(db);
  const s = suggest(db, rules, accountId!, c.merchant!, signed, c.date);
  let categoryId = s.kind === 'transfer' ? null : s.categoryId;
  if (!categoryId) categoryId = smartCategory(db, c.merchant!, signed)?.categoryId ?? null;
  const txnId = createTransaction(db, {
    date: c.date!, description: s.kind === 'transfer' ? c.merchant! : s.description, kind: 'expense',
    postings: [{ accountId: accountId!, amount: signed, categoryId }],
  });
  db.prepare("UPDATE captures SET status = 'posted', transaction_id = ? WHERE id = ?").run(txnId, id);
}

/** Fill in what a capture needs (amount in pounds, account, merchant, date), then add it. */
export function completeCapture(db: DB, id: number, input: { amount?: unknown; accountId?: unknown; merchant?: unknown; date?: unknown; rememberCard?: unknown }) {
  return tx(db, () => {
    const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
    if (!c) throw new ValidationError('Capture not found');
    if (c.status !== 'review') throw new ValidationError('That capture is already in your transactions');
    if (input.amount !== undefined) {
      const pence = Number(input.amount);
      if (!Number.isSafeInteger(pence) || pence <= 0) throw new ValidationError('Enter the amount in pounds');
      db.prepare("UPDATE captures SET amount = ?, currency = 'GBP' WHERE id = ?").run(pence, id);
    }
    if (input.accountId !== undefined) {
      const acc = db.prepare('SELECT id FROM accounts WHERE id = ? AND archived = 0').get(Number(input.accountId));
      if (!acc) throw new ValidationError('Choose an account');
      db.prepare('UPDATE captures SET account_id = ? WHERE id = ?').run(Number(input.accountId), id);
      if (input.rememberCard !== false && c.card) mapCard(db, c.card, Number(input.accountId), false);
    }
    if (input.merchant !== undefined) {
      const m = clean(input.merchant);
      if (!m) throw new ValidationError('Enter where you bought it');
      db.prepare('UPDATE captures SET merchant = ? WHERE id = ?').run(m, id);
    }
    if (input.date !== undefined) {
      if (!isIsoDate(input.date)) throw new ValidationError('Enter a date');
      db.prepare('UPDATE captures SET date = ? WHERE id = ?').run(input.date, id);
    }
    settle(db, id);
    return captureView(db, id);
  });
}

export function dismissCapture(db: DB, id: number) {
  const r = db.prepare("UPDATE captures SET status = 'dismissed' WHERE id = ? AND status IN ('review','test')").run(id);
  if (!r.changes) throw new ValidationError('Only a capture still waiting for you can be dismissed. Delete the purchase from Transactions instead');
}

/** Which account a card is. Captures from it that were waiting for this are added now. */
export function mapCard(db: DB, card: unknown, accountId: unknown, settleWaiting = true) {
  const name = clean(card, 80);
  if (!name) throw new ValidationError('Name the card as Wallet shows it');
  const acc = db.prepare('SELECT id, type FROM accounts WHERE id = ? AND archived = 0').get(Number(accountId)) as { id: number; type: string } | undefined;
  if (!acc) throw new ValidationError('Choose an account');
  db.prepare('INSERT INTO capture_cards (card, account_id) VALUES (?, ?) ON CONFLICT(card) DO UPDATE SET account_id = excluded.account_id').run(name, acc.id);
  if (settleWaiting) {
    for (const w of db.prepare("SELECT id FROM captures WHERE status = 'review' AND card = ? COLLATE NOCASE AND account_id IS NULL").all(name) as { id: number }[]) {
      tx(db, () => settle(db, w.id));
    }
  }
}

export function unmapCard(db: DB, card: string) {
  db.prepare('DELETE FROM capture_cards WHERE card = ?').run(card);
}

export function listCards(db: DB) {
  const mapped = db.prepare('SELECT c.card, c.account_id, a.name FROM capture_cards c JOIN accounts a ON a.id = c.account_id ORDER BY c.card').all() as any[];
  const seen = db.prepare(
    "SELECT card, COUNT(*) AS n, MAX(received_at) AS last FROM captures WHERE card IS NOT NULL AND status != 'test' GROUP BY card COLLATE NOCASE ORDER BY last DESC",
  ).all() as any[];
  const byCard = new Map(mapped.map((m) => [m.card.toLowerCase(), m]));
  const cards = mapped.map((m) => ({ card: m.card, accountId: m.account_id, accountName: m.name, captures: 0 }));
  for (const s of seen) {
    const m = byCard.get(String(s.card).toLowerCase());
    const row = cards.find((c) => c.card.toLowerCase() === String(s.card).toLowerCase());
    if (row) row.captures = s.n;
    else if (!m) cards.push({ card: s.card, accountId: null as any, accountName: null as any, captures: s.n });
  }
  return cards;
}

// ---------------------------------------------------------------------------
// How each capture stands

interface CaptureRow {
  id: number; client_id: string; received_at: string; sent_count: number; amount: number | null; currency: string | null;
  merchant: string | null; card: string | null; date: string | null; refund: number; account_id: number | null; transaction_id: number | null;
  status: 'test' | 'review' | 'posted' | 'dismissed'; needs: string; raw: string;
}

export interface CaptureView {
  id: number; receivedAt: string; sentCount: number; amount: number | null; currency: string | null; originalAmount: string | null;
  merchant: string | null; card: string | null; date: string | null; refund: boolean;
  accountId: number | null; accountName: string | null; transactionId: number | null; state: CaptureState; needs: Need[];
  /** On a purchase: what it's filed under now, the statement's wording once confirmed, and its pictures. */
  description: string | null; categoryName: string | null; bankDescription: string | null; pictures: number; postedAmount: number | null;
}

const VIEW_SQL = `
  SELECT c.*, a.name AS account_name, t.description AS txn_description,
    (SELECT p.import_hash FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id ORDER BY p.id LIMIT 1) AS import_hash,
    (SELECT p.bank_description FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id ORDER BY p.id LIMIT 1) AS bank_description,
    (SELECT SUM(p.amount) FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id) AS posted_amount,
    (SELECT cat.name FROM postings p JOIN categories cat ON cat.id = p.category_id WHERE p.transaction_id = c.transaction_id ORDER BY p.id LIMIT 1) AS category_name,
    (SELECT COUNT(*) FROM transaction_pictures tp WHERE tp.transaction_id = c.transaction_id) AS pictures
  FROM captures c LEFT JOIN accounts a ON a.id = c.account_id LEFT JOIN transactions t ON t.id = c.transaction_id`;

function toView(r: any): CaptureView {
  const state: CaptureState = r.status === 'posted' ? (r.transaction_id == null ? 'deleted' : r.import_hash ? 'confirmed' : 'awaiting') : r.status;
  let original: string | null = null;
  // Bought in another currency: what Wallet showed, kept beside the pounds you entered.
  try {
    const raw = JSON.parse(r.raw);
    const sent = raw.amount ?? raw.Amount;
    const read = readAmount(sent, raw.currency ?? raw.currencyCode ?? raw['Currency Code']);
    if (read?.currency && read.currency !== 'GBP') original = String(sent);
  } catch { /* kept as sent */ }
  return {
    id: r.id, receivedAt: r.received_at, sentCount: r.sent_count, amount: r.amount, currency: r.currency, originalAmount: original,
    merchant: r.merchant, card: r.card, date: r.date, refund: !!r.refund, accountId: r.account_id, accountName: r.account_name ?? null,
    transactionId: r.transaction_id, state, needs: r.status === 'review' ? JSON.parse(r.needs) : [],
    description: r.txn_description ?? null, categoryName: r.category_name ?? null, bankDescription: r.bank_description ?? null,
    pictures: r.pictures ?? 0, postedAmount: r.posted_amount == null ? null : Math.abs(r.posted_amount),
  };
}

export function captureView(db: DB, id: number): CaptureView {
  const r = db.prepare(`${VIEW_SQL} WHERE c.id = ?`).get(id);
  if (!r) throw new ValidationError('Capture not found');
  return toView(r);
}

/** Recent captures, newest first, and how many need you. */
export function listCaptures(db: DB, limit = 50) {
  const items = (db.prepare(`${VIEW_SQL} WHERE c.status != 'dismissed' ORDER BY c.id DESC LIMIT ?`).all(limit) as any[]).map(toView);
  const lastTest = db.prepare("SELECT received_at FROM captures WHERE status = 'test' ORDER BY id DESC LIMIT 1").get() as { received_at: string } | undefined;
  return { items, review: reviewCount(db), lastTest: lastTest?.received_at ?? null };
}

/** The capture behind a transaction, for Transactions to show its state. */
export function captureStates(db: DB, transactionIds: number[]): Map<number, { captureId: number; state: CaptureState }> {
  const out = new Map<number, { captureId: number; state: CaptureState }>();
  if (!transactionIds.length) return out;
  const rows = db.prepare(`${VIEW_SQL} WHERE c.transaction_id IN (${transactionIds.map(() => '?').join(',')})`).all(...transactionIds) as any[];
  for (const r of rows) out.set(r.transaction_id, { captureId: r.id, state: toView(r).state });
  return out;
}

// ---------------------------------------------------------------------------
// Matching a statement to captures

export interface CaptureCandidate { postingId: number; transactionId: number; captureId: number; date: string; amount: number; description: string }

/**
 * Captures waiting for this statement row: on this account, purchases still awaiting a statement, within
 * the match window. 'exact': the same amount. 'tip': the row charged more, by no more than TIP_LIMIT.
 */
export function captureCandidates(db: DB, accountId: number, row: { date: string; amount: number }, kind: 'exact' | 'tip'): CaptureCandidate[] {
  const from = addDays(row.date, -MATCH_WINDOW_DAYS), to = addDays(row.date, MATCH_WINDOW_DAYS);
  const amountTest = kind === 'exact'
    ? `${TOTAL_ON_ACCOUNT} = ?`
    : `${TOTAL_ON_ACCOUNT} > ? AND ${TOTAL_ON_ACCOUNT} < 0 AND ? >= ${TOTAL_ON_ACCOUNT} * ${1 + TIP_LIMIT}`;
  const params = kind === 'exact' ? [row.amount] : [row.amount, row.amount];
  if (kind === 'tip' && row.amount >= 0) return [];
  return (db.prepare(
    `SELECT MIN(p.id) AS posting_id, t.id AS transaction_id, c.id AS capture_id, t.date, ${TOTAL_ON_ACCOUNT} AS amount, t.description
     FROM captures c JOIN transactions t ON t.id = c.transaction_id JOIN postings p ON p.transaction_id = t.id AND p.account_id = ?
     WHERE c.status = 'posted' AND p.import_hash IS NULL AND t.date BETWEEN ? AND ? AND ${amountTest}
     GROUP BY t.id ORDER BY ABS(julianday(t.date) - julianday(?)), t.id`,
  ).all(accountId, from, to, ...params, row.date) as any[])
    .map((x) => ({ postingId: x.posting_id, transactionId: x.transaction_id, captureId: x.capture_id, date: x.date, amount: x.amount, description: x.description }));
}

/** Whether a posting is a capture still waiting for its statement, and so open to a tip. */
export function isCapturePosting(db: DB, postingId: number): boolean {
  return !!db.prepare(
    `SELECT 1 FROM postings p JOIN captures c ON c.transaction_id = p.transaction_id AND c.status = 'posted' WHERE p.id = ? AND p.import_hash IS NULL`,
  ).get(postingId);
}

/**
 * Statement rows set aside on import because they might be a capture (a tip, or more than one capture
 * could be it), each with the captures it could be.
 */
export function statementReview(db: DB) {
  const skipped = db.prepare(
    `SELECT s.*, a.name AS account_name FROM import_skipped s JOIN accounts a ON a.id = s.account_id
     WHERE s.reason = 'possible_duplicate' ORDER BY s.date DESC, s.id DESC`,
  ).all() as any[];
  const out = [];
  for (const s of skipped) {
    const row = { date: s.date, amount: s.amount };
    const exact = captureCandidates(db, s.account_id, row, 'exact');
    const candidates = exact.length ? exact.map((c) => ({ ...c, tip: 0 })) : captureCandidates(db, s.account_id, row, 'tip').map((c) => ({ ...c, tip: row.amount - c.amount }));
    if (!candidates.length) continue;
    out.push({
      skippedId: s.id, accountId: s.account_id, accountName: s.account_name, date: s.date, amount: s.amount, description: s.description, bankDescription: s.bank_description,
      reason: exact.length > 1 ? 'several' : exact.length ? 'one' : 'tip',
      candidates: candidates.map((c) => ({ captureId: c.captureId, transactionId: c.transactionId, date: c.date, amount: c.amount, description: c.description, tip: -c.tip })),
    });
  }
  return out;
}

export function reviewCount(db: DB): number {
  const fields = (db.prepare("SELECT COUNT(*) AS n FROM captures WHERE status = 'review'").get() as { n: number }).n;
  return fields + statementReview(db).length;
}

/**
 * Settle a statement row set aside for review: it's this capture (the row is attached to the capture's
 * purchase, whose amount becomes the statement's, with your category, notes and pictures kept), or it's
 * a different purchase (captureId null: it's added on its own, like any statement row).
 */
export function settleStatementRow(db: DB, skippedId: number, captureId: number | null) {
  return tx(db, () => {
    const s = db.prepare('SELECT * FROM import_skipped WHERE id = ?').get(skippedId) as any;
    if (!s) throw new ValidationError('That row has already been settled');
    if (db.prepare('SELECT 1 FROM postings WHERE account_id = ? AND import_hash = ?').get(s.account_id, s.hash)) {
      db.prepare('DELETE FROM import_skipped WHERE id = ?').run(skippedId);
      throw new ValidationError('That row is already in your transactions');
    }
    if (captureId == null) return { kept: 'separate' as const };
    const row = { date: s.date, amount: s.amount };
    const cand = [...captureCandidates(db, s.account_id, row, 'exact'), ...captureCandidates(db, s.account_id, row, 'tip')].find((c) => c.captureId === captureId);
    if (!cand) throw new ValidationError('That capture is no longer waiting for a statement');
    attachToCapture(db, cand.postingId, { hash: s.hash, bankDescription: s.bank_description, amount: s.amount, batchId: s.batch_id });
    db.prepare('DELETE FROM import_skipped WHERE id = ?').run(skippedId);
    db.prepare('UPDATE import_batches SET matched_count = matched_count + 1, skipped_count = MAX(0, skipped_count - 1) WHERE id = ?').run(s.batch_id);
    return { kept: 'linked' as const, transactionId: cand.transactionId };
  });
}

/**
 * The statement row is this capture: the bank's fingerprint and wording go on the capture's purchase,
 * and the amount becomes what the card charged (a tip). Recorded against the import so Undo puts it back.
 */
export function attachToCapture(db: DB, postingId: number, row: { hash: string; bankDescription: string | null; amount: number; batchId: number }) {
  const p = db.prepare('SELECT import_hash FROM postings WHERE id = ?').get(postingId) as { import_hash: string | null } | undefined;
  if (!p || p.import_hash) throw new ValidationError('That purchase was already confirmed by a statement');
  attachImport(db, postingId, row.hash, row.bankDescription, { batchId: row.batchId }, row.amount);
}
