# One module for a card's cycle and how a debt's interest is worked out

Status: done, 2026-12-04.

## Why

Debts and Can I afford it? each have their own credit-card engine, and they disagree about the same card.

| | Debts (`server/debts.ts`) | Can I afford it? (`server/afford.ts`) |
|---|---|---|
| Interest a month | APR ÷ 12 (`monthlyInterest`) | compounded: (1 + APR)^(1/12) − 1 (`periodicRate`) |
| £3,000 at 24.9% APR | £62.25 | £56.10 |
| Statement close | your statement day (`closeIn`) | your statement day, or 25 days before the due date if it isn't set |
| Payments that count for the last statement | up to 3 days after the due date | on the due date |
| Promo rate | `rateOn` | `bucketRate` (the same rule, copied) |
| Minimum payment | `minimumDue` | `minimumDue`, called with its own arguments |

Debts' APR ÷ 12 is used for every debt: cards, loans, the payoff plan, "interest next month" and the minimum. "The next date on day N of the month" is written four times: twice in the server (`debts.ts` and `afford.ts`) and twice in `web/pages/Debts.tsx`.

## Decisions

- **One card module** (`server/cards.ts`) owns:
  - how a debt's APR becomes interest per payment;
  - the promo rate on a date;
  - the minimum payment;
  - a card's cycle: when each statement closes, when it's due, and which payments count for it.

  Debts' statements, minimums and payoff plan, and Can I afford it?'s card simulation, all use it.
- **Interest is compounded from the APR, the UK way:** (1 + APR)^(1/n) − 1 per payment, with n = 12 for monthly. The same rule applies to cards and loans everywhere. Debts' interest next month, minimums and payoff dates come down a little. Interest already split out of confirmed purchases is unchanged: their schedules were worked out this way already (ADR 0002).
- **The payoff plan keeps its monthly steps** (it answers "which month am I debt-free?") but uses the card module's interest, promo rate and minimum.
- **A card's statement closes on its statement day.** If that isn't set, it closes 25 days before the due date, and the cycle says it's assumed so screens can say so. Debts still only lists statements when the statement day is set.
- **A payment up to 3 days after the due date still counts for that statement,** on both screens (a direct debit due on a Sunday leaves the bank on Monday or Tuesday).
- **"Next date on day N" lives in `server/dates.ts`,** and the web imports it.

## Steps

1. **Interest, promo rate and minimum in the card module.** Debts (`listDebts`, `debtPlan`, `simulate`) and Can I afford it? (`runCard`, `cardBaseline`, `instalmentSchedule`) use it, and `monthlyInterest`, `rateOn`, `periodicRate` and `bucketRate` go. Tests: 24.9% APR is 1.87% a month; a promo rate ends on its date; the minimum is the same for one card on both screens. A before/after of Debts on the demo data shows interest next month, minimums and payoff dates coming down a little, and nothing else changing. (Done: `server/cards.ts`, `tests/cards.test.ts`. On the demo data the car loan's interest at the minimum went from £430.90 to £416.71 and its interest next month from £35.19 to £34.12; payoff months, minimums and Can I afford it? were unchanged.)
2. **A card's cycle in the card module.** Statement close, due dates and the 3-day grace move there; Debts' `statements` and Afford's `cardDueDates` and `cardBaseline` use them. Test: one card with a statement day and one without give the same statement and due dates on both screens, and the one without is marked assumed. (Done: `statementClose`, `statementDue`, `lastDayToPay` and `firstDueIncluding` in `server/cards.ts`; "next date on day N" and its siblings moved to `server/dates.ts` early, since the cycle needs them. The 3-day grace only changes Debts, because Can I afford it? pays future statements on their due date. One visible change: with no statement day, Can I afford it? used to put a card purchase on the following payment if it was under 14 days before a due date; it now uses the same assumed 25-day close as its forecast. On the demo data nothing changed.)
3. **One "next date on day N".** It moves to `server/dates.ts`; `debts.ts`, `afford.ts` and `web/pages/Debts.tsx` use it. (Done: `onDay`, `nextOnDay`, `prevOnDay` and `addMonthsToDate` in `server/dates.ts`, tested in `tests/dates.test.ts`. Debts' own `nextOnDay`, `addMonthsKeepDay` and four hand-written copies went, and so did the web's `nextDueFromDay`, `shiftMonth`, `shiftDays` and `stepDate`'s month maths; `web/format.ts`'s `addMonths` now comes from `server/dates.ts`. Nothing changed on the demo data.)

Each step is its own commit, with its own tests.
