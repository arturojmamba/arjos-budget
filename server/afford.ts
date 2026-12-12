/**
 * Can I afford it? A purchase simulator (see docs/specs/can-i-afford-it.md and GLOSSARY.md).
 *
 * Two layers:
 *   - loadContext(db) reads your real data once: balances, pay, bills, savings, goals, debts, cards
 *     and typical day-to-day spending. It never writes anything.
 *   - simulate(ctx, input) is pure: it builds each payment option, forecasts your available cash day by
 *     day with and without the purchase, and assesses it. Changing the inputs only re-runs this part.
 *
 * The question it answers: does your current account stay above your buffer (£0 unless you set one)
 * on every day from the purchase until it's paid for? It compares the forecast with and without the
 * purchase, so a squeeze that's there anyway is named as such and never blamed on the purchase.
 * When the current account can't take it, spare savings (and money already saved for it in a goal)
 * can: then the answer is how much to move across, and by when. The emergency fund is never used.
 *
 * Rules (each one is shown to you as an assumption on the page):
 *   - Available money is your current accounts, less any goal money in them. Savings are only used
 *     to cover a shortfall, never counted as spending money. Investments are left out.
 *   - Bills and income use their real dates (last working day pay, bank holidays) and your share only.
 *   - Regular saving and investing, and goals' monthly amounts, leave your available cash: that money has a job.
 *   - Day-to-day spending is spread evenly through each month from your recent average (bills left out).
 *     The part you usually put on cards leaves your account on each card's due date, with what you owe
 *     today, so card spending and card repayments are never both counted.
 *   - Interest: an APR becomes a rate per payment as (1 + APR)^(1/payments a year) − 1.
 */
import { type DB, getSetting } from './db.ts';
import { addDays, addMonths, addMonthsToDate, daysBetween, daysInMonth, monthOf, nextOnDay, todayIso } from './dates.ts';
export { addMonthsToDate } from './dates.ts';
import { paidAPayment, stillToPay, unlinkedBillSpending } from './recurring.ts';
import { everydaySpending } from './monthfigures.ts';
import { listAccounts } from './queries.ts';
import { listGoals } from './goals.ts';
import { plan } from './plan.ts';
import { budgetCategoryIds as categoryIds, listBudgets } from './budgets.ts';
import { perMonth } from './money.ts';
import { isYourPay, yourPay } from './paycycle.ts';
import { instalmentAmounts } from './debts.ts';
import { firstDueIncluding, interestOn, interestRate, minimumDue, rateOn, statementClose } from './cards.ts';

// ---------------------------------------------------------------------------
// Types

export type Priority = 'essential' | 'important' | 'non_essential';
export type OptionKind = 'outright' | 'bnpl' | 'instalments' | 'finance' | 'card' | 'save';
export type Frequency = 'weekly' | 'fortnightly' | 'monthly';
export type CardPlan = 'full' | 'fixed' | 'minimum' | 'promo';
export type BnplPreset = 'pay_in_3' | 'pay_in_4' | 'pay_in_30';
export type Level = 'yes' | 'with_savings' | 'no';
export type Kind = 'outright' | 'zero_percent' | 'bnpl' | 'credit' | 'card' | 'save';

export interface Purchase {
  name: string;
  price: number;
  date: string;
  categoryId?: number | null;
  description?: string | null;
  priority?: Priority;
}

export interface OptionInput {
  id: string;
  kind: OptionKind;
  label?: string;
  /** BNPL presets fill in the number, frequency and first date; you can still change them. */
  preset?: BnplPreset;
  deposit?: number;
  payments?: number;
  frequency?: Frequency;
  firstPayment?: string;
  /** Basis points: 19.9% = 1990. */
  apr?: number;
  upfrontFee?: number;
  /** Added to every payment. */
  paymentFee?: number;
  /** PCP-style final payment, due one period after the last regular payment. */
  balloon?: number;
  /** Credit card options. */
  cardId?: number;
  cardPlan?: CardPlan;
  cardMonthly?: number;
  /** The rate on this purchase if it differs from the card's (e.g. a 0% purchase offer). */
  purchaseApr?: number | null;
  purchasePromoEnd?: string | null;
  /** Save first. */
  saveMonthly?: number;
  saveStart?: string;
}

export interface Overrides {
  /** Your pay, each payday. */
  pay?: number | null;
  /** Day-to-day spending a month. */
  everyday?: number | null;
  /** Regular saving and investing (including goal amounts) a month. */
  saving?: number | null;
  /** Your current account should stay at least this much (£0 if not set). */
  buffer?: number | null;
}

export interface SimInput { purchase: Purchase; options: OptionInput[]; overrides?: Overrides }

export interface CashEvent {
  date: string;
  /** Positive = money in, negative = out. */
  amount: number;
  /** A bill charged to a card: it's paid off with the card, not on the day. */
  cardId?: number;
  /** 'card': paying off what you owe on a card today (spending already counted in an earlier month). */
  kind: 'income' | 'bill' | 'debt' | 'saving' | 'everyday' | 'purchase' | 'card';
  label: string;
  /** The month it counts towards (pay landing early counts towards next month). */
  period: string;
  isPay?: boolean;
}

export interface ContextAccount {
  id: number; name: string; type: string; colour: string; balance: number;
  /** Money with a job: the emergency fund and other goals in this account. */
  emergency: number; goals: number;
  /** Counted as available money (current accounts), and how much: the balance less goal money. */
  defaultIncluded: boolean; defaultAmount: number;
  /** Days since the last transaction or confirmed balance, when that's a while. */
  staleDays: number | null;
}

export interface CardInfo {
  accountId: number; name: string; owed: number;
  apr: number | null; promoApr: number | null; promoEnd: string | null;
  minType: 'fixed' | 'card'; minFixed: number; minPercent: number; minFloor: number;
  dueDay: number | null; statementDay: number | null; paysInFull: boolean; creditLimit: number | null;
  /** Your regular repayment to this card, if you have one set up: its dates and amounts. */
  repayments: { date: string; amount: number }[];
  hasDetails: boolean;
}

export interface Missing { what: string; fix: string }

export interface Context {
  today: string;
  /** Keep at least, as saved on Unallocated (£0 unless set). */
  keepAtLeast?: number;
  end: string;
  accounts: ContextAccount[];
  /** Income, bills, loan repayments, saving and goal amounts from today to `end` (not cards, not day-to-day). */
  events: CashEvent[];
  everyday: {
    /** What the forecast spends a month: your budgets where you have them, your average for everything else. */
    monthly: number;
    /** Your average over the last full months with spending in them. */
    average: number;
    /** The part of `monthly` that comes from your budgets (bills inside a budget left out, they're dated events). */
    budgeted: number;
    spentThisMonth: number; months: number;
    /** Share of day-to-day spending that goes on each card (by account id): paid off on its due dates instead of the day you spend. */
    cardShare: Record<string, number> };
  /** Free to spend this month, the same figure as Overview: pay less bills, saving and debts, less what you've spent. */
  freeToSpend: number;
  /** What's still unspent in your monthly budgets this month (bills inside them left out). */
  budgetLeft: number;
  /** This month as the This month card counts it (income, bills, loan repayments, saving), so the figures match. */
  thisMonth: { income: number; bills: number; debts: number; saving: number };
  /** Your pay a month, and the regular saving and investing a month (used for overrides and the floor). */
  pay: { amount: number; name: string | null };
  savingPerMonth: number;
  cards: CardInfo[];
  goals: { id: number; name: string; monthlyTarget: number; isEmergency: boolean; account: string | null }[];
  /** What savings could cover a shortfall: spare money in each savings account (not set aside for anything),
   *  and each goal's money (finished goals included, as the money is still there until it's spent). */
  savings: { spare: { name: string; amount: number }[]; goals: { name: string; saved: number; isEmergency: boolean }[] };
  missing: Missing[];
}

// ---------------------------------------------------------------------------
// Dates

const pad = (n: number) => String(n).padStart(2, '0');
export const monthEnd = (m: string) => `${m}-${pad(daysInMonth(m))}`;


export function paymentDates(first: string, n: number, frequency: Frequency): string[] {
  return Array.from({ length: n }, (_, i) =>
    frequency === 'monthly' ? addMonthsToDate(first, i) : addDays(first, i * (frequency === 'weekly' ? 7 : 14)));
}


const PER_YEAR: Record<Frequency, number> = { weekly: 52, fortnightly: 26, monthly: 12 };


// ---------------------------------------------------------------------------
// Payment options

export interface ScheduleRow {
  n: number; date: string; label: string;
  payment: number; interest: number; fees: number; principal: number; remaining: number;
}

