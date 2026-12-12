/**
 * Trading 212's CSV export (History › Export), alongside the read-only API sync (docs/specs/t212-csv.md).
 *
 * Rows go into the same history tables the API fills (t212_orders, t212_dividends, t212_cash), so Money put in,
 * ISA allowance, holdings and returns read one record whichever way it arrived. Each row is known by what it
 * is (type, amount, time, ticker, shares), so the same event from a second export or from the API is kept once:
 * importing never doubles anything, and the API's copy replaces a CSV one when both exist.
 *
 * Only deposits, withdrawals and ISA transfers are Money put in. Dividends, interest, sales and currency
 * conversions are returns or movements inside the account, never contributions.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { parseCsv } from './importers/csv.ts';

export type CsvKind = 'deposit' | 'withdrawal' | 'transfer' | 'buy' | 'sell' | 'dividend' | 'interest' | 'fee' | 'conversion' | 'unsupported';
export type RowStatus = 'new' | 'already' | 'synced' | 'ignored' | 'unsupported' | 'error';

export interface CsvRow {
  index: number;
  action: string;
  kind: CsvKind;
  time: string | null;
  ticker: string | null;
  name: string | null;
  shares: number | null;
  /** In pounds, signed as it moves the account's cash: a deposit +, a buy −, a dividend +. */
  amount: number | null;
  status: RowStatus;
  /** Why a row isn't imported, in words. */
  note: string | null;
}

export interface CsvPreview {
  rows: CsvRow[];
  counts: Record<RowStatus, number>;
  /** What importing changes. */
  effect: { putIn: number; dividends: number; interest: number; realised: number; bought: number; sold: number; fees: number };
  from: string | null; to: string | null;
  unsupportedActions: string[];
}

/** The export's header has these, whatever else it has. */
export function isT212Csv(text: string): boolean {
  const head = text.slice(0, 600).toLowerCase();
  return head.includes('action') && head.includes('time') && (head.includes('no. of shares') || head.includes('isin')) && head.includes('total');
}

// Trading 212's action names. Anything else is shown as not imported, by name.
function kindOf(action: string): CsvKind {
  const a = action.trim().toLowerCase();
  if (a === 'deposit') return 'deposit';
  if (a === 'withdrawal') return 'withdrawal';
  if (/^(isa )?transfer( in)?$/.test(a) || a === 'transfer in' || a === 'isa transfer in') return 'transfer';
  if (/^(market|limit|stop|stop limit) buy$/.test(a)) return 'buy';
  if (/^(market|limit|stop|stop limit) sell$/.test(a)) return 'sell';
  if (a.startsWith('dividend')) return 'dividend';
  if (a === 'interest on cash' || a === 'lending interest') return 'interest';
  if (a === 'currency conversion') return 'conversion';
  if (a.includes('fee')) return 'fee';
  return 'unsupported';
}

const UNSUPPORTED_NOTE: Record<string, string> = {
  'card debit': 'Spending on the Trading 212 card. Import the card as its own account instead.',
  'spending cashback': 'Card cashback isn’t part of your investments.',
  'stock split open': 'A stock split changes the number of shares, not your money. The Trading 212 sync shows holdings after it.',
  'stock split close': 'A stock split changes the number of shares, not your money. The Trading 212 sync shows holdings after it.',
  'result adjustment': 'A correction Trading 212 made; Coil can’t tell what it adjusts.',
};

const num = (v: string | undefined) => {
  if (v === undefined) return null;
  const t = v.trim().replace(/,/g, '');
  if (!t || t === 'Not available') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const p = (pounds: number | null) => (pounds === null ? null : Math.round(pounds * 100));

/** "2025-06-02 09:14:03" (UTC, as Trading 212 exports it) → ISO with Z, as the API stores times. */
function isoTime(v: string | undefined): string | null {
  const m = v?.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?/);
  return m ? `${m[1]}T${m[2]}${(m[3] ?? '.000').padEnd(4, '0').slice(0, 4)}Z` : null;
}

