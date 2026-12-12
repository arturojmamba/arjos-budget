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
import { type DB, tx, getSetting, setSetting } from './db.ts';
import { ValidationError } from './money.ts';
import { addDays, isIsoDate, ukDate } from './dates.ts';
import { createTransaction, attachImport, detachImport } from './ledger.ts';
import { loadRules, suggest } from './importers/categorise.ts';
import { smartCategory } from './importers/smart.ts';
import { MATCH_WINDOW_DAYS, TOTAL_ON_ACCOUNT } from './importers/classify.ts';
import { compare, compareNames, aliasesFrom, rememberNames, sentence, TIP_LIMIT, type Comparison, type Observation } from './matching.ts';
import { readNotice, appLabel, knownLayout, rememberLayout, recordFailure, IGNORED_LABEL, type PaymentKind } from './notifications.ts';

export { TIP_LIMIT };

/**
 * What a capture still needs before it can be a purchase. 'match': a statement row already in Coil
 * might be it, and Coil can't tell. 'duplicate': it looks like a purchase already sent under another id.
 * 'seen': another capture (Apple Pay, or a bank alert) might already count this payment, and Coil can't tell.
 * 'confirm': a bank alert in a layout Coil hasn't seen from that app, to check it was read right.
 * 'transfer': a bank alert about money moved between your own accounts, which only the statement can settle.
 */
export type Need = 'amount' | 'pounds' | 'card' | 'merchant' | 'match' | 'duplicate' | 'seen' | 'confirm' | 'transfer';
/** Where a capture came from. */
export type CaptureSource = 'apple_pay' | 'notification';
/** How a capture stands, as shown. 'awaiting': a purchase the statement hasn't confirmed yet. */
export type CaptureState = 'test' | 'review' | 'awaiting' | 'confirmed' | 'dismissed' | 'deleted';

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

/** The moment of a purchase, as UTC "YYYY-MM-DD HH:MM:SS", only when what the Shortcut sent has a time of day. */
export function readMoment(input: unknown): string | null {
  if (typeof input !== 'string' || !/\d{1,2}:\d{2}/.test(input)) return null;
  const t = Date.parse(input.trim().replace(/\bat\b/, ''));
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}

const clean = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// ---------------------------------------------------------------------------
// Receiving

/**
 * One capture's outcome. 'ignored': a bank alert that isn't a payment Coil can use (a code, declined, pending…).
 * 'off': its source is switched off in Settings, so nothing was kept. `notify`: whether the Shortcut should say so.
 */
export interface Received { clientId: string; /** 0 when nothing was kept ('ignored', 'off'). */ captureId: number; state: CaptureState | 'ignored' | 'off'; needs: Need[]; repeat: boolean; message: string; notify: boolean }

// ---------------------------------------------------------------------------
// Sources, each switched on or off on its own

export const SOURCES: CaptureSource[] = ['apple_pay', 'notification'];
export const SOURCE_LABEL: Record<CaptureSource, string> = { apple_pay: 'Apple Pay', notification: 'Bank notifications' };

export function sourcesOn(db: DB): Record<CaptureSource, boolean> {
  let saved: Partial<Record<CaptureSource, boolean>> = {};
  try { saved = JSON.parse(getSetting(db, 'capture_sources', '{}')); } catch { /* the default */ }
  return { apple_pay: saved.apple_pay !== false, notification: saved.notification !== false };
}

export function setSource(db: DB, source: unknown, on: unknown) {
  if (!SOURCES.includes(source as CaptureSource)) throw new ValidationError('Choose Apple Pay or Bank notifications');
  setSetting(db, 'capture_sources', JSON.stringify({ ...sourcesOn(db), [source as CaptureSource]: on === true }));
  return sourcesOn(db);
}

/** Each source: on or off, how many it has sent and when the last one came. */
export function sourceStatus(db: DB) {
  const on = sourcesOn(db);
  return SOURCES.map((source) => {
    const r = db.prepare("SELECT COUNT(*) AS n, MAX(received_at) AS last FROM captures WHERE source = ? AND status != 'test'").get(source) as { n: number; last: string | null };
    return { source, label: SOURCE_LABEL[source], on: on[source], captures: r.n, lastAt: r.last };
  });
}

/**
 * What a Shortcut sends: one capture, a list of them ({ captures: [...] }), or the lines of its
 * waiting file ({ batch: "…\n…" }), each a capture as JSON. Every capture is kept before anything else,
 * and sending one again changes nothing.
 */
