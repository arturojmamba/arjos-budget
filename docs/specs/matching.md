# One payment, however many times Coil sees it

Status: done, 2026-12-12 (1.21.42). Sprint 1 of the automation roadmap.

## Why

- Coil sees one card payment up to three times: the Apple Pay capture as you pay, the statement row days later, and (coming) a bank notification. It has to count it once.
- Until 1.21.41 a capture and a statement row were made one on **amount, account and date alone**. A £24.00 Nando's capture and a £24.00 Boots row on the same card and day were confirmed as one purchase, so Boots never counted. The same happened the other way round (a capture arriving after the statement), and undoing that statement's import then deleted the capture's purchase.
- Financial accuracy comes before matching automatically: two purchases merged hide real spending; a purchase asked about is only a moment of your time.

## Decisions

- **One matcher.** `server/matching.ts` compares two sightings of a payment (source, account, signed amount, currency, date, name, the bank's reference) and answers `same`, `unsure` or `distinct`, with its reasons in words. Captures against statements (either order), hand-entered payments against statements, and later bank notifications and receipts all ask it. It is pure: it reads names you've told it about, and writes nothing.
- **What rules a match out** (`distinct`): another account, another currency, money in against money out, two different bank references, too far apart in time (more than 4 days after, or 4 before), a different amount that isn't a tip, or two names that are known different places: both recognised by Coil's built-in merchant list as different brands, or ones you said were different.
- **What makes it sure** (`same`): the bank's reference is the same; or the same amount, account and direction, the statement from 1 day before to 4 days after, and the names agree (see below), and it's the only one that fits.
- **Everything else is `unsure`, and you decide**: the same amount under a name Coil doesn't know ("Five Guys" and "FGJV LTD"), a tip at the same place (up to 30% more), a statement dated 2–4 days before the purchase (the capture's own date may be late), or two captures equally near on different days.
- **A different amount is only a tip at a place whose name agrees.** A "tip" somewhere Coil can't name is another purchase: asking would keep a real purchase from counting while it waits. (Found on demo data: a £4.50 Pret capture went to review against a £5.60 transit charge.)
- **Names agree** when, after dropping store numbers, references, card-reader prefixes (`SQ *`, `SUMUP *`, `ZETTLE_`, `PAYPAL *`…) and filler words (`LTD`, `LONDON`, `STORE`, `CAFE`…), they're the same run of letters, one starts with the other, they share a place word of 3+ letters, or they start with the same word. A small built-in list knows brands the bank and Wallet name differently (Amazon and AMZN, McDonald's and MCD…). Kinds of place in the built-in list ("cafe", "hotel", "gym") never decide anything.
- **Coil learns names from you.** "Same purchase" when only the names were in doubt remembers the two names as one place (`merchant_aliases`); "Different purchases" remembers them as two. Next time it doesn't ask. "Not the same purchase" on a match Coil made on a name it didn't know remembers them as different too; it doesn't when the names matched (that's two visits to one shop).
- **Statement first works the same.** A capture arriving after its statement row is attached to it only if the matcher is sure. If it's unsure, the capture waits (`match`) and doesn't count, since the statement row already does. An import that brings the capture's own row settles it.
- **Sent twice under a new id.** A capture with the same card, place, amount and currency within two minutes of another (by the time the Shortcut sent with it) waits (`duplicate`) instead of counting twice. The same id twice is still kept once without asking.
- **Every match is kept with why** (`match_decisions`): which purchase and statement row, which came first, whether Coil or you decided, the reasons, and what the purchase looked like before. Transactions shows it on a confirmed purchase.
- **"Not the same purchase" splits a match.** Capture first: the statement's fingerprint and amount come off your purchase (it keeps its category, notes, pictures and splits, and waits for its statement again), and the statement row becomes a purchase of its own in its import, so undoing that import still removes it. Statement first: the capture gets its own purchase; the statement row is untouched. Matches made in 1.21.41, before decisions were kept, can be split too, worked out from the capture and the import's record.
- **A match survives splitting the purchase afterwards** (fixed in 1.21.49). Editing a purchase rebuilds its postings; the match and the import's record of what it changed follow the statement's fingerprint to the part that now carries it (`repoint` in `server/ledger.ts`). Taking a match off, by "Not the same purchase" or Undo import, takes back only the difference the statement row made to the amount (a tip), from the part that carries it, then the others on its account, largest first (`takeBackAttached`). It never writes the whole old amount onto one part. Until then, splitting a matched £40 purchase £25/£15 and undoing its import left £55 spent, and "Not the same purchase" could be refused or add £15 nobody spent. Tests: the four `regression:` tests on splitting at the end of `tests/matching.test.ts`.
- **Nothing merges two purchases you've worked on.** Every match puts a statement row's fingerprint on one existing purchase, or a capture onto one statement row it never had details for. So no category, note, picture, split or pay-back has to be chosen between.
- **Undoing an import gives back a late capture's purchase.** A capture that became one of the import's rows is settled again on its own.
- **Review later** keeps a question in Apple Pay to check, marked Later, and out of Needs you for a week.
- **No change for the Shortcut.** `POST /api/capture` takes exactly what it did; the time in its date, when there is one, is now kept as well.

## Where

- `server/matching.ts`: the matcher (`compare`, `compareNames`, `sentence`), names you've taught it (`rememberNames`, `aliasesFrom`).
- `server/captures.ts`: settling a capture (statement first), `judge` and `rowCandidates` (capture first), review (`statementReview`, `captureMatches`, `matchCapture`, `settleDuplicate`, `reviewLater`), `matchOf`, `unmatch`.
- `server/importers/classify.ts`: capture pairing only on `same`; `unsure` rows set aside as `name`; hand-entered payments never linked to a known other place, and captures never matched as hand-entered.
- `server/importers/import.ts`: commit re-asks the matcher; Undo re-settles late captures.
- `server/ledger.ts`: `detachImport`.
- `web/components/Captures.tsx` (side-by-side review), `web/components/TransactionForm.tsx` (`MatchNote`).
- Migration v39: `merchant_aliases`, `match_decisions`, `captures.captured_at`, `captures.later_until`, `captures.duplicate_of`, `import_skipped.later_until`.
- `tests/matching.test.ts`.

## Ready for later

- **Bank notifications (Sprint 2, done)**: an alert is an `Observation` with source `notification`, compared with statement rows exactly as Apple Pay is, and with Apple Pay captures of the same payment (docs/specs/notifications.md). Statements carry no reference, so a reference settles nothing yet.
- **Foreign currency (Sprint 6)**: `compare` already refuses to match across currencies; confirming an estimate is a match on the original amount and currency.
- **Receipts (Sprint 8)** can use `compare` in place of `receiptMatches`' amount-and-date query.

## Limits

- Statements and Wallet give a date but no time and no reference, so a sure match still rests on the names. More purchases are asked about than before, by design.
- A capture on one card and its statement row on another account ("Same card? Move it here") isn't handled.
- Splitting a statement-first match leaves anything you'd added to the statement row (notes, pictures) on it, not on your iPhone purchase.
- A capture Coil kept apart because it couldn't name the other place stays Awaiting statement; nothing yet flags one still waiting after a statement covering its date has come in.