export interface Built {
  id: string; kind: OptionKind; label: string; classification: Kind; classificationLabel: string;
  /** Cash leaving your available money for this purchase, dated. */
  flows: { date: string; amount: number; label: string }[];
  schedule: ScheduleRow[];
  upfront: number; regularPayment: number | null; frequency: Frequency | null; payments: number;
  totalInterest: number; totalFees: number; totalPayable: number;
  firstDate: string | null; lastDate: string | null;
  warnings: string[];
  /** Problems that make the option impossible as set up (e.g. over the credit limit). */
  blockers: string[];
  /** Card options: the card's balance with this purchase, and the credit left. */
  card?: { name: string; owedBefore: number; limit: number | null; available: number | null; rate: number; promoEnd: string | null };
  /** Save first: when you'd have it, and other monthly amounts. */
  save?: { monthly: number; months: number; reached: string; alternatives: { monthly: number; months: number; reached: string }[] };
}

const CLASS_LABEL: Record<Kind, string> = {
  outright: 'Paid in full',
  zero_percent: 'Interest-free (0%) finance',
  bnpl: 'Buy now, pay later',
  credit: 'Interest-bearing credit',
  card: 'Credit card',
  save: 'Save first, then buy',
};

const PRESETS: Record<BnplPreset, { label: string; payments: number; frequency: Frequency; firstOffsetDays: number }> = {
  pay_in_3: { label: 'Pay in 3 (Klarna-style)', payments: 3, frequency: 'monthly', firstOffsetDays: 0 },
  pay_in_4: { label: 'Pay in 4 (Clearpay-style)', payments: 4, frequency: 'fortnightly', firstOffsetDays: 0 },
  pay_in_30: { label: 'Pay in 30 days', payments: 1, frequency: 'monthly', firstOffsetDays: 30 },
};

/** Fixed payments on a loan or plan: equal payments that clear `financed` (less any balloon) at the APR. */
export function instalmentSchedule(o: {
  financed: number; payments: number; frequency: Frequency; first: string; apr: number; paymentFee?: number; balloon?: number;
}): ScheduleRow[] {
  const n = o.payments;
  const fee = o.paymentFee ?? 0;
  const balloon = Math.min(o.balloon ?? 0, o.financed);
  const dates = paymentDates(o.first, n, o.frequency);
  const i = interestRate(o.apr, PER_YEAR[o.frequency]);
  const rows: ScheduleRow[] = [];
  if (i === 0) {
    // Interest-free: equal parts, the first absorbs odd pennies (as Klarna and PayPal do).
    const parts = instalmentAmounts(o.financed - balloon, n);
    let left = o.financed;
    parts.forEach((p, k) => {
      left -= p;
      rows.push({ n: k + 1, date: dates[k], label: `Payment ${k + 1}`, payment: p + fee, interest: 0, fees: fee, principal: p, remaining: left });
    });
  } else {
    // Annuity, with the balloon's present value taken off first.
    const pv = o.financed - balloon / Math.pow(1 + i, n);
    const pmt = Math.round((pv * i) / (1 - Math.pow(1 + i, -n)));
    let left = o.financed;
    for (let k = 0; k < n; k++) {
      const interest = Math.round(left * i);
      // The last regular payment clears exactly down to the balloon.
      const principal = k === n - 1 ? left - balloon : pmt - interest;
      left -= principal;
      rows.push({ n: k + 1, date: dates[k], label: `Payment ${k + 1}`, payment: principal + interest + fee, interest, fees: fee, principal, remaining: left });
    }
  }
  if (balloon > 0) {
    const date = o.frequency === 'monthly' ? addMonthsToDate(o.first, n) : addDays(dates[n - 1], o.frequency === 'weekly' ? 7 : 14);
    const interest = i === 0 ? 0 : Math.round(balloon * i);
    rows.push({ n: n + 1, date, label: 'Final (balloon) payment', payment: balloon + interest, interest, fees: 0, principal: balloon, remaining: 0 });
  }
  return rows;
}

// Credit cards ---------------------------------------------------------------

interface Bucket { owed: number; apr: number; promoApr: number | null; promoEnd: string | null }

/** The card's payment due dates over the horizon: its due day, or your repayment's dates, or monthly from today. */
export function cardDueDates(c: CardInfo, from: string, end: string): { dates: string[]; assumed: boolean } {
  if (c.dueDay) {
    const out: string[] = [];
    for (let d = nextOnDay(from, c.dueDay); d <= end; d = addMonthsToDate(d, 1, c.dueDay)) out.push(d);
    return { dates: out, assumed: false };
  }
  if (c.repayments.length) return { dates: c.repayments.map((r) => r.date).filter((d) => d >= from && d <= end), assumed: false };
  const out: string[] = [];
  for (let d = addMonthsToDate(from, 1); d <= end; d = addMonthsToDate(d, 1)) out.push(d);
  return { dates: out, assumed: true };
}

/** What you'd normally pay towards the card's balance on a due date (before any extra for a purchase). */
function basePayment(c: CardInfo, date: string, balance: number, interest: number): number {
  if (balance <= 0) return 0;
  const rep = c.repayments.find((r) => r.date === date);
  if (rep) return Math.min(balance, rep.amount);
  if (c.paysInFull) return balance;
  return minimumDue({ ...c, frequency: 'monthly' }, balance, interest);
}

/**
 * Month by month on a card: interest is added on each due date, then the payment goes to the
 * highest-rate balance first. `extra(k, withBalance, withoutBalance)` is the extra you pay for the purchase.
 */
export function runCard(c: CardInfo, dates: string[], purchase: { amount: number; date: string; apr: number; promoApr: number | null; promoEnd: string | null } | null,
  extra: (gap: number) => number) {
  const card = { owed: c.owed, apr: c.apr ?? 0, promoApr: c.promoApr, promoEnd: c.promoEnd };
  const without: Bucket[] = [{ ...card }];
  const withP: Bucket[] = [{ ...card }];
  const rows: { date: string; base: number; extra: number; interest: number; gap: number }[] = [];
  let added = !purchase;
  const total = (bs: Bucket[]) => bs.reduce((s, b) => s + b.owed, 0);
  // No interest while the card is cleared each month (the grace period): only on a balance carried over.
  const carried = new Map<Bucket[], boolean>([[without, carriesBalance(c)], [withP, carriesBalance(c)]]);
  const accrue = (bs: Bucket[], date: string) => {
    if (!carried.get(bs)) return 0;
    let n = 0;
    for (const b of bs) { const i = interestOn(b.owed, rateOn(b, date)); b.owed += i; n += i; }
    return n;
  };
  const pay = (bs: Bucket[], amount: number, date: string) => {
    let left = amount;
    for (const b of [...bs].sort((x, y) => rateOn(y, date) - rateOn(x, date))) {
      const p = Math.min(left, b.owed); b.owed -= p; left -= p;
    }
  };
  for (let k = 0; k < dates.length; k++) {
    const date = dates[k];
    if (!added && purchase!.date <= date) {
      withP.push({ owed: purchase!.amount, apr: purchase!.apr, promoApr: purchase!.promoApr, promoEnd: purchase!.promoEnd });
      added = true;
    }
    const iw = accrue(without, date);
    const ip = accrue(withP, date);
    const base0 = basePayment(c, date, total(without), iw);
    pay(without, base0, date);
    const base1 = Math.min(basePayment(c, date, total(withP), ip), Math.max(base0, 0));
    const gapBefore = Math.max(0, total(withP) - base1 - total(without));
    const e = added ? Math.max(0, Math.min(gapBefore, extra(gapBefore))) : 0;
    pay(withP, base1 + e, date);
    carried.set(without, total(without) > 0);
    carried.set(withP, total(withP) > 0);
    rows.push({ date, base: base0, extra: e, interest: ip - iw, gap: Math.max(0, total(withP) - total(without)) });
    if (added && total(withP) <= total(without) && purchase) break;
  }
  return { rows, cleared: added && total(withP) <= total(without), left: Math.max(0, total(withP) - total(without)) };
}

/** A card that's paid in full each month (or owes nothing) isn't charged interest on new spending. */
const carriesBalance = (c: CardInfo) => !c.paysInFull && c.owed > 0;

/**
 * Cash leaving your account for a card: what you owe today, then each statement's spending, paid on the
 * card's due dates as you normally pay it (in full, your regular repayment, or the minimum).
 * `charges` is what goes on the card after today (day-to-day spending and bills charged to it).
 */