export function receive(db: DB, body: any, keyId: number | null, now = new Date()): { ok: true; sent: 'yes'; received: number; results: Received[]; message: string; notify: 'yes' | 'no' } {
  const items = parseBody(body);
  // Run by hand with nothing waiting: a test that the Shortcut reaches Coil.
  if (!items.length && body && typeof body.batch === 'string') items.push({ id: `test-${now.getTime()}`, test: true });
  if (!items.length) throw new ValidationError('Nothing to capture');
  if (items.length > 200) throw new ValidationError('Send up to 200 captures at a time');
  const on = sourcesOn(db);
  const results = items.map((item) => receiveOne(db, item, keyId, now, on));
  const purchases = results.filter((r) => r.state !== 'test' && r.state !== 'ignored' && r.state !== 'off');
  const message = results.length === 1 ? results[0].message
    : `${purchases.length} payment${purchases.length === 1 ? '' : 's'} received${results.some((r) => r.state === 'review') ? ': some need you in Coil' : ''}`;
  // 'sent' and 'notify' are text, so the Shortcut can check them with a plain If. A bank alert Coil used quietly
  // doesn't need a second notification on your phone; anything that needs you, and every Apple Pay capture (as
  // before), does.
  return { ok: true, sent: 'yes', received: results.length, results, message, notify: results.some((r) => r.notify) ? 'yes' : 'no' };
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

function receiveOne(db: DB, item: any, keyId: number | null, now: Date, on: Record<CaptureSource, boolean>): Received {
  if (!item || typeof item !== 'object') throw new ValidationError('A capture must be an object');
  if (item.source === 'notification') return receiveNotice(db, item, keyId, now, on.notification);
  if (!on.apple_pay && item.test !== true) {
    return { clientId: clean(item.id ?? item.clientId, 80), captureId: 0, state: 'off', needs: [], repeat: false, notify: true,
      message: 'Apple Pay capture is switched off in Coil: nothing was saved' };
  }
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
      return { clientId, captureId: existing.id, state: v.state, needs: v.needs, repeat: true, message: `Already in Coil: ${describe(v)}`, notify: true };
    }
    const amount = readAmount(amountRaw, item.currency ?? item.currencyCode ?? item['Currency Code']);
    const date = readDate(item.date ?? item.Date, now);
    const refund = item.refund === true || item.type === 'refund' || !!amount?.negative;
    const at = readMoment(item.date ?? item.Date);
    const currency = amount?.currency ?? (amount ? 'GBP' : null);
    // The same purchase sent again under a new id (a Shortcut that was re-made, or ran twice): same card, place,
    // amount and currency within two minutes. It waits for you rather than counting twice.
    const twin = !test && at && amount && merchant && card ? db.prepare(
      `SELECT id FROM captures WHERE status IN ('review','posted') AND duplicate_of IS NULL AND source = 'apple_pay' AND card = ? COLLATE NOCASE AND merchant = ? COLLATE NOCASE
         AND amount = ? AND IFNULL(currency, '') = ? AND refund = ? AND captured_at IS NOT NULL
         AND ABS(strftime('%s', captured_at) - strftime('%s', ?)) <= 120 ORDER BY id LIMIT 1`,
    ).get(card, merchant, amount.pence, currency ?? '', refund ? 1 : 0, at) as { id: number } | undefined : undefined;
    const id = Number(db.prepare(
      `INSERT INTO captures (client_id, key_id, raw, amount, currency, merchant, card, date, refund, status, captured_at, duplicate_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(clientId, keyId, JSON.stringify(item).slice(0, 4000), amount?.pence ?? null, currency,
      merchant || null, card || null, date, refund ? 1 : 0, test ? 'test' : 'review', at, twin?.id ?? null).lastInsertRowid);
    if (!test) settle(db, id);
    const v = captureView(db, id);
    return { clientId, captureId: id, state: v.state, needs: v.needs, repeat: false, message: test ? 'Test received. Coil is ready for your purchases' : describe(v), notify: true };
  });
}

/**
 * A banking app's notification. Read here, on this Mac (server/notifications.ts): only a completed payment becomes
 * a capture, and its full text isn't kept. One Coil can't use is listed under Couldn't use, with the reason.
 */
function receiveNotice(db: DB, item: any, keyId: number | null, now: Date, on: boolean): Received {
  const app = appLabel(item.app);
  const title = clean(item.title, 300), subtitle = clean(item.subtitle, 300), body = clean(item.body ?? item.message, 1000);
  const clientId = clean(item.id ?? item.clientId, 80)
    || 'n' + crypto.createHash('sha1').update(JSON.stringify([app, title, subtitle, body, item.date ?? now.toISOString().slice(0, 16)])).digest('hex').slice(0, 24);
  // Run by hand with nothing in it: a test, as for Apple Pay.
  if (!title && !subtitle && !body) return receiveOne(db, { id: clientId, test: true }, keyId, now, { apple_pay: true, notification: true });
  if (!on) return { clientId, captureId: 0, state: 'off', needs: [], repeat: false, notify: false, message: 'Bank notifications are switched off in Coil: nothing was saved' };

  return tx(db, () => {
    const existing = db.prepare('SELECT id FROM captures WHERE client_id = ?').get(clientId) as { id: number } | undefined;
    if (existing) {
      db.prepare('UPDATE captures SET sent_count = sent_count + 1 WHERE id = ?').run(existing.id);
      const v = captureView(db, existing.id);
      return { clientId, captureId: existing.id, state: v.state, needs: v.needs, repeat: true, message: `Already in Coil: ${describe(v)}`, notify: false };
    }
    const r = readNotice({ title, subtitle, body });
    if (!r.ok) {
      recordFailure(db, app, r.ignored, r.masked);
      return { clientId, captureId: 0, state: 'ignored', needs: [], repeat: false, notify: false, message: IGNORED_LABEL[r.ignored] };
    }
    const learned = knownLayout(db, app, r.shape);
    const card = r.last4 ? `${app} ••${r.last4}` : app;
    const date = readDate(item.date, now);
    const amountText = formatOriginal(r.pence, r.currency);
    // Only what Coil read is kept. The (masked) message stays only until you've confirmed a new layout.
    const raw = { source: 'notification', app, amount: amountText, currency: r.currency, kind: r.kind, shape: r.shape, ...(learned ? {} : { masked: r.masked }) };
    const id = Number(db.prepare(
      `INSERT INTO captures (client_id, key_id, raw, amount, currency, merchant, card, date, refund, status, captured_at, source, app, kind, reference, parser)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'review', ?, 'notification', ?, ?, ?, ?)`,
    ).run(clientId, keyId, JSON.stringify(raw), r.pence, r.currency, r.merchant, card, date, r.direction === 'in' ? 1 : 0, readMoment(item.date),
      app, r.kind, r.reference, learned ? 'learned' : 'generic').lastInsertRowid);
    settle(db, id);
    const v = captureView(db, id);
    return { clientId, captureId: id, state: v.state, needs: v.needs, repeat: false, message: describe(v), notify: v.state === 'review' };
  });
}

/** An amount in another currency as the alert gave it, for showing beside the pounds you enter. */
function formatOriginal(pence: number, currency: string): string {
  const sym: Record<string, string> = { GBP: '£', EUR: '€', USD: '$', JPY: '¥' };
  const n = (pence / 100).toFixed(2);
  return sym[currency] ? `${sym[currency]}${n}` : `${currency} ${n}`;
}

/** Without an id from the Shortcut, the same purchase sent again still finds itself. */
function fallbackId(item: any, now: Date) {
  const key = JSON.stringify([item.amount ?? item.Amount, item.merchant ?? item.Merchant, item.card ?? item.Card, item.date ?? item.Date ?? now.toISOString().slice(0, 16)]);
  return 'h' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 24);
}

/** What the Shortcut shows as a notification: what happened, never how much (DESIGN.md › Privacy). */
function describe(v: CaptureView): string {
  const income = v.kind === 'income';
  const what = income ? `Money in${v.merchant ? ` from ${v.merchant}` : ''}` : v.merchant ?? (v.source === 'notification' ? 'Payment' : 'Purchase');
  if (v.sameAs && (v.state === 'awaiting' || v.state === 'confirmed')) return `${what} is already in Coil from ${v.sameAs.from}`;
  if (v.state === 'awaiting') return `${what} added to ${v.accountName}. Awaiting statement`;
  if (v.state === 'confirmed') return `${what} is already on your ${v.accountName} statement`;
  if (v.state === 'review' && v.needs.includes('transfer')) return `${v.app ?? 'Your bank'}: money moved between your accounts? Check in Coil`;
  if (v.state === 'review' && v.needs.includes('confirm')) return `${v.app ?? 'Your bank'} alert saved. Check in Coil that it was read right`;
  if (v.state === 'review' && v.needs.includes('match')) return `${what} saved. Your ${v.accountName} statement may already have it: check in Coil`;
  if (v.state === 'review' && v.needs.includes('seen')) return `${what} may be one Coil already has: check in Coil`;
  if (v.state === 'review' && v.needs.includes('duplicate')) return `${what} looks like one Coil already has: check in Coil`;
  if (v.state === 'review') return `${what} saved. Coil needs ${v.needs.map(needLabel).join(' and ')} before it counts`;
  return what;
}

export const needLabel = (n: Need) => ({ amount: 'the amount', pounds: 'the amount in pounds', card: 'which account the card is', merchant: 'where you bought it',
  match: 'you to say whether a statement row is this purchase', duplicate: 'you to say whether it was sent twice',
  seen: 'you to say whether it’s a payment Coil already has', confirm: 'you to check it was read right',
  transfer: 'you to say whether it was a move between your accounts' }[n]);

/** Where a capture came from, in words: "Apple Pay", "your Lloyds app". */
export const sourceWords = (c: { source: CaptureSource; app: string | null }) => (c.source === 'notification' ? `your ${c.app ?? 'bank'} app` : 'Apple Pay');

// ---------------------------------------------------------------------------
// Becoming a purchase

/**
 * Turn a capture into a purchase if it has everything it needs: the amount in pounds, an account for
 * its card, and a merchant. If the statement already has it (the capture arrived late), attach to that,
 * but only when the names agree: a row Coil can't be sure of waits for you ('match'). With `separate`
 * (you said it's none of them), it's added on its own without looking.
 */
function settle(db: DB, id: number, opts: { separate?: boolean } = {}) {
  const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow;
  if (c.status !== 'review') return;
  if (c.duplicate_of != null) {
    db.prepare('UPDATE captures SET needs = ? WHERE id = ?').run(JSON.stringify(['duplicate']), id);
    return;
  }
  const accountId = c.account_id ?? (c.card ? (db.prepare('SELECT account_id FROM capture_cards WHERE card = ?').get(c.card) as { account_id: number } | undefined)?.account_id ?? null : null);
  const needs: Need[] = [];
  if (c.amount == null) needs.push('amount');
  else if (c.currency && c.currency !== 'GBP') needs.push('pounds');
  if (!accountId) needs.push('card');
  // Money moved between your own accounts needs no name: it's left to the statement unless you say otherwise.
  if (!c.merchant && c.kind !== 'transfer') needs.push('merchant');
  db.prepare('UPDATE captures SET account_id = ?, needs = ? WHERE id = ?').run(accountId, JSON.stringify(needs), id);
  if (needs.length) return;
  const here = { ...c, account_id: accountId };

  // Already counted by another sighting (Apple Pay and the bank's alert for one payment, or the statement that
  // came first)? Attach to it, if Coil is sure. Attaching adds nothing to what counts, so a bank alert in a layout
  // you haven't confirmed yet can still do it.
  const others = opts.separate ? [] : sightingsFor(db, here);
  const rows = opts.separate ? [] : statementRowsFor(db, here);
  const twin = others.find((o) => o.cmp.verdict === 'same');
  if (twin) {
    linkSighting(db, id, twin, 'coil');
    return;
  }
  const same = rows.find((r) => r.cmp.verdict === 'same');
  if (same) {
    db.prepare("UPDATE captures SET status = 'posted', transaction_id = ?, needs = '[]' WHERE id = ?").run(same.transactionId, id);
    recordDecision(db, { transactionId: same.transactionId, postingId: same.postingId, captureId: id, arrived: 'statement_first', decidedBy: 'coil', reasons: same.cmp.reasons });
    return;
  }

  // A bank alert counts on its own only in a layout you've confirmed from that app, and never as one side of a
  // move between your own accounts.
  if (c.source === 'notification') {
    if (c.parser === 'generic') needs.push('confirm');
    if (c.kind === 'transfer') needs.push('transfer');
  }
  if (!needs.length && others.some((o) => o.cmp.verdict === 'unsure')) needs.push('seen');
  if (!needs.length && rows.some((r) => r.cmp.verdict === 'unsure')) needs.push('match');
  if (needs.length) {
    db.prepare('UPDATE captures SET needs = ? WHERE id = ?').run(JSON.stringify(needs), id);
    return;
  }

  const signed = c.refund ? c.amount! : -c.amount!;
  const income = c.kind === 'income';
  const rules = loadRules(db);
  const s = suggest(db, rules, accountId!, c.merchant!, signed, c.date);
  // Money in that isn't a refund is income: only an income category fits it. Anything else, a spending one.
  let categoryId = s.kind === 'transfer' || (income && s.kind !== 'income') ? null : s.categoryId;
  if (!categoryId) {
    const smart = smartCategory(db, c.merchant!, signed);
    categoryId = smart && (!income || smart.kind === 'income') ? smart.categoryId : null;
  }
  const txnId = createTransaction(db, {
    date: c.date!, description: s.kind === 'transfer' ? c.merchant! : s.description, kind: income ? 'income' : 'expense',
    postings: [{ accountId: accountId!, amount: signed, categoryId }],
  });
  db.prepare("UPDATE captures SET status = 'posted', transaction_id = ?, needs = '[]' WHERE id = ?").run(txnId, id);
}

/** Another capture this one could be the same payment as, with the matcher's answer. */
interface CaptureSighting { captureId: number; transactionId: number; source: CaptureSource; app: string | null; merchant: string | null; date: string; capturedAt: string | null; amount: number; cmp: Comparison }

/**
 * Captures from another source that already count a payment this one could be: on the same account, the same
 * amount and direction, a day either side, not yet seen by this capture's source. Nearest in time first. Two
 * captures from one source are never one payment: a source reports each payment once (a repeat is caught by its
 * id, or as sent twice).
 */
function sightingsFor(db: DB, c: CaptureRow): CaptureSighting[] {
  if (c.amount == null || c.account_id == null || !c.date) return [];
  const rows = db.prepare(
    `SELECT o.id, o.account_id, o.transaction_id, o.source, o.app, o.merchant, o.date, o.captured_at, o.amount, o.refund FROM captures o
     WHERE o.status = 'posted' AND o.same_as IS NULL AND o.transaction_id IS NOT NULL AND o.id != ? AND o.source != ?
       AND o.account_id = ? AND o.amount = ? AND o.refund = ? AND o.date BETWEEN ? AND ?
       AND NOT EXISTS (SELECT 1 FROM captures s WHERE s.same_as = o.id AND s.source = ? AND s.status = 'posted')
     ORDER BY COALESCE(ABS(strftime('%s', o.captured_at) - strftime('%s', ?)), 1e12), ABS(julianday(o.date) - julianday(?)), o.id`,
  ).all(c.id, c.source, c.account_id, c.amount, c.refund, addDays(c.date, -1), addDays(c.date, 1), c.source, c.captured_at, c.date) as any[];
  const aliases = aliasesFrom(db), accountName = accountNameOf(db, c.account_id);
  return rows.map((o) => {
    const cmp = compare(captureSighting(o), captureSighting(c), { aliases, accountName });
    if (cmp.verdict !== 'distinct' && o.captured_at && c.captured_at) {
      const mins = Math.round(Math.abs(Date.parse(o.captured_at + 'Z') - Date.parse(c.captured_at + 'Z')) / 60000);
      cmp.reasons.push(mins <= 1 ? 'Paid within a minute of each other' : `Paid ${mins} minutes apart`);
    }
    return { captureId: o.id, transactionId: o.transaction_id, source: o.source, app: o.app, merchant: o.merchant, date: o.date, capturedAt: o.captured_at,
      amount: o.refund ? o.amount : -o.amount, cmp };
  }).filter((o) => o.cmp.verdict !== 'distinct');
}

/** This capture is another sighting of a payment a capture already counts: it joins that purchase, adding nothing. */
function linkSighting(db: DB, id: number, other: CaptureSighting, decidedBy: 'coil' | 'you') {
  const accountId = (db.prepare('SELECT account_id FROM captures WHERE id = ?').get(id) as { account_id: number }).account_id;
  const posting = db.prepare('SELECT MIN(id) AS id FROM postings WHERE transaction_id = ? AND account_id = ?').get(other.transactionId, accountId) as { id: number | null };
  db.prepare("UPDATE captures SET status = 'posted', transaction_id = ?, same_as = ?, needs = '[]', later_until = NULL WHERE id = ?").run(other.transactionId, other.captureId, id);
  recordDecision(db, { transactionId: other.transactionId, postingId: posting.id ?? 0, captureId: id, otherCaptureId: other.captureId, arrived: 'capture_first', decidedBy, reasons: other.cmp.reasons });
}

/** A capture as the matcher sees it. */
const captureSighting = (c: { account_id: number | null; amount: number | null; refund: number; date: string | null; merchant: string | null; source?: string; reference?: string | null }): Observation => ({
  source: c.source === 'notification' ? 'notification' : 'capture', accountId: c.account_id!, amount: c.refund ? c.amount! : -c.amount!, currency: 'GBP', date: c.date!, merchant: c.merchant,
});

export interface StatementSighting { transactionId: number; postingId: number; date: string; amount: number; description: string; bankDescription: string | null; cmp: Comparison }

/**
 * Imported statement rows a capture that arrived late could be: on its account, not already some other
 * capture's, the same amount (or more, for a tip) and near in date. Nearest first, ruled-out ones left out.
 */
function statementRowsFor(db: DB, c: CaptureRow): StatementSighting[] {
  const signed = c.refund ? c.amount! : -c.amount!;
  // Spending can have had a tip added on the statement; money back can't.
  const amountTest = signed < 0 ? `${TOTAL_ON_ACCOUNT} <= ? AND ${TOTAL_ON_ACCOUNT} >= ?` : `${TOTAL_ON_ACCOUNT} = ?`;
  const params = signed < 0 ? [signed, Math.floor(signed * (1 + TIP_LIMIT))] : [signed];
  const rows = db.prepare(
    `SELECT MIN(p.id) AS posting_id, t.id, t.date, t.description, MAX(p.bank_description) AS bank_description, ${TOTAL_ON_ACCOUNT} AS amount
     FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.account_id = ? AND p.import_hash IS NOT NULL AND ${amountTest} AND t.date BETWEEN ? AND ?
       AND NOT EXISTS (SELECT 1 FROM captures x WHERE x.transaction_id = t.id AND x.status = 'posted')
     GROUP BY t.id ORDER BY ABS(julianday(t.date) - julianday(?)), t.id`,
  ).all(c.account_id, ...params, addDays(c.date!, -MATCH_WINDOW_DAYS), addDays(c.date!, MATCH_WINDOW_DAYS), c.date) as any[];
  const aliases = aliasesFrom(db);
  const accountName = accountNameOf(db, c.account_id!);
  return rows.map((r) => ({
    transactionId: r.id, postingId: r.posting_id, date: r.date, amount: r.amount, description: r.description, bankDescription: r.bank_description,
    cmp: compare(captureSighting(c), { source: 'statement', accountId: c.account_id!, amount: r.amount, currency: 'GBP', date: r.date, merchant: r.bank_description ?? r.description },
      { aliases, accountName, allowTip: true }),
  })).filter((r) => r.cmp.verdict !== 'distinct');
}

const accountNameOf = (db: DB, id: number) => (db.prepare('SELECT name FROM accounts WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '';

interface DecisionInput {
  transactionId: number; postingId: number; captureId: number | null; arrived: 'capture_first' | 'statement_first'; decidedBy: 'coil' | 'you'; reasons: string[];
  /** A match between two captures: the one that already counted the payment. */
  otherCaptureId?: number;
  statement?: { hash: string; date: string; amount: number; bankDescription: string | null; batchId: number | null }; before?: unknown;
}

/** Keep each match with why, so it can be shown and undone on its own. */
function recordDecision(db: DB, d: DecisionInput) {
  db.prepare(
    `INSERT INTO match_decisions (transaction_id, posting_id, capture_id, arrived, decided_by, reasons, statement_hash, statement_date, statement_amount, bank_description, batch_id, before, other_capture_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(d.transactionId, d.postingId, d.captureId, d.arrived, d.decidedBy, JSON.stringify(d.reasons), d.statement?.hash ?? null, d.statement?.date ?? null,
    d.statement?.amount ?? null, d.statement?.bankDescription ?? null, d.statement?.batchId ?? null, d.before == null ? null : JSON.stringify(d.before), d.otherCaptureId ?? null);
}

/** Fill in what a capture needs (amount in pounds, account, merchant, date), then add it. */
export function completeCapture(db: DB, id: number, input: { amount?: unknown; accountId?: unknown; merchant?: unknown; date?: unknown; rememberCard?: unknown; confirm?: unknown; notTransfer?: unknown }) {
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
    // A bank alert read right: Coil remembers the layout, so the next one like it from that app counts on its own.
    // The masked message was kept only for this check.
    if (input.confirm === true && c.source === 'notification' && c.parser === 'generic') {
      const raw = JSON.parse(c.raw);
      if (raw.shape && c.app) rememberLayout(db, c.app, raw.shape);
      delete raw.masked;
      db.prepare("UPDATE captures SET parser = 'confirmed', raw = ? WHERE id = ?").run(JSON.stringify(raw), id);
    }
    // Not a move between your accounts after all: a payment to (or from) someone else.
    if (input.notTransfer === true && c.kind === 'transfer') {
      db.prepare('UPDATE captures SET kind = ? WHERE id = ?').run(c.refund ? 'income' : 'purchase', id);
    }
    settle(db, id);
    return captureView(db, id);
  });
}

