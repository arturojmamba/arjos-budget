import { monthLabel, shortDate } from './format.ts';

/**
 * Where Transactions shows this import's rows: the account, by the dates on the statement. Dates, not the
 * month filter: that goes by the month a transaction counts in, and a salary paid late in the month counts
 * in the next one. A statement within one month opens that whole calendar month.
 */
export function checkTarget(o: { accountId: number; from: string | null; to: string | null }): { path: string; label: string } {
  const acc = `accountId=${o.accountId}`;
  if (!o.from || !o.to) return { path: `/transactions?${acc}&month=all`, label: 'Check the entries' };
  if (o.from.slice(0, 7) === o.to.slice(0, 7)) {
    const m = o.from.slice(0, 7);
    const [y, mo] = m.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return { path: `/transactions?${acc}&from=${m}-01&to=${m}-${String(last).padStart(2, '0')}`, label: `Check ${monthLabel(m)}` };
  }
  return { path: `/transactions?${acc}&from=${o.from}&to=${o.to}`, label: `Check ${shortDate(o.from)} to ${shortDate(o.to)}` };
}