interface Parsed extends CsvRow {
  id: string | null; isin: string | null; price: number | null; result: number | null; withholding: number | null;
  charges: number; currency: string | null; depositFee: number;
}

function parse(text: string): Parsed[] {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (!table.length) throw new ValidationError('The file is empty');
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  const c = {
    action: col('action'), time: col('time'), isin: col('isin'), ticker: col('ticker'), name: col('name'), id: col('id'),
    shares: col('no. of shares'), price: col('price / share'), result: col('result'), total: col('total'), currency: col('currency (total)'),
    withholding: col('withholding tax'), stamp: col('stamp duty reserve tax', 'stamp duty'), fx: col('currency conversion fee'),
    fee: col('transaction fee'), finra: col('finra fee'), depositFee: col('deposit fee'), charge: col('charge amount'),
  };
  if (c.action < 0 || c.time < 0 || c.total < 0) throw new ValidationError('This isn’t a Trading 212 export: it needs Action, Time and Total columns');
  return table.slice(1).map((r, index): Parsed => {
    const get = (i: number) => (i >= 0 ? r[i] : undefined);
    const action = (get(c.action) ?? '').trim();
    const kind = kindOf(action);
    const total = num(get(c.total));
    const currency = get(c.currency)?.trim() || null;
    const time = isoTime(get(c.time));
    const fees = [c.stamp, c.fx, c.fee, c.finra].map((i) => Math.abs(num(get(i)) ?? 0)).reduce((a, b) => a + b, 0);
    // Total is unsigned in the export; how it moves the account's cash follows from what it is.
    const sign = kind === 'withdrawal' || kind === 'buy' || kind === 'fee' ? -1 : 1;
    const row: Parsed = {
      index, action, kind, time, ticker: get(c.ticker)?.trim() || null, name: get(c.name)?.trim() || null,
      shares: num(get(c.shares)), amount: total === null ? null : sign * Math.abs(total),
      status: 'new', note: null,
      id: get(c.id)?.trim() || null, isin: get(c.isin)?.trim() || null, price: num(get(c.price)), result: num(get(c.result)),
      withholding: num(get(c.withholding)), charges: fees, currency, depositFee: Math.abs(num(get(c.depositFee)) ?? 0),
    };
    if (!action) { row.status = 'error'; row.note = 'No action'; }
    else if (kind === 'unsupported') { row.status = 'unsupported'; row.note = UNSUPPORTED_NOTE[action.toLowerCase()] ?? `Coil doesn’t import “${action}” rows.`; }
    else if (kind === 'conversion') { row.status = 'ignored'; row.note = 'Changes currency inside the account; nothing is put in or taken out.'; }
    else if (!time) { row.status = 'error'; row.note = 'The time couldn’t be read'; }
    else if (total === null) { row.status = 'error'; row.note = 'No total'; }
    else if (currency && currency !== 'GBP') { row.status = 'error'; row.note = `The total is in ${currency}; Coil reads a pounds (GBP) account.`; }
    else if ((kind === 'buy' || kind === 'sell' || kind === 'dividend') && !row.ticker) { row.status = 'error'; row.note = 'No ticker'; }
    return row;
  });
}

// ── Knowing a row already there ──────────────────────────────────────────────────────────────────

const CASH_TYPE: Partial<Record<CsvKind, string>> = { deposit: 'DEPOSIT', withdrawal: 'WITHDRAW', transfer: 'TRANSFER', fee: 'FEE' };
const near = (col: string) => `ABS(julianday(${col}) - julianday(?)) * 86400 <= 120`;

