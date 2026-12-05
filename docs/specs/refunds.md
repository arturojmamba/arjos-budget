# A refund counts against the purchase it refunds

Status: done, 2026-12-04.

## Why

- Money back for something you bought (a return, a cancelled booking, an insurance payout for a car) lands weeks after the purchase. Recorded as income, it makes that month's income look bigger and leaves the purchase in its month's spending. Recorded as a refund, it comes off spending in the month it arrived, so the purchase month still looks expensive and the refund month looks cheap.
- "Counts towards" only offers the month before or after, so a refund can't be moved back to a purchase two months earlier.
- Pay-backs from people already work this way (`server/owed.ts`), but only for people you split a payment with.

## Decisions

- **Money in can be linked to the purchase it refunds.** It then counts as a refund in the purchase's category (its biggest part, if split) and the purchase's month, and follows the purchase if that changes.
- **A refund can be more than the purchase** (an insurer paying more than you paid). The category shows the difference as negative spending in that month.
- **Unlinking puts it back exactly as it was** (kind, category, month). Deleting the purchase does the same.
- **What it was is kept** on the link, as pay-backs do.
- **A pay-back from a person stays a pay-back.** A payment is one or the other.
- **The choices are your purchases in the year before the money came in,** closest in amount first, and you can search by name.

## Steps

1. **Link, unlink and follow** in `server/refunds.ts`, with the ledger keeping a linked refund filed with its purchase on edit, delete and merge. Tests: the car case (a refund two months later, for more than the price), unlinking, the purchase moving month, deleting the purchase.
   - (Done: `server/refunds.ts` and the `refund_links` table (v29); `tests/refunds.test.ts`.)
2. **"Refund for" on money in**, in the transaction form: pick the purchase; a linked refund says what it's for and has "Not a refund for a purchase".
   - (Done: on a copy of the real data, linking the £8,871 insurance payout of 3 Sep to the £8,500 car of 8 Jul took July's spending from £11,048.64 to £2,177.64 and September's income from £11,607.72 to £2,736.72; unlinking put it back as it was.)

## Later: one table for money back

Refunds first copied pay-backs' link table and rules. Pay-backs and refunds now share one `money_back` table (v30) and one module, `server/moneyback.ts`, which the ledger calls once per change. That fixed three gaps the copy had opened: a payment could be linked as both, a refund for a bill payment came off everyday spending instead of the bill, and the Transactions list didn't label refunds. On the real data every month's figures and all 33 links were unchanged.

## Later: one refund for several purchases

Money in can refund more than one purchase (an employer paying back two expenses at once). A payment counts towards one month, so it's split: a part for each purchase, each in that purchase's category and month. The purchases get what they cost, oldest first, and the last gets the rest, so a refund for more than they cost stays a refund. The bank's payment keeps the oldest purchase's part and its import fingerprint; the other parts are new payments with `money_back.split_of` pointing at it (v32). Unlinking any part, or deleting one of the purchases, joins them back into one payment, exactly as it was.
