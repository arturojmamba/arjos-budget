/**
 * Cards and debts: how a debt's APR becomes interest, the rate on a date (with a promo rate), and the
 * minimum payment. Debts (statements, minimums, the payoff plan) and Can I afford it? (its card and
 * finance simulations) both use this, so they agree about the same card. See docs/specs/cards.md.
 */

/** A debt's rates, in basis points (2490 = 24.9% APR). */
export interface Rates { apr: number; promoApr: number | null; promoEnd: string | null }

/** The APR charged on a date: the promo rate until it ends, then the standard rate. */
export function rateOn(r: Rates, date: string): number {
  return r.promoApr != null && r.promoEnd && date < r.promoEnd ? r.promoApr : r.apr;
}

/**
 * Interest a month (see GLOSSARY.md), or per payment for weekly and fortnightly ones: the APR compounded
 * the way UK lenders state it, (1 + APR)^(1/n) − 1. 24.9% APR is 1.87% a month, not 2.08%.
 */
export function interestRate(aprBp: number, perYear = 12): number {
  return aprBp > 0 ? Math.pow(1 + aprBp / 10000, 1 / perYear) - 1 : 0;
}

/** Interest on a balance for one month (or one payment period), in pence. */
export function interestOn(balance: number, aprBp: number, perYear = 12): number {
  return balance > 0 ? Math.round(balance * interestRate(aprBp, perYear)) : 0;
}

/** How a debt's minimum payment is worked out. */
export interface MinimumRule {
  minType: 'fixed' | 'card';
  minFixed: number;
  /** Cards: % of the balance, in basis points (100 = 1%). */
  minPercent: number;
  minFloor: number;
  frequency: 'weekly' | 'fortnightly' | 'four_weekly' | 'monthly';
}

const PER_MONTH: Record<MinimumRule['frequency'], number> = { weekly: 52 / 12, fortnightly: 26 / 12, four_weekly: 13 / 12, monthly: 1 };

/**
 * The minimum due on a balance, after this month's interest was added. Cards: the greater of the floor or
 * a % of the balance plus the interest. Fixed: the payment as a monthly amount. Never more than the balance.
 */
export function minimumDue(rule: MinimumRule, balance: number, interest: number): number {
  if (balance <= 0) return 0;
  const due = rule.minType === 'card'
    ? Math.max(rule.minFloor, Math.round(((balance - interest) * rule.minPercent) / 10000) + interest)
    : Math.round(rule.minFixed * PER_MONTH[rule.frequency]);
  return Math.min(due, balance);
}
