import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/start.ts';

/** A raw request, so the Host header can be anything (fetch won't let it be set). */
function request(port: number, o: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: o.method ?? 'GET', path: o.path, headers: o.headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

test('other websites can neither change nor read your data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-guard-'));
  const s = await startServer({ dbFile: path.join(dir, 'a.db'), backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  const host = `127.0.0.1:${s.port}`;
  const category = JSON.stringify({ name: 'Planted', kind: 'expense' });
  const planted = () => (s.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'Planted'").get() as { n: number }).n;
  try {
    // The app itself: same origin, JSON.
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host } })).status, 200);
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: `localhost:${s.port}`, 'sec-fetch-site': 'same-origin' } })).status, 200);

    // Another site posting a form or text, with or without its Origin: no preflight is needed for these.
    for (const headers of <Record<string, string>[]>[
      { host, origin: 'https://attacker.example', 'content-type': 'text/plain' },
      { host, origin: 'https://attacker.example', 'content-type': 'application/json' },
      { host, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      { host, origin: 'null', 'content-type': 'application/json' },
      { host, 'content-type': 'text/plain' },
      { host, 'content-type': 'application/x-www-form-urlencoded' },
    ]) {
      const r = await request(s.port, { method: 'POST', path: '/api/categories', headers, body: category });
      assert.equal(r.status, 403, JSON.stringify(headers));
    }
    // Another app on this computer (a dev server on another port) is a different site too.
    assert.equal((await request(s.port, { method: 'POST', path: '/api/categories', headers: { host, origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: category })).status, 403);
    assert.equal(planted(), 0, 'nothing was created');

    // DNS rebinding: a site's own name pointed at this computer can't read anything.
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: `attacker.example:${s.port}` } })).status, 403);
    assert.equal((await request(s.port, { path: '/', headers: { host: 'attacker.example' } })).status, 403);

    // The real thing still works.
    const ok = await request(s.port, { method: 'POST', path: '/api/categories', headers: { host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: category });
    assert.equal(ok.status, 200);
    assert.equal(planted(), 1);
  } finally {
    await s.close();
  }
});

test('an address you allow (Tailscale) opens Coil, over https too; others stay out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-guard-'));
  const s = await startServer({ dbFile: path.join(dir, 'a.db'), backupDir: path.join(dir, 'backups'), port: 0, quiet: true });
  const local = `127.0.0.1:${s.port}`;
  const phone = 'my-mac.tail1234.ts.net';
  const json = { 'content-type': 'application/json' };
  try {
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: phone } })).status, 403, 'not until it is allowed');
    // Pasting the whole address is fine: it keeps just the name.
    const set = await request(s.port, { method: 'PUT', path: '/api/devices', headers: { host: local, ...json }, body: JSON.stringify({ hosts: [`https://${phone}/`] }) });
    assert.equal(set.status, 200);
    assert.deepEqual(JSON.parse(set.body).hosts, [phone]);

    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: phone } })).status, 200);
    const add = (origin: string) => request(s.port, { method: 'POST', path: '/api/categories', headers: { host: phone, origin, 'sec-fetch-site': 'same-origin', ...json }, body: JSON.stringify({ name: `From ${origin}`, kind: 'expense' }) });
    assert.equal((await add(`https://${phone}`)).status, 200, 'the phone, through Tailscale');
    assert.equal((await add('https://attacker.example')).status, 403, 'another site is still another site');
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: 'other-mac.tail1234.ts.net' } })).status, 403, 'only that exact name');

    // Bad addresses are refused; this computer needn't be added.
    for (const hosts of [['not an address'], ['localhost'], 'my-mac']) {
      const r = await request(s.port, { method: 'PUT', path: '/api/devices', headers: { host: local, ...json }, body: JSON.stringify({ hosts }) });
      assert.equal(r.status, 400, JSON.stringify(hosts));
    }
    // Removing it shuts the door again.
    await request(s.port, { method: 'PUT', path: '/api/devices', headers: { host: local, ...json }, body: JSON.stringify({ hosts: [] }) });
    assert.equal((await request(s.port, { path: '/api/accounts', headers: { host: phone } })).status, 403);
  } finally {
    await s.close();
  }
});