export function cardBaseline(c: CardInfo, today: string, end: string, charges: Map<string, number> = new Map()): { date: string; amount: number }[] {
  const { dates } = cardDueDates(c, today, end);
  const out: { date: string; amount: number }[] = [];
  const b: Bucket = { owed: c.owed, apr: c.apr ?? 0, promoApr: c.promoApr, promoEnd: c.promoEnd };
  const chargedBy = (d: string) => { let n = 0; for (const [k, v] of charges) if (k > today && k <= d) n += v; return n; };
  let carried = carriesBalance(c);
  let paid = 0;
  let interest = 0;
  for (const date of dates) {
    // The statement this payment is for closed on the statement day before it (or about 25 days before).
    const close = statementClose(date, c.statementDay).date;
    const statement = c.owed + interest + (close > today ? chargedBy(close) : 0) - paid;
    if (statement <= 0) continue;
    const i = carried ? interestOn(statement, rateOn(b, date)) : 0;
    interest += i;
    const p = Math.min(statement + i, basePayment(c, date, statement + i, i));
    paid += p;
    carried = !c.paysInFull && statement + i - p > 0;
    if (p > 0) out.push({ date, amount: p });
  }
  return out;
}

// Building each option ---------------------------------------------------------

export function buildOption(ctx: Pick<Context, 'today' | 'end' | 'cards'>, p: Purchase, o: OptionInput, firstPayday?: string | null): Built {
  const warnings: string[] = [];
  const blockers: string[] = [];
  const base = { id: o.id, kind: o.kind, warnings, blockers };
  const price = p.price;

  if (o.kind === 'outright') {
    return {
      ...base, label: o.label || 'Pay outright', classification: 'outright', classificationLabel: CLASS_LABEL.outright,
      flows: [{ date: p.date, amount: price, label: p.name }],
      schedule: [{ n: 1, date: p.date, label: 'Paid in full', payment: price, interest: 0, fees: 0, principal: price, remaining: 0 }],
      upfront: price, regularPayment: null, frequency: null, payments: 1, totalInterest: 0, totalFees: 0, totalPayable: price,
      firstDate: p.date, lastDate: p.date,
    };
  }

  if (o.kind === 'bnpl' || o.kind === 'instalments' || o.kind === 'finance') {
    const preset = o.kind === 'bnpl' ? PRESETS[o.preset ?? 'pay_in_3'] : null;
    const payments = Math.max(1, Math.min(120, Math.round(o.payments ?? preset?.payments ?? 12)));
    const frequency = o.frequency ?? preset?.frequency ?? 'monthly';
    const deposit = Math.max(0, Math.min(price, o.deposit ?? 0));
    const apr = Math.max(0, o.apr ?? 0);
    const fee = Math.max(0, o.upfrontFee ?? 0);
    const paymentFee = Math.max(0, o.paymentFee ?? 0);
    const balloon = o.kind === 'finance' ? Math.max(0, Math.min(price - deposit, o.balloon ?? 0)) : 0;
    const first = o.firstPayment ?? (preset ? addDays(p.date, preset.firstOffsetDays) : addMonthsToDate(p.date, 1));
    if (first < p.date) blockers.push('The first payment is before the purchase date');
    const rows = instalmentSchedule({ financed: price - deposit, payments, frequency, first, apr, paymentFee, balloon });
    const pre: ScheduleRow[] = [];
    if (deposit > 0) pre.push({ n: 0, date: p.date, label: 'Deposit', payment: deposit, interest: 0, fees: 0, principal: deposit, remaining: price - deposit });
    if (fee > 0) pre.push({ n: 0, date: p.date, label: 'Arrangement fee', payment: fee, interest: 0, fees: fee, principal: 0, remaining: price - deposit });
    const schedule = [...pre, ...rows];
    const totalInterest = rows.reduce((s, r) => s + r.interest, 0);
    const totalFees = fee + rows.reduce((s, r) => s + r.fees, 0);
    const classification: Kind = apr > 0 ? 'credit' : o.kind === 'bnpl' ? 'bnpl' : 'zero_percent';
    if (classification === 'bnpl') {
      warnings.push('Buy now, pay later is not regulated like a loan: missed payments can mean late fees and can affect your credit file.');
      if (payments * (frequency === 'monthly' ? 1 : frequency === 'fortnightly' ? 0.5 : 0.25) > 12) warnings.push('Most buy now, pay later plans are under 12 months; longer ones are usually credit agreements with interest.');
    }
    if (classification === 'zero_percent') warnings.push('Interest-free finance is regulated credit: it is a credit agreement and is checked against your credit file.');
    if (classification === 'credit') warnings.push(`This is interest-bearing credit at ${(apr / 100).toFixed(1)}% APR.`);
    if (balloon > 0) warnings.push(`A final payment of £${(balloon / 100).toFixed(2)} is due at the end; you need to have it ready (or hand the item back, with PCP).`);
    const regular = rows.filter((r) => r.label.startsWith('Payment'));
    const typical = regular.length ? regular[regular.length > 1 ? 1 : 0].payment : null;
    const label = o.label || (preset ? preset.label : `${payments} ${frequency === 'monthly' ? 'months' : frequency === 'weekly' ? 'weekly payments' : 'fortnightly payments'}${apr ? ` at ${(apr / 100).toFixed(1)}%` : ''}`);
    return {
      ...base, label, classification, classificationLabel: CLASS_LABEL[classification],
      flows: schedule.map((r) => ({ date: r.date, amount: r.payment, label: r.label })),
      schedule, upfront: deposit + fee + rows.filter((r) => r.date === p.date).reduce((s, r) => s + r.payment, 0),
      regularPayment: typical, frequency, payments,
      totalInterest, totalFees, totalPayable: price + totalInterest + totalFees,
      firstDate: schedule[0]?.date ?? null, lastDate: schedule[schedule.length - 1]?.date ?? null,
    };
  }

  if (o.kind === 'card') {
    const c = ctx.cards.find((x) => x.accountId === o.cardId);
    const empty = {
      ...base, label: o.label || 'Credit card', classification: 'card' as Kind, classificationLabel: CLASS_LABEL.card,
      flows: [], schedule: [], upfront: 0, regularPayment: null, frequency: 'monthly' as Frequency, payments: 0,
      totalInterest: 0, totalFees: 0, totalPayable: price, firstDate: null, lastDate: null,
    };
    if (!c) { blockers.push('Choose a credit card'); return empty; }
    const plan = o.cardPlan ?? 'full';
    const pApr = o.purchaseApr ?? c.apr ?? 0;
    const promoActive = c.promoApr != null && c.promoEnd && c.promoEnd > p.date;
    const promoEnd = o.purchasePromoEnd !== undefined ? o.purchasePromoEnd : promoActive ? c.promoEnd : null;
    const promoApr = promoEnd ? (o.purchasePromoEnd !== undefined ? 0 : c.promoApr) : null;
    if (!c.hasDetails) warnings.push(`${c.name} has no card details saved (APR, due day, minimum payment), so these figures are rough. Add them on the Debts page.`);
    else if (c.apr == null) warnings.push(`${c.name} has no APR saved, so interest is worked out at 0%. Add it on the Debts page.`);
    const available = c.creditLimit != null ? c.creditLimit - c.owed : null;
    if (available != null && price > available) blockers.push(`£${(price / 100).toFixed(2)} is more than the £${(Math.max(0, available) / 100).toFixed(2)} of credit left on ${c.name}.`);
    else if (available != null && price > available * 0.9) warnings.push(`This uses most of the credit left on ${c.name}, which can lower your credit score while it's outstanding.`);
    const end = addMonthsToDate(p.date, 360);
    const { dates, assumed } = cardDueDates(c, p.date, end);
    if (assumed) warnings.push(`${c.name} has no payment due day saved, so payments are assumed monthly from today.`);
    // The first payment that can include the purchase: the one for the statement it lands on.
    const firstDue = firstDueIncluding(p.date, dates, c.statementDay) ?? dates[0];
    const due = dates.filter((d) => d >= (firstDue ?? p.date));
    const purchase = { amount: price, date: p.date, apr: pApr, promoApr, promoEnd };
    let monthly = Math.max(0, o.cardMonthly ?? 0);
    if (plan === 'promo') {
      if (!promoEnd) { blockers.push('No interest-free offer to clear it within. Choose another way to repay, or add the offer.'); }
      else {
        const before = due.filter((d) => d < promoEnd).length;
        if (before === 0) blockers.push('The interest-free offer ends before the first payment.');
        else monthly = Math.ceil(price / before);
      }
    }
    if (plan === 'fixed' && monthly <= 0) blockers.push('Enter how much you will pay towards it each month');
    if (c.owed > 0 && !c.paysInFull && plan === 'full') warnings.push('You carry a balance on this card, so interest is usually charged on new purchases even if you pay this one off.');
    const sim = runCard(c, due, purchase, (gap) => (plan === 'full' ? gap : plan === 'minimum' ? 0 : monthly));
    if ((plan === 'fixed' || plan === 'promo') && monthly > 0 && !sim.cleared) warnings.push(`£${(monthly / 100).toFixed(2)} a month doesn't clear it, because the interest is more than you'd pay off.`);
    // Minimum only: the extra is what the higher minimum costs you each month.
    let rows = sim.rows;
    if (plan === 'minimum') {
      const minSim = runMinimum(c, due, purchase);
      rows = minSim.rows;
      if (!minSim.cleared) warnings.push('At the minimum payment this takes more than 30 years to clear.');
    }
    const paid = rows.filter((r) => r.extra > 0);
    const totalPaid = paid.reduce((s, r) => s + r.extra, 0);
    const interest = Math.max(0, totalPaid - price);
    if (plan === 'minimum' && paid.length) warnings.push(`Paying the minimum takes ${paid.length} payments and costs £${(interest / 100).toFixed(2)} in interest.`);
    if (promoEnd && paid.length && paid[paid.length - 1].date >= promoEnd) warnings.push(`The 0% offer ends on ${dayName(promoEnd)}, before this is paid off: interest is charged after that.`);
    let left = price;
    const schedule = paid.map((r, k) => {
      const share = Math.min(r.extra, left + r.interest);
      left = Math.max(0, left + Math.max(0, r.interest) - r.extra);
      return { n: k + 1, date: r.date, label: `Card payment ${k + 1}`, payment: r.extra, interest: Math.max(0, r.interest), fees: 0, principal: Math.max(0, share - Math.max(0, r.interest)), remaining: k === paid.length - 1 ? 0 : left };
    });
    return {
      ...empty,
      label: o.label || `${c.name}: ${plan === 'full' ? 'pay it off at the next statement' : plan === 'fixed' ? `£${(monthly / 100).toFixed(0)} a month` : plan === 'promo' ? 'clear it before the 0% offer ends' : 'minimum payments'}`,
      flows: paid.map((r) => ({ date: r.date, amount: r.extra, label: `Extra to ${c.name}` })),
      schedule, regularPayment: paid.length > 1 ? paid[1].extra : paid[0]?.extra ?? null, payments: paid.length,
      totalInterest: interest, totalPayable: totalPaid || price,
      firstDate: paid[0]?.date ?? null, lastDate: paid[paid.length - 1]?.date ?? null,
      card: { name: c.name, owedBefore: c.owed, limit: c.creditLimit, available: available != null ? available - price : null, rate: promoApr ?? pApr, promoEnd },
    };
  }

  // Save first.
  const monthly = Math.max(0, o.saveMonthly ?? 0);
  const start = o.saveStart ?? firstPayday ?? addMonthsToDate(ctx.today, 1, 1);
  const label = o.label || 'Save first, then buy';
  const months = monthly > 0 ? Math.ceil(price / monthly) : 0;
  if (monthly <= 0) blockers.push('Enter how much you could save each month');
  const dates = months ? paymentDates(start, months, 'monthly') : [];
  let saved = 0;
  const schedule = dates.map((d, k) => {
    const amount = Math.min(monthly, price - saved);
    saved += amount;
    return { n: k + 1, date: d, label: `Save ${k + 1}`, payment: amount, interest: 0, fees: 0, principal: amount, remaining: price - saved };
  });
  const reached = dates[dates.length - 1] ?? start;
  const alt = [3, 6, 12, 18, 24].map((n) => {
    const m = Math.ceil(price / n / 500) * 500;
    const k = Math.ceil(price / m);
    return { monthly: m, months: k, reached: paymentDates(start, k, 'monthly')[k - 1] };
  }).filter((a, i, all) => all.findIndex((b) => b.monthly === a.monthly) === i);
  return {
    ...base, label, classification: 'save', classificationLabel: CLASS_LABEL.save,
    flows: schedule.map((r) => ({ date: r.date, amount: r.payment, label: `Save towards ${p.name}` })),
    schedule, upfront: 0, regularPayment: monthly, frequency: 'monthly', payments: months,
    totalInterest: 0, totalFees: 0, totalPayable: price, firstDate: dates[0] ?? null, lastDate: reached,
    save: { monthly, months, reached, alternatives: alt },
  };
}

