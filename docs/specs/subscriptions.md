# Subscriptions under more than one description, and merging them

Status: done and released, 2026-12-14 (Sprint 5, 1.21.48). Terms are defined in GLOSSARY.md under Bills and income.

## The question

"Netflix shows up as NETFLIX.COM on my card and NETFLIX INTERNATIONAL on my current account. Coil says one is overdue and suggests the other as a new subscription. It's one subscription: count it once."

Arc groups a merchant's names. Coil does the same for bills and subscriptions, and adds four things:
- it shows what would change before anything is merged;
- it says why two things are *not* one subscription (several plans from one provider);
- it keeps every description, ledger entry and category as it was;
- an Undo for the whole merge, at any time.

## The journey

1. **Coil finds it.** On Bills and income, **Found in your transactions** (it replaces "Not tracked yet") lists merges first, then new bills and subscriptions:
   - "Streamix is also paid as STREAMIX INTERNATIONAL on Everyday Current · 3 payments · £35.97 · Oct–Dec 2026 · not counted as Streamix yet", with **Review** and **Not the same**;
   - "Streamix and Streamix Old look like one subscription", when two items you track are the same thing, or "… looks like … back again" when one you ended has started again.
   A new suggestion gathered from several descriptions adds them to the item when you click Add. If the item you're adding looks like one you ended (it stopped, then started again), Add opens the merge sheet so its history joins up.
2. **Review.** The merge sheet shows, in this order:
   - one sentence on what happens ("3 payments become Streamix's, and new ones under that description will too"), and a warning when Coil thinks they're two subscriptions (with the reason);
   - **Price now**, **Paid in total** (payments and span) and **Next payment** (or "No payment since 9 Mar" when nothing has been paid for two periods);
   - price changes ("Price changes: £10.99 › £11.99 in Oct 2026", or "The price changed n times" when there are many);
   - **Paid as**: each description, its account, how many payments and when;
   - **Payments**, paged six at a time, newest first, with marks: "Up from £10.99", "Moved from Rewards Credit Card", "Back after a gap since 9 Mar";
   - **Before and after**: Regular costs a month always; Bills still to pay, Everyday spending and Free to spend when they change. The server works this out by saving and rolling back, so it is exactly what saving does;
   - when two items merge, **Name to keep**.
3. **Merge.** The toast says "Streamix: 3 payments added" and offers **Undo**.
4. **Not the same.** Dismisses that pair for good. Separate plans from one provider are never offered in the first place.
5. **By hand.** In the item's sheet, More options › **Also paid as** adds a description on an account ("It's also paid under another description or card"). **Merge with another** picks another bill or subscription and opens the same review.
6. **Undo later.** The item's History tab lists **Merged** at the top, with Undo for each; undone ones are greyed. Undo asks first.

## What counts as one subscription

`oneSubscription()` in `server/streams.ts` is pure and tested on its own. Two payment streams are one subscription when all of these hold:
- **the names agree**: `compareNames()` from Sprint 1 matches, or a merchant alias links them. "Apple Music" and "Apple iCloud" don't agree;
- **the frequency matches** (weekly, monthly, yearly and so on);
- they were **charged in the same period at most once** (once is a changeover);
- **consecutive prices are within max(50%, £1)**;
- the amounts don't go back and forth (two prices side by side are two plans).

Coil explains a no in one line ("Both were charged in the same month 6 times").

Fares, tickets and other things bought at a few set prices are not split into "subscriptions": a price counts as a plan only when it is charged at most once a period.

## What a merge does, and doesn't

- **Adds names, never moves money.** The item keeps its own description and account. Each extra name is stored in `recurring_names` as a pattern on an account. Matching (`isItsPayment`) accepts a payment when its text contains any of the item's names *on that name's account*, so a name never matches another card.
- **Two items:** the one paid most recently (or the active one) is kept. The other gets `merged_into` and becomes inactive. Its payments stay linked to it, so nothing in Payments history is rewritten. Its paid months still show in Bills under the kept name, its future due dates go, and the kept item's History includes its payments.
- **Counts once.** Payments under the new name fill the kept item's due dates, so `stillToPay`, `monthPlan`, `monthlyAverages`, Free to spend, Afford and covers all count it once. Bill payments are kept out of everyday spending, as before.
- **No ledger writes and no recategorising.** Every payment keeps its description, category, origin and account. `server/ledger.ts` is untouched; payment state is still written only through `recurring.ts`.
- **Refused:** income and savings; an item shared with people (remove sharing first); an item already merged; an item with itself; a variable bill offered automatically (it can still be merged by hand).
- **Undo** puts back what the merge did and leaves alone what changed since: it unpays the due dates it filled (unless a payment there was marked by hand), removes the names it added, brings back the merged item, restores the old name and price if unchanged, then matches both items again. Deleting a kept item brings back what was merged into it as ended items.

## Database (migration v43, additions only)

- `recurring.merged_into`.
- `recurring_merges (id, into_id → recurring ON DELETE CASCADE, from_id, before JSON, created_at, undone_at)`.
- `recurring_names (id, recurring_id → recurring ON DELETE CASCADE, pattern, account_id → accounts ON DELETE CASCADE, merge_id → recurring_merges ON DELETE SET NULL, created_at, UNIQUE (recurring_id, pattern, account_id))`.
- `recurring_merge_links (id, merge_id → recurring_merges ON DELETE CASCADE, recurring_id, due_date, transaction_id)`: the due dates a merge filled, for Undo.
- `recurring_merge_dismissed (id, a, b, created_at, UNIQUE (a, b))`: pairs marked Not the same.
- `UNDO_CAPTURES` in `tests/fixtures.ts` drops all of it.

## API

New:
- `GET /api/recurring/merges`: merge suggestions;
- `POST /api/recurring/merges/preview`: the sheet's contents, by save and roll back;
- `POST /api/recurring/merges`: merge;
- `POST /api/recurring/merges/:id/undo`;
- `POST /api/recurring/merges/dismiss {a, b}`.

Changed:
- `GET /api/recurring` adds `names` and `merges` and leaves out merged items;
- `POST`/`PUT /api/recurring` accept `names` (bills and subscriptions only);
- `GET /api/recurring/suggestions` adds `keys`, `names` and `resumes`;
- `POST /api/recurring/suggestions/dismiss` accepts `keys`.

`POST /api/capture` is untouched.

## Code

- `server/streams.ts`: the pure test and the summary (price changes, moves, gaps, next payment).
- `server/merges.ts`: suggestions, preview, merge, undo, dismiss.
- `server/recurring.ts`: names in matching, merged items in occurrences and history, grouped new suggestions.
- `web/components/Merge.tsx` (`MergeSheet`, `MergeHistory`), wording in `web/mergeWords.ts`.
- Bills.tsx (Found in your transactions), RecurringForm.tsx (Also paid as, Merge with another).
- Demo: Streamix moves from the card to the current account as STREAMIX INTERNATIONAL and goes up £1; a second CloudNest plan at £7.99 sits beside the £2.49 one.

## Limitations

- Bills and subscriptions only. Income and savings can't be merged.
- An item shared with people can't be merged away; remove sharing first.
- A merge doesn't recategorise payments that were in different categories.
- Coil suggests a new name only for an item whose amount is fixed. Variable bills (energy, water) can still be merged by hand.
- Names are matched by "contains" on one account. A description used on two accounts needs adding twice.
