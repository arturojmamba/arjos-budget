/**
 * ISA allowance (7.4): money paid into ISAs this tax year, from Contributions (Trading 212's
 * own record when the ISA has it, otherwise the transfers on your bank statements).
 * Earlier-year transfers are money put in but don't use this year's allowance.
 *
 * Trading 212's ISAs are flexible: money taken out can be put back in the same
 * tax year without using allowance. Deposits after a withdrawal replace it first.
 * Worked through in date order:
 *   withdrawal → adds to "can put back"
 *   deposit    → first uses up "can put back", the rest counts against the allowance
 *
 * Each Trading 212 deposit is also paired with the bank transfer that paid for it,
 * so money moved from savings (a savings account) shows as such and gaps stand out.
 */
import { SAVINGS_TYPES } from './monthfigures.ts';
import { type DB } from './db.ts';
import { addDays, daysBetween, monthOf, addMonths, taxYear, todayIso } from './dates.ts';
import { ISA_ALLOWANCE } from './investments.ts';
import { contributions, earlierYearTransfers, isFlexibleIsa } from './contributions.ts';

const SAVINGS = new Set(SAVINGS_TYPES);
const MATCH_DAYS = 5;

interface T212Event { date: string; type: string; amount: number; reference: string; earlierYear?: boolean }
interface BankMove { transactionId: number; date: string; amount: number; account: string | null; accountType: string | null; description: string }

/**
 * Work through the year's deposits and withdrawals in order. In a flexible ISA, money taken out can go
 * back in without using allowance; in one that isn't flexible, every deposit uses allowance.
 */
export function flexibleUse(events: { date: string; amount: number }[], flexible = true) {
  let replaceable = 0, used = 0, paidIn = 0, withdrawn = 0, replaced = 0;
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    if (e.amount < 0) { if (flexible) replaceable += -e.amount; withdrawn += -e.amount; continue; }
    paidIn += e.amount;
    const r = Math.min(replaceable, e.amount);
    replaceable -= r; replaced += r;
    used += e.amount - r;
  }
  return { paidIn, withdrawn, replaced, replaceable, used };
}

/**
 * The ISA allowance for a tax year (the one `today` is in, unless `inYear` names a date in another): what's
 * been Paid in (GLOSSARY.md: allowance used), per ISA and in all. Open ISAs always count; a closed one counts
 * in a year it had money in or out. The year review uses this too, so it matches Investing.
 */
export function isaStatus(db: DB, today = todayIso(), inYear = today) {
  const ty = taxYear(inYear);
  const isaAccounts = (db.prepare("SELECT id, name, institution, archived FROM accounts WHERE wrapper = 'isa' ORDER BY sort_order, id").all() as { id: number; name: string; institution: string | null; archived: number }[])
    .filter((a) => !a.archived || contributions(db, a.id).flows(ty.start, ty.end).length > 0);
  const earlier = earlierYearTransfers(db);

  const accounts = isaAccounts.map((a) => {
    const c = contributions(db, a.id);
    const fromT212 = c.source === 'trading212';
    const TYPE = { deposit: 'DEPOSIT', withdrawal: 'WITHDRAW', transfer: 'TRANSFER' } as const;
    const events: T212Event[] = fromT212
      ? c.flows(ty.start, ty.end).map((f) => ({ date: f.date, type: TYPE[f.type], amount: f.amount, reference: f.reference, earlierYear: f.type === 'transfer' && earlier.has(f.reference) }))
      : [];
    const bank = db.prepare(
      `SELECT t.id AS transactionId, t.date, p.amount, t.description,
              (SELECT x.name FROM postings p2 JOIN accounts x ON x.id = p2.account_id WHERE p2.transaction_id = t.id AND p2.account_id != p.account_id LIMIT 1) AS account,
              (SELECT x.type FROM postings p2 JOIN accounts x ON x.id = p2.account_id WHERE p2.transaction_id = t.id AND p2.account_id != p.account_id LIMIT 1) AS accountType
       FROM postings p JOIN transactions t ON t.id = p.transaction_id
       WHERE p.account_id = ? AND t.kind = 'transfer' AND t.date BETWEEN ? AND ? ORDER BY t.date`,
    ).all(a.id, ty.start, ty.end) as unknown as BankMove[];

    // Money transferred in from another ISA (earlier years' money) is put in, but doesn't use this year's allowance.
    const year = c.flows(ty.start, ty.end);
    const notThisYear = year.filter((f) => f.amount > 0 && earlier.has(f.reference));
    const flexible = isFlexibleIsa(db, a.id);
    const flex = flexibleUse(year.filter((f) => !earlier.has(f.reference)).map((f) => ({ date: f.date, amount: f.amount })), flexible);
    return {
      id: a.id, name: a.name, institution: a.institution, source: fromT212 ? 'trading212' as const : 'bank' as const, flexible, ...flex,
      notThisYear: notThisYear.reduce((n, f) => n + f.amount, 0), events, bank,
    };
  });

  const used = accounts.reduce((n, a) => n + a.used, 0);
  const remaining = Math.max(0, ISA_ALLOWANCE - used);
  const daysLeft = Math.max(0, daysBetween(today, ty.end));
  // Paydays left this tax year: one per month from next month up to March (or April if before the 5th).
  const monthsLeft = Math.max(1, monthsUntil(today, ty.end));
  const main = accounts.find((a) => a.source === 'trading212') ?? accounts[0] ?? null;
  return {
    taxYear: ty.label, start: ty.start, end: ty.end, allowance: ISA_ALLOWANCE,
    used, remaining, over: Math.max(0, used - ISA_ALLOWANCE),
    paidIn: accounts.reduce((n, a) => n + a.paidIn, 0),
    withdrawn: accounts.reduce((n, a) => n + a.withdrawn, 0),
    replaced: accounts.reduce((n, a) => n + a.replaced, 0),
    replaceable: accounts.reduce((n, a) => n + a.replaceable, 0),
    daysLeft, monthsLeft, perMonthToFill: Math.ceil(remaining / monthsLeft),
    source: main?.source ?? 'bank',
    notThisYear: accounts.reduce((n, a) => n + a.notThisYear, 0),
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, institution: a.institution, source: a.source, flexible: a.flexible, paidIn: a.paidIn, withdrawn: a.withdrawn, used: a.used, replaceable: a.replaceable, notThisYear: a.notThisYear })),
    matching: main && main.source === 'trading212' ? matchDeposits(main.events, main.bank) : null,
  };
}