/** Minimum payments on the card with and without the purchase: the extra is the difference. */
function runMinimum(c: CardInfo, dates: string[], purchase: { amount: number; date: string; apr: number; promoApr: number | null; promoEnd: string | null }) {
  const mk = (owed: number, apr: number, promoApr: number | null, promoEnd: string | null): Bucket => ({ owed, apr, promoApr, promoEnd });
  const without = [mk(c.owed, c.apr ?? 0, c.promoApr, c.promoEnd)];
  const withP = [mk(c.owed, c.apr ?? 0, c.promoApr, c.promoEnd), mk(purchase.amount, purchase.apr, purchase.promoApr, purchase.promoEnd)];
  const total = (bs: Bucket[]) => bs.reduce((s, b) => s + b.owed, 0);
  const carried = new Map<Bucket[], boolean>([[without, carriesBalance(c)], [withP, carriesBalance(c)]]);
  const step = (bs: Bucket[], date: string) => {
    let i = 0;
    if (carried.get(bs)) for (const b of bs) { const x = interestOn(b.owed, rateOn(b, date)); b.owed += x; i += x; }
    const bal = total(bs);
    const rep = c.repayments.find((r) => r.date === date)?.amount ?? 0;
    const min = minimumDue({ ...c, frequency: 'monthly' }, bal, i);
    const payment = Math.min(bal, Math.max(rep, min));
    let left = payment;
    for (const b of [...bs].sort((x, y) => rateOn(y, date) - rateOn(x, date))) { const q = Math.min(left, b.owed); b.owed -= q; left -= q; }
    carried.set(bs, total(bs) > 0);
    return { payment, interest: i };
  };
  const rows: { date: string; base: number; extra: number; interest: number; gap: number }[] = [];
  for (const date of dates.slice(0, 360)) {
    const a = step(without, date);
    const b = step(withP, date);
    rows.push({ date, base: a.payment, extra: Math.max(0, b.payment - a.payment), interest: b.interest - a.interest, gap: total(withP) - total(without) });
    if (total(withP) - total(without) <= 0) return { rows, cleared: true };
  }
  return { rows, cleared: false };
}

// ---------------------------------------------------------------------------
// Reading your data