export function dismissCapture(db: DB, id: number) {
  const r = db.prepare("UPDATE captures SET status = 'dismissed' WHERE id = ? AND status IN ('review','test')").run(id);
  if (!r.changes) throw new ValidationError('Only a capture still waiting for you can be dismissed. Delete the purchase from Transactions instead');
  // Nothing more of a bank alert's message is kept once you've said it adds nothing.
  const c = db.prepare('SELECT raw, source FROM captures WHERE id = ?').get(id) as { raw: string; source: string };
  if (c.source === 'notification') {
    const raw = JSON.parse(c.raw);
    delete raw.masked;
    db.prepare('UPDATE captures SET raw = ? WHERE id = ?').run(JSON.stringify(raw), id);
  }
}

/** A capture another capture might already count ('seen'): those captures side by side, nearest first, each with why. */
export function sightingMatches(db: DB, id: number) {
  const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
  if (!c || c.status !== 'review' || !c.account_id || c.amount == null || !c.merchant) return [];
  return sightingsFor(db, c).map((o) => ({
    captureId: o.captureId, transactionId: o.transactionId, from: sourceWords(o), merchant: o.merchant, date: o.date, capturedAt: o.capturedAt, amount: o.amount,
    verdict: o.cmp.verdict, why: sentence(o.cmp),
  }));
}