/** The row already in the history: from the API ('synced') or an earlier CSV ('already'). */
function twin(db: DB, accountId: number, r: Parsed): { source: 'api' | 'csv' } | null {
  let hit: { csv_import_id: number | null } | undefined;
  if (r.kind === 'buy' || r.kind === 'sell') {
    hit = db.prepare(`SELECT csv_import_id FROM t212_orders WHERE account_id = ? AND ticker = ? AND side = ? AND ABS(IFNULL(quantity, 0) - ?) < 0.000001 AND ${near('IFNULL(filled_at, created_at)')}`)
      .get(accountId, r.ticker, r.kind === 'buy' ? 'BUY' : 'SELL', Math.abs(r.shares ?? 0), r.time) as any;
  } else if (r.kind === 'dividend') {
    hit = db.prepare('SELECT csv_import_id FROM t212_dividends WHERE account_id = ? AND ticker = ? AND amount = ? AND substr(paid_on, 1, 10) = ?')
      .get(accountId, r.ticker, p(r.amount), r.time!.slice(0, 10)) as any;
  } else if (r.kind === 'interest') {
    hit = db.prepare(`SELECT csv_import_id FROM t212_cash WHERE account_id = ? AND type IN ('INTEREST_ON_FREE_CASH','LENDING_INTEREST') AND amount = ? AND substr(date_time, 1, 10) = ?`)
      .get(accountId, p(r.amount), r.time!.slice(0, 10)) as any;
  } else {
    hit = db.prepare(`SELECT csv_import_id FROM t212_cash WHERE account_id = ? AND type = ? AND amount = ? AND ${near('date_time')}`)
      .get(accountId, CASH_TYPE[r.kind] ?? null, p(r.amount), r.time) as any;
  }
  return hit ? { source: hit.csv_import_id ? 'csv' : 'api' } : null;
}

/**
 * When the API brings a row a CSV already gave, the CSV's copy goes: the API's has more in it (fill ids,
 * FX rates), and one event is kept once. Called by the sync for each row it stores.
 */
export function dropCsvTwin(db: DB, table: 't212_orders' | 't212_dividends' | 't212_cash', row: Record<string, any>, accountId: number) {
  if (table === 't212_orders') {
    db.prepare(`DELETE FROM t212_orders WHERE csv_import_id IS NOT NULL AND account_id = ? AND ticker = ? AND side = ? AND ABS(IFNULL(quantity, 0) - ?) < 0.000001 AND ${near('IFNULL(filled_at, created_at)')}`)
      .run(accountId, row.ticker, row.side, row.quantity ?? 0, row.filled_at ?? row.created_at);
  } else if (table === 't212_dividends') {
    db.prepare('DELETE FROM t212_dividends WHERE csv_import_id IS NOT NULL AND account_id = ? AND ticker = ? AND amount = ? AND substr(paid_on, 1, 10) = substr(?, 1, 10)')
      .run(accountId, row.ticker, row.amount, row.paid_on);
  } else {
    if (row.type === 'INTEREST_ON_FREE_CASH' || row.type === 'LENDING_INTEREST') {
      db.prepare(`DELETE FROM t212_cash WHERE csv_import_id IS NOT NULL AND account_id = ? AND type IN ('INTEREST_ON_FREE_CASH','LENDING_INTEREST') AND amount = ? AND substr(date_time, 1, 10) = substr(?, 1, 10)`)
        .run(accountId, row.amount, row.date_time);
    } else {
      db.prepare(`DELETE FROM t212_cash WHERE csv_import_id IS NOT NULL AND account_id = ? AND type = ? AND amount = ? AND ${near('date_time')}`)
        .run(accountId, row.type, row.amount, row.date_time);
    }
  }
}

function checkAccount(db: DB, accountId: number) {
  const acc = db.prepare('SELECT id, type, name FROM accounts WHERE id = ?').get(accountId) as { id: number; type: string; name: string } | undefined;
  if (!acc) throw new ValidationError('Choose your Trading 212 account');
  if (acc.type !== 'investment') throw new ValidationError(`${acc.name} isn’t an investment account. Choose your Trading 212 account`);
  return acc;
}

export function previewT212Csv(db: DB, accountId: number, text: string): CsvPreview {
  checkAccount(db, accountId);
  const rows = parse(text);
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.status !== 'new') continue;
    const t = twin(db, accountId, r);
    if (t) { r.status = t.source === 'api' ? 'synced' : 'already'; r.note = t.source === 'api' ? 'Already here from the Trading 212 sync' : 'Already imported from an earlier export'; continue; }
    // The same row twice in one file (an export of overlapping ranges pasted together).
    const key = `${r.kind}|${r.ticker}|${r.amount}|${r.shares}|${r.time}`;
    if (seen.has(key)) { r.status = 'already'; r.note = 'Twice in this file'; continue; }
    seen.add(key);
  }
  return summarise(rows);
}