export function loadContext(db: DB, today = todayIso(), months = 60): Context {
  const end = monthEnd(addMonths(monthOf(today), months));
  const missing: Missing[] = [];
  const accounts = listAccounts(db);
  const goalData = listGoals(db, today) as any;
  // A finished goal still holds its money until you spend it, so it still has a job.
  const withMoney = ((goalData.goals ?? []) as any[]).filter((g) => !g.archived);
  const goals = withMoney.filter((g) => !g.completedAt);

  // Money with a job in each account (the emergency fund and other goals), as Goals shares it out.
  const jobs = new Map<number, { emergency: number; goals: number }>(((goalData.accounts ?? []) as any[]).map((a) => [a.id, a.withAJob]));
  const ctxAccounts: ContextAccount[] = accounts
    .filter((a) => !a.isLiability)
    .map((a) => {
      const j = jobs.get(a.id) ?? { emergency: 0, goals: 0 };
      const everyday = ['current', 'cash'].includes(a.type);
      const last = [a.lastActivity, a.anchorDate].filter(Boolean).sort().pop() ?? null;
      const age = last ? daysBetween(last, today) : null;
      return {
        id: a.id, name: a.name, type: a.type, colour: a.colour, balance: a.balance, emergency: j.emergency, goals: j.goals,
        defaultIncluded: everyday, defaultAmount: everyday ? a.balance - j.emergency - j.goals : 0,
        staleDays: a.syncProvider ? null : age != null && age > 35 ? age : null,
      };
    });
  for (const a of ctxAccounts.filter((x) => x.defaultIncluded && x.staleDays != null && x.balance !== 0)) {
    missing.push({ what: `${a.name}'s balance was last updated ${a.staleDays} days ago`, fix: 'Import a recent statement, or set its balance on Accounts.' });
  }

  // Dated events: everything still to come from today, in your share.
  const occ = stillToPay(db, end, today);
  const rec = new Map((db.prepare(
    `SELECT r.id, r.type, r.account_id, r.transfer_account_id, ta.type AS transfer_type, a.type AS account_type,
            IFNULL((SELECT SUM(s.amount) FROM recurring_shares s WHERE s.recurring_id = r.id), 0) AS shared
     FROM recurring r JOIN accounts a ON a.id = r.account_id LEFT JOIN accounts ta ON ta.id = r.transfer_account_id`,
  ).all() as { id: number; type: string; account_id: number; transfer_account_id: number | null; transfer_type: string | null; account_type: string; shared: number }[]).map((r) => [r.id, r]));
  const pay = yourPay(db, today);
  const events: CashEvent[] = [];
  const cardIds = new Set(accounts.filter((a) => a.type === 'credit_card').map((a) => a.id));
  const cardRepayments = new Map<number, { date: string; amount: number }[]>();
  for (const o of occ) {
    // Still to pay: an overdue bill is paid today; income whose date has passed is in the balance already.
    const r = rec.get(o.recurringId);
    if (!r) continue;
    const date = o.dueDate < today ? today : o.dueDate;
    const amount = Math.max(0, o.expected - (o.type === 'income' ? 0 : r.shared));
    if (o.type === 'income') {
      if (r.account_type === 'investment' || ['credit_card', 'loan', 'other_liability'].includes(r.account_type)) continue;
      events.push({ date, amount, kind: 'income', label: o.name, period: o.period, isPay: isYourPay(db, { recurringId: o.recurringId }, pay) });
    } else if (o.type === 'bill' || o.type === 'subscription') {
      events.push({ date, amount: -amount, kind: 'bill', label: o.name, period: monthOf(o.dueDate), ...(r.account_type === 'credit_card' ? { cardId: r.account_id } : {}) });
    } else if (o.isDebt) {
      // Card repayments are worked out from the card itself (what you owe and what goes on it): see cardBaseline.
      if (r.transfer_account_id != null && cardIds.has(r.transfer_account_id)) {
        cardRepayments.set(r.transfer_account_id, [...(cardRepayments.get(r.transfer_account_id) ?? []), { date, amount }]);
        continue;
      }
      events.push({ date, amount: -amount, kind: 'debt', label: o.name, period: monthOf(o.dueDate) });
    } else {
      events.push({ date, amount: -amount, kind: 'saving', label: o.name, period: monthOf(o.dueDate) });
    }
  }
  if (!events.some((e) => e.kind === 'income')) missing.push({ what: 'No regular pay is set up', fix: 'Add your pay in Bills & income so the forecast knows when money comes in.' });

  // Goals' monthly amounts into accounts no regular saving already covers, the day after payday.
  const savingAccounts = new Set([...rec.values()].filter((r) => r.type === 'saving').map((r) => r.transfer_account_id));
  const goalTargets = goals.filter((g) => g.monthlyTarget && g.account && !savingAccounts.has(g.account.id));
  // The pay that funds each month (pay landing on the 28th funds the next month).
  const paydays = events.filter((e) => e.isPay);
  for (let m = monthOf(today); m <= monthOf(end); m = addMonths(m, 1)) {
    const pd = paydays.find((e) => e.period === m)?.date;
    let date = pd ? addDays(pd, 1) : `${m}-01`;
    if (date < today) date = today;
    for (const g of goalTargets) {
      const amount = m === monthOf(today) ? Math.max(0, g.monthlyTarget - Math.max(0, g.thisMonth)) : g.monthlyTarget;
      if (amount) events.push({ date, amount: -amount, kind: 'saving', label: `${g.name} (goal)`, period: m });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));

  // Day-to-day spending: the average of the last three full months with spending in them.
  const recent = [1, 2, 3, 4, 5, 6].map((n) => addMonths(monthOf(today), -n));
  const seen: number[] = [];
  const seenMonths: string[] = [];
  const onCards = new Map<number, number>();
  for (const m of recent) {
    if (seen.length === 3) break;
    // Leave out bills that weren't linked yet (set up later), so they aren't counted twice.
    const e = everydaySpending(db, m) - unlinkedBillSpending(db, m);
    if (e <= 0) continue;
    seen.push(e);
    seenMonths.push(m);
    for (const r of db.prepare(
      `SELECT p.account_id AS id, -SUM(p.amount) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
       WHERE t.kind = 'expense' AND t.period = ? AND a.type = 'credit_card'
         AND NOT ${paidAPayment()} GROUP BY p.account_id`,
    ).all(m) as { id: number; n: number }[]) onCards.set(r.id, (onCards.get(r.id) ?? 0) + Math.max(0, r.n));
  }
  const everydayTotal = seen.reduce((s2, x) => s2 + x, 0);
  const cardShare: Record<string, number> = {};
  let shareSum = 0;
  for (const [id, n] of onCards) { const f = everydayTotal > 0 ? Math.min(1, n / everydayTotal) : 0; cardShare[String(id)] = f; shareSum += f; }
  if (shareSum > 1) for (const k of Object.keys(cardShare)) cardShare[k] /= shareSum;
  const average = seen.length ? Math.round(seen.reduce((s, x) => s + x, 0) / seen.length) : 0;
  if (!seen.length) missing.push({ what: 'No day-to-day spending history yet', fix: 'Import a few months of statements, or enter your typical monthly spending below.' });
  else if (seen.length < 3) missing.push({ what: `Day-to-day spending is based on only ${seen.length} month${seen.length === 1 ? '' : 's'}`, fix: 'Import more history for a steadier average, or enter your own figure below.' });
  const now = plan(db, monthOf(today), today);

  // What the forecast spends a month: your budgets for the categories they cover (less any bill inside a
  // budget, which is already a dated event), and your average for everything else. Annual budgets, and
  // weekly ones inside a monthly budget, leave their categories to the average.
  const spendBudgets = (listBudgets(db, monthOf(today), today).budgets as any[]).filter((b) => b.kind === 'spending');
  const monthlyCats = new Set(spendBudgets.filter((b) => b.period === 'monthly').flatMap((b) => categoryIds(db, b.id)));
  const billsIn = new Map<string, number>(), unpaidIn = new Map<string, number>();
  for (const i of now.bills.items) if (i.coveredBy) {
    billsIn.set(i.coveredBy, (billsIn.get(i.coveredBy) ?? 0) + i.amount);
    if (!i.paid) unpaidIn.set(i.coveredBy, (unpaidIn.get(i.coveredBy) ?? 0) + i.amount);
  }
  const covered = new Set<number>();
  let budgeted = 0, budgetLeft = 0;
  for (const b of spendBudgets) {
    const cats = categoryIds(db, b.id);
    if (b.period === 'annual' || (b.period === 'weekly' && cats.every((c) => monthlyCats.has(c)))) continue;
    budgeted += Math.max(0, perMonth(b.limit, b.period) - (billsIn.get(b.name) ?? 0));
    if (b.period === 'monthly') budgetLeft += Math.max(0, b.available - b.spent - (unpaidIn.get(b.name) ?? 0));
    cats.forEach((c) => covered.add(c));
  }
  // Your past spending in those categories, bill payments left out (as they are from the average).
  const coveredSpend = (m: string) => covered.size ? (db.prepare(
    `SELECT IFNULL(SUM(-p.amount), 0) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE t.kind = 'expense' AND t.period = ? AND p.category_id IN (${[...covered].map(() => '?').join(',')})
       AND NOT EXISTS (SELECT 1 FROM recurring_payments rp JOIN recurring r ON r.id = rp.recurring_id
                       WHERE rp.transaction_id = t.id AND r.type IN ('bill', 'subscription'))`,
  ).get(m, ...covered) as { n: number }).n : 0;
  const coveredAverage = seenMonths.length ? Math.round(seenMonths.reduce((s2, m) => s2 + coveredSpend(m), 0) / seenMonths.length) : 0;
  const monthly = covered.size ? budgeted + Math.max(0, average - coveredAverage) : average;
  const spentThisMonth = everydaySpending(db, monthOf(today));
  const cardSet = new Set(accounts.filter((a) => a.type === 'credit_card').map((a) => a.id));
  const thisMonth = {
    income: now.income.planned, bills: now.bills.planned, saving: Math.max(now.savings.planned, now.savings.saved),
    debts: now.debts.items.filter((i) => i.accountId == null || !cardSet.has(i.accountId)).reduce((s2, i) => s2 + i.amount, 0),
  };

  // Cards.
  const details = new Map((db.prepare('SELECT * FROM debts').all() as any[]).map((d) => [d.account_id, d]));
  const cards: CardInfo[] = accounts.filter((a) => a.type === 'credit_card').map((a) => {
    const d = details.get(a.id);
    const owed = Math.max(0, -a.balance);
    if (!d && owed > 0) missing.push({ what: `${a.name} has no card details (APR, payments)`, fix: 'Add them on the Debts page so card options and repayments are accurate.' });
    else if (d && !d.due_day && owed > 0) missing.push({ what: `${a.name} has no payment due day`, fix: 'Add it on the Debts page.' });
    return {
      accountId: a.id, name: a.name, owed: Math.max(0, -a.balance),
      apr: d ? d.apr : null, promoApr: d?.promo_apr ?? null, promoEnd: d?.promo_end ?? null,
      minType: d?.min_type ?? 'card', minFixed: d?.min_fixed ?? 0, minPercent: d?.min_percent ?? 100, minFloor: d?.min_floor ?? 2500,
      dueDay: d?.due_day ?? null, statementDay: d?.statement_day ?? null, paysInFull: !!d?.pays_in_full,
      creditLimit: d?.credit_limit ?? null, repayments: cardRepayments.get(a.id) ?? [], hasDetails: !!d,
    };
  });

  const payAmount = pay ? (occ.find((o) => o.recurringId === pay.id && o.dueDate >= today)?.expected ?? pay.amount) : 0;
  const nextMonth = addMonths(monthOf(today), 1);
  const savingPerMonth = -events.filter((e) => e.kind === 'saving' && e.period === nextMonth).reduce((s, e) => s + e.amount, 0);
  return {
    today, end, accounts: ctxAccounts, events, keepAtLeast: Math.max(0, Number(getSetting(db, 'keep_at_least', '0')) || 0),
    everyday: { monthly, average, budgeted: covered.size ? budgeted : 0, spentThisMonth, months: seen.length, cardShare }, thisMonth,
    freeToSpend: now.freeToSpend, budgetLeft,
    pay: { amount: payAmount, name: pay?.name ?? null },
    savingPerMonth, cards,
    goals: goals.filter((g) => g.monthlyTarget).map((g) => ({ id: g.id, name: g.name, monthlyTarget: g.monthlyTarget, isEmergency: g.isEmergency, account: g.account?.name ?? null })),
    savings: {
      spare: ctxAccounts.filter((a) => ['savings', 'pot'].includes(a.type))
        .map((a) => ({ name: a.name, amount: Math.max(0, a.balance - a.emergency - a.goals) })).filter((a) => a.amount > 0),
      goals: withMoney.filter((g) => g.saved > 0 && g.account).map((g) => ({ name: g.name, saved: g.saved, isEmergency: !!g.isEmergency })),
    },
    missing,
  };
}

