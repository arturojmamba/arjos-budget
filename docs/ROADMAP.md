# Coil roadmap: eight features inspired by Arc

Status as of 2026-12-12: **Sprint 1 complete, approved and released (1.21.42). Sprint 2 is next, then Sprint 4, then Sprint 3.**

This file is the source of truth for the roadmap, for how each sprint is run, and for what each finished sprint left behind. It's written so a new conversation can carry on without the one that wrote it. Each finished sprint also has its own spec in `docs/specs/`.

Inspiration: Arc (https://arc.moi/docs/). Research the relevant Arc pages before each sprint, then adapt the best ideas to Coil's own architecture, without copying it.

| Order | Sprint | Feature | Phase | Status | Spec |
|---|---|---|---|---|---|
| 1st | 1 | Intelligent transaction matching | 1 Intelligent automation | **Done** (released in 1.21.42) | [specs/matching.md](specs/matching.md) |
| 2nd | 2 | Bank notification capture | 1 Intelligent automation | **Next** | — |
| 3rd | 4 | Retroactive categorisation rules | 2 Smarter money management | Not started | — |
| 4th | 3 | Cover overspending | 2 Smarter money management | Not started | — |
| 5th | 5 | Subscription merging | 2 Smarter money management | Not started | — |
| 6th | 6 | Automatic currency conversion | 3 Travel and currencies | Not started | — |
| 7th | 7 | Trip mode | 3 Travel and currencies | Not started | — |
| 8th | 8 | Itemised receipt scanning | 4 Intelligent receipts | Not started | — |

**Confirmed order (2026-12-12): 1 → 2 → 4 → 3 → 5 → 6 → 7 → 8.** Sprints keep their numbers. The owner confirmed that Sprint 4 (Retroactive categorisation rules) comes before Sprint 3 (Cover overspending): Sprint 4 records where each category came from, which Sprints 2, 5 and 8 build on, while Sprint 3 stands on its own. So after Sprint 2, do Sprint 4, then Sprint 3.

---

## How every sprint is run

The owner set these rules, and they still apply.

**Before a sprint**, with no code changes until the owner approves:
1. Analyse the existing implementation.
2. Identify gaps, dependencies and risks of regressions.
3. Explain the user journey.
4. List the database and API changes.
5. Define the acceptance criteria and edge cases.
6. Present a concise implementation plan.
7. **Wait for approval.**

For significant visual changes, show a responsive preview with representative data before building the final design.

**After a sprint**:
1. Run `npm run typecheck`, `npm test` and `npm run build`.
2. Add unit, integration and regression tests.
3. Test the desktop journey (1280 and 800 wide) and the iPhone journey (393×852).
4. Check light mode, dark mode and keyboard navigation.
5. Update the specs, GLOSSARY.md, DESIGN.md where a pattern changed, the changelog (`web/changelog.ts`, which must match `package.json`'s version) and this file.
6. Show what changed, with screenshots.
7. Explain how the owner can test it.
8. List limitations.
9. **Stop and wait for explicit approval before the next sprint.** Don't implement future sprints early, but design with their needs in mind.

**Skills.** Read a skill's SKILL.md before applying it, and choose per sprint rather than loading them all.
- Product and UX: jobs-to-be-done, ux-heuristics, design-everyday-things, improve-app.
- Visual: apple-design, refactoring-ui, web-typography, microinteractions, ui-taste.
- Engineering: clean-architecture, domain-driven-design, pragmatic-programmer, refactoring-patterns, release-it.

### Non-negotiable requirements

- Local-first. Keep the one SQLite file and the double-entry ledger. `server/ledger.ts` is the only writer of `transactions` and `postings`, and `tests/ledger-writes.test.ts` enforces it.
- Money is integer pence, with no floating-point money.
- Protect existing data and the relationships between transactions. Migrations only add things, where possible. Tests that rewind the schema undo later migrations by hand in `tests/fixtures.ts` (`UNDO_CAPTURES`), so add each new migration's undo there.
- Keep existing Apple Pay Shortcuts working: `POST /api/capture` must accept what it accepts today.
- Reuse existing components, APIs, styles and design tokens (DESIGN.md), on desktop, mobile, light and dark.
- Keep privacy settings and keyboard access. Nothing outside Coil's window shows amounts.
- Avoid unnecessary dependencies and external services. **No cloud AI processes personal financial data.**
- **Never use the real database** (`data/finance.db`) for development or testing. Use `tests/fixtures.ts` (`testDb()`, in memory) and demo databases built into a scratch folder with `scripts/demo.ts`.
- **Don't deploy, publish, push or commit without the owner's approval.** "Push" means git push plus a new release.
- Priorities, in order: financial accuracy, data integrity, privacy and security, reliability, ease of use, visual consistency, maintainability, performance. Challenge the roadmap's own details when something simpler fits Coil better, and explain the trade-offs before significant architectural decisions.
- Keep it calm: no extra cards, dashboard widgets, complicated settings or navigation items where an existing page can hold the feature.

---

## Sprint 1: Intelligent transaction matching (done)

**Objective.** Count a transaction once, however many sources report it.

**The bug it fixed** (reproduced first, now regression tests in `tests/matching.test.ts`):
- An Apple Pay capture (Nando's £24.00) and a statement row (Boots £24.00) on the same card and day were confirmed as one purchase. Matching used only amount, account and date.
- The same happened with the statement first: a late capture attached to any imported row of that amount.
- Undoing an import deleted a late capture's purchase.

### What was built

- **`server/matching.ts`**: one pure matcher. `compare(a, b)` takes two `Observation`s:
  - fields: source, account, signed pence, currency, date, merchant, reference;
  - returns `same`, `unsure` or `distinct`, with reasons in words.
  - `compareNames` answers `match`, `alias`, `conflict` or `unknown`. It strips card-reader prefixes, store numbers and filler words, has a built-in alias list, and treats two different brands from `smart.ts` as a conflict. Kinds of place, like "cafe", decide nothing.
- **Rules:**

| Outcome | When |
|---|---|
| **Distinct** | Another account, currency or direction; different bank references; too far apart (more than 4 days after, or more than 4 before); a different amount that isn't a tip; known different places; a tip at a place Coil can't name |
| **Same** | The same reference; or the same amount, statement dated 1 day before to 4 days after, and names that agree |
| **Unsure** | Everything else: the same amount under an unknown name, a tip (up to 30% more) at the same place, a statement 2 to 4 days *before* the purchase, or two equally near captures |

- **Capture first** (import): `classify.ts` pairs only `same` captures automatically. `unsure` rows are set aside as `capture_review` with `review: 'name'`, `'tip'` or `'several'`. Hand-entered entries are never linked to a known other place, and captures are never matched as "hand entered".
- **Statement first** (late capture): `captures.ts` `settle()` attaches only to a `same` row. If it's unsure, the capture waits with need `match` and doesn't count, since the statement row already does. Each import re-settles waiting captures (`resettleWaiting`).
- **Sent twice under a new id:** the same card, place, amount and currency within 2 minutes waits with need `duplicate`.
- **Learning:** your answers are stored as name pairs (`rememberNames`), "same place" or "different places", so Coil doesn't ask about them again.
- **Undo:** `unmatch(transactionId)` splits a match. Capture first: `detachImport` restores the capture's posting, and the statement row is recreated in its own import batch. Statement first: the capture gets its own purchase. Matches made in 1.21.41, before decisions were kept, are worked out from `import_changes`. Undoing an import re-settles captures whose purchase was one of its rows (`resettleOrphans`).
- **UI:**
  - "Apple Pay to check" (`web/components/Captures.tsx`): a side-by-side `Compare`, the reason, then **Same purchase**, **Different purchases** (or "None of these") and **Review later**. Review later shows a "Later" badge and leaves Needs you for 7 days.
  - Transactions › a confirmed purchase (`MatchNote` in `TransactionForm.tsx`): who matched it and why, and **Not the same purchase**.
  - Overview's Needs you counts only questions that aren't put off.
- **API:**
  - `GET /api/captures/review` now includes the reasons, and the rows each late capture could be (`matches`).
  - New: `POST /api/captures/:id/match`, `POST /api/captures/:id/duplicate`, `POST /api/captures/:id/later`, `POST /api/captures/statement/:id/later`, `GET /api/transactions/:id/match`, `POST /api/transactions/:id/unmatch`.
  - The Shortcut's `POST /api/capture` is unchanged.

### Architectural decisions

- One matcher for every source. Later sources (notifications, currency confirmations, receipts) become new `Observation`s, not new matching code.
- Accuracy over automation: amount and date alone never make two payments one. When it's unsure, the capture waits rather than counting, because the other sighting already counts.
- No transaction merging. A match always puts a statement fingerprint on one existing purchase, or a capture onto one statement row. So no user data (category, notes, pictures, splits, pay-backs, bill links) ever has to be chosen between.
- Every match is recorded with why, so it can be explained and undone on its own, separately from undoing its import.

### Database changes (migration v39, additions only)

- `merchant_aliases (a, b, same)`: name keys, sorted, unique per pair.
- `match_decisions`:
  - which transaction, posting and capture;
  - `arrived` (`capture_first` / `statement_first`) and `decided_by` (`coil` / `you`);
  - `reasons` (JSON);
  - the statement's hash, date, amount, bank description and batch;
  - `before` (the posting's previous state) and `undone_at`.
- `captures.captured_at` (UTC time of purchase, when the Shortcut sends one), `captures.later_until`, `captures.duplicate_of`.
- `import_skipped.later_until`.

### Tests

- `tests/matching.test.ts` (19 tests) covers:
  - names and verdict rules;
  - Nando's/Boots in both orders;
  - several purchases at one place;
  - naming variations;
  - repeated deliveries, with the same id and a new id;
  - delayed captures, and a statement imported before the capture;
  - tips;
  - refunds;
  - ambiguous candidates;
  - hand-entered conflicts;
  - unmatch in both orders, unmatch of a legacy match, and import undo;
  - Review later.
- One existing test was adjusted: `tests/captures.test.ts`, "two genuine same-price captures…". Its dates moved, because a statement dated 2 days before a purchase is now only "unsure".
- Full suite at completion: 461 passed. `npm run build` passes.
- `npm run typecheck` reports two errors that predate Sprint 1 and are identical on the commit before it: `web/components/viz.tsx:21` and `web/pages/Settings.tsx:304` (`HealthIssue`). They aren't fixed yet.

### Known limitations

- Statements and Wallet give no time or reference, so a sure match rests on names. More purchases are asked about than before, by design.
- A capture kept apart because Coil couldn't name the other place stays "Awaiting statement". Nothing yet flags one still waiting after a statement covering its date has arrived. This is a small follow-up, not yet approved.
- Splitting a statement-first match leaves anything added to the statement row (notes, pictures) on that row.
- No matching across accounts (a capture on one card, its statement row on another; Arc offers "Same card? Move it here").
- `receiptMatches` (`server/reader/receipts.ts`) still matches receipts on amount and date only. Sprint 8 should switch it to `compare`.

### State of the work

- Released as 1.21.42 (tag `v1.21.42`, merged to `main`).

---

## Considerations for future sprints

- **Every sprint:** run payments through `compare()` in `server/matching.ts`, never a new amount-and-date query. Record any new kind of match in `match_decisions`, adding columns for new sources. Keep "unsure means it waits and doesn't count" wherever another sighting already counts.
- **Sprint 2 (notifications):**
  - Add a `Source` on captures (or a sibling table), since today every capture is Apple Pay.
  - A notification's reference, where the bank gives one, settles a match outright (`reference` on `Observation`).
  - Reuse the capture key, the retry file, card mapping and `settle()`.
  - Arc's docs say the bank-notification automation needs **iOS 27**; check that against Apple's own documentation. The owner uses an iPhone 15 Pro.
  - Don't claim a bank works without real (redacted) examples from that bank.
- **Sprint 3 (cover overspending):**
  - Budgets have `rollover` and `budget_amounts`, but no adjustments for a single month. That needs a new table, and must not touch percentage-based or recurring limits.
  - Check its effect on Free to spend, Unallocated (`server/unallocated.ts`) and Payday.
- **Sprint 4 (rules):**
  - The categorisation order is rule, then history, then transfer hint, then built-in merchant recognition (`smart.ts`), then pay-back. It lives in `server/importers/classify.ts` and `categorise.ts`, and captures use `suggest()` plus `smartCategory`.
  - Where a category came from **isn't stored** yet. "Why this category?" needs that recorded first, and must say nothing it can't support.
  - `rulesuggest.ts` already proposes rules.
- **Sprint 5 (subscriptions):**
  - `server/recurring.ts` holds bills and subscriptions, price changes and `autoMatch`. Merchant grouping can reuse `nameKey`/`compareNames` and the `merchant_aliases` idea, kept separate from purchase matching.
- **Sprint 6 (currency):**
  - Captures in another currency currently wait with need `pounds`, and the original is kept in `captures.raw`.
  - `compare()` refuses to match across currencies, so confirming a GBP estimate will be a match on the original amount and currency.
  - The exchange-rate provider needs the owner's approval. It would be Coil's first outside call apart from Trading 212; Arc uses ECB reference rates. Only currency codes and dates may be sent.
  - Watch decimal precision (JPY has 0 decimals, some currencies 3).
- **Sprint 7 (trips):** depends on Sprint 6. Pay-backs (`server/owed.ts`, `moneyback.ts`) separate what you paid from your share.
- **Sprint 8 (receipts):**
  - The local reader (`server/reader/`) extracts lines, merchant, date and total, not items.
  - Splits are `splitParts` in `ledger.ts` and `splitOff`/`joinBack`.
  - Receipts attach as transaction pictures or documents.
  - Switch `receiptMatches` to `compare`.

---

## The full roadmap, as set by the owner

### Phase 1: Intelligent automation

#### Sprint 1: Intelligent transaction matching (done; see above)
- **Signals to use:** references; normalised merchant names and known aliases; account and card identity; amount and direction; dates and time proximity; currency; existing source relationships.
- **Outcomes:**
  - High confidence: reconcile automatically.
  - Uncertain: send to Needs you review.
  - Distinct: keep both.
- **Must also:**
  - work whichever source arrives first;
  - offer a side-by-side review with the reason and the actions Same purchase / Different purchases / Review later;
  - support undo;
  - preserve categories, notes, attachments and splits;
  - be designed for future notifications, foreign currency and receipts.
- **Required regression tests:**
  - identical amounts at different merchants;
  - several purchases at one merchant on one day;
  - naming variations;
  - repeated Shortcut deliveries;
  - delayed captures;
  - the statement arriving before the capture;
  - tips and adjusted amounts;
  - refunds and reversals;
  - ambiguous multiple candidates;
  - import undo and reversing a reconciliation.

#### Sprint 2: Bank notification capture
- **Objective:** extend the Apple Pay Shortcut setup to capture transactions made outside Apple Pay, through an optional iPhone Shortcut automation on eligible banking-app notifications.
- **Before starting:** research Arc's bank notification automation, and check current iOS Shortcuts capabilities against Apple's documentation.
- **Where the bank gives enough detail, support:**
  - physical card purchases;
  - online transactions;
  - direct debits;
  - subscription payments;
  - salary and incoming payments;
  - refunds;
  - bank transfers.
- **Banks to prioritise:** American Express, Lloyds, Starling, Chase, Capital One, Santander. Don't assume formats or claim compatibility without testing representative examples.
- **Parsing:** an extensible local parser extracting merchant, amount, currency, account identifier, direction, date and time, and reference.
- **Reuse:** the capture endpoint, authentication, retry, account mapping and reconciliation.
- **Sources:** identify each one (Apple Pay, bank notification, manual entry, statement import). A purchase seen by Apple Pay, a notification and a statement appears once in the ledger.
- **Privacy:**
  - process on the device wherever possible, and filter irrelevant notifications there;
  - exclude authentication codes, security alerts, marketing and declined transactions;
  - don't keep unnecessary sensitive content;
  - credentials stay revocable and send-only;
  - keep the existing notification privacy behaviour;
  - never guess whether an ambiguous notification is a completed transaction.
- **User experience:** turn Settings › iPhone purchases into a unified transaction capture setup with:
  - guided setup;
  - account mapping;
  - connection testing;
  - recent captures;
  - failed or incomplete captures;
  - clear explanations of why something needs review;
  - separate controls for each source.
- **Instructions and testing:** give exact manual Shortcut steps, and clearly separate simulated testing from testing on a real device.

### Phase 2: Smarter money management

#### Sprint 3: Cover overspending
- **Objective:** let the user temporarily redistribute a month's budget when a category is overspent.
- **Behaviour:**
  - Offer a contextual "Cover overspending" action on an overspent category.
  - Example: Eating Out is £18 over and Shopping has £60 left. Move £18, so Eating Out has £0 left and Shopping £42.
  - Cover from another eligible category, from several categories, or from Unallocated where appropriate.
  - Suggest sources based on remaining balances, spending patterns and upcoming commitments.
  - Show the before-and-after impact before confirming.
- **Financial rules:**
  - adjustments apply to the selected month only;
  - keep future recurring limits, percentage-based definitions and rollover behaviour;
  - never create artificial income or expenses, or move money between real accounts;
  - prevent double allocation;
  - support partial coverage and undo;
  - keep an adjustment history.
- **Integration:** fit into the existing Budgets and Unallocated pages.
- **Testing:** test the effect on Free to spend, Unallocated, budget progress and future months.

#### Sprint 4: Retroactive categorisation rules
- **Objective:** let rules apply to existing transactions, and explain how each transaction was categorised.
- **Live preview** when creating or editing a rule. Example: 38 matching transactions found, of which 24 are already right, 11 would change, and 3 conflict with another rule.
- **The user can:**
  - preview affected transactions;
  - choose a historical date range;
  - exclude individual transactions;
  - apply to past transactions, or to future ones only;
  - undo a historical update as one operation.
- **"Why this category?"** names the source: a user-created rule, an existing merchant association, historical behaviour, built-in merchant recognition, or a manual choice. Show an explanation only when stored information supports it.
- **Protected by default:** manually categorised transactions, splits, transfers, refunds and other sensitive types.
- **Conflicts:** explain rule conflicts and precedence clearly.
- **Consistency:** use the same categorisation logic for manual entry, Apple Pay, notifications and statement imports.

#### Sprint 5: Subscription merging
- **Objective:** detect a subscription that appears under several merchant descriptions (for example NETFLIX.COM, NETFLIX INTERNATIONAL and NETFLIX LONDON GB), using:
  - normalised names;
  - payment intervals;
  - historical amounts and payment dates;
  - accounts;
  - existing recurring payment history.
- **Preview before merging:**
  - the transactions being grouped;
  - combined payment history;
  - current price and historical price changes;
  - billing frequency;
  - total paid;
  - next expected payment.
- **The user can:** merge, dismiss a suggestion, associate merchants by hand, and undo a merge.
- **Keep:** the original descriptions and ledger entries.
- **Don't merge** separate subscriptions from one provider (several Apple subscriptions, family accounts).
- **Support** subscriptions that change account or price, or are cancelled and later resume.
- **Count once:** a merged subscription counts once in bills, forecasts and recurring spending.

### Phase 3: Travel and currencies

#### Sprint 6: Automatic currency conversion
- **Objective:** foreign transactions appear immediately, without the user calculating the GBP amount. GBP stays the base currency.
- **Keep for each foreign purchase:**
  - the original amount and currency;
  - the estimated and confirmed GBP amounts;
  - the rate, rate date and rate source;
  - the confirmation status.
  - Example: €24.00, estimated £20.40, confirmed £20.63, a difference of +£0.23.
- **Display:** distinguish estimated from confirmed amounts with typography and status indicators.
- **Confirmation:** when the statement or another authoritative source gives the real amount, reconcile it and update affected calculations exactly once.
- **Technical:**
  - research reputable exchange-rate sources, and present the provider and its privacy implications for approval;
  - prefer a keyless source with locally cached rates;
  - never send transaction details to the provider;
  - work offline with cached rates, and mark stale rates;
  - allow manual conversion when no rate is available;
  - respect each currency's decimal precision, and avoid floating-point money;
  - keep historical rates;
  - support foreign refunds and adjusted transactions.
- **Accuracy:** don't assume the difference between the estimate and the bank's rate is a fee. Keep budgets, balances and reports accurate.
- **Next:** prepare for Trip mode.

#### Sprint 7: Trip mode
- **Before starting:** research Arc's Trips and Travel pages.
- **Creating a trip:**
  - name, destinations, start and end dates;
  - budget, currencies, optional category budgets;
  - accounts used;
  - whether pre-booked costs are included.
  - Example: Munich 2027, 19–21 February 2027, £250 excluding flights.
- **While the trip is active, show:**
  - total budget, spent and remaining;
  - daily allowance and average daily spending;
  - estimated final cost and days remaining;
  - spending by category and by currency;
  - recent transactions;
  - pending currency confirmations.
  - A compact summary on Overview when relevant.
- **Associating transactions:**
  - suggest them from dates, currency, merchant and other context, with manual inclusion and exclusion;
  - support flights bought before departure, accommodation deposits, charges after returning, several currencies, shared expenses, refunds and cash;
  - don't automatically include UK subscriptions or household spending;
  - a trip is an association alongside categories: a restaurant can belong to both Eating Out and Munich 2027 without being counted twice;
  - integrate pay-backs, to separate the total paid from the personal share.
- **Completed trip summary:**
  - final personal cost, and total group cost where available;
  - budget variance;
  - daily and category breakdowns;
  - largest purchases;
  - currency conversion differences;
  - outstanding repayments;
  - comparison with earlier trips where meaningful.
  - It updates when delayed transactions are confirmed.
- **Throughout:** useful before, during and after the trip.

### Phase 4: Intelligent receipts

#### Sprint 8: Itemised receipt scanning
- **Before starting:** review the existing receipt reader and transaction splitting.
- **Extract where available:** merchant, date, total, item descriptions, quantities, prices, discounts, taxes and service charges.
  - Example: Tesco £42.00, split as Chicken (Groceries) £8, Rice (Groceries) £4, Cleaning items (Household) £12, Protein powder (Fitness) £18.
- **Categories:** suggest per item, from local rules, past corrections and the existing categorisation.
- **The user can:**
  - correct descriptions and prices;
  - change categories;
  - select several items together and assign them to categories;
  - combine similar items;
  - exclude bad OCR lines;
  - review discounts and unmatched amounts;
  - save the result as one split transaction.
- **Financial integrity:**
  - the receipt total and the splits must reconcile exactly before saving;
  - handle discounts, multi-buys, rounding, missing items, unreadable lines, service charges and VAT-inclusive receipts;
  - never invent prices or apply VAT twice;
  - show any remaining difference and allow manual correction.
- **Integration with existing transactions** (an Apple Pay capture, a notification or an import):
  - suggest the existing transaction and attach the receipt to it;
  - keep its payment and reconciliation history;
  - update its category splits without duplicating the expense.
- **Keep** existing attachments and local processing, with a graceful manual fallback on unsupported devices.
