/**
 * Balance check-ins: every balance is worked out from one you confirmed on a date, plus the
 * transactions since. A missed or doubled transaction quietly throws it off, so once a month we ask
 * whether each account's balance still matches the bank. Accounts whose imports carry a balance
 * column re-confirm themselves, so they only come up when imports stop.
 */
import { type DB, getSetting, setSetting } from './db.ts';
import { addDays, daysBetween, todayIso } from './dates.ts';
import { ValidationError, assertPence } from './money.ts';
import { listAccounts } from './queries.ts';
import { updateAccount } from './admin.ts';

/** Ask once a balance hasn't been confirmed for this many days. */
export const CHECKIN_DAYS = 30;
/** "Not now" asks again after this many days. */
export const SNOOZE_DAYS = 7;
const SNOOZE_KEY = 'checkin_snooze';

function snoozes(db: DB): Record<string, string> {
  try { return JSON.parse(getSetting(db, SNOOZE_KEY, '{}')); } catch { return {}; }
}

export interface Checkin {
  id: number;
  name: string;
  type: string;
  colour: string;
  isLiability: boolean;
  confirmedOn: string;
  days: number;
  /** What Coil thinks the balance is today (liabilities negative). */
  balance: number;
}

/** Accounts whose balance is due a check. Investments (valued or synced) and synced accounts are left out. */
export function balanceCheckins(db: DB, today = todayIso()): Checkin[] {
  const snoozed = snoozes(db);
  const cutoff = addDays(today, -CHECKIN_DAYS);
  return listAccounts(db, { asOf: today })
    .filter((a) => a.type !== 'investment' && !a.syncProvider && a.anchorDate <= cutoff)
    // An empty account nobody uses isn't worth asking about.
    .filter((a) => a.transactionCount > 0 || a.balance !== 0)
    .filter((a) => !(snoozed[a.id] && snoozed[a.id] > today))
    .map((a) => ({ id: a.id, name: a.name, type: a.type, colour: a.colour, isLiability: a.isLiability, confirmedOn: a.anchorDate, days: daysBetween(a.anchorDate, today), balance: a.balance }))
    .sort((x, y) => y.days - x.days || x.name.localeCompare(y.name));
}

/** Confirm the balance as of today: the one Coil shows, or the one the bank shows if it differs. */
export function confirmBalance(db: DB, id: number, body: { balance?: unknown }, today = todayIso()) {
  const acc = listAccounts(db, { asOf: today, includeArchived: true }).find((a) => a.id === id);
  if (!acc) throw new ValidationError('Account not found');
  if (acc.type === 'investment') throw new ValidationError('Investments are valued, not confirmed');
  const balance = body.balance === undefined || body.balance === null ? acc.balance : assertPence(body.balance, 'Balance');
  updateAccount(db, id, { balance, balanceDate: today });
  clearSnooze(db, id);
  return { balance, difference: balance - acc.balance };
}

export function snoozeCheckin(db: DB, id: number, today = todayIso()) {
  const s = snoozes(db);
  s[id] = addDays(today, SNOOZE_DAYS);
  setSetting(db, SNOOZE_KEY, JSON.stringify(s));
}

function clearSnooze(db: DB, id: number) {
  const s = snoozes(db);
  if (!(id in s)) return;
  delete s[id];
  setSetting(db, SNOOZE_KEY, JSON.stringify(s));
}