// ---------------------------------------------------------------------------
// Forecasting

export interface MonthRow {
  month: string;
  start: number; income: number; bills: number; debts: number; saving: number; everyday: number; purchase: number; end: number;
  /** Paying off what you owe on cards: cash out, for spending counted when it happened. */
  cards: number;
}

export interface Forecast {
  start: number;
  days: { date: string; balance: number }[];
  months: MonthRow[];
  lowest: { balance: number; date: string };
  /** What's going out on the day the balance is lowest. */
  lowestOn: string[];
}

export interface Pool {
  /** Available money today: your current accounts, less any goal money in them. */
  start: number;
  accounts: { id: number; name: string; amount: number }[];
}

export function pool(ctx: Context): Pool {
  const accounts = ctx.accounts.filter((a) => a.defaultIncluded).map((a) => ({ id: a.id, name: a.name, amount: a.defaultAmount }));
  return { start: accounts.reduce((s, a) => s + a.amount, 0), accounts };
}

export function forecast(ctx: Context, start: number, end: string, extra: { date: string; amount: number; label: string }[], ov: Overrides = {}): Forecast {
  const today = ctx.today;
  // Overrides scale the matching events.
  const payScale = ov.pay != null && ctx.pay.amount > 0 ? ov.pay / ctx.pay.amount : 1;
  const saveScale = ov.saving != null && ctx.savingPerMonth > 0 ? ov.saving / ctx.savingPerMonth : 1;
  const everyday = ov.everyday != null ? ov.everyday : ctx.everyday.monthly;
  const ev: CashEvent[] = ctx.events.filter((e) => e.date <= end).map((e) => ({
    ...e, amount: Math.round(e.amount * (e.isPay ? payScale : e.kind === 'saving' ? saveScale : 1)),
  }));
  for (const f of extra) if (f.date <= end) ev.push({ date: f.date < today ? today : f.date, amount: -f.amount, kind: 'purchase', label: f.label, period: monthOf(f.date < today ? today : f.date) });

  // Day-to-day spending, spread evenly: this month only what's left of the usual amount.
  const thisMonth = monthOf(today);
  const daily = new Map<string, number>();
  for (let m = thisMonth; m <= monthOf(end); m = addMonths(m, 1)) {
    const first = m === thisMonth ? today : `${m}-01`;
    const days = daysBetween(first, monthEnd(m)) + 1;
    const total = m === thisMonth ? Math.max(0, everyday - ctx.everyday.spentThisMonth) : everyday;
    if (!total) continue;
    const per = Math.floor(total / days);
    let odd = total - per * days;
    for (let k = 0; k < days; k++) {
      const d = addDays(first, k);
      if (d > end) break;
      daily.set(d, per + (odd-- > 0 ? 1 : 0));
    }
  }

  // Cards: spending and bills charged to a card leave your account on the card's due dates, not the day you spend.
  const shares = ctx.everyday.cardShare ?? {};
  const cashShare = Math.max(0, 1 - Object.values(shares).reduce((s, x) => s + x, 0));
  const cardEvents: CashEvent[] = [];
  for (const c of ctx.cards) {
    const f = shares[String(c.accountId)] ?? 0;
    const charges = new Map<string, number>();
    if (f > 0) for (const [d, v] of daily) charges.set(d, Math.round(v * f));
    for (const e of ev) if (e.cardId === c.accountId) charges.set(e.date, (charges.get(e.date) ?? 0) - e.amount);
    for (const x of cardBaseline(c, today, end, charges)) cardEvents.push({ date: x.date, amount: -x.amount, kind: 'card', label: `${c.name} payment`, period: monthOf(x.date) });
  }
  const cash = (e: CashEvent) => e.cardId == null;
  const byDate = new Map<string, CashEvent[]>();
  for (const e of [...ev.filter(cash), ...cardEvents]) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  const days: Forecast['days'] = [];
  let bal = start;
  let lowest = { balance: start, date: today };
  let lowestOn: string[] = [];
  for (let d = today; d <= end; d = addDays(d, 1)) {
    const todays = byDate.get(d) ?? [];
    bal += todays.reduce((s, e) => s + e.amount, 0) - Math.round((daily.get(d) ?? 0) * cashShare);
    days.push({ date: d, balance: bal });
    if (bal < lowest.balance) { lowest = { balance: bal, date: d }; lowestOn = todays.filter((e) => e.amount < 0).map((e) => e.label); }
  }

  // Calendar months (income by the month it counts towards, as on This month).
  const months: MonthRow[] = [];
  let running = start;
  for (let m = thisMonth; m <= monthOf(end); m = addMonths(m, 1)) {
    // Income and saving count towards the month they're for (pay on the 28th funds next month, and so does saving from it).
    const inM = ev.filter((e) => (e.kind === 'income' || e.kind === 'saving' ? e.period === m : monthOf(e.date) === m));
    const sumKind = (k: CashEvent['kind']) => -(k === 'card' ? cardEvents.filter((e) => monthOf(e.date) === m) : inM.filter((e) => e.kind === k)).reduce((s, e) => s + e.amount, 0);
    // This month: the same figures as the This month card (what's happened plus what's still to come).
    const cur = m === thisMonth ? ctx.thisMonth : null;
    const income = cur ? Math.round(cur.income * (ov.pay != null && ctx.pay.amount > 0 ? payScale : 1)) : inM.filter((e) => e.kind === 'income').reduce((s, e) => s + e.amount, 0);
    const spend = [...daily.entries()].filter(([d]) => monthOf(d) === m).reduce((s, [, v]) => s + v, 0) + (m === thisMonth ? ctx.everyday.spentThisMonth : 0);
    const row: MonthRow = {
      month: m, start: running, income, bills: cur ? cur.bills : sumKind('bill'), debts: cur ? cur.debts : sumKind('debt'),
      saving: cur ? Math.round(cur.saving * saveScale) : sumKind('saving'), everyday: spend,
      purchase: sumKind('purchase'), cards: sumKind('card'), end: 0,
    };
    // The month's cash movement (by actual date) for the ending balance.
    const lastDay = days.filter((x) => monthOf(x.date) === m).pop();
    row.end = lastDay ? lastDay.balance : running;
    running = row.end;
    months.push(row);
  }
  return { start, days, months, lowest, lowestOn };
}


// ---------------------------------------------------------------------------
// The answer

export interface Assessment {
  level: Level;
  /** The answer in one line: "Yes, you can pay for it outright". */
  title: string;
  /** Why, with the figures behind it. */
  reasons: string[];
  /** What would make it work, when it doesn't. */
  adjustments: string[];
  /** With savings: how much to move into your current account first, from where, and by when. */
  move: { amount: number; by: string; from: { name: string; amount: number }[] } | null;
  /** The lowest your current account gets, with and without the purchase. */
  lowest: { balance: number; date: string };
  without: { balance: number; date: string };
}

