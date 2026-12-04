# Bills owns whether a payment is paid, and what's still to pay

Status: agreed and done, 2026-12-04.

## Why

Each due date of a bill, subscription, saving, repayment or income is a *payment* with a state: paid, skipped or unpaid. Three files write that state, each doing different follow-on work, and four screens work out what's still to pay in their own way.

**Marking a payment paid should do four things.** `setPayment` and `autoMatch` (`server/recurring.ts`) both do all four:

- record it;
- split out the interest on a finance purchase (ADR 0002);
- follow the price from recent payments;
- create what people sharing the bill owe (the pay-back spec).

Other paths skip some of them:

- **A repayment paid outside your accounts only records it** (`recordOutsideRepayment`, `server/debts.ts`). Paying every instalment of a confirmed finance purchase this way records none of its interest: a £1,000 loan at 19.9% ended £101.78 in credit instead of at £0.
- **Changing a debt's repayment deletes payments without updating shares** (`syncRepaymentBill`).
- **Merging a doubled card payment moves the link with its own SQL** (`server/cardpayments.ts`).
- **Unticking a payment, or deleting the transaction it's linked to, leaves its interest entry behind.**

**What's still to pay differs by screen:**

- **Overdue:** Bills calls a payment overdue after 3 days; Can I afford it? after 5.
- **Can I afford it? drops any bill more than 5 days overdue from its forecast,** while Bills still shows it as overdue.
- **How far back each screen looks:** Bills 31 days, the health notice 45, Bills and income 40.
- **The Debts timeline works out unpaid repayments itself** and ignores price changes. `expectedAmountOn` in `debts.ts` copies `expectedAmount`.
- **"Is this transaction a bill payment?" is the same SQL written 7 times in 5 files.**
- **`GET /api/recurring` writes:** it runs bill matching.

## Decisions

- **The Bills module is the only writer of a payment's state.** Marking a payment paid, skipped or unpaid always does the same follow-on work, whoever asks: the Bills form, bill matching, a repayment paid outside your accounts, a debt's changed schedule, or merging a doubled card payment. A test fails if any other file writes payments, the same way `tests/ledger-writes.test.ts` does for transactions.
- **Unpaid undoes everything paid did.** Unticking a payment, or deleting the transaction it's linked to, removes its interest entry and updates the bill's shares. Marking it paid again brings them back.
- **Overdue is 3 days after the due date, on every screen.**
- **Still to pay** = everything not paid or skipped from today on, plus overdue payments from the last 31 days. Older unpaid ones are taken as missed. Income whose date has passed counts as arrived. Bills, Can I afford it?, the health notice, Plan and the Debts timeline all ask the Bills module, and use the expected amount, price changes included.
- **Repayments already paid outside your accounts get their missing interest on upgrade.** This is a one-off repair at start, dated when each was paid, like `repairRepaymentDates`.
- **Bill matching doesn't run on a read.** It runs after the ledger writes (as now), at start, and when the day changes, so a payment entered ahead of its date is matched as its due date comes round. (An imported payment is always matched when it's imported: matching looks 5 days ahead of today, and a payment can only match a due date up to 5 days after it.)
- **Left as they are, as different questions:**
  - Debts' list of repayments a payment could tick off (62 days back);
  - Plan looking 10 days into the previous month for pay that counts towards this one.

## Steps

1. **Bills is the only writer.** The paid, skipped and unpaid changes, with their follow-on work, live in `recurring.ts`. Outside repayments, debt schedule changes and card-payment merges use them, and so does deleting a linked transaction. Unpaid removes the interest entry. Tests:
   - every way of paying (matched, ticked, recorded, paid outside, merged) does all four things;
   - unticking and deleting undo them;
   - no other file writes payments.

   (Done: `markPayment`, `unpayLinked`, `repaidAs` and `movePayments` in `recurring.ts`; `tests/bill-payments.test.ts`; the check is in `tests/ledger-writes.test.ts`. Changing a debt's schedule turned out not to delete any payments: payments are only ever paid or skipped, so nothing came after the last one. Those two deletes are gone.)
2. **Repair past repayments paid outside your accounts.** A one-off repair at start adds their missing interest. Tested on an upgraded copy of the demo data. (Done: `repairOutsideInterest`, run at start. The demo data has none; a copy with three old-style cash repayments got their interest once, dated when each was paid.)
3. **One "still to pay".** The Bills module answers it with the 3-day overdue rule and the 31-day window, and one "is this a bill payment?" condition replaces the 7 copies. Bills, Can I afford it?, the health notice and the Debts timeline use it, and `expectedAmountOn` goes. Tests: a bill 10 days overdue counts as still to pay on Bills, Afford and the timeline alike, and a price change shows in the timeline.

   (Done: `stillToPay`, `paidAPayment` and `expectedOn` in `recurring.ts`; `tests/still-to-pay.test.ts`. `occurrences` now takes the day it's asked about, so Plan, Debts and the health notice work out overdue from that day, not the computer's clock. Can I afford it?'s test world now ticks off November's rent and phone, which its balance already had.)
4. **Matching off the read path.** `GET /api/recurring` no longer matches. Matching runs at start and when the day changes. Test: a payment entered ahead of its date is matched once its due date is near. (Done: `autoMatch` takes the day it's run for; the check runs hourly in `start.ts` and matches when the date has changed.)

Each step is its own commit, with its own tests.
