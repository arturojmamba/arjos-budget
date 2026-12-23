# Apple Pay purchases from your iPhone

Status: done, 2026-12-11.

## Why

- A card purchase only reaches Coil when the statement is imported, days or weeks later, so budgets lag behind what you've spent.
- The iPhone already knows each Apple Pay purchase as it happens: the Shortcuts **Transaction** automation (iOS 17+) gives the amount with its currency, the merchant and the card. It gives no transaction id, some issuers leave the amount or merchant empty, and on iOS 18 the date and currency code sit under "Show More".

## Decisions

- **A capture is a purchase as soon as it's complete.** It's recorded as an ordinary hand-entered expense on the card's account, categorised like any other, so budgets and Free to spend count it straight away. Nothing else learns it came from a phone.
- **It's confirmed by the statement, not replaced by it.** On import, a statement row the matcher is sure is this purchase (same amount and account, from 1 day before to 4 days after, **and names that agree**; docs/specs/matching.md) is linked to the capture (the bank description and the statement's hash are attached), so its category, notes and pictures stay. Its state, Awaiting statement or Statement confirmed, is worked out from that link, never stored twice.
- **Coil doesn't guess between purchases.** Pairs are made nearest date first across the whole file. A row that two captures fit equally well, a row under a name Coil doesn't know, and a row up to 30% more than a capture at the same place (a tip) go to **Apple Pay to check**, side by side with why, with "Same purchase", "Different purchases" and "Review later". A second genuine purchase at the same price is a row with no capture left, so it's added on its own. (Until 1.21.42 names weren't compared: see matching.md.)
- **A match can be undone on its own.** "Not the same purchase" on a confirmed purchase splits it back into two (matching.md).
- **A refund never confirms a purchase.** Money back is matched by the existing refund rules.
- **Missing details are asked for, one at a time.** No amount, a foreign currency (it asks what it cost in pounds), an unknown card (it asks which account) or no merchant: the capture waits and asks only for that. Mapping a card settles every capture waiting on it.
- **Retrying is safe.** The Shortcut writes each purchase to a file on the phone before sending and clears it only when Coil answers `sent: yes`, so a Mac that's asleep or away just means it's sent next time. Each capture carries an id made on the phone; the same id twice is kept once (and counted, so you can see it was retried).
- **The key can only send captures.** `POST /api/capture` with `Authorization: Bearer coilcap_…` is the one route it opens, before the passcode lock, so it works while Coil is locked. Only a SHA-256 of the key is stored. Revoking it refuses the Shortcut at once.
- **No amounts leave Coil.** The reply the Shortcut shows as a notification names the merchant and account only (DESIGN.md › Privacy).
- **An empty send is a test.** Setup waits for it and says when it arrived.

## Where

- `server/captures.ts`: keys, reading the Shortcut's values, receiving, settling, review, linking a statement row.
- `server/matching.ts`: whether a capture and a statement row are one purchase. `server/importers/classify.ts`: capture matching in `findMatches`. `server/importers/import.ts`: linking on commit; Undo puts a tipped amount back.
- `web/components/Captures.tsx`: Settings › iPhone (iPhone purchases until 1.21.43, then iPhone capture), Payments to check (until 1.21.43, Apple Pay to check; on Import and in Settings), recent captures.
- Bank alerts, the second source of captures, and how Apple Pay and an alert for one payment count once: docs/specs/notifications.md.
- `tests/captures.test.ts`.

## The Shortcut

The steps are in Settings › iPhone, filled in with this Mac's address and the key. Since 1.21.43 the reply also carries `notify`; for Apple Pay it is always `yes`, so a Shortcut made before then behaves as it did.