const gbp = (p: number) => `£${(Math.abs(p) / 100).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
/** −£140 / £60 */
const signed = (p: number) => `${p < 0 ? '−' : ''}${gbp(p)}`;
/** 29 Nov 2026 */
export const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Money already saved for this purchase: a goal (not the emergency fund) whose name matches it. */
export function savedFor(name: string, goals: Context['savings']['goals']) {
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const n = norm(name);
  if (n.length < 3) return null;
  return goals.find((g) => {
    const gn = norm(g.name);
    return !g.isEmergency && gn.length >= 3 && (gn.includes(n) || n.includes(gn));
  }) ?? null;
}

/** Interest and fees on top of the price. */
const extraCost = (b: Built) => b.totalInterest + b.totalFees;

/** Where a shortfall could come from: money saved for this first, then spare savings. Never the emergency fund. */
export interface Sources { goal: { name: string; amount: number } | null; spare: { name: string; amount: number }[]; emergency: number }

/** Whole pounds, so an amount to move is easy to type into a banking app. */
const upToPound = (p: number) => Math.ceil(Math.max(0, p) / 100) * 100;

/** How much your current account would need topping up, once, to stay at the buffer or more. */
export const shortfall = (f: Forecast, buffer: number) => upToPound(buffer - f.lowest.balance);

/** Take an amount from a list of places in order; what's left over if they don't cover it. */
function takeFrom(places: { name: string; amount: number }[], amount: number) {
  const take: { name: string; amount: number }[] = [];
  let left = amount;
  for (const pl of places) {
    if (left <= 0) break;
    const n = Math.min(left, pl.amount);
    if (n > 0) { take.push({ name: pl.name, amount: n }); left -= n; }
  }
  return { take, left };
}

/** Spare savings after covering a shortfall that's there anyway. */
export function spareAfter(src: Sources, anyway: number): Sources {
  let used = anyway;
  const spare = src.spare.map((a) => { const n = Math.min(used, a.amount); used -= n; return { ...a, amount: a.amount - n }; }).filter((a) => a.amount > 0);
  return { ...src, spare };
}

/**
 * The answer for one way to pay, judged on what the purchase changes: the extra top-up it needs on top of
 * any shortfall that's there anyway (that one is shown once for the whole page, not blamed on the purchase).
 */
export function assess(b: Built, withP: Forecast, without: Forecast, buffer: number, src: Sources): Assessment {
  const lowest = withP.lowest, base = without.lowest;
  const out = { lowest, without: base, move: null, adjustments: [] as string[] };
  if (b.blockers.length) return { ...out, level: 'no', title: 'Not like this', reasons: [...b.blockers] };

  const outright = b.kind === 'outright', save = b.kind === 'save';
  const reasons: string[] = [];
  const adjustments: string[] = [];
  const added = shortfall(withP, buffer) - shortfall(without, buffer);
  const anyway = shortfall(without, buffer) > 0;
  // With a shortfall there anyway (shown once above the options), figures are what the purchase adds to it.
  const below = anyway ? ', lower than it would without the purchase' : buffer > 0 ? `, below the ${gbp(buffer)} you want to keep` : '';
  let level: Level;
  let title: string;
  let move: Assessment['move'] = null;
  if (added <= 0) {
    level = 'yes';
    const savedAll = !!src.goal && src.goal.amount >= b.totalPayable - extraCost(b);
    title = outright ? 'Yes, you can pay for it outright' : save ? (savedAll ? "Yes, you've already saved for it" : `Yes, you can save for it by ${dayName(b.lastDate ?? withP.days[0].date)}`) : 'Yes, you can manage these payments';
    reasons.push(anyway ? 'It doesn\'t make the shortfall above any bigger.'
      : lowest.balance === base.balance ? `Your current account's lowest point stays at ${signed(lowest.balance)}, on ${dayName(lowest.date)}.`
      : `Your current account's lowest point would be ${signed(lowest.balance)} on ${dayName(lowest.date)}, instead of ${signed(base.balance)}.`);
    if (src.goal) {
      const all = savedAll;
      reasons.push(outright ? `You've already saved ${gbp(src.goal.amount)} for it in your ${src.goal.name} goal. Move that across and your current account hardly changes.`
        : save ? `You've already saved ${gbp(src.goal.amount)} for it in your ${src.goal.name} goal${all ? ', so there\'s nothing left to save' : ''}.`
        : `You've already saved ${gbp(src.goal.amount)} for it in your ${src.goal.name} goal${all ? ', so you can pay outright from that instead' : ''}.`);
    }
  } else {
    const places = [src.goal && { name: `your ${src.goal.name} goal`, amount: src.goal.amount }, ...src.spare].filter((x): x is { name: string; amount: number } => !!x);
    const { take, left } = takeFrom(places, added);
    const firstShort = withP.days.find((d) => d.balance < buffer && d.balance < (without.days.find((x) => x.date === d.date)?.balance ?? Infinity))?.date ?? lowest.date;
    if (left <= 0) {
      level = 'with_savings';
      title = `Yes, if you move ${gbp(added)} from savings first`;
      move = { amount: added, by: firstShort, from: take };
      reasons.push(`Without that, your current account would go to ${signed(lowest.balance)} on ${dayName(lowest.date)}${below}.`);
    } else {
      level = 'no';
      title = outright ? 'Not right now' : save ? `Not at ${gbp(b.regularPayment ?? 0)} a month` : 'Not with these payments';
      reasons.push(`Your current account would go to ${signed(lowest.balance)} on ${dayName(lowest.date)}${below}.`);
      const have = added - left;
      reasons.push(have > 0
        ? `Your spare savings${src.goal ? ' and the money saved for it' : ''} come to ${gbp(have)}, ${gbp(left)} short of covering that.`
        : 'You have no spare savings to cover that.');
      if (src.emergency >= left) reasons.push(`Only your emergency fund could cover ${have > 0 ? 'the rest' : 'it'}, and Coil never counts on that.`);
      adjustments.push(outright ? 'Compare the other ways to spread the cost.' : save ? 'Save less each month, for longer.' : 'Try more payments, a later start, or saving first.');
    }
  }
  const extra = extraCost(b);
  if (extra > 0) reasons.push(`It costs ${gbp(extra)} more than the price, in ${b.totalInterest && b.totalFees ? 'interest and fees' : b.totalInterest ? 'interest' : 'fees'}.`);
  return { level, title, reasons, adjustments, move, lowest, without: base };
}

/** January, or January 2028 when it isn't this year. */
const monthName = (m: string, today: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', ...(m.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }), timeZone: 'UTC' });

/**
 * Free to spend in a month, as Overview counts it: this month the Overview figure, and a later month what it
 * would show on the 1st (pay, less bills, saving and loan repayments). Everyday spending comes out of it.
 */
export function freeIn(ctx: Pick<Context, 'today' | 'freeToSpend'>, without: Forecast, month: string): number | null {
  if (month === monthOf(ctx.today)) return ctx.freeToSpend;
  const r = without.months.find((x) => x.month === month);
  return r ? r.income - r.bills - r.debts - r.saving : null;
}

/** £22, £7.34: pence when there are any. */
const exact = (p: number) => `£${(Math.abs(p) / 100).toLocaleString('en-GB', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * Paying for something out of what's free to spend is a yes: it comes out of your everyday spending, which the
 * forecast already counts. Paying outright, the price fits in this month's Free to spend (the Overview figure).
 * Paying in instalments (Pay in 3, 0% or finance), each month's payments fit in what's free that month. A
 * shortfall that's there anyway is shown on its own above the options; it doesn't turn a small purchase into
 * a no. A buffer you set is still checked day by day.
 */
export function fitsFreeToSpend(ctx: Pick<Context, 'today' | 'freeToSpend' | 'budgetLeft' | 'everyday'>, p: Purchase, b: Built, withP: Forecast, without: Forecast, buffer: number): Assessment | null {
  // An amount you've asked to keep in your account is checked day by day, as before.
  if (buffer > 0 || b.blockers.length || !b.flows.length) return null;
  const plan = b.kind === 'bnpl' || b.kind === 'instalments' || b.kind === 'finance';
  if (b.kind !== 'outright' && !plan) return null;
  const byMonth = new Map<string, number>();
  for (const f of b.flows) { const m = monthOf(f.date < ctx.today ? ctx.today : f.date); byMonth.set(m, (byMonth.get(m) ?? 0) + f.amount); }
  const months = [...byMonth].map(([month, paid]) => ({ month, paid, free: freeIn(ctx, without, month) }));
  if (months.some((m) => m.free == null || m.paid > m.free)) return null;
  const out = { level: 'yes' as const, adjustments: [], move: null, lowest: withP.lowest, without: without.lowest };
  const thisMonth = monthOf(ctx.today);
  const label = (m: { month: string }) => (m.month === thisMonth ? 'this month' : `in ${monthName(m.month, ctx.today)}`);
  // Budget money a month still needs: this month what's unspent in your budgets, later months your budgets in full.
  const needs = (m: { month: string }) => (m.month === thisMonth ? ctx.budgetLeft : ctx.everyday.budgeted);
  const tightest = months.reduce((a, m) => (m.free! - m.paid - needs(m) < a.free! - a.paid - needs(a) ? m : a));
  const left = tightest.free! - tightest.paid;
  const squeeze = left < needs(tightest)
    ? `That leaves ${gbp(left)} ${label(tightest)}, less than the ${gbp(needs(tightest))} ${tightest.month === thisMonth ? 'still in' : 'of'} your budgets, so you'd spend less elsewhere.`
    : null;
  if (!plan) {
    if (months.length > 1 || tightest.month !== thisMonth) return null;
    return { ...out, title: 'Yes, it fits in what you have free to spend',
      reasons: [`${exact(tightest.paid)} comes out of the ${gbp(tightest.free!)} you have free to spend this month${squeeze ? '.' : `, leaving ${gbp(left)}.`}`, ...(squeeze ? [squeeze] : [])] };
  }
  const reasons = [months.length === 1
    ? `${exact(tightest.paid)} comes out of the ${gbp(tightest.free!)} you have free to spend ${label(tightest)}.`
    : `Each payment fits in what you have free to spend that month. The tightest is ${label(tightest)}: ${exact(tightest.paid)} of ${gbp(tightest.free!)}.`];
  if (squeeze) reasons.push(squeeze);
  const extra = extraCost(b);
  if (extra > 0) reasons.push(`It costs ${gbp(extra)} more than the price, in ${b.totalInterest && b.totalFees ? 'interest and fees' : b.totalInterest ? 'interest' : 'fees'}.`);
  return { ...out, title: 'Yes, the payments fit in what you have free to spend', reasons };
}

