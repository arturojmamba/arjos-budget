import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The ledger (server/ledger.ts) is the only module that writes transactions and postings
 * (docs/specs/ledger.md). Writes still left elsewhere are listed here while they move over, one
 * area at a time; this list only shrinks. A new raw write anywhere else fails the test: add a
 * ledger operation instead.
 */
const STILL_TO_MOVE: Record<string, number> = {
};

const WRITE = /\b(INSERT(?: OR \w+)? INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+(transactions|postings)\b/g;
/** Allowed to write: the ledger itself, and migrations/seeding of a new database. */
const OWNERS = new Set(['server/ledger.ts', 'server/db.ts', 'server/seed.ts', 'server/demo.ts']);

function serverFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? serverFiles(p) : e.name.endsWith('.ts') ? [p] : [];
  });
}

test('only the ledger writes transactions and postings', () => {
  const found: Record<string, number> = {};
  for (const file of serverFiles('server')) {
    const rel = file.split(path.sep).join('/');
    if (OWNERS.has(rel)) continue;
    const n = (fs.readFileSync(file, 'utf8').match(WRITE) ?? []).length;
    if (n) found[rel] = n;
  }
  for (const [file, n] of Object.entries(found)) {
    const allowed = STILL_TO_MOVE[file] ?? 0;
    assert.ok(n <= allowed, `${file} writes transactions or postings directly ${n} time(s) (allowed ${allowed}): use a ledger operation`);
  }
  // Once an area has moved over, take it off the list so it can't creep back.
  for (const [file, n] of Object.entries(STILL_TO_MOVE)) {
    assert.ok((found[file] ?? 0) === n, `${file} now has ${found[file] ?? 0} direct write(s), not ${n}: update STILL_TO_MOVE`);
  }
});

/** Bills (server/recurring.ts) is the only module that writes whether a payment is paid (docs/specs/bills-paid.md). */
test('only Bills writes payments', () => {
  const PAYMENT_WRITE = /\b(INSERT(?: OR \w+)? INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+recurring_payments\b/g;
  const owners = new Set(['server/recurring.ts', 'server/db.ts', 'server/seed.ts']);
  for (const file of serverFiles('server')) {
    const rel = file.split(path.sep).join('/');
    if (owners.has(rel)) continue;
    const n = (fs.readFileSync(file, 'utf8').match(PAYMENT_WRITE) ?? []).length;
    assert.equal(n, 0, `${rel} writes payments directly ${n} time(s): use markPayment and its neighbours in recurring.ts`);
  }
});