/**
 * Settle a capture you were asked about against another capture: it's the same payment as that one (it joins its
 * purchase, adding nothing, and Coil remembers the names are one place), or (otherId null) a different payment,
 * added on its own; where the names were all Coil had to go on, it remembers they're different places.
 */
export function matchSighting(db: DB, id: number, otherId: number | null) {
  return tx(db, () => {
    const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
    if (!c || c.status !== 'review' || !JSON.parse(c.needs).includes('seen')) throw new ValidationError('That capture is no longer waiting for you');
    const others = sightingsFor(db, c);
    if (otherId == null) {
      for (const o of others) if (o.cmp.names === 'unknown') rememberNames(db, c.merchant, o.merchant, false);
      // A different payment: still checked against the statement, just not against these captures.
      const rows = statementRowsFor(db, c);
      const same = rows.find((r) => r.cmp.verdict === 'same');
      if (same) {
        db.prepare("UPDATE captures SET status = 'posted', transaction_id = ?, needs = '[]', later_until = NULL WHERE id = ?").run(same.transactionId, id);
        recordDecision(db, { transactionId: same.transactionId, postingId: same.postingId, captureId: id, arrived: 'statement_first', decidedBy: 'coil', reasons: same.cmp.reasons });
      } else if (rows.some((r) => r.cmp.verdict === 'unsure')) {
        db.prepare("UPDATE captures SET needs = ? WHERE id = ?").run(JSON.stringify(['match']), id);
      } else settle(db, id, { separate: true });
      return captureView(db, id);
    }
    const o = others.find((x) => x.captureId === otherId);
    if (!o) throw new ValidationError('That payment can no longer be this one');
    if (o.cmp.names === 'unknown') rememberNames(db, c.merchant, o.merchant, true);
    linkSighting(db, id, o, 'you');
    return captureView(db, id);
  });
}

