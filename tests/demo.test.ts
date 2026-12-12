import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/start.ts';
import { openDb } from '../server/db.ts';
import { createKey, mapCard } from '../server/captures.ts';

/** A server on a file of your own, with a browser that keeps its cookies. */
async function setup(t: { after: (fn: () => unknown) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
  const dbFile = path.join(dir, 'finance.db');
  const seed = openDb(dbFile);
  seed.exec("DELETE FROM accounts WHERE institution IS NULL OR institution != 'Trading 212'");
  seed.prepare("INSERT INTO accounts(name, type, institution, colour, anchor_balance, anchor_date) VALUES ('My Current', 'current', 'Mine', '#1d4ed8', 12345, '2026-12-01')").run();
  const mine = (seed.prepare("SELECT id FROM accounts WHERE name = 'My Current'").get() as { id: number }).id;
  const { key } = createKey(seed, 'iPhone');
  seed.close();
  const app = await startServer({ dbFile, backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  t.after(() => app.close());
  let cookie = '';
  const call = async (p: string, method = 'GET', body?: unknown) => {
    const r = await fetch(`${app.url}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0];
    return { status: r.status, json: await r.json() as any };
  };
  const names = async () => (await call('/api/accounts')).json.map((a: any) => a.name).sort();
  return { app, dir, dbFile, mine, key, call, names, own: () => openDb(dbFile) };
}

test('demo data is per browser and in memory: your file is untouched, and leaving brings your own back', async (t) => {
  const { app, call, names, own, dbFile } = await setup(t);
  assert.deepEqual(await names(), ['My Current', 'Trading 212 ISA']);
  const sizeBefore = fs.statSync(dbFile).size;
  assert.deepEqual((await call('/api/demo/start', 'POST')).json, { on: true });
  assert.deepEqual((await call('/api/demo')).json, { on: true });
  const demo = await names();
  assert.ok(demo.includes('Everyday Current') && !demo.includes('My Current'));
  // Changing demo data changes only the demo.
  const acc = (await call('/api/accounts')).json.find((a: any) => a.name === 'Everyday Current');
  assert.equal((await call('/api/transactions', 'POST', { kind: 'expense', date: '2026-12-11', description: 'Demo coffee', amount: 350, accountId: acc.id })).status, 200);
  const db = own();
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description = 'Demo coffee'").get() as { n: number }).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n, 2);
  db.close();
  assert.equal(fs.statSync(dbFile).size, sizeBefore);
  // Leave: your own again.
  assert.deepEqual((await call('/api/demo/exit', 'POST')).json, { on: false });
  assert.deepEqual(await names(), ['My Current', 'Trading 212 ISA']);
});

test('with demo data, anything that reaches outside Coil is refused; the iPhone still sends to your own data', async (t) => {
  const { app, call, key, own } = await setup(t);
  await call('/api/demo/start', 'POST');
  for (const [p, m] of [['/api/backup', 'POST'], ['/api/backup/download', 'GET'], ['/api/t212/sync', 'POST'], ['/api/t212/key', 'POST'], ['/api/captures/keys', 'POST'], ['/api/notifications/test', 'POST']] as const) {
    const r = await call(p, m, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 400, `${m} ${p}`);
    assert.match(r.json.error, /demo/);
  }
  // A capture from the Shortcut goes to your data, whatever this browser is looking at.
  const sent = await fetch(`${app.url}/api/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ id: 'd1', amount: '£4.20', merchant: 'Kiosk', card: 'Any card' }) });
  assert.equal(sent.status, 200);
  const db = own();
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM captures WHERE client_id = 'd1'").get() as { n: number }).n, 1);
  db.close();
});

test('starting again builds a fresh demo', async (t) => {
  const { app, call } = await setup(t);
  await call('/api/demo/start', 'POST');
  const acc = (await call('/api/accounts')).json.find((a: any) => a.name === 'Everyday Current');
  await call('/api/transactions', 'POST', { kind: 'expense', date: '2026-12-11', description: 'Demo coffee', amount: 350, accountId: acc.id });
  const found = async () => (await call('/api/transactions?q=Demo%20coffee')).json;
  const before = await found();
  await call('/api/demo/start', 'POST');
  const after = await found();
  assert.ok(JSON.stringify(before).includes('Demo coffee'));
  assert.ok(!JSON.stringify(after).includes('Demo coffee'));
});
