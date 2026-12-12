/**
 * Is this the same purchase? One answer for every place Coil sees a payment twice: an Apple Pay
 * capture and a statement row (whichever comes first), a hand-entered payment and a statement row, and
 * later bank notifications and receipts. See docs/specs/matching.md.
 *
 * Amount and date alone never make two payments one. The names have to agree too, or you decide:
 *  - 'same':     the names agree (or you said they're the same place), same amount, account, direction
 *                and currency, close in time. Coil links them on its own.
 *  - 'unsure':   it could be, but Coil can't tell (the same amount under a name it doesn't know, a tip
 *                at the same place, a date that's off).
 *                It goes to Apple Pay to check, with the reason.
 *  - 'distinct': something rules it out (another account, another currency, money in against money
 *                out, two names Coil knows are different places). Both are kept.
 */
import type { DB } from './db.ts';
import { daysBetween } from './dates.ts';
import { normaliseMerchant } from './ledger.ts';
import { smartEntry } from './importers/smart.ts';

/** Where a sighting of a payment came from. */
export type Source = 'capture' | 'statement' | 'manual' | 'notification' | 'receipt';
export type Verdict = 'same' | 'unsure' | 'distinct';

/** One sighting of a payment. `amount` is signed pence on the account (- money out). */
export interface Observation {
  source: Source;
  accountId: number;
  amount: number;
  /** ISO code; null when the source doesn't say (statements are in the account's currency). */
  currency?: string | null;
  date: string;
  merchant: string | null;
  /** The bank's own reference, where a source gives one. */
  reference?: string | null;
}

/** How the names compare. 'alias': one you (or Coil's built-in list) said is the same place. */
export type NameVerdict = 'match' | 'alias' | 'conflict' | 'unknown';

export interface Comparison {
  verdict: Verdict;
  names: NameVerdict;
  /** Days from the first sighting to the second (+ the second is later). */
  days: number;
  /** Pence the second charged more than the first (a tip), when that's why it's unsure. */
  tip?: number;
  /** Why, in words, most telling first. */
  reasons: string[];
}

/** A tip can make the card charge more than Wallet showed: up to this share more could be the same purchase. */
export const TIP_LIMIT = 0.3;
/** A statement row can be from 1 day before a sighting (time zones) to 4 days after (posting delays)… */
export const DAYS_BEFORE = 1;
export const DAYS_AFTER = 4;
/** …and up to 4 days before when the sighting's date may be late (an iPhone that sent it later): only ever unsure. */
export const DAYS_BEFORE_UNSURE = 4;

// ---------------------------------------------------------------------------
// Names

/** Card-reader and payment-firm prefixes that say nothing about the place ("SQ *CAFE LUMEN", "SUMUP *KIOSK"). */
const PROCESSORS = /\b(sq|sumup|sum up|zettle|izettle|iz|paypal|pp|crv|sp|stripe|tst|gpay|apl|dojo|ptn|clover|worldpay|yoyo)\b\s*\*?/g;

/** Words that don't tell one place from another. */
const FILLER = new Set([
  'the', 'and', 'of', 'at', 'in', 'on', 'for', 'to', 'by', 'a', 'an',
  'ltd', 'limited', 'plc', 'llp', 'inc', 'co', 'uk', 'gb', 'gbr', 'london', 'com', 'www', 'online', 'retail', 'group', 'int', 'intl', 'international',
  'store', 'stores', 'shop', 'shops', 'cafe', 'caffe', 'coffee', 'restaurant', 'restaurants', 'kitchen', 'bar', 'bars', 'pub', 'grill', 'express',
  'market', 'superstore', 'extra', 'metro', 'local', 'services', 'service', 'station', 'payment', 'purchase', 'card', 'contactless',
]);

/**
 * Built-in words of `smart.ts` that are kinds of place, not one place: two of them differing says
 * nothing ("Spa" and "Hotel" could be one bill).
 */
const GENERIC = new Set([
  'restaurant', 'cafe', 'coffee', 'bakery', 'pizzeria', 'pizza', 'sushi', 'kebab', 'takeaway', 'bistro', 'brasserie', 'diner', 'burger', 'noodle',
  'ramen', 'tapas', 'pub', 'canteen', 'bars', 'supermarket', 'grocer', 'grocery', 'butcher', 'greengrocer', 'off licence', 'petrol', 'fuel',
  'filling station', 'service station', 'car wash', 'car park', 'parking', 'taxi', 'cabs', 'railway', 'rail', 'bus', 'hotel', 'airways', 'airlines',
  'duty free', 'shop', 'store', 'stores', 'theatre', 'cinema', 'bowling', 'museum', 'gallery', 'zoo', 'theme park', 'insurance', 'rent', 'lettings',
  'letting agent', 'estate agent', 'mortgage', 'ground rent', 'service charge', 'broadband', 'gym', 'pharmacy', 'chemist', 'dentist', 'dental',
  'optician', 'opticians', 'physio', 'clinic', 'nhs', 'barber', 'barbers', 'hairdresser', 'salon', 'nails', 'beauty', 'spa', 'university', 'college',
  'tuition', 'florist', 'charity', 'donation', 'salary', 'payroll', 'wages', 'interest', 'cashback', 'tax refund',
]);