/**
 * A capture that arrived after its statement, where Coil couldn't tell which row (if any) it is: the
 * statement rows it could be, nearest first, each with why.
 */
export function captureMatches(db: DB, id: number) {
  const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
  if (!c || c.status !== 'review' || !c.account_id || c.amount == null || !c.merchant) return [];
  return statementRowsFor(db, c).map((r) => ({
    transactionId: r.transactionId, date: r.date, amount: r.amount, description: r.description, bankDescription: r.bankDescription,
    verdict: r.cmp.verdict, why: sentence(r.cmp), tip: r.cmp.tip ?? 0,
  }));
}

/**
 * Settle a late capture you were asked about: it's this statement row (the capture becomes that purchase,
 * and Coil remembers the two names are one place), or (transactionId null) a different purchase, added
 * on its own; when the names were all Coil had to go on, it remembers they're different places.
 */
export function matchCapture(db: DB, id: number, transactionId: number | null) {
  return tx(db, () => {
    const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
    if (!c || c.status !== 'review' || !JSON.parse(c.needs).includes('match')) throw new ValidationError('That capture is no longer waiting for you');
    const rows = statementRowsFor(db, c);
    if (transactionId == null) {
      for (const r of rows) if (r.cmp.names === 'unknown') rememberNames(db, c.merchant, r.bankDescription ?? r.description, false);
      settle(db, id, { separate: true });
      return captureView(db, id);
    }
    const r = rows.find((x) => x.transactionId === transactionId);
    if (!r) throw new ValidationError('That statement row can no longer be this purchase');
    if (r.cmp.names === 'unknown') rememberNames(db, c.merchant, r.bankDescription ?? r.description, true);
    db.prepare("UPDATE captures SET status = 'posted', transaction_id = ?, needs = '[]', later_until = NULL WHERE id = ?").run(r.transactionId, id);
    recordDecision(db, { transactionId: r.transactionId, postingId: r.postingId, captureId: id, arrived: 'statement_first', decidedBy: 'you', reasons: r.cmp.reasons });
    return captureView(db, id);
  });
}

/** A capture that looked like one sent twice: the same purchase (it's dropped) or a second one (it's added). */
export function settleDuplicate(db: DB, id: number, same: boolean) {
  return tx(db, () => {
    const c = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as unknown as CaptureRow | undefined;
    if (!c || c.status !== 'review' || c.duplicate_of == null) throw new ValidationError('That capture is no longer waiting for you');
    if (same) db.prepare("UPDATE captures SET status = 'dismissed', later_until = NULL WHERE id = ?").run(id);
    else {
      db.prepare('UPDATE captures SET duplicate_of = NULL, later_until = NULL WHERE id = ?').run(id);
      settle(db, id);
    }
    return captureView(db, id);
  });
}

/** "Review later": it stays in Payments to check but leaves Needs you for a week. */
export function reviewLater(db: DB, what: { captureId?: number; skippedId?: number }) {
  const r = what.captureId != null
    ? db.prepare("UPDATE captures SET later_until = date('now', '+7 days') WHERE id = ? AND status = 'review'").run(what.captureId)
    : db.prepare("UPDATE import_skipped SET later_until = date('now', '+7 days') WHERE id = ? AND reason = 'possible_duplicate'").run(what.skippedId ?? -1);
  if (!r.changes) throw new ValidationError('That is no longer waiting for you');
}

/** After an import: captures that were asking about earlier rows may now have their own row. Settled again. */
export function resettleWaiting(db: DB, accountId: number) {
  const waiting = db.prepare(`SELECT id FROM captures WHERE status = 'review' AND account_id = ? AND (needs LIKE '%"match"%' OR needs LIKE '%"seen"%') ORDER BY id`).all(accountId) as { id: number }[];
  for (const w of waiting) settle(db, w.id);
}

/** Captures whose purchase was a statement row that's gone (its import undone): each is added on its own again. */
export function resettleOrphans(db: DB, captureIds: number[]) {
  for (const id of [...captureIds].sort((a, b) => a - b)) {
    const c = db.prepare('SELECT status, transaction_id FROM captures WHERE id = ?').get(id) as { status: string; transaction_id: number | null } | undefined;
    if (!c || c.status !== 'posted' || c.transaction_id != null) continue;
    // A second sighting of the payment starts again too: it finds the first one's new purchase.
    db.prepare("UPDATE captures SET status = 'review', same_as = NULL WHERE id = ?").run(id);
    settle(db, id);
  }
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
  captured_at: string | null; later_until: string | null; duplicate_of: number | null;
  source: CaptureSource; app: string | null; kind: PaymentKind | null; reference: string | null; parser: string | null; same_as: number | null;
}

export interface CaptureView {
  id: number; receivedAt: string; sentCount: number; amount: number | null; currency: string | null; originalAmount: string | null;
  merchant: string | null; card: string | null; date: string | null; refund: boolean;
  accountId: number | null; accountName: string | null; transactionId: number | null; state: CaptureState; needs: Need[];
  /** On a purchase: what it's filed under now, the statement's wording once confirmed, and its pictures. */
  description: string | null; categoryName: string | null; bankDescription: string | null; pictures: number; postedAmount: number | null;
  /** Put off with "Review later": still listed, but not in Needs you until then. */
  later: boolean;
  /** 'duplicate': the capture it looks like a second copy of. */
  duplicateOf: { id: number; receivedAt: string; capturedAt: string | null; transactionId: number | null } | null;
  /** When it was paid (UTC), when the Shortcut said. */
  capturedAt: string | null;
  /** Apple Pay, or a banking app's notification (which app, and what kind of payment it said it was). */
  source: CaptureSource; app: string | null; kind: PaymentKind | null; reference: string | null;
  /** A bank alert in a layout you haven't confirmed: the message, digits masked, so you can check it was read right. */
  notice: string | null;
  /** A second sighting of a payment another capture already counts: that capture, and where it came from. */
  sameAs: { id: number; from: string } | null;
}

const VIEW_SQL = `
  SELECT c.*, a.name AS account_name, t.description AS txn_description,
    (SELECT p.import_hash FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id ORDER BY p.id LIMIT 1) AS import_hash,
    (SELECT p.bank_description FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id ORDER BY p.id LIMIT 1) AS bank_description,
    (SELECT SUM(p.amount) FROM postings p WHERE p.transaction_id = c.transaction_id AND p.account_id = c.account_id) AS posted_amount,
    (SELECT cat.name FROM postings p JOIN categories cat ON cat.id = p.category_id WHERE p.transaction_id = c.transaction_id ORDER BY p.id LIMIT 1) AS category_name,
    (SELECT COUNT(*) FROM transaction_pictures tp WHERE tp.transaction_id = c.transaction_id) AS pictures,
    d.received_at AS dup_received_at, d.captured_at AS dup_captured_at, d.transaction_id AS dup_transaction_id,
    f.source AS first_source, f.app AS first_app
  FROM captures c LEFT JOIN accounts a ON a.id = c.account_id LEFT JOIN transactions t ON t.id = c.transaction_id
  LEFT JOIN captures d ON d.id = c.duplicate_of LEFT JOIN captures f ON f.id = c.same_as`;

const todayUtc = () => new Date().toISOString().slice(0, 10);

