/**
 * Investment accounts (your Trading 212 Stocks & Shares ISA).
 *
 * - Money you pay in is a transfer (not spending), so the ledger balance of
 *   the account is what you've contributed.
 * - Valuations record what it's worth on a date. The difference is market
 *   growth, which is never counted as income or spending.
 * - Valuations come from Trading 212 (read-only API) or are typed in.
 */
import { type DB } from './db.ts';
import { ValidationError, assertPence, parseMoney } from './money.ts';
import { isIsoDate, todayIso } from './dates.ts';
import { contributions } from './contributions.ts';

/** Overall annual ISA allowance (all ISA types combined). */
export const ISA_ALLOWANCE = 2_000_000;

export function setValuation(db: DB, accountId: number, date: string, value: number, source = 'manual', details?: unknown) {
  const acc = db.prepare('SELECT type FROM accounts WHERE id = ?').get(accountId) as { type: string } | undefined;
  if (!acc) throw new ValidationError('Account not found');
  if (acc.type !== 'investment') throw new ValidationError('Valuations are only for investment accounts');
  if (!isIsoDate(date)) throw new ValidationError('Invalid date');
  if (date > todayIso()) throw new ValidationError('Valuation date cannot be in the future');
  assertPence(value, 'Value');
  if (value < 0) throw new ValidationError('Value cannot be negative');
  db.prepare(
    `INSERT INTO valuations (account_id, date, value, source, details) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account_id, date) DO UPDATE SET value = excluded.value, source = excluded.source, details = excluded.details, created_at = datetime('now')`,
  ).run(accountId, date, value, source, details === undefined ? null : JSON.stringify(details));
}

export function deleteValuation(db: DB, accountId: number, date: string) {
  db.prepare('DELETE FROM valuations WHERE account_id = ? AND date = ?').run(accountId, date);
}

/** Value and money put in over time, for the chart. */
export function investmentHistory(db: DB, accountId: number) {
  const vals = db.prepare('SELECT date, value, source, details FROM valuations WHERE account_id = ? ORDER BY date').all(accountId) as any[];
  const c = contributions(db, accountId);
  return vals.map((v) => ({
    date: v.date,
    value: v.value,
    contributed: c.putIn(v.date),
    source: v.source,
    details: v.details ? JSON.parse(v.details) : null,
  }));
}

// ---------------------------------------------------------------------------
// Trading 212 (read-only)

export interface T212Config { key: string; secret: string; baseUrl: string }

export function trading212Config(env = process.env): T212Config | null {
  const key = env.T212_API_KEY?.trim();
  const secret = env.T212_API_SECRET?.trim();
  if (!key || !secret) return null;
  const baseUrl = env.T212_ENV === 'demo' ? 'https://demo.trading212.com/api/v0' : 'https://live.trading212.com/api/v0';
  return { key, secret, baseUrl };
}

/** Reads Trading 212's account summary into a valuation. The full sync (t212.ts) uses it. */
export function parseSummary(body: any): { value: number; details: Record<string, number | string | null> } | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Trading 212 sent an unexpected response.' };
  if (body.currency && body.currency !== 'GBP') return { error: `This Trading 212 account is in ${body.currency}. Coil only supports GBP.` };
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? parseMoney(v) : null);
  const investments = n(body.investments?.currentValue);
  const cashParts = [body.cash?.availableToTrade, body.cash?.inPies, body.cash?.reservedForOrders].map(n);
  let value: number | null = null;
  // Account value = investments + all cash (free, in pies, reserved). Fall back to totalValue.
  if (investments !== null && cashParts.every((c) => c !== null)) value = investments + cashParts.reduce((s, c) => s! + c!, 0)!;
  else value = n(body.totalValue);
  if (value === null) return { error: 'Trading 212 response did not include an account value.' };
  return {
    value,
    details: {
      investments,
      cash: cashParts.every((c) => c !== null) ? cashParts.reduce((s, c) => s! + c!, 0) : null,
      freeCash: cashParts[0],
      cashInPies: cashParts[1],
      cashReserved: cashParts[2],
      totalCost: n(body.investments?.totalCost),
      unrealisedProfitLoss: n(body.investments?.unrealizedProfitLoss),
      realisedProfitLoss: n(body.investments?.realizedProfitLoss),
      totalValue: n(body.totalValue),
      currency: body.currency ?? null,
    },
  };
}

/** Accounts set to sync with Trading 212. */
export function syncedAccounts(db: DB): number[] {
  return (db.prepare("SELECT id FROM accounts WHERE sync_provider = 'trading212' AND archived = 0").all() as { id: number }[]).map((r) => r.id);
}
