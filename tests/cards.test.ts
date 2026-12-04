import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { interestOn, interestRate, minimumDue, rateOn } from '../server/cards.ts';
import { saveDebt, listDebts } from '../server/debts.ts';
import { cardBaseline, loadContext } from '../server/afford.ts';

/** The card module (docs/specs/cards.md): one way to work out interest, a promo rate and a minimum. */

test('interest a month is the APR compounded, the UK way', () => {
  assert.equal(Math.round(interestRate(2490) * 10000) / 100, 1.87, '24.9% APR is 1.87% a month, not 2.08%');
  assert.equal(interestOn(300000, 2490), 5610, '£3,000 at 24.9% is £56.10 a month');
  assert.equal(interestOn(300000, 0), 0);
  assert.equal(interestOn(0, 2490), 0);
  assert.equal(interestOn(-5000, 2490), 0, 'no interest on a credit balance');
  // Weekly and fortnightly payments get their own share of the APR.
  assert.ok(Math.abs((1 + interestRate(2490, 52)) ** 52 - 1.249) < 1e-9);
});

test('a promo rate applies until its end date, then the standard rate', () => {
  const r = { apr: 2490, promoApr: 0, promoEnd: '2027-03-01' };
  assert.equal(rateOn(r, '2027-02-28'), 0);
  assert.equal(rateOn(r, '2027-03-01'), 2490);
  assert.equal(rateOn({ apr: 2490, promoApr: null, promoEnd: null }, '2027-01-01'), 2490);
});

test("one card: Debts and Can I afford it? give the same interest and minimum", () => {
  const db = testDb();
  const today = '2026-11-19';
  const card = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Credit Card'").get() as { id: number }).id;
  db.prepare("UPDATE accounts SET anchor_balance = -300000, anchor_date = '2026-11-18' WHERE id = ?").run(card);
  saveDebt(db, card, { debtType: 'credit_card', originalBalance: 300000, apr: 2490, minType: 'card', minPercent: 100, minFloor: 2500, dueDay: 25 } as any);
  const debts = listDebts(db, today).items.find((i) => i.accountId === card)!.details!;
  assert.equal(debts.interestNext, 5610);
  // 1% of £3,000 plus the interest.
  const minimum = minimumDue({ minType: 'card', minFixed: 0, minPercent: 100, minFloor: 2500, frequency: 'monthly' }, 300000 + 5610, 5610);
  assert.equal(minimum, 3000 + 5610);
  assert.equal(debts.minimum, minimum);
  const ctx = loadContext(db, today, 2);
  const first = cardBaseline(ctx.cards.find((c) => c.accountId === card)!, today, ctx.end)[0];
  assert.deepEqual(first, { date: '2026-11-25', amount: minimum });
});
