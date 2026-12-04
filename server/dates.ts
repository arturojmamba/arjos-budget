/** Dates are stored as ISO "YYYY-MM-DD" strings (local calendar dates, no time zone). */

export function isIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** A month's date on day `day`, kept inside short months (day 31 in February is the 28th or 29th). */
export function onDay(month: string, day: number): string {
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, '0')}`;
}

/** The same day n months later, kept inside short months (31 Jan + 1 month = 28/29 Feb). */
export function addMonthsToDate(date: string, n: number, day = Number(date.slice(8, 10))): string {
  return onDay(addMonths(monthOf(date), n), day);
}

/** The next date on a day of the month, on or after `from`. */
export function nextOnDay(from: string, day: number): string {
  const here = onDay(monthOf(from), day);
  return here >= from ? here : addMonthsToDate(here, 1, day);
}

/** The last date on a day of the month, strictly before `before`. */
export function prevOnDay(before: string, day: number): string {
  const here = onDay(monthOf(before), day);
  return here < before ? here : addMonthsToDate(here, -1, day);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  const ta = Date.parse(a + 'T00:00:00Z');
  const tb = Date.parse(b + 'T00:00:00Z');
  return Math.round((tb - ta) / 86_400_000);
}

export function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Parse common bank date formats into ISO. UK banks use day-first. */
export function parseBankDate(input: string, format: 'DMY' | 'YMD' | 'MDY' = 'DMY'): string | null {
  const s = input.trim();
  if (isIsoDate(s.slice(0, 10)) && /^\d{4}-/.test(s)) return s.slice(0, 10);
  const months: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  // "05 Nov 2026" / "5-Nov-26"
  let m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3})[A-Za-z]*[\s\-\/](\d{2,4})/);
  if (m) {
    const mon = months[m[2].toLowerCase()];
    if (!mon) return null;
    return build(+m[3], mon, +m[1]);
  }
  m = s.match(/^(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{1,4})/);
  if (!m) return null;
  const [a, b, c] = [+m[1], +m[2], +m[3]];
  if (m[1].length === 4) return build(a, b, c);
  if (format === 'MDY') return build(c, a, b);
  return build(c, b, a);

  function build(y: number, mo: number, d: number): string | null {
    if (y < 100) y += 2000;
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isIsoDate(iso) ? iso : null;
  }
}

const UK_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The UK calendar date of a timestamp ("2026-04-05T23:30:00Z" is 6 April in summer time). Plain dates pass through. */
export function ukDate(dateTime: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTime)) return dateTime;
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(dateTime) ? dateTime : `${dateTime}Z`);
  return Number.isNaN(t) ? dateTime.slice(0, 10) : UK_DATE.format(t);
}

/** UK tax year containing a date: 6 April to 5 April (2026-05-10 is in 2026/27). */
export function taxYear(date: string): { start: string; end: string; label: string } {
  const y = Number(date.slice(0, 4));
  const startYear = date >= `${y}-04-06` ? y : y - 1;
  return { start: `${startYear}-04-06`, end: `${startYear + 1}-04-05`, label: `${startYear}/${String(startYear + 1).slice(2)}` };
}
