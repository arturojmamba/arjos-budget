import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { isT212Csv, previewT212Csv, commitT212Csv, undoT212Csv } from '../server/t212csv.ts';
import { syncTrading212Full, type T212Fetch } from '../server/t212.ts';
import { contributions } from '../server/contributions.ts';
import { isaStatus } from '../server/isa.ts';
import { performance } from '../server/performance.ts';
import { setValuation } from '../server/investments.ts';

// Trading 212's export header (History › Export), with fictional rows.
const HEAD = 'Action,Time,ISIN,Ticker,Name,Notes,ID,No. of shares,Price / share,Currency (Price / share),Exchange rate,Result,Currency (Result),Total,Currency (Total),Withholding tax,Currency (Withholding tax),Stamp duty reserve tax,Currency (Stamp duty reserve tax),Currency conversion fee,Currency (Currency conversion fee),Deposit fee,Currency (Deposit fee)';
const row = (a: Record<string, string | number>) => HEAD.split(',').map((h) => a[h] ?? '').join(',');
const DEPOSIT_1 = row({ Action: 'Deposit', Time: '2026-05-01 08:00:00', ID: 'dep-1', Total: 1000, 'Currency (Total)': 'GBP' });
const DEPOSIT_2 = row({ Action: 'Deposit', Time: '2026-06-01 08:00:00', ID: 'dep-2', Total: 500, 'Currency (Total)': 'GBP' });
const BUY = row({ Action: 'Market buy', Time: '2026-05-02 09:00:01', ISIN: 'XX0000000001', Ticker: 'EXSP', Name: 'Example S&P 500', ID: 'EOF1', 'No. of shares': 10, 'Price / share': 90, Total: 900.5, 'Currency (Total)': 'GBP', 'Stamp duty reserve tax': 0.5 });
const SELL = row({ Action: 'Market sell', Time: '2026-09-02 09:00:00', ISIN: 'XX0000000001', Ticker: 'EXSP', Name: 'Example S&P 500', ID: 'EOF2', 'No. of shares': 4, 'Price / share': 100, Result: 40, Total: 400, 'Currency (Total)': 'GBP' });
const DIVIDEND = row({ Action: 'Dividend (Ordinary)', Time: '2026-08-20 00:00:00', ISIN: 'XX0000000001', Ticker: 'EXSP', Name: 'Example S&P 500', 'No. of shares': 10, 'Price / share': 0.32, Total: 3.2, 'Currency (Total)': 'GBP' });
const INTEREST = row({ Action: 'Interest on cash', Time: '2026-08-31 23:00:00', Total: 0.42, 'Currency (Total)': 'GBP' });
const TRANSFER = row({ Action: 'Transfer in', Time: '2026-07-01 10:00:00', ID: 'tr-1', Total: 2000, 'Currency (Total)': 'GBP' });
const CONVERSION = row({ Action: 'Currency conversion', Time: '2026-05-03 10:00:00', Total: 50, 'Currency (Total)': 'GBP' });
const CARD = row({ Action: 'Card debit', Time: '2026-05-04 12:00:00', Total: 12.5, 'Currency (Total)': 'GBP' });
const SPLIT = row({ Action: 'Stock split open', Time: '2026-05-05 12:00:00', Ticker: 'EXSP', 'No. of shares': 10, Total: 0, 'Currency (Total)': 'GBP' });
const csv = (...rows: string[]) => [HEAD, ...rows].join('\n') + '\n';
const FILE = csv(DEPOSIT_1, BUY, CONVERSION, CARD, SPLIT, DIVIDEND, INTEREST, TRANSFER, SELL, DEPOSIT_2);

function setup() {
  const db = testDb();
  const isa = (db.prepare("SELECT id FROM accounts WHERE name = 'Trading 212 ISA'").get() as { id: number }).id;
  return { db, isa };
}

