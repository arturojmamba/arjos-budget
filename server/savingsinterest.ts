/**
 * Interest against the Personal Savings Allowance: how much interest you've earned outside
 * ISAs and pensions this tax year (6 April to 5 April), against the tax-free amount your tax
 * band allows: £1,000 at basic rate, £500 at higher rate, nothing at additional rate.
 *
 * Interest is income in a category called "Interest" (or under one). Interest in an ISA,
 * Lifetime ISA or pension is tax-free and doesn't count.
 */
import { type DB, getSetting, setSetting } from './db.ts';
import { ValidationError } from './money.ts';
import { daysBetween, todayIso } from './dates.ts';
import { taxYear } from './investments.ts';

export type TaxBand = 'basic' | 'higher' | 'additional';
export const PSA: Record<TaxBand, number> = { basic: 100000, higher: 50000, additional: 0 };
const KEY = 'tax_band';

export function savingsInterest(db: DB, today = todayIso()) {
  const ty = taxYear(today);
  const stored = getSetting(db, KEY, 'basic');
  const band: TaxBand = stored in PSA ? stored as TaxBand : 'basic';
  const allowance = PSA[band];
  const accounts = db.prepare(
    `SELECT a.id, a.name, a.colour, SUM(p.amount) AS amount, COUNT(*) AS payments
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id
     JOIN categories c ON c.id = p.category_id LEFT JOIN categories par ON par.id = c.parent_id
     WHERE t.kind = 'income' AND t.date BETWEEN ? AND ?
       AND (c.name LIKE '%interest%' OR IFNULL(par.name, '') LIKE '%interest%')
       AND IFNULL(a.wrapper, '') NOT IN ('isa', 'lisa', 'sipp')
     GROUP BY a.id HAVING SUM(p.amount) > 0 ORDER BY amount DESC`,
  ).all(ty.start, today < ty.end ? today : ty.end) as { id: number; name: string; colour: string; amount: number; payments: number }[];
  const earned = accounts.reduce((s, a) => s + a.amount, 0);

  // At this rate by 5 April: only once there's two months to go on, or it's guesswork.
  const elapsed = daysBetween(ty.start, today) + 1;
  const yearDays = daysBetween(ty.start, ty.end) + 1;
  const projected = elapsed >= 60 && elapsed < yearDays ? Math.round((earned / elapsed) * yearDays) : null;

  return {
    taxYear: ty.label, start: ty.start, end: ty.end, band, allowance, earned,
    remaining: allowance - earned, projected, accounts,
  };
}

export function setTaxBand(db: DB, band: string) {
  if (!(band in PSA)) throw new ValidationError('Choose basic, higher or additional rate');
  setSetting(db, KEY, band);
}
