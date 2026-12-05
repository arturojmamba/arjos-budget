import { monthLabel, shortDate } from './format.ts';

/** Date ranges shared by the Reports tabs. */
export interface Range { from: string; to: string }
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export function monthEnd(m: string) { const [y, mo] = m.split('-').map(Number); return iso(new Date(Date.UTC(y, mo, 0))); }
export function shiftMonth(m: string, n: number) { const [y, mo] = m.split('-').map(Number); return iso(new Date(Date.UTC(y, mo - 1 + n, 1))).slice(0, 7); }
/** The last n months, this one included. */
export function lastMonths(today: string, n: number): Range { const m = today.slice(0, 7); return { from: `${shiftMonth(m, -(n - 1))}-01`, to: monthEnd(m) }; }
export const shortMonth = (m: string) => monthLabel(m, true).split(' ')[0];
export const rangeText = (r: Range) => `${shortDate(r.from)} – ${shortDate(r.to)}`;
