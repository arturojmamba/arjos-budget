import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTarget } from '../web/importCheck.ts';

test("after an import, Check opens the statement's account by date, so a late salary that counts next month is still there", () => {
  const nov = checkTarget({ accountId: 9, from: '2026-11-02', to: '2026-11-28' });
  assert.equal(nov.path, '/transactions?accountId=9&from=2026-11-01&to=2026-11-30', 'the whole calendar month, by date');
  assert.equal(nov.label, 'Check November 2026');
  assert.equal(checkTarget({ accountId: 9, from: '2028-02-03', to: '2028-02-20' }).path, '/transactions?accountId=9&from=2028-02-01&to=2028-02-29', 'leap year');
  const across = checkTarget({ accountId: 5, from: '2026-10-28', to: '2026-11-04' });
  assert.equal(across.path, '/transactions?accountId=5&from=2026-10-28&to=2026-11-04', 'a statement over two months opens its own dates');
  assert.equal(checkTarget({ accountId: 5, from: null, to: null }).path, '/transactions?accountId=5&month=all');
});
