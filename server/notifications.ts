/**
 * Reading a banking app's notification, on this Mac (docs/specs/notifications.md). A Shortcut on your iPhone sends
 * the alert's title and text as it arrives (iOS 27's notification automation); this works out whether it's a
 * completed payment and, if so, the amount, currency, which way the money went, the other party, the card or
 * account's last four digits and the bank's reference. Nothing leaves Coil, and no AI reads it: rules only.
 *
 * Coil never guesses whether a message is a completed payment:
 *  - one-time codes, security and sign-in alerts, declined or failed payments, anything pending, scheduled or
 *    upcoming, and messages with no amount are turned away, and a code's text is never kept;
 *  - a message it can read but whose layout it hasn't seen from that app waits for you to confirm it once
 *    ('generic'). After that, the same layout from that app counts on its own ('learned');
 *  - money moved between your own accounts always waits: counting one side would be wrong on both.
 *
 * No bank's format is claimed here without real examples from it: `BANKS` only names the apps, so setup and
 * card names read well. A bank whose alerts have been checked against real, redacted examples is marked tested.
 */
import type { DB } from './db.ts';
import { readAmount } from './captures.ts';

/** What kind of payment an alert describes. */
export type PaymentKind = 'purchase' | 'refund' | 'direct_debit' | 'income' | 'transfer';

/** Why an alert isn't a payment Coil can use. */
export type Ignored = 'code' | 'security' | 'declined' | 'pending' | 'not_payment' | 'unreadable';

export const IGNORED_LABEL: Record<Ignored, string> = {
  code: 'A one-time code or security message: ignored, and its text not kept',
  security: 'A sign-in or security alert: not a payment',
  declined: 'A declined or failed payment: nothing was spent',
  pending: 'Pending, scheduled or upcoming: Coil only counts payments that have happened',
  not_payment: 'No payment in it (an offer, a balance or a reminder)',
  unreadable: 'Coil couldn’t tell which way the money went or how much',
};

export interface Notice { app?: unknown; title?: unknown; subtitle?: unknown; body?: unknown }

export type Reading =
  | { ok: false; ignored: Ignored; masked: string | null }
  | {
    ok: true;
    pence: number;
    currency: string;
    /** 'in': money in. */
    direction: 'in' | 'out';
    kind: PaymentKind;
    merchant: string | null;
    last4: string | null;
    reference: string | null;
    /** The message with its amount, name and digits taken out: how Coil recognises the layout again. */
    shape: string;
    /** The message with digits masked, for you to check it was read right. */
    masked: string;
  };

/** Banking apps Coil knows by name. None has a verified layout yet: each new layout is asked about once. */
export const BANKS: { id: string; label: string; match: RegExp; tested: boolean }[] = [
  { id: 'amex', label: 'Amex', match: /\bamex\b|american express/i, tested: false },
  { id: 'lloyds', label: 'Lloyds', match: /\blloyds\b/i, tested: false },
  { id: 'starling', label: 'Starling', match: /\bstarling\b/i, tested: false },
  { id: 'revolut', label: 'Revolut', match: /\brevolut\b/i, tested: false },
  { id: 'chase', label: 'Chase', match: /\bchase\b/i, tested: false },
  { id: 'capitalone', label: 'Capital One', match: /capital\s*one/i, tested: false },
  { id: 'santander', label: 'Santander', match: /\bsantander\b/i, tested: false },
  { id: 'monzo', label: 'Monzo', match: /\bmonzo\b/i, tested: false },
];

/** The app's name as Coil shows it: a known bank's own spelling, otherwise as the Shortcut sent it. */
export function appLabel(app: unknown): string {
  const s = typeof app === 'string' ? app.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!s) return 'Bank';
  return BANKS.find((b) => b.match.test(s))?.label ?? s;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// What isn't a payment