function summarise(rows: Parsed[]): CsvPreview {
  const counts = { new: 0, already: 0, synced: 0, ignored: 0, unsupported: 0, error: 0 } as Record<RowStatus, number>;
  for (const r of rows) counts[r.status]++;
  const live = rows.filter((r) => r.status === 'new');
  const sum = (f: (r: Parsed) => boolean, v: (r: Parsed) => number) => live.filter(f).reduce((s, r) => s + v(r), 0);
  const times = rows.map((r) => r.time).filter(Boolean).sort() as string[];
  return {
    rows: rows.map(({ index, action, kind, time, ticker, name, shares, amount, status, note }) => ({ index, action, kind, time, ticker, name, shares, amount: p(amount), status, note })),
    counts,
    effect: {
      putIn: sum((r) => r.kind === 'deposit' || r.kind === 'withdrawal' || r.kind === 'transfer', (r) => p(r.amount)!),
      dividends: sum((r) => r.kind === 'dividend', (r) => p(r.amount)!),
      interest: sum((r) => r.kind === 'interest', (r) => p(r.amount)!),
      realised: sum((r) => r.kind === 'sell', (r) => p(r.result) ?? 0),
      bought: sum((r) => r.kind === 'buy', (r) => -p(r.amount)!),
      sold: sum((r) => r.kind === 'sell', (r) => p(r.amount)!),
      fees: sum(() => true, (r) => p(r.charges)! + p(r.depositFee)!),
    },
    from: times[0]?.slice(0, 10) ?? null, to: times.at(-1)?.slice(0, 10) ?? null,
    unsupportedActions: [...new Set(rows.filter((r) => r.status === 'unsupported').map((r) => r.action))],
  };
}

