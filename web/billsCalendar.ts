import { addMonths } from '../server/dates.ts';

/**
 * Bills and income: one month drives both the calendar and the list beside it. These are the rules
 * for what that list shows and how the calendar moves, kept apart from the page so they can be tested.
 */

export interface DueLike { dueDate: string; type: string; status: string; expected: number; paidAmount: number | null }

/** What the list shows: one day, the rest of this month, or the whole of another month. */
export type DueMode = 'day' | 'rest' | 'month';

export function dueView<T extends DueLike>(items: T[], o: { month: string; day: string | null; today: string; current: string }): { mode: DueMode; list: T[] } {
  const inMonth = items.filter((i) => i.dueDate.startsWith(o.month));
  if (o.day) return { mode: 'day', list: inMonth.filter((i) => i.dueDate === o.day) };
  // This month: anything due from today, plus anything still unpaid from earlier.
  if (o.month === o.current) return { mode: 'rest', list: inMonth.filter((i) => i.dueDate >= o.today || i.status === 'overdue' || i.status === 'due') };
  return { mode: 'month', list: inMonth };
}

/** Money in and out across a list, using what was paid where it's known. */
export function inOut(list: DueLike[]): { in: number; out: number } {
  let inn = 0, out = 0;
  for (const i of list) {
    const p = i.paidAmount ?? i.expected;
    if (i.type === 'income') inn += p; else out += p;
  }
  return { in: inn, out };
}

const daysIn = (m: string) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };

/**
 * Where a key moves the calendar's focus: arrows by a day or a week, Page Up and Page Down by a month
 * (the same date, or the month's last day if it's shorter). Null for any other key.
 */
export function stepDate(iso: string, key: string): string | null {
  const by = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[key];
  if (by) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + by);
    return d.toISOString().slice(0, 10);
  }
  if (key === 'PageUp' || key === 'PageDown') {
    const m = addMonths(iso.slice(0, 7), key === 'PageUp' ? -1 : 1);
    return `${m}-${String(Math.min(Number(iso.slice(8)), daysIn(m))).padStart(2, '0')}`;
  }
  return null;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Friday 29 January", with the year when it isn't this year's. */
export function longDay(iso: string, today: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const year = iso.slice(0, 4) !== today.slice(0, 4) ? ` ${iso.slice(0, 4)}` : '';
  return `${WEEKDAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}${year}`;
}
