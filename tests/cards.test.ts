import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { firstDueIncluding, interestOn, interestRate, lastDayToPay, minimumDue, rateOn, statementClose, statementDue } from '../server/cards.ts';
import { saveDebt, listDebts, statements } from '../server/debts.ts';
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

test("a card's cycle: closes on the statement day, or 25 days before the due date (assumed)", () => {
  // Statement day 10, due day 5.
  assert.deepEqual(statementClose('2026-12-05', 10), { date: '2026-11-10', assumed: false });
  assert.equal(statementDue('2026-11-10', 5), '2026-12-05');
  assert.equal(statementDue('2026-11-04', 5), '2026-11-05', 'due on the next due day after it closes');
  // Short months close on their last day.
  assert.deepEqual(statementClose('2027-03-05', 31), { date: '2027-02-28', assumed: false });
  // No statement day: 25 days before, and marked assumed.
  assert.deepEqual(statementClose('2026-12-05', null), { date: '2026-11-10', assumed: true });
  // A payment up to 3 days late still counts.
  assert.equal(lastDayToPay('2026-12-05'), '2026-12-08');
});

test('the first payment that includes a purchase is the one for the statement it lands on', () => {
  const dues = ['2026-12-05', '2027-01-05', '2027-02-05'];
  for (const day of [10, null]) {
    assert.equal(firstDueIncluding('2026-11-09', dues, day), '2026-12-05');
    assert.equal(firstDueIncluding('2026-11-10', dues, day), '2026-12-05', 'spending on the close day is on that statement');
    assert.equal(firstDueIncluding('2026-11-11', dues, day), '2027-01-05');
  }
  assert.equal(firstDueIncluding('2027-03-01', dues, 10), null);
});

test("Debts' statements and Can I afford it? close the same statements", () => {
  const db = testDb();
  const today = '2026-11-19';
  const card = (db.prepare("SELECT id FROM accounts WHERE name = 'Northbank Credit Card'").get() as { id: number }).id;
  db.prepare("UPDATE accounts SET anchor_balance = -100000, anchor_date = '2026-10-01' WHERE id = ?").run(card);
  saveDebt(db, card, { debtType: 'credit_card', originalBalance: 100000, apr: 2490, minType: 'card', minPercent: 100, minFloor: 2500, dueDay: 5, statementDay: 10 } as any);
  const listed = statements(db, card, 10, today, 2, 5);
  assert.deepEqual(listed.map((s) => s.to), ['2026-12-10', '2026-11-10', '2026-10-10']);
  // Each closed statement is due on the due day after it, and that due date's statement is the same one.
  for (const s of listed.slice(1)) assert.equal(statementClose(statementDue(s.to, 5), 10).date, s.to);
  const ctx = loadContext(db, today, 3);
  const c = ctx.cards.find((x) => x.accountId === card)!;
  assert.equal(c.statementDay, 10);
  const due = cardBaseline(c, today, ctx.end)[0].date;
  assert.equal(due, '2026-12-05');
  // Afford's next payment is for the statement Debts lists as the last one closed.
  assert.equal(statementClose(due, c.statementDay).date, listed[1].to);
});