function toView(r: any): CaptureView {
  const state: CaptureState = r.status === 'posted' ? (r.transaction_id == null ? 'deleted' : r.import_hash ? 'confirmed' : 'awaiting') : r.status;
  let original: string | null = null, notice: string | null = null;
  // Bought in another currency: what Wallet (or the bank's alert) showed, kept beside the pounds you entered.
  try {
    const raw = JSON.parse(r.raw);
    const sent = raw.amount ?? raw.Amount;
    const read = readAmount(sent, raw.currency ?? raw.currencyCode ?? raw['Currency Code']);
    if (read?.currency && read.currency !== 'GBP') original = String(sent);
    if (r.source === 'notification' && r.status === 'review' && typeof raw.masked === 'string') notice = raw.masked;
  } catch { /* kept as sent */ }
  return {
    id: r.id, receivedAt: r.received_at, sentCount: r.sent_count, amount: r.amount, currency: r.currency, originalAmount: original,
    merchant: r.merchant, card: r.card, date: r.date, refund: !!r.refund, accountId: r.account_id, accountName: r.account_name ?? null,
    transactionId: r.transaction_id, state, needs: r.status === 'review' ? JSON.parse(r.needs) : [],
    description: r.txn_description ?? null, categoryName: r.category_name ?? null, bankDescription: r.bank_description ?? null,
    pictures: r.pictures ?? 0, postedAmount: r.posted_amount == null ? null : Math.abs(r.posted_amount),
    later: !!r.later_until && r.later_until > todayUtc(),
    duplicateOf: r.duplicate_of == null ? null : { id: r.duplicate_of, receivedAt: r.dup_received_at, capturedAt: r.dup_captured_at ?? null, transactionId: r.dup_transaction_id ?? null },
    capturedAt: r.captured_at ?? null,
    source: r.source ?? 'apple_pay', app: r.app ?? null, kind: r.kind ?? null, reference: r.reference ?? null, notice,
    sameAs: r.same_as == null ? null : { id: r.same_as, from: sourceWords({ source: r.first_source ?? 'apple_pay', app: r.first_app ?? null }) },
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
  // The capture that counts the payment, not a second sighting of it.
  const rows = db.prepare(`${VIEW_SQL} WHERE c.same_as IS NULL AND c.transaction_id IN (${transactionIds.map(() => '?').join(',')})`).all(...transactionIds) as any[];
  for (const r of rows) out.set(r.transaction_id, { captureId: r.id, state: toView(r).state });
  return out;
}

// ---------------------------------------------------------------------------
// Matching a statement to captures

export interface CaptureCandidate { postingId: number; transactionId: number; captureId: number; date: string; amount: number; description: string; merchant: string | null;
  /** Where the capture came from, in words: "Apple Pay", "your Lloyds app". */
  from: string }

/**
 * Captures waiting for this statement row: on this account, purchases still awaiting a statement, within
 * the match window. 'exact': the same amount. 'tip': the row charged more, by no more than TIP_LIMIT.
 * Amount and date only: `judge` says whether each could really be the row.
 */
export function captureCandidates(db: DB, accountId: number, row: { date: string; amount: number }, kind: 'exact' | 'tip'): CaptureCandidate[] {
  const from = addDays(row.date, -MATCH_WINDOW_DAYS), to = addDays(row.date, MATCH_WINDOW_DAYS);
  const amountTest = kind === 'exact'
    ? `${TOTAL_ON_ACCOUNT} = ?`
    : `${TOTAL_ON_ACCOUNT} > ? AND ${TOTAL_ON_ACCOUNT} < 0 AND ? >= ${TOTAL_ON_ACCOUNT} * ${1 + TIP_LIMIT}`;
  const params = kind === 'exact' ? [row.amount] : [row.amount, row.amount];
  if (kind === 'tip' && row.amount >= 0) return [];
  return (db.prepare(
    `SELECT MIN(p.id) AS posting_id, t.id AS transaction_id, c.id AS capture_id, c.merchant, c.source, c.app, t.date, ${TOTAL_ON_ACCOUNT} AS amount, t.description
     FROM captures c JOIN transactions t ON t.id = c.transaction_id JOIN postings p ON p.transaction_id = t.id AND p.account_id = ?
     WHERE c.status = 'posted' AND c.same_as IS NULL AND p.import_hash IS NULL AND t.date BETWEEN ? AND ? AND ${amountTest}
     GROUP BY t.id ORDER BY ABS(julianday(t.date) - julianday(?)), t.id`,
  ).all(accountId, from, to, ...params, row.date) as any[])
    .map((x) => ({ postingId: x.posting_id, transactionId: x.transaction_id, captureId: x.capture_id, date: x.date, amount: x.amount, description: x.description, merchant: x.merchant,
      from: sourceWords({ source: x.source, app: x.app }) }));
}

/**
 * Could this capture be this statement row? The matcher's answer, with the capture as the first sighting.
 * The capture's own name (what Wallet said) is compared, not what you renamed the purchase to.
 */
export function judge(db: DB, accountId: number, row: { date: string; amount: number; bankDescription?: string | null; description?: string | null }, c: CaptureCandidate,
  ctx: { aliases?: ReturnType<typeof aliasesFrom>; accountName?: string } = {}): Comparison {
  return compare(
    // The purchase as it stands (you may have corrected its amount or date), under the name Wallet gave it.
    { source: 'capture', accountId, amount: c.amount, currency: 'GBP', date: c.date, merchant: c.merchant ?? c.description },
    { source: 'statement', accountId, amount: row.amount, currency: 'GBP', date: row.date, merchant: row.bankDescription || row.description || null },
    { aliases: ctx.aliases ?? aliasesFrom(db), accountName: ctx.accountName ?? accountNameOf(db, accountId), allowTip: true },
  );
}

/** A posting's capture, if it's one still waiting for its statement. */
function captureOfPosting(db: DB, postingId: number): number | null {
  return (db.prepare(
    `SELECT c.id FROM postings p JOIN captures c ON c.transaction_id = p.transaction_id AND c.status = 'posted' AND c.same_as IS NULL WHERE p.id = ? AND p.import_hash IS NULL`,
  ).get(postingId) as { id: number } | undefined)?.id ?? null;
}

/** Whether a posting is a capture still waiting for its statement, and so open to a tip. */
export function isCapturePosting(db: DB, postingId: number): boolean {
  return captureOfPosting(db, postingId) != null;
}

/** The captures a statement row could still be, each with the matcher's answer; ruled-out ones left out. */
export function rowCandidates(db: DB, accountId: number, row: { date: string; amount: number; bankDescription?: string | null; description?: string | null }) {
  const aliases = aliasesFrom(db), accountName = accountNameOf(db, accountId);
  return [...captureCandidates(db, accountId, row, 'exact'), ...captureCandidates(db, accountId, row, 'tip')]
    .map((c) => ({ c, cmp: judge(db, accountId, row, c, { aliases, accountName }) }))
    .filter((x) => x.cmp.verdict !== 'distinct');
}

/**
 * Statement rows set aside on import because they might be a capture (a tip, names Coil doesn't know,
 * or more than one capture could be it), each with the captures it could be and why; and captures that
 * arrived after their statement and might be one of its rows.
 */
export function statementReview(db: DB) {
  const skipped = db.prepare(
    `SELECT s.*, a.name AS account_name FROM import_skipped s JOIN accounts a ON a.id = s.account_id
     WHERE s.reason = 'possible_duplicate' ORDER BY s.date DESC, s.id DESC`,
  ).all() as any[];
  const out = [];
  for (const s of skipped) {
    const row = { date: s.date, amount: s.amount, bankDescription: s.bank_description, description: s.description };
    const found = rowCandidates(db, s.account_id, row);
    if (!found.length) continue;
    const sure = found.filter((x) => x.cmp.verdict === 'same' && !x.cmp.tip);
    out.push({
      skippedId: s.id, accountId: s.account_id, accountName: s.account_name, date: s.date, amount: s.amount, description: s.description, bankDescription: s.bank_description,
      reason: sure.length > 1 ? 'several' : found.every((x) => x.cmp.tip) ? 'tip' : found.some((x) => x.cmp.verdict === 'unsure' && !x.cmp.tip) ? 'name' : 'one',
      later: !!s.later_until && s.later_until > todayUtc(),
      candidates: found.map(({ c, cmp }) => ({ captureId: c.captureId, transactionId: c.transactionId, from: c.from, date: c.date, amount: c.amount, description: c.description,
        merchant: c.merchant, tip: cmp.tip ?? 0, verdict: cmp.verdict, why: sentence(cmp) })),
    });
  }
  return out;
}

/** What needs you, not counting anything put off with Review later. */
export function reviewCount(db: DB): number {
  const fields = (db.prepare("SELECT COUNT(*) AS n FROM captures WHERE status = 'review' AND (later_until IS NULL OR later_until <= ?)").get(todayUtc()) as { n: number }).n;
  return fields + statementReview(db).filter((s) => !s.later).length;
}

/**
 * Settle a statement row set aside for review: it's this capture (the row is attached to the capture's
 * purchase, whose amount becomes the statement's, with your category, notes and pictures kept), or it's
 * a different purchase (captureId null: it's added on its own, like any statement row). Either way, where
 * the names were all Coil had to go on, it remembers what you said about them.
 */
export function settleStatementRow(db: DB, skippedId: number, captureId: number | null) {
  return tx(db, () => {
    const s = db.prepare('SELECT * FROM import_skipped WHERE id = ?').get(skippedId) as any;
    if (!s) throw new ValidationError('That row has already been settled');
    if (db.prepare('SELECT 1 FROM postings WHERE account_id = ? AND import_hash = ?').get(s.account_id, s.hash)) {
      db.prepare('DELETE FROM import_skipped WHERE id = ?').run(skippedId);
      throw new ValidationError('That row is already in your transactions');
    }
    const row = { date: s.date, amount: s.amount, bankDescription: s.bank_description, description: s.description };
    const found = rowCandidates(db, s.account_id, row);
    if (captureId == null) {
      for (const { c, cmp } of found) if (cmp.names === 'unknown') rememberNames(db, c.merchant, s.bank_description || s.description, false);
      return { kept: 'separate' as const };
    }
    const hit = found.find((x) => x.c.captureId === captureId);
    if (!hit) throw new ValidationError('That capture is no longer waiting for a statement');
    if (hit.cmp.names === 'unknown') rememberNames(db, hit.c.merchant, s.bank_description || s.description, true);
    attachToCapture(db, hit.c.postingId, { hash: s.hash, bankDescription: s.bank_description, amount: s.amount, date: s.date, batchId: s.batch_id },
      { decidedBy: 'you', reasons: hit.cmp.reasons });
    db.prepare('DELETE FROM import_skipped WHERE id = ?').run(skippedId);
    db.prepare('UPDATE import_batches SET matched_count = matched_count + 1, skipped_count = MAX(0, skipped_count - 1) WHERE id = ?').run(s.batch_id);
    return { kept: 'linked' as const, transactionId: hit.c.transactionId };
  });
}

/**
 * The statement row is this capture: the bank's fingerprint and wording go on the capture's purchase,
 * and the amount becomes what the card charged (a tip). Recorded against the import so Undo puts it back,
 * and as a match, with why, so it can be undone on its own.
 */
export function attachToCapture(db: DB, postingId: number, row: { hash: string; bankDescription: string | null; amount: number; date: string; batchId: number | null },
  how: { decidedBy: 'coil' | 'you'; reasons: string[] }) {
  const p = db.prepare('SELECT transaction_id, import_hash, bank_description, amount FROM postings WHERE id = ?').get(postingId) as
    { transaction_id: number; import_hash: string | null; bank_description: string | null; amount: number } | undefined;
  if (!p || p.import_hash) throw new ValidationError('That purchase was already confirmed by a statement');
  const captureId = captureOfPosting(db, postingId);
  attachImport(db, postingId, row.hash, row.bankDescription, row.batchId == null ? undefined : { batchId: row.batchId }, row.amount);
  recordDecision(db, {
    transactionId: p.transaction_id, postingId, captureId, arrived: 'capture_first', decidedBy: how.decidedBy, reasons: how.reasons,
    statement: { hash: row.hash, date: row.date, amount: row.amount, bankDescription: row.bankDescription, batchId: row.batchId },
    before: { import_hash: p.import_hash, bank_description: p.bank_description, amount: p.amount },
  });
}

// ---------------------------------------------------------------------------
// Undoing a match

/** The match behind a confirmed capture, if it can be undone: what was decided, by whom, and why. */
export function matchOf(db: DB, transactionId: number) {
  const d = latestDecision(db, transactionId);
  if (!d) return null;
  const seenBy = seenByOf(db, transactionId);
  return { decidedBy: d.decided_by as 'coil' | 'you', arrived: d.arrived as 'capture_first' | 'statement_first', reasons: JSON.parse(d.reasons) as string[], at: d.created_at as string, legacy: !!d.legacy,
    /** 'captures': two captures of one payment (Apple Pay and a bank alert); otherwise a capture and a statement row. */
    between: d.other_capture_id != null ? 'captures' as const : 'statement' as const, seenBy };
}

/** Every source that saw this payment, the one that counts it first: "Apple Pay", "your Lloyds app". */
export function seenByOf(db: DB, transactionId: number): string[] {
  return (db.prepare("SELECT source, app FROM captures WHERE transaction_id = ? AND status = 'posted' ORDER BY same_as IS NOT NULL, id").all(transactionId) as any[])
    .map((c) => sourceWords(c));
}

function latestDecision(db: DB, transactionId: number): any {
  const d = db.prepare('SELECT * FROM match_decisions WHERE transaction_id = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1').get(transactionId) as any;
  if (d) return d;
  // Matched before Coil kept matches (1.21.41): work it out from the capture and the import's own record.
  const c = db.prepare("SELECT id, account_id FROM captures WHERE transaction_id = ? AND status = 'posted' AND same_as IS NULL").get(transactionId) as { id: number; account_id: number } | undefined;
  if (!c) return null;
  const p = db.prepare('SELECT id, import_hash, bank_description, amount FROM postings WHERE transaction_id = ? AND account_id = ? AND import_hash IS NOT NULL ORDER BY id LIMIT 1')
    .get(transactionId, c.account_id) as any;
  if (!p) return null;
  const t = db.prepare('SELECT date, import_batch_id FROM transactions WHERE id = ?').get(transactionId) as { date: string; import_batch_id: number | null };
  const change = db.prepare("SELECT batch_id, before FROM import_changes WHERE posting_id = ? AND kind = 'attach' ORDER BY id DESC LIMIT 1").get(p.id) as { batch_id: number; before: string } | undefined;
  const reasons = '["Matched on amount and date, before Coil compared names"]';
  if (t.import_batch_id != null) {
    return { id: null, legacy: true, transaction_id: transactionId, posting_id: p.id, capture_id: c.id, arrived: 'statement_first', decided_by: 'coil', reasons, created_at: null };
  }
  const before = change ? JSON.parse(change.before) : { import_hash: null, bank_description: null };
  return { id: null, legacy: true, transaction_id: transactionId, posting_id: p.id, capture_id: c.id, arrived: 'capture_first', decided_by: 'coil', reasons, created_at: null,
    statement_hash: p.import_hash, statement_date: t.date, statement_amount: p.amount, bank_description: p.bank_description, batch_id: change?.batch_id ?? null,
    before: JSON.stringify({ amount: p.amount, ...before }) };
}

/**
 * "Not the same purchase": split a match back into two. The purchase you added from your iPhone keeps
 * your category, notes and pictures and waits for its statement again; the statement row becomes its own
 * purchase (in its import, so undoing that import still removes it). Coil remembers the two names are
 * different places when it was only going on them.
 */
export function unmatch(db: DB, transactionId: number) {
  return tx(db, () => {
    const d = latestDecision(db, transactionId);
    if (!d) throw new ValidationError('This purchase isn’t matched to a statement row');
    const cap = db.prepare('SELECT * FROM captures WHERE id = ?').get(d.capture_id) as unknown as CaptureRow | undefined;
    if (!cap) throw new ValidationError('The capture behind this match is gone');
    const markUndone = () => { if (d.id != null) db.prepare("UPDATE match_decisions SET undone_at = datetime('now') WHERE id = ?").run(d.id); };

    if (d.other_capture_id != null) {
      // Two captures: the second sighting gets a purchase of its own; the first keeps this one as it is.
      const first = db.prepare('SELECT merchant FROM captures WHERE id = ?').get(d.other_capture_id) as { merchant: string | null } | undefined;
      rememberDifferent(db, cap.merchant, first?.merchant);
      db.prepare("UPDATE captures SET status = 'review', transaction_id = NULL, same_as = NULL WHERE id = ?").run(cap.id);
      settle(db, cap.id, { separate: true });
      markUndone();
      return { captureTransactionId: captureView(db, cap.id).transactionId, statementTransactionId: transactionId };
    }

    if (d.arrived === 'statement_first') {
      // The statement row stays as it is; the capture gets its own purchase.
      const bank = db.prepare('SELECT bank_description, description FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.id = ?').get(d.posting_id) as any;
      rememberDifferent(db, cap.merchant, bank?.bank_description ?? bank?.description);
      db.prepare("UPDATE captures SET status = 'review', transaction_id = NULL WHERE id = ?").run(cap.id);
      settle(db, cap.id, { separate: true });
      markUndone();
      // Another source's sighting of this capture's payment goes with it to its own purchase.
      const own = captureView(db, cap.id).transactionId;
      if (own != null) {
        const posting = db.prepare('SELECT MIN(id) AS id FROM postings WHERE transaction_id = ?').get(own) as { id: number };
        db.prepare("UPDATE captures SET transaction_id = ? WHERE same_as = ? AND status = 'posted'").run(own, cap.id);
        db.prepare('UPDATE match_decisions SET transaction_id = ?, posting_id = ? WHERE other_capture_id = ? AND undone_at IS NULL').run(own, posting.id, cap.id);
      }
      return { captureTransactionId: own, statementTransactionId: transactionId };
    }

    // The capture came first: take the statement's fingerprint (and amount) off it, and add the row on its own.
    const before = JSON.parse(d.before ?? '{}');
    detachImport(db, d.posting_id, d.statement_hash, { importHash: before.import_hash ?? null, bankDescription: before.bank_description ?? null, amount: Number.isSafeInteger(before.amount) ? before.amount : undefined });
    if (d.batch_id != null) db.prepare("DELETE FROM import_changes WHERE batch_id = ? AND posting_id = ? AND kind = 'attach'").run(d.batch_id, d.posting_id);
    rememberDifferent(db, cap.merchant, d.bank_description);
    const accountId = cap.account_id!;
    const text = d.bank_description || 'Statement row';
    const guess = suggest(db, loadRules(db), accountId, text, d.statement_amount, d.statement_date);
    // A purchase (or money back for one), like the capture it was taken for: only a spending category fits.
    const smart = smartCategory(db, text, d.statement_amount);
    const categoryId = guess.kind === 'expense' && guess.categoryId ? guess.categoryId : smart?.kind === 'expense' ? smart.categoryId : null;
    const batchAlive = d.batch_id != null && db.prepare('SELECT 1 FROM import_batches WHERE id = ?').get(d.batch_id);
    const statementTransactionId = createTransaction(db, {
      date: d.statement_date, description: guess.kind === 'transfer' ? text : guess.description, kind: 'expense',
      postings: [{ accountId, amount: d.statement_amount, categoryId, importHash: d.statement_hash, bankDescription: d.bank_description }],
      importBatchId: batchAlive ? d.batch_id : null,
    });
    markUndone();
    return { captureTransactionId: transactionId, statementTransactionId };
  });
}

/** Two names you've said aren't one place, unless Coil matched them on the names alone (two visits to one shop). */
function rememberDifferent(db: DB, a: string | null, b: string | null | undefined) {
  const names = compareNames(a, b, aliasesFrom(db));
  if (names === 'unknown' || names === 'alias') rememberNames(db, a, b, false);
}

// ---------------------------------------------------------------------------
// Trying a bank alert without saving it

/**
 * How Coil would read an alert, and what it would do with it, without keeping anything: Settings › iPhone capture's
 * "Try a bank alert", the simulated test. Testing on your iPhone is still the real one.
 */
export function tryNotice(db: DB, input: { app?: unknown; title?: unknown; body?: unknown }) {
  const app = appLabel(input.app);
  const r = readNotice({ title: clean(input.title, 300), body: clean(input.body, 1000) });
  if (!r.ok) return { app, ok: false as const, ignored: r.ignored, why: IGNORED_LABEL[r.ignored] };
  const card = r.last4 ? `${app} ••${r.last4}` : app;
  const mapped = db.prepare('SELECT a.id, a.name FROM capture_cards c JOIN accounts a ON a.id = c.account_id WHERE c.card = ?').get(card) as { id: number; name: string } | undefined;
  const learned = knownLayout(db, app, r.shape);
  const outcome = r.currency !== 'GBP' ? 'pounds' : !mapped ? 'card' : r.kind === 'transfer' ? 'transfer' : !r.merchant ? 'merchant' : learned ? 'count' : 'confirm';
  const what = r.kind === 'income' ? 'money in' : r.kind === 'refund' ? 'a refund' : r.kind === 'direct_debit' ? 'a direct debit' : r.kind === 'transfer' ? 'a move between your accounts' : 'a payment out';
  const next = {
    count: `It counts straight away on ${mapped?.name}, marked Awaiting statement, unless Apple Pay or the statement already has it.`,
    confirm: `Coil hasn’t seen this layout from ${app}: the first one waits for you to check it was read right. After that, alerts like it count on their own.`,
    transfer: 'It waits: only your statement can say which of your accounts it moved between.',
    card: `It waits until you say which account “${card}” is (in Cards and accounts).`,
    merchant: 'It waits for you to say who it was with: Coil couldn’t find a name in it.',
    pounds: 'It waits for you to say what it cost in pounds.',
  }[outcome];
  return { app, ok: true as const, amount: r.pence, currency: r.currency, direction: r.direction, kind: r.kind, merchant: r.merchant, card, accountName: mapped?.name ?? null,
    reference: r.reference, learned, outcome, why: `Coil reads it as ${what}. ${next}` };
}