const CODE = /\b(one[- ]?time|pass|verification|security|confirmation|auth(?:entication)?|login|sign[- ]?in)\s*code\b|\b(otp|passcode|2fa)\b|never share|do(?:n['’]t| not) share|\bcode\b[^.]{0,30}\b\d{4,8}\b|\b\d{4,8}\b[^.]{0,30}\bcode\b/i;
const SECURITY = /\b(sign(?:ed)?[- ]?in|log(?:ged)?[- ]?in|new device|password|suspicious|fraud|did you (?:make|try|just)|was this you|is this you|confirm (?:it['’]?s|it was|this was) you|unusual activity|card (?:is |has been )?(?:frozen|locked|blocked)|approve (?:this|the) (?:payment|purchase|request)|tap to approve)\b/i;
const DECLINED = /\b(declined|unsuccessful|failed|reversed? by the merchant|couldn['’]t|could not|wasn['’]t (?:approved|successful|able)|rejected|insufficient (?:funds|money)|not enough (?:money|funds)|didn['’]t go through|blocked)\b/i;
const PENDING = /\b(pending|on hold|pre-?authori[sz]|authori[sz]ation hold|reserved|being processed|processing|scheduled|will (?:leave|be (?:taken|paid|collected|sent))|is due|due (?:on|tomorrow|today|in)|upcoming|reminder|coming up|tomorrow)\b/i;

// ---------------------------------------------------------------------------
// Which way and what kind

const REFUND = /\b(refund(?:ed)?|money back|reversal|returned to your|chargeback)\b/i;
const DIRECT_DEBIT = /\b(direct debit|standing order|regular payment|recurring payment)\b/i;
const OWN = /\b(pot|pots|space|spaces|saving space|savings space|vault|vaults|pocket|pockets|your (?:other |savings |isa )?account|between (?:your )?accounts|own account|to savings|from savings|round[- ]?ups?|received your (?:card )?payment|thanks? (?:you )?for your payment|card repayment|repayment)\b/i;
const OUT = /\b(spent|you paid|paid (?:to|at)|payment (?:to|of|at|for)|purchase|bought|charged|debited|withdr[ae]w|withdrawal|cash machine|atm|card payment|contactless|used (?:your|the) card|you sent|(?:sent|moved|transferred|transfer)\b[^.]{0,40}?\bto|direct debit|standing order|collected|taken from)\b/i;
const IN = /\b(received|you(?:['’]ve| have)? got|paid in|credited|deposit(?:ed)?|sent you|paid you|has sent|money in|incoming|salary|wages|payroll|(?:moved|transferred|transfer)\b[^.]{0,40}?\bfrom|added to your|refund(?:ed)?|money back)\b/i;
const INCOME_WORDS = /\b(salary|wages|payroll|pay ?day|pension|hmrc|dividend|interest)\b/i;

// ---------------------------------------------------------------------------
// Amounts, names and numbers

/** A money amount with its currency: "£24.00", "-£3.50", "GBP 24.00", "24.00 EUR", "€1.234,56", "US$5". */
const MONEY = /(?:[-−+]\s?)?(?:US\$|[£€$¥]|\b(?:GBP|EUR|USD|CHF|JPY)\s?)\s?\d[\d,.]*\d|\d[\d,.]*\d?\s?(?:GBP|EUR|USD|CHF|JPY)\b|(?:[-−+]\s?)?(?:US\$|[£€$¥])\s?\d/g;
/** Words before an amount that make it a balance or limit, not the payment. */
const NOT_THE_PAYMENT = /(balance|available|limit|left|remaining|total spent|spent this|so far)\s*(?:is|of|:|now|was)?\s*$/i;

const LAST4 = /(?:ending(?: in)?|ends? in|ending with|card|account|acct|a\/c|••+|\*{2,}|x{2,}|·{2,})\s*[:#]?\s*(?:••+|\*+|x+|·+)?\s*(\d{4})\b/i;
const REFERENCE = /\b(?:ref(?:erence)?|reference number)\s*[:#.]?\s*([A-Z0-9][A-Z0-9/-]{3,30})\b/i;

/** "at Pret A Manger on your card" → "Pret A Manger". The other party, by the words around it. */
const PARTY: [RegExp, 'out' | 'in' | 'any'][] = [
  [/\b(?:spent|paid|purchase|payment|charged|bought)\b[^.]*?\b(?:at|with|to)\s+(.+?)(?=\s+(?:on|using|with|from|for|via|was|has|is|card|ending|today|just now|at \d)\b|[,;!(]|\.(?:\s|$)|\s+-\s|$)/i, 'out'],
  [/\b(?:direct debit|standing order|regular payment)\s+(?:to|for|from)\s+(.+?)(?=\s+(?:on|using|from|for|was|has|is|of|today)\b|[,;!(]|\.(?:\s|$)|\s+-\s|$)/i, 'out'],
  [/\b(?:sent|transferred|moved|paid)\s+(?:£[\d.,]+\s+)?to\s+(.+?)(?=\s+(?:on|using|from|for|was|has|is|today)\b|[,;!(]|\.(?:\s|$)|\s+-\s|$)/i, 'out'],
  [/\b(?:from|by)\s+(.+?)(?=\s+(?:on|to|into|for|was|has|is|today)\b|[,;!(]|\.(?:\s|$)|\s+-\s|$)/i, 'in'],
  [/^(.+?)\s+(?:has\s+)?(?:sent|paid)\s+you\b/i, 'in'],
  [/\bat\s+(.+?)(?=\s+(?:on|using|with|from|for|via|was|has|is|card|ending|today)\b|[,;!(]|\.(?:\s|$)|\s+-\s|$)/i, 'any'],
];

const cleanParty = (s: string) => s.replace(/^.*:\s+/, '').replace(/^(?:the|a)\s+/i, '').replace(/\s+(?:ref(?:erence)?|reference number)\b.*$/i, '').replace(/\s+/g, ' ').replace(/[\s'"“”‘’:-]+$/, '').trim().slice(0, 60);

/** Runs of four or more digits masked, except an amount and the last four of a card or account. */
export function maskDigits(s: string): string {
  const keep = new Set<string>();
  const l4 = LAST4.exec(s);
  if (l4) keep.add(l4[1]);
  return s.replace(/\d[\d,.]*\d|\d/g, (run, offset: number) => {
    const before = s.slice(Math.max(0, offset - 4), offset);
    if (/[£€$¥]\s?$|(?:GBP|EUR|USD|CHF|JPY)\s?$/.test(before) || /^\s?(?:GBP|EUR|USD|CHF|JPY)\b/.test(s.slice(offset + run.length))) return run;
    const digits = run.replace(/\D/g, '');
    if (digits.length < 4 || keep.has(run)) return run;
    return '•'.repeat(Math.min(digits.length, 8));
  });
}

/**
 * Read one alert. Pure: what you've confirmed before (`known`) only changes how sure the answer is, in `certainty`.
 */
export function readNotice(n: Notice): Reading {
  const title = text(n.title), subtitle = text(n.subtitle), body = text(n.body);
  const all = [title, subtitle, body].filter(Boolean).join('. ').replace(/\.\s*\./g, '.');
  if (!all) return { ok: false, ignored: 'not_payment', masked: null };
  // A code is never kept, not even masked.
  if (CODE.test(all)) return { ok: false, ignored: 'code', masked: null };
  const masked = maskDigits(all).slice(0, 400);
  if (SECURITY.test(all)) return { ok: false, ignored: 'security', masked: null };
  if (DECLINED.test(all)) return { ok: false, ignored: 'declined', masked: null };
  if (PENDING.test(all)) return { ok: false, ignored: 'pending', masked: null };

  // The payment's amount: the money amounts that aren't a balance or a limit. More than one different: can't tell.
  const amounts: { raw: string; at: number }[] = [];
  for (const m of all.matchAll(MONEY)) {
    if (NOT_THE_PAYMENT.test(all.slice(Math.max(0, m.index! - 30), m.index!))) continue;
    amounts.push({ raw: m[0], at: m.index! });
  }
  const read = amounts.map((a) => ({ ...a, v: readAmount(a.raw) })).filter((a) => a.v && a.v.currency);
  if (!read.length) return { ok: false, ignored: amounts.length ? 'unreadable' : 'not_payment', masked };
  if (new Set(read.map((a) => `${a.v!.pence}${a.v!.currency}`)).size > 1) return { ok: false, ignored: 'unreadable', masked };
  const amount = read[0];

  // Which way: the words say (read with the amounts taken out), or a sign on the amount. Both ways at once, or
  // neither: can't tell.
  const words = all.replace(MONEY, ' AMOUNT ');
  const refund = REFUND.test(words);
  const out = OUT.test(words) && !refund, inn = IN.test(words) || refund;
  let direction: 'in' | 'out' | null = out && !inn ? 'out' : inn && !out ? 'in' : null;
  if (!direction && amount.v!.negative) direction = 'out';
  if (!direction && /^\s*\+/.test(amount.raw)) direction = 'in';
  // Money moved between your own accounts reads both ways ("received your payment"): it waits for the statement
  // whichever way, so the words that say where it landed are enough.
  const own = OWN.test(words);
  if (!direction && own && (out || inn)) direction = /\b(received|into|from|added to)\b/i.test(words) ? 'in' : 'out';
  // No payment words at all: an offer or a notice with an amount in it. Words both ways: can't tell.
  if (!direction) return { ok: false, ignored: out || inn ? 'unreadable' : 'not_payment', masked };

  const kind: PaymentKind = refund ? 'refund'
    : own ? 'transfer'
      : DIRECT_DEBIT.test(words) && direction === 'out' ? 'direct_debit'
        : direction === 'in' ? 'income' : 'purchase';

  // The other party: the first phrase that fits this direction.
  let merchant: string | null = null;
  for (const [re, way] of PARTY) {
    if (way !== 'any' && way !== direction) continue;
    const m = re.exec(words);
    const name = m ? cleanParty(m[1].replace(/\bAMOUNT\b/g, '')) : '';
    if (name && /[a-z]/i.test(name) && !/^(?:your|you|card|account|the card)\b/i.test(name)) { merchant = name; break; }
  }

  const last4 = LAST4.exec(all)?.[1] ?? null;
  const reference = REFERENCE.exec(all)?.[1] ?? null;
  return { ok: true, pence: amount.v!.pence, currency: amount.v!.currency!, direction, kind, merchant, last4, reference, shape: shapeOf(all, amount.raw, merchant), masked };
}

/** The layout of a message: lower case, the amount, the name and every number taken out. */
export function shapeOf(all: string, amount: string, merchant: string | null): string {
  let s = all.split(amount).join('{amount}');
  if (merchant) s = s.split(merchant).join('{name}');
  return s.toLowerCase().replace(/\d+/g, '#').replace(/[#.,:]*#[#.,:]*/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Is this a payment kind that moves money in? */
export const isMoneyIn = (k: PaymentKind, direction: 'in' | 'out') => direction === 'in' || k === 'refund';

// ---------------------------------------------------------------------------
// Layouts you've confirmed

export function knownLayout(db: DB, app: string, shape: string): boolean {
  return !!db.prepare('SELECT 1 FROM notification_formats WHERE app = ? AND shape = ?').get(app, shape);
}

export function rememberLayout(db: DB, app: string, shape: string) {
  db.prepare('INSERT INTO notification_formats (app, shape) VALUES (?, ?) ON CONFLICT(app, shape) DO NOTHING').run(app, shape);
}

export function listLayouts(db: DB) {
  return (db.prepare('SELECT id, app, shape, created_at FROM notification_formats ORDER BY app, id').all() as any[])
    .map((r) => ({ id: r.id as number, app: r.app as string, shape: r.shape as string, createdAt: r.created_at as string }));
}

export function forgetLayout(db: DB, id: number) {
  db.prepare('DELETE FROM notification_formats WHERE id = ?').run(id);
}

// ---------------------------------------------------------------------------
// Alerts Coil couldn't use: kept 30 days, the text only when it couldn't be read, digits masked.

export const FAILURE_DAYS = 30;

export function recordFailure(db: DB, app: string, ignored: Ignored, masked: string | null) {
  db.prepare(`DELETE FROM capture_failures WHERE received_at < datetime('now', '-${FAILURE_DAYS} days')`).run();
  // Only an alert Coil couldn't read keeps its (masked) text, so you can see why. Everything else: the reason alone.
  db.prepare('INSERT INTO capture_failures (app, reason, text) VALUES (?, ?, ?)').run(app, ignored, ignored === 'unreadable' ? masked : null);
}

export function listFailures(db: DB, limit = 50) {
  db.prepare(`DELETE FROM capture_failures WHERE received_at < datetime('now', '-${FAILURE_DAYS} days')`).run();
  return (db.prepare('SELECT * FROM capture_failures ORDER BY id DESC LIMIT ?').all(limit) as any[]).map((r) => ({
    id: r.id as number, receivedAt: r.received_at as string, app: r.app as string | null, reason: r.reason as Ignored, why: IGNORED_LABEL[r.reason as Ignored] ?? r.reason, text: r.text as string | null,
  }));
}

export function deleteFailure(db: DB, id: number | 'all') {
  if (id === 'all') db.prepare('DELETE FROM capture_failures').run();
  else db.prepare('DELETE FROM capture_failures WHERE id = ?').run(id);
}