function monthsUntil(today: string, end: string) {
  let n = 0;
  for (let m = addMonths(monthOf(today), 1); `${m}-01` <= end; m = addMonths(m, 1)) n++;
  return n;
}

/**
 * Pair each Trading 212 deposit/withdrawal with the bank transfer for it: same amount,
 * within a few days, closest first.
 */
export function matchDeposits(events: T212Event[], bank: BankMove[]) {
  const free = bank.map((b) => ({ ...b, used: false }));
  const matched: { date: string; bankDate: string; amount: number; type: string; from: string | null; fromSavings: boolean; lagDays: number }[] = [];
  const t212Only: { date: string; amount: number; type: string; note: string; reference: string; earlierYear: boolean }[] = [];
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    const cands = free.filter((b) => !b.used && b.amount === e.amount && Math.abs(daysBetween(b.date, e.date)) <= MATCH_DAYS)
      .sort((x, y) => Math.abs(daysBetween(x.date, e.date)) - Math.abs(daysBetween(y.date, e.date)));
    const hit = cands[0];
    if (hit) {
      hit.used = true;
      matched.push({ date: e.date, bankDate: hit.date, amount: e.amount, type: e.type, from: hit.account, fromSavings: !!hit.accountType && SAVINGS.has(hit.accountType) && e.amount > 0, lagDays: daysBetween(hit.date, e.date) });
    } else {
      t212Only.push({
        date: e.date, amount: e.amount, type: e.type, reference: e.reference, earlierYear: !!e.earlierYear,
        note: e.type === 'TRANSFER' ? 'A transfer within Trading 212 or from another provider' : e.amount < 0 ? 'Not on an imported bank statement yet' : 'Not on an imported bank statement: a card deposit, or a statement not imported yet',
      });
    }
  }
  const bankOnly = free.filter((b) => !b.used).map((b) => ({ date: b.date, amount: b.amount, from: b.account, description: b.description, note: daysBetween(b.date, todayIso()) <= MATCH_DAYS ? 'Probably still on its way' : 'No matching Trading 212 record' }));
  const fromSavings = matched.filter((m) => m.fromSavings).reduce((n, m) => n + m.amount, 0);
  const deposits = matched.filter((m) => m.amount > 0).reduce((n, m) => n + m.amount, 0);
  return {
    matched: matched.reverse(), t212Only, bankOnly,
    fromSavings, fromPay: deposits - fromSavings,
    bySource: Object.entries(matched.filter((m) => m.amount > 0).reduce<Record<string, number>>((acc, m) => { const k = m.from ?? 'Unknown'; acc[k] = (acc[k] ?? 0) + m.amount; return acc; }, {}))
      .map(([account, amount]) => ({ account, amount, savings: matched.some((m) => m.from === account && m.fromSavings) })).sort((a, b) => b.amount - a.amount),
  };
}

/** Same numbers in the shape older screens use (Accounts card, year in review). */
export function isaAllowanceSummary(db: DB, today = todayIso()) {
  const s = isaStatus(db, today);
  return { taxYear: s.taxYear, start: s.start, end: s.end, allowance: s.allowance, used: s.used, remaining: s.remaining, source: s.source, replaceable: s.replaceable, accounts: s.accounts };
}

export { addDays };
