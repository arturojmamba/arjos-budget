# Coil roadmap: eight features inspired by Arc

Status as of 2026-12-12: **Sprints 1 and 2 complete, approved and released (1.21.42 and 1.21.43). Sprint 4 (Retroactive categorisation rules) is next, then Sprint 3.** No sprint has been started after Sprint 2. The latest release is 1.21.45 (Overview fixes outside the roadmap, listed under Sprint 2's "State of the work").

**Starting a new conversation?** Read this file top to bottom, then the finished sprints' specs (`docs/specs/matching.md`, `docs/specs/notifications.md`, and `docs/specs/captures.md` for the Apple Pay capture they build on), then DESIGN.md and GLOSSARY.md. Begin the next sprint by planning it (see "How every sprint is run") and waiting for approval.

This file is the source of truth for the roadmap, for how each sprint is run, and for what each finished sprint left behind. It's written so a new conversation can carry on without the one that wrote it. Each finished sprint also has its own spec in `docs/specs/`.

Inspiration: Arc (https://arc.moi/docs/). Research the relevant Arc pages before each sprint, then adapt the best ideas to Coil's own architecture, without copying it.

| Order | Sprint | Feature | Phase | Status | Spec |
|---|---|---|---|---|---|
| 1st | 1 | Intelligent transaction matching | 1 Intelligent automation | **Done** (released in 1.21.42) | [specs/matching.md](specs/matching.md) |
| 2nd | 2 | Bank notification capture | 1 Intelligent automation | **Done** (released in 1.21.43) | [specs/notifications.md](specs/notifications.md) |
| 3rd | 4 | Retroactive categorisation rules | 2 Smarter money management | **Next** | — |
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

## Sprint 2: Bank notification capture (done)

**Objective.** Capture payments made outside Apple Pay from the banking apps' own notifications, counting each payment once however many sources see it.

**Research.**
- Arc's bank-alert automation needs iOS 27. It uses the notification trigger for chosen bank apps, and reads alerts with a model: its cloud, Apple's Private Cloud Compute, or one downloaded to the phone.
- Coil can't send alerts to a cloud AI, so it reads them with local rules.
- The trigger's exact names (Title, Body) come from third-party write-ups of iOS 27, not Apple's own documentation.
- The owner is on iOS 27.2.1, iPhone 15 Pro, and uses Lloyds (debit and credit), Amex (Gold and BA), Starling and Revolut.

### What was built

- **`server/notifications.ts`**: a rule-based reader on the Mac.
  - It reads amount and currency, direction, kind (purchase, refund, direct debit, income, transfer), the other party, the last four digits and the reference.
  - It turns away codes, security alerts, declined, pending and upcoming payments, offers and balances, and anything ambiguous.
  - It masks digits in what it keeps.
- **No bank format is claimed.** There are no real examples yet, so `BANKS` names the apps, all untested. Coil learns **layouts** from the owner instead: the first alert in a new layout from an app waits for "Read right?", and later ones in that layout count on their own.
- **Captures gain a source** (`apple_pay` / `notification`). Bank alerts reuse the endpoint, key, retry file, card mapping ("Lloyds ••1234"), `settle()` and the matcher.
- **Capture against capture:** Apple Pay and an alert for one payment count once, in either order. The second joins the first's purchase (`same_as`). An unsure pair waits as `seen`, shown side by side. Joining is checked before the layout question, since it adds nothing.
- **Transfers between your own accounts always wait. Money in counts as income.**
- **Sources switch off separately.** A switched-off source is answered `sent: yes` but nothing is kept. The reply's new `notify` keeps bank alerts quiet unless they need you; Apple Pay always notifies, as before.
- **UI: Settings › iPhone capture** (renamed from iPhone purchases) has:
  - What your iPhone sends (switches);
  - Set up your iPhone (address, key, Send to Coil, then Apple Pay or Bank alerts steps, test);
  - Cards and accounts;
  - Payments to check (renamed from Apple Pay to check, with three new questions);
  - Try a bank alert (the simulated test);
  - Recent captures (with source);
  - Couldn't use;
  - Bank alert layouts you've checked.

  Needs you says "payments from your iPhone to check". The purchase's match note names every source that saw it.

### Architectural decisions

- One pipeline for every source. The matcher decides capture-to-capture exactly as capture-to-statement; there is still no merging.
- Learning layouts instead of shipping guessed bank templates: accuracy without claiming formats nobody has checked. A verified template can be added per bank later, from real redacted alerts, and marked `tested`.
- Linking before asking: a match that adds nothing to what counts never waits on a question.

### Database changes (migration v40, additions only)

- **`captures`** gets:
  - `source`: `'apple_pay'` by default, so every existing row is unchanged;
  - `app`, `kind`, `reference`, `parser` (`generic`, `learned` or `confirmed`);
  - `same_as`, which references `captures`.
- **`match_decisions.other_capture_id`**: the `arrived` CHECK is unchanged, and a capture match is recorded as `capture_first`.
- **`capture_failures`**: app, reason, masked text only when unreadable; purged after 30 days.
- **`notification_formats`**: app and layout, unique per pair.
- `UNDO_CAPTURES` in `tests/fixtures.ts` drops the two new tables; the new columns go with the tables it already drops.

### API

- `POST /api/capture` also takes `{ source: 'notification', app, title, subtitle, body, id, date }`. Without `source`, a body is read exactly as before. Replies add `notify`, and each result can be `ignored` or `off`.
- New:
  - `PUT /api/captures/sources`;
  - `POST /api/captures/try`;
  - `GET /api/captures/failures`, `DELETE /api/captures/failures/:id|all`;
  - `DELETE /api/captures/layouts/:id`;
  - `POST /api/captures/:id/sighting`.
- Extended:
  - `/api/captures/setup` (sources, banks, layouts);
  - `/api/captures/review` (sightings);
  - `/api/transactions/:id/match` (`seenBy`, `between`);
  - `POST /api/captures/:id/complete` (`confirm`, `notTransfer`);
  - capture views (`source`, `app`, `kind`, `reference`, `notice`, `sameAs`).

### Tests

- `tests/notifications.test.ts` (23 tests) covers:
  - reading every kind of alert, and turning away codes, declined, pending, offers and ambiguous alerts;
  - masking;
  - learning a layout;
  - income and transfers;
  - what is kept and what isn't;
  - switching sources off;
  - Apple Pay unchanged;
  - all six orders of Apple Pay, alert and statement;
  - joining in a new layout;
  - different amounts and known different places;
  - two same-price purchases;
  - unknown names asked and learned;
  - different payments;
  - undoing an import;
  - foreign currency, and the same alert sent twice;
  - Try a bank alert saving nothing.
- No existing test changed. The full suite passes (484). `npm run build` passes. `npm run typecheck` reports only the two errors that predate Sprint 1.
- In the browser (on a demo database in a scratch folder, not `data/finance.db`):
  - Settings › iPhone capture at 1280, 800 and 393×852, in dark and light mode;
  - answering Read right? and Is this the same payment?;
  - Try a bank alert;
  - keyboard on the source switches;
  - no console errors.
- The real `POST /api/capture` with a send-only key: a test, Apple Pay, an alert joining it quietly, a code ignored, a wrong key refused.

### Known limitations

- No real bank alerts have been tested. Every bank asks once per layout, and wording the rules don't know goes to Couldn't use. **Next step: redacted real alerts from Lloyds, Amex, Starling and Revolut**, to test against and mark those banks tested.
- The iOS 27 Shortcut steps are unverified on a device. Field names may differ slightly.
- An alert isn't matched against a payment added by hand, and a bank that gives no last four can map only one account per app.
- Statement import's preview labels a matched money-in capture's row as spending (display only).

### State of the work

- Approved by the owner on 2026-12-12 and released as 1.21.43 (tag `v1.21.43`, on `main`).
- Owner's follow-up when ready: send 2–3 redacted alerts (digits masked, wording kept) from each of Lloyds (debit and credit), Amex (Gold and BA), Starling and Revolut. Add each as a test fixture in `tests/notifications.test.ts`, fix the rules if needed, and set `tested: true` in `BANKS` (`server/notifications.ts`). Also check the iOS 27 Shortcut field names on the owner's iPhone (iOS 27.2.1) and correct the steps in `Captures.tsx` (`BankAlertSteps`) and the spec if they differ.
- The owner set up the bank-alert automations on iOS 27.2.1: one automation per bank app (Lloyds, then copies for Amex, Revolut and Starling), each with the bank's name typed into the Shortcut, because Shortcut Input offered no app-name property. Field names otherwise matched.
- **Open, not yet resolved:** a Starling transfer to Lloyds registered only on the Lloyds side. Likely cause: Starling puts the amount in the notification's title, and the automation's Match Text looks only at the body. Suggested fix: a Text action "Title Body" before Match Text, and match in that. Also check Settings › iPhone capture › Couldn't use, and that the copied automation's trigger app is Starling. (A move between own accounts waits for the statement either way.)
- **Open question to the owner:** why alerts Coil has read don't appear in Transactions. Explained: a capture marked "Needs you" waits in Payments to check (Read right?, card not mapped in Cards and accounts, own-account transfer, same payment?); "Awaiting statement" or "Statement confirmed" means it is in Transactions (possibly under the statement's or Apple Pay's name, or on the mapped account); no row at all means it's in Couldn't use. Waiting on which badge the owner sees.

### Releases after Sprint 2 (outside the roadmap)

- **1.21.44:** Needs you on the Overview pages instead of making the top row taller than Free to spend.
- **1.21.45:** Needs you fills each page using each row's real height (`fillPages` in `web/needs.ts`, measured from a hidden copy of every row), with a slimmer pager, so it no longer shows 2 when 3 fit. The card's list can't scroll (`overflow: clip`), so paging never slides a row under the heading. Tests: `tests/needs-pages.test.ts`.

---

## Considerations for future sprints

- **Every sprint:** run payments through `compare()` in `server/matching.ts`, never a new amount-and-date query. Record any new kind of match in `match_decisions`, adding columns for new sources. Keep "unsure means it waits and doesn't count" wherever another sighting already counts.
- **Next up is Sprint 4, not Sprint 3** (the confirmed order is 1 → 2 → 4 → 3 → 5 → 6 → 7 → 8).
- **Every sprint since Sprint 2:** a payment can now be seen by up to three sources (Apple Pay, a bank alert, a statement). Code that reads `captures` must ignore second sightings (`same_as IS NOT NULL`) wherever it means "the capture that counts this payment"; `captureCandidates`, `captureOfPosting`, `captureStates` and `latestDecision` show how. The next migration is v41; add its undo to `tests/fixtures.ts`.
- **After Sprint 2:**
  - Captures carry `kind`; Sprint 4's categorisation sources should treat a capture's category the same as a statement row's (one `suggest()` path).
  - Sprint 6: a foreign bank alert already waits with need `pounds` and keeps the original amount in `raw.amount`.
  - Sprint 8: a receipt should match against captures too (`sightingsFor` shows how), and a payment's second sighting must never get a separate receipt match.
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