/** Imports the new rows. Running it again with the same file, or after the API has them, adds nothing. */
export function commitT212Csv(db: DB, accountId: number, text: string, filename: string | null) {
  checkAccount(db, accountId);
  return tx(db, () => {
    const preview = previewT212Csv(db, accountId, text);
    const rows = parse(text);
    const fresh = new Set(preview.rows.filter((r) => r.status === 'new').map((r) => r.index));
    const importId = Number(db.prepare('INSERT INTO t212_csv_imports (account_id, filename) VALUES (?, ?)').run(accountId, filename).lastInsertRowid);
    let added = 0;
    const ref = (r: Parsed, what: string) => `csv:${importId}:${r.index}:${what}`;
    for (const r of rows) {
      if (!fresh.has(r.index)) continue;
      const amount = p(r.amount)!;
      if (r.kind === 'buy' || r.kind === 'sell') {
        db.prepare(`INSERT INTO t212_orders (id, account_id, order_id, ticker, name, isin, side, type, status, quantity, price, instrument_currency, net_value, realised, taxes, created_at, filled_at, initiated_from, csv_import_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'FILLED', ?, ?, NULL, ?, ?, ?, ?, ?, 'CSV', ?)`)
          .run(ref(r, 'order'), accountId, r.id, r.ticker, r.name, r.isin, r.kind === 'buy' ? 'BUY' : 'SELL', r.action.split(' ')[0].toUpperCase(),
            Math.abs(r.shares ?? 0), r.price, Math.abs(amount), r.kind === 'sell' ? p(r.result) : null, -p(r.charges)!, r.time, r.time, importId);
      } else if (r.kind === 'dividend') {
        const type = r.action.match(/\((.*)\)/)?.[1] ?? null;
        db.prepare(`INSERT INTO t212_dividends (reference, account_id, ticker, name, isin, amount, currency, gross_per_share, quantity, type, paid_on, csv_import_id)
          VALUES (?, ?, ?, ?, ?, ?, 'GBP', ?, ?, ?, ?, ?)`)
          .run(ref(r, 'dividend'), accountId, r.ticker, r.name, r.isin, amount, r.price, r.shares, type, r.time, importId);
      } else {
        const type = r.kind === 'interest' ? (r.action.toLowerCase().startsWith('lending') ? 'LENDING_INTEREST' : 'INTEREST_ON_FREE_CASH') : CASH_TYPE[r.kind]!;
        db.prepare('INSERT INTO t212_cash (reference, account_id, type, amount, currency, date_time, csv_import_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(ref(r, 'cash'), accountId, type, amount, 'GBP', r.time, importId);
        if (r.kind === 'deposit' && r.depositFee) {
          db.prepare("INSERT INTO t212_cash (reference, account_id, type, amount, currency, date_time, csv_import_id) VALUES (?, ?, 'FEE', ?, 'GBP', ?, ?)")
            .run(ref(r, 'fee'), accountId, -p(r.depositFee)!, r.time, importId);
        }
      }
      added++;
    }
    db.prepare('UPDATE t212_csv_imports SET added = ? WHERE id = ?').run(added, importId);
    rebuildCsvHoldings(db, accountId);
    return { importId, added, skipped: rows.length - added, counts: preview.counts };
  });
}

export function undoT212Csv(db: DB, importId: number) {
  tx(db, () => {
    const imp = db.prepare('SELECT account_id FROM t212_csv_imports WHERE id = ?').get(importId) as { account_id: number } | undefined;
    if (!imp) throw new ValidationError('That import has already been undone');
    for (const t of ['t212_orders', 't212_dividends', 't212_cash']) db.prepare(`DELETE FROM ${t} WHERE csv_import_id = ?`).run(importId);
    db.prepare('DELETE FROM t212_csv_imports WHERE id = ?').run(importId);
    rebuildCsvHoldings(db, imp.account_id);
  });
}

export function listT212CsvImports(db: DB, accountId: number) {
  return db.prepare('SELECT id, filename, added, created_at AS createdAt FROM t212_csv_imports WHERE account_id = ? ORDER BY id DESC').all(accountId);
}

/**
 * Holdings for an account the API doesn't sync: shares bought less shares sold, at the average price paid.
 * The API's holdings (with today's prices) are used whenever it has any, so these never replace them.
 */
export function rebuildCsvHoldings(db: DB, accountId: number) {
  const api = db.prepare('SELECT COUNT(*) AS n FROM t212_positions WHERE account_id = ? AND from_csv = 0').get(accountId) as { n: number };
  db.prepare('DELETE FROM t212_positions WHERE account_id = ? AND from_csv = 1').run(accountId);
  if (api.n > 0) return;
  const orders = db.prepare(
    `SELECT ticker, name, isin, side, quantity, net_value FROM t212_orders WHERE account_id = ? AND ticker IS NOT NULL
     ORDER BY IFNULL(filled_at, created_at), id`,
  ).all(accountId) as { ticker: string; name: string | null; isin: string | null; side: string; quantity: number; net_value: number }[];
  const book = new Map<string, { name: string | null; isin: string | null; qty: number; cost: number }>();
  for (const o of orders) {
    const h = book.get(o.ticker) ?? { name: o.name, isin: o.isin, qty: 0, cost: 0 };
    if (o.side === 'SELL') {
      const share = h.qty > 0 ? Math.min(1, o.quantity / h.qty) : 1;
      h.cost -= Math.round(h.cost * share);
      h.qty = Math.max(0, h.qty - o.quantity);
    } else {
      h.qty += o.quantity;
      h.cost += Math.abs(o.net_value ?? 0);
    }
    book.set(o.ticker, h);
  }
  const ins = db.prepare(`INSERT INTO t212_positions (account_id, ticker, name, isin, currency, quantity, average_price, cost, from_csv) VALUES (?, ?, ?, ?, 'GBP', ?, ?, ?, 1)`);
  for (const [ticker, h] of book) {
    if (h.qty < 1e-6) continue;
    ins.run(accountId, ticker, h.name, h.isin, Math.round(h.qty * 1e6) / 1e6, h.cost / 100 / h.qty, h.cost);
  }
}