test('the export is recognised, every row is shown, and unsupported ones say why', () => {
  const { db, isa } = setup();
  assert.equal(isT212Csv(FILE), true);
  assert.equal(isT212Csv('Date,Description,Amount\n'), false);
  const p = previewT212Csv(db, isa, FILE);
  assert.equal(p.rows.length, 10);
  assert.deepEqual(p.counts, { new: 7, already: 0, synced: 0, ignored: 1, unsupported: 2, error: 0 });
  assert.deepEqual(p.unsupportedActions, ['Card debit', 'Stock split open']);
  assert.match(p.rows.find((r) => r.action === 'Card debit')!.note!, /card/i);
  assert.equal(p.rows.find((r) => r.action === 'Currency conversion')!.status, 'ignored');
  assert.deepEqual(p.effect, { putIn: 350000, dividends: 320, interest: 42, realised: 4000, bought: 90050, sold: 40000, fees: 50 },
    'money put in is deposits and the transfer only');
  assert.throws(() => previewT212Csv(db, (db.prepare("SELECT id FROM accounts WHERE type = 'current'").get() as any).id, FILE), /isn’t an investment account/);
});

test('dividends, interest and gains never count as money put in or ISA allowance', () => {
  const { db, isa } = setup();
  commitT212Csv(db, isa, FILE, 'export.csv');
  const c = contributions(db, isa);
  assert.equal(c.source, 'trading212');
  assert.equal(c.putIn('2026-12-01'), 350000, '£1,000 + £500 deposits + £2,000 transfer in');
  const flows = c.flows();
  assert.deepEqual(flows.map((f) => f.type), ['deposit', 'deposit', 'transfer']);
  const year = isaStatus(db, '2026-12-01');
  assert.equal(year.paidIn, 350000, 'the allowance counts deposits and the transfer in, never the £3.20 dividend, 42p interest or £40 gain');
  assert.equal(year.source, 'trading212');

  // Returns: the gain is value less money put in, and the dividend, interest and sale explain it.
  setValuation(db, isa, '2026-12-01', 350000 + 10000, 'manual');
  const perf: any = performance(db, '2026-12-01');
  assert.equal(perf.available, true, 'returns work from an export alone');
  const part = (k: string) => perf.breakdown?.parts?.find?.((x: any) => x.key === k)?.value ?? perf.parts?.find?.((x: any) => x.key === k)?.value;
  assert.equal(part('dividends'), 320);
  assert.equal(part('interest'), 42);
  assert.equal(part('realised'), 4000);
});