/** Brands the bank and the card name differently. Each group is one place. */
const BUILT_IN_ALIASES: string[][] = [
  ['amazon', 'amzn', 'amazon co uk', 'amznmktplace'],
  ['mcdonalds', 'mcdonald', 'mcd'],
  ['sainsburys', 'sainsbury', 'js sainsbury'],
  ['marks spencer', 'm&s', 'marks and spencer', 'm s'],
  ['transport for london', 'tfl', 'tfl travel'],
  ['british airways', 'ba com'],
  ['pret a manger', 'pret'],
  ['wetherspoon', 'wetherspoons', 'jd wetherspoon'],
  ['apple', 'apple com bill', 'itunes com bill'],
];

/** "SQ *CAFÉ LUMEN 1234 LONDON" → ["lumen"]; the words that name the place. */
export function nameWords(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const s = normaliseMerchant(raw.normalize('NFKD').replace(/[̀-ͯ]/g, ''))
    .toLowerCase().replace(PROCESSORS, ' ').replace(/'/g, '');
  return s.split(/[^a-z0-9&]+/).filter((w) => w && !/\d/.test(w) && !FILLER.has(w));
}

/** The key a name is remembered by: its place words, or failing that its whole normalised text. */
export function nameKey(raw: string | null | undefined): string {
  const w = nameWords(raw);
  if (w.length) return w.join(' ');
  return (raw ?? '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
}

const compact = (s: string) => s.replace(/[^a-z0-9&]/g, '');

/** The brand a built-in entry recognises in a name, if it's a particular place and not a kind of place. */
function brandOf(raw: string): string | null {
  const hit = smartEntry(raw, -1);
  if (!hit || GENERIC.has(hit.matched)) return null;
  return hit.matched;
}

function sameBrand(a: string, b: string): boolean {
  const x = compact(a), y = compact(b);
  if (x === y || x.startsWith(y) || y.startsWith(x)) return true;
  return BUILT_IN_ALIASES.some((g) => g.some((w) => compact(w) === x) && g.some((w) => compact(w) === y));
}

/** What you've told Coil about two names: 'same' place, 'different' places, or nothing. */
export type Aliases = (a: string, b: string) => 'same' | 'different' | null;

export function aliasesFrom(db: DB): Aliases {
  const get = db.prepare('SELECT same FROM merchant_aliases WHERE a = ? AND b = ?');
  return (a, b) => {
    const [x, y] = [nameKey(a), nameKey(b)].sort();
    if (!x || !y || x === y) return null;
    const r = get.get(x, y) as { same: number } | undefined;
    return r ? (r.same ? 'same' : 'different') : null;
  };
}

/** Remember that two names are (or aren't) the same place, so next time Coil knows. */
export function rememberNames(db: DB, a: string | null | undefined, b: string | null | undefined, same: boolean) {
  const [x, y] = [nameKey(a), nameKey(b)].sort();
  if (!x || !y || x === y) return;
  db.prepare(`INSERT INTO merchant_aliases (a, b, same) VALUES (?, ?, ?)
    ON CONFLICT(a, b) DO UPDATE SET same = excluded.same, created_at = datetime('now')`).run(x, y, same ? 1 : 0);
}

/** Do two names point at the same place? */
export function compareNames(a: string | null | undefined, b: string | null | undefined, aliases: Aliases = () => null): NameVerdict {
  if (!a?.trim() || !b?.trim()) return 'unknown';
  const told = aliases(a, b);
  if (told === 'same') return 'alias';
  if (told === 'different') return 'conflict';
  const wa = nameWords(a), wb = nameWords(b);
  const ca = compact(wa.join('')), cb = compact(wb.join(''));
  if (ca && cb) {
    // "Nando's" and "NANDOS LONDON WC2"; "PureGym" and "PURE GYM LTD"; "Pret" and "PRET A MANGER".
    if (ca === cb || (Math.min(ca.length, cb.length) >= 4 && (ca.startsWith(cb) || cb.startsWith(ca)))) return 'match';
    // A place word in common, long enough not to be chance ("Cafe Lumen" and "LUMEN COFFEE").
    if (wa.some((w) => w.length >= 3 && wb.includes(w))) return 'match';
    // The same first word, however short ("KFC", "BP").
    if (wa[0] === wb[0]) return 'match';
  }
  const ba = brandOf(a), bb = brandOf(b);
  if (ba && bb) return sameBrand(ba, bb) ? 'alias' : 'conflict';
  if (ba && bb === null && wb.length && BUILT_IN_ALIASES.some((g) => g.includes(ba) && g.some((w) => compact(w) === cb))) return 'alias';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Payments

const nights = (n: number) => (n === 0 ? 'the same day' : `${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'} ${n > 0 ? 'later' : 'earlier'}`);

/**
 * Compare a first sighting (`a`: a capture, a hand-entered payment) with a later, more authoritative one
 * (`b`: a statement row). `accountName` is only for the words.
 */
export function compare(a: Observation, b: Observation, opts: { aliases?: Aliases; accountName?: string; allowTip?: boolean } = {}): Comparison {
  const days = daysBetween(a.date, b.date);
  const distinct = (why: string, names: NameVerdict = 'unknown'): Comparison => ({ verdict: 'distinct', names, days, reasons: [why] });
  if (a.accountId !== b.accountId) return distinct('On different accounts');
  if (a.currency && b.currency && a.currency !== b.currency) return distinct(`In different currencies (${a.currency} and ${b.currency})`);
  if (Math.sign(a.amount) !== Math.sign(b.amount)) return distinct(a.amount < 0 ? 'One is money out, the other money in' : 'One is money in, the other money out');
  if (a.reference && b.reference) {
    return a.reference === b.reference
      ? { verdict: 'same', names: 'match', days, reasons: ['The bank’s reference is the same'] }
      : distinct('The bank’s references differ');
  }
  if (days < -DAYS_BEFORE_UNSURE || days > DAYS_AFTER) return distinct(`${nights(days)}: too far apart`);

  let tip: number | undefined;
  if (a.amount !== b.amount) {
    // Only spending can have a tip added, and only up to TIP_LIMIT more.
    const more = Math.abs(b.amount) - Math.abs(a.amount);
    if (!opts.allowTip || a.amount > 0 || more <= 0 || Math.abs(b.amount) > Math.abs(a.amount) * (1 + TIP_LIMIT)) return distinct('Different amounts');
    tip = more;
  }

  const names = compareNames(a.merchant, b.merchant, opts.aliases);
  const quote = `${a.merchant ?? 'no name'} and ${b.merchant ?? 'no name'}`;
  const on = opts.accountName ? ` on ${opts.accountName}` : '';
  const when = nights(days);
  const amountWords = tip ? `The statement is more than Apple Pay showed${on} (a tip?)` : `Same amount${on}`;
  if (names === 'conflict') {
    return { verdict: 'distinct', names, days, reasons: [`Different places: ${quote}`, `${amountWords}, ${when}`] };
  }
  // A different amount is only worth asking about when the names agree: a tip on a bill at a place Coil can't
  // name is too weak a guess, and asking would keep a real purchase from counting.
  if (tip && names === 'unknown') return { verdict: 'distinct', names, days, reasons: [`Different amounts, and the names differ: ${quote}`] };
  const nameWhy = names === 'match' ? `The names match: ${quote}` : names === 'alias' ? `Known to be the same place: ${quote}` : `The names differ: ${quote}`;
  const reasons = [`${amountWords}, ${when}`, nameWhy];
  if (tip) return { verdict: 'unsure', names, days, tip, reasons };
  if (names === 'unknown') return { verdict: 'unsure', names, days, reasons };
  if (days < -DAYS_BEFORE) return { verdict: 'unsure', names, days, reasons: [...reasons, 'The statement is dated before the purchase'] };
  return { verdict: 'same', names, days, reasons };
}

/** One sentence from a comparison's reasons, for review: "Same amount on Amex, 1 day later, but the names differ: …". */
export function sentence(c: Pick<Comparison, 'reasons' | 'names' | 'verdict'>): string {
  const [first, ...rest] = c.reasons;
  if (!rest.length) return `${first}.`;
  const joiner = c.names === 'unknown' && c.verdict !== 'same' ? ', but ' : '. ';
  const tail = rest.map((r, i) => (i === 0 && joiner === ', but ' ? r.charAt(0).toLowerCase() + r.slice(1) : r)).join('. ');
  return `${first}${joiner}${tail}.`;
}