// ---------------------------------------------------------------------------
// Everything together

export interface OptionResult extends Built {
  assessment: Assessment;
  forecast: Forecast;
}

export interface SimResult {
  purchase: Purchase;
  pool: Pool;
  buffer: number;
  baseline: Forecast;
  options: OptionResult[];
  best: { id: string; why: string } | null;
  /** The first day you could pay outright and stay above your buffer from then on, if any in the next year. */
  earliest: string | null;
  /** Money saved for this purchase in a goal, if there is one. */
  savedFor: { name: string; amount: number } | null;
  /** A shortfall that's there without the purchase: how much to move into your current account anyway, by when, and from where. */
  anyway: { amount: number; balance: number; date: string; from: { name: string; amount: number }[]; covered: boolean } | null;
  assumptions: { label: string; value: string; changed: boolean }[];
  missing: Missing[];
}

const LEVEL_RANK: Record<Level, number> = { yes: 0, with_savings: 1, no: 2 };

export function simulate(ctx: Context, input: SimInput): SimResult {
  const ov = input.overrides ?? {};
  const p = input.purchase;
  // Your saved Keep at least (set on Unallocated) unless this simulation changes it.
  const buffer = Math.max(0, ov.buffer ?? ctx.keepAtLeast ?? 0);
  const pl = pool(ctx);
  const firstPayday = ctx.events.find((e) => e.isPay && e.date >= ctx.today)?.date ?? null;
  const built = input.options.map((o) => buildOption(ctx, p, o, firstPayday ? addDays(firstPayday, 1) : null));
  // One horizon for everyone, so the options compare fairly: a year, or longer for a longer plan.
  const lastDates = built.map((b) => b.lastDate).filter((d): d is string => !!d);
  const latest = [addMonthsToDate(ctx.today, 12), p.date, ...lastDates].sort().pop()!;
  const end = [monthEnd(monthOf(latest)), ctx.end].sort()[0];

  const goal = savedFor(p.name, ctx.savings.goals);
  const src: Sources = {
    goal: goal ? { name: goal.name, amount: Math.min(goal.saved, p.price) } : null,
    spare: ctx.savings.spare,
    emergency: ctx.accounts.reduce((s, a) => s + a.emergency, 0),
  };
  const baseline = forecast(ctx, pl.start, end, [], ov);
  const need = shortfall(baseline, buffer);
  const cover = takeFrom(src.spare, need);
  const anyway = need > 0 ? { amount: need, balance: baseline.lowest.balance, date: baseline.lowest.date, from: cover.take, covered: cover.left <= 0 } : null;
  const left = spareAfter(src, need);
  const options: OptionResult[] = built.map((b) => {
    const f = forecast(ctx, pl.start, end, b.flows, ov);
    return { ...b, assessment: fitsFreeToSpend(ctx, p, b, f, baseline, buffer) ?? assess(b, f, baseline, buffer, left), forecast: f };
  });

  // The first day buying outright adds no shortfall: from that day on, the balance without it stays a price
  // above the buffer (or above its lowest point, if that's below the buffer anyway).
  let earliest: string | null = null;
  let floor = Infinity;
  const enough = Math.min(buffer, baseline.lowest.balance);
  for (let i = baseline.days.length - 1; i >= 0; i--) {
    const d = baseline.days[i];
    floor = Math.min(floor, d.balance);
    if (d.date >= p.date && floor - p.price >= enough) earliest = d.date;
    else if (d.date >= p.date && earliest) break;
  }
  if (earliest === p.date) earliest = null;
  for (const o of options) {
    if (o.kind !== 'outright' || !earliest || o.assessment.level === 'yes') continue;
    o.assessment.adjustments.unshift(o.assessment.level === 'no'
      ? `Wait until ${dayName(earliest)}: from then your current account can take it.`
      : `Or wait until ${dayName(earliest)}, when your current account can take it without savings.`);
  }

  // Best: the clearest yes, then the lowest cost, then the most left at the lowest point.
  let best: SimResult['best'] = null;
  const ranked = options.filter((o) => o.assessment.level !== 'no')
    .sort((a, b) => LEVEL_RANK[a.assessment.level] - LEVEL_RANK[b.assessment.level] || a.totalPayable - b.totalPayable || b.assessment.lowest.balance - a.assessment.lowest.balance);
  if (ranked.length && options.length > 1) {
    const o = ranked[0];
    const extra = o.totalInterest + o.totalFees;
    best = { id: o.id, why: `${extra ? `costs ${gbp(extra)} extra` : 'costs nothing extra'}${o.assessment.level === 'with_savings' ? `, with ${gbp(o.assessment.move!.amount)} from savings` : ''}` };
  }

  const cardShare = Math.round(Object.values(ctx.everyday.cardShare).reduce((s, x) => s + x, 0) * 100);
  const spare = ctx.savings.spare.reduce((s, a) => s + a.amount, 0);
  const assumptions: SimResult['assumptions'] = [
    { label: 'Available money today', value: `${gbp(pl.start)} in ${pl.accounts.map((a) => a.name).join(', ') || 'no current account'}`, changed: false },
    { label: 'Your pay', value: ctx.pay.amount || ov.pay ? `${gbp(ov.pay ?? ctx.pay.amount)} each payday${ctx.pay.name ? ` (${ctx.pay.name})` : ''}` : 'Not set up', changed: ov.pay != null },
    { label: 'Day-to-day spending', value: `${gbp(ov.everyday ?? ctx.everyday.monthly)} a month${ov.everyday != null ? ''
      : ctx.everyday.budgeted ? `: your budgets (${gbp(ctx.everyday.budgeted)}), and your average over the last ${ctx.everyday.months || 0} months for everything they don't cover`
      : `, your average over the last ${ctx.everyday.months || 0} months`}`, changed: ov.everyday != null },
    { label: 'Regular saving and investing', value: `${gbp(ov.saving ?? ctx.savingPerMonth)} a month, including goals' monthly amounts`, changed: ov.saving != null },
    { label: 'Keep at least', value: buffer ? `Your current account stays at ${gbp(buffer)} or more` : 'Your current account stays at £0 or more', changed: ov.buffer != null },
    { label: 'Savings', value: spare ? `${gbp(spare)} spare in ${ctx.savings.spare.map((a) => a.name).join(', ')} can cover a shortfall. Your emergency fund and goals are left alone, unless a goal is for this purchase.` : 'No spare savings: your emergency fund and goals are left alone, unless a goal is for this purchase.', changed: false },
    { label: 'Bills and subscriptions', value: 'Your share, on their due dates', changed: false },
    { label: 'Credit cards', value: `${cardShare}% of day-to-day spending goes on cards, and leaves your account when you pay each card off on its due date, including what you owe today`, changed: false },
    { label: 'Interest', value: 'APR turned into a rate per payment: (1 + APR) ^ (1 / payments a year) − 1', changed: false },
  ];
  return { purchase: p, pool: pl, buffer, baseline, options, best, earliest, savedFor: src.goal, anyway, assumptions, missing: ctx.missing };
}