test('importing the same export again, or an overlapping one, adds nothing twice', () => {
  const { db, isa } = setup();
  const first = commitT212Csv(db, isa, csv(DEPOSIT_1, BUY, DIVIDEND), 'may.csv');
  assert.equal(first.added, 3);
  const again = commitT212Csv(db, isa, csv(DEPOSIT_1, BUY, DIVIDEND), 'may.csv');
  assert.equal(again.added, 0);
  const overlap = previewT212Csv(db, isa, FILE);
  assert.equal(overlap.counts.already, 3);
  assert.equal(overlap.counts.new, 4);
  commitT212Csv(db, isa, FILE, 'all.csv');
  assert.equal(contributions(db, isa).putIn('2026-12-01'), 350000);
  const n = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`).get(isa) as { n: number }).n;
  assert.deepEqual([n('t212_orders'), n('t212_dividends'), n('t212_cash')], [2, 1, 4]);
  // Holdings from the export, while the API isn't syncing: 10 bought, 4 sold, at the average price paid.
  const h = db.prepare('SELECT ticker, quantity, cost FROM t212_positions WHERE account_id = ?').all(isa) as any[];
  assert.deepEqual(h.map((x) => ({ ...x })), [{ ticker: 'EXSP', quantity: 6, cost: 54030 }]);
});

test('Undo removes one export and puts holdings back', () => {
  const { db, isa } = setup();
  const a = commitT212Csv(db, isa, csv(DEPOSIT_1, BUY), 'may.csv');
  const b = commitT212Csv(db, isa, csv(SELL, DEPOSIT_2), 'later.csv');
  assert.equal((db.prepare('SELECT quantity FROM t212_positions WHERE account_id = ?').get(isa) as any).quantity, 6);
  undoT212Csv(db, b.importId);
  assert.equal((db.prepare('SELECT quantity FROM t212_positions WHERE account_id = ?').get(isa) as any).quantity, 10);
  assert.equal(contributions(db, isa).putIn('2026-12-01'), 100000);
  undoT212Csv(db, a.importId);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM t212_positions WHERE account_id = ?').get(isa) as any).n, 0);
  assert.throws(() => undoT212Csv(db, a.importId), /already been undone/);
});

test('the API and the CSV overlap: each event is kept once, whichever came first, and returns add up', async () => {
  const { db, isa } = setup();
  db.prepare("UPDATE accounts SET sync_provider = 'trading212' WHERE id = ?").run(isa);
  // The CSV first.
  commitT212Csv(db, isa, FILE, 'export.csv');
  // Then the sync brings the same deposit, buy and dividend (its own ids and formats).
  const api: Record<string, any> = {
    '/equity/account/summary': { currency: 'GBP', cash: { availableToTrade: 0 }, investments: { currentValue: 660, totalCost: 540.3, unrealizedProfitLoss: 119.7 }, totalValue: 660 },
    '/equity/positions': [{ instrument: { ticker: 'EXSP', name: 'Example S&P 500', currency: 'GBP' }, quantity: 6, averagePricePaid: 90.05, currentPrice: 110, walletImpact: { currentValue: 660, totalCost: 540.3, unrealizedProfitLoss: 119.7 } }],
    '/equity/orders': [],
    '/equity/history/orders?limit=50': { items: [
      { order: { id: 901, side: 'BUY', ticker: 'EXSP', status: 'FILLED', createdAt: '2026-05-02T09:00:00Z' }, fill: { id: 9011, filledAt: '2026-05-02T09:00:01.000Z', price: 90, quantity: 10, walletImpact: { netValue: -900.5, realisedProfitLoss: 0, taxes: [{ quantity: -0.5 }] } } },
    ], nextPagePath: null },
    '/equity/history/dividends?limit=50': { items: [{ amount: 3.2, currency: 'GBP', paidOn: '2026-08-20T00:00:00.000Z', reference: 'API-D1', ticker: 'EXSP', quantity: 10, type: 'ORDINARY' }], nextPagePath: null },
    '/equity/history/transactions?limit=50': { items: [{ amount: 1000, currency: 'GBP', dateTime: '2026-05-01T08:00:30.000Z', reference: 'API-C1', type: 'DEPOSIT' }], nextPagePath: null },
    '/equity/metadata/instruments': [], '/equity/pies': [],
  };
  const f: T212Fetch = async (url) => {
    const path = url.replace('https://live.trading212.com/api/v0', '');
    return path in api ? { ok: true, status: 200, json: async () => structuredClone(api[path]) } : { ok: false, status: 404, json: async () => ({}) };
  };
  await syncTrading212Full(db, isa, { key: 'k', secret: 's', baseUrl: 'https://live.trading212.com/api/v0' }, { fetch: f, sleep: async () => {} });
  const n = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`).get(isa) as { n: number }).n;
  assert.deepEqual([n('t212_orders'), n('t212_dividends'), n('t212_cash')], [2, 1, 4], 'the API copies replaced the CSV ones; nothing doubled');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM t212_cash WHERE account_id = ? AND reference = 'API-C1'").get(isa) as any).n, 1);
  assert.equal(contributions(db, isa).putIn('2026-12-01'), 350000);
  const pos = db.prepare('SELECT quantity, value, from_csv FROM t212_positions WHERE account_id = ?').all(isa) as any[];
  assert.deepEqual(pos.map((x) => ({ ...x })), [{ quantity: 6, value: 66000, from_csv: 0 }], 'the API’s holdings, with today’s value, win');

  // And a CSV after the sync: everything the API has is "already here".
  const later = previewT212Csv(db, isa, FILE);
  assert.equal(later.counts.synced, 3);
  assert.equal(later.counts.new, 0, 'the rest came from the earlier CSV');
  assert.equal(commitT212Csv(db, isa, FILE, 'again.csv').added, 0);

});
