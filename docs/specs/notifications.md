# Payments your banking apps tell you about

Status: done, 2026-12-12 (1.21.43), approved by the owner. Sprint 2 of the automation roadmap.

## Why

- Apple Pay captures (docs/specs/captures.md) only see Apple Pay. A physical card, an online payment, a direct debit, a refund or your salary still waits for the statement, so budgets lag.
- Most banking apps already send a notification for each of these. iOS 27 lets a Shortcut automation run when an app's notification arrives, and read its title and text.
- One card payment can now be seen up to three times: Apple Pay, the bank's alert and the statement. It has to count once (docs/specs/matching.md).

## Decisions

- **A second source of captures, not a new pipeline.** A bank alert goes through the same endpoint (`POST /api/capture`), key, retry file, card mapping and matcher as Apple Pay. Each capture records its `source`: `apple_pay` (the default, so every existing capture and every existing Shortcut is unchanged) or `notification`.
- **Read on the Mac, by rules.** `server/notifications.ts` reads the alert: amount and currency, direction, kind (purchase, refund, direct debit, income, transfer), the other party, the card or account's last four digits and the bank's reference. No AI and no cloud service reads it. The iPhone filters first: the automation only runs for the bank apps you choose, and stops on codes, security words and alerts with no amount, so those never leave the phone.
- **Coil never guesses that an alert is a completed payment.** These are turned away and never become a capture:
  - one-time codes and security or sign-in alerts (their text is never kept, not even masked);
  - declined or failed payments;
  - anything pending, scheduled, due or upcoming;
  - offers, balances and reminders (no payment words);
  - anything Coil can't read: two different amounts, or words for money in and out at once.

  Each is listed under **Couldn't use** for 30 days with the reason. Only an unreadable alert keeps its text, with every run of 4+ digits masked except the amount and a card's last four.
- **No bank's format is claimed.** There are no real alerts from any bank yet, so `BANKS` only names the apps, all marked untested. Instead Coil learns layouts from you. The first alert in a layout it hasn't seen from that app waits (`confirm`) with its masked text and what Coil read from it. **Yes, count it** remembers the layout (`notification_formats`), and later alerts in it count on their own. The layout is the message with its amount, name and numbers taken out. The masked text is deleted once you've answered.
- **A transfer between your own accounts always waits** (`transfer`), even in a known layout. Spaces, pots, vaults, "to savings" and card repayments are recognised. Counting one side would be wrong on both accounts, and only the statement says which two. **Yes, leave it to the statement** dismisses it; **No, it's to someone else** makes it a payment (which then needs a name).
- **Money in is income** when it isn't a refund. Its category comes from your rules or Coil's built-in list, and only an income category fits. A refund is money back on spending, as with Apple Pay.
- **Card mapping is reused.** An alert's card is the app's name plus the last four digits it gives ("Lloyds ••1234"), or just the app's name when it gives none. You map each to an account once in Cards and accounts, so two cards in one app (Lloyds debit and credit, Amex Gold and BA) go to the right accounts.
- **Apple Pay and the bank's alert are one payment** (`sightingsFor`, `linkSighting`). The matcher compares them as it compares a capture with a statement row:
  - only from different sources;
  - on the same account, amount and direction;
  - a day either side;
  - nearest in time first, and never two alerts against one Apple Pay capture.

  When the matcher says `same`, the later capture joins the first one's purchase (`same_as`) and adds nothing. When it's `unsure`, the later capture waits (`seen`) with both side by side. Joining is checked **before** the layout question: it adds nothing to what counts, so an alert in a new layout still joins without asking. Each match is recorded in `match_decisions` with `other_capture_id`.
- **Every order of arrival works:** Apple Pay, alert and statement, in all six orders, give one purchase confirmed by the statement, and both captures point at it. The capture that counts the payment is the one the statement attaches to (`same_as IS NULL`); a second sighting is never a statement candidate.
- **"Not the same payment"** on the purchase splits the latest match: a second sighting gets a purchase of its own. Splitting a statement-first match moves a second sighting along with its capture. Undoing an import re-settles both captures in order, so they find each other again.
- **Each source can be switched off** (Settings › iPhone › What your iPhone sends). What it sends is answered `sent: yes` (so the phone's waiting file empties) but nothing is kept. The empty test still works.
- **Quiet unless it needs you.** The reply has `notify: yes|no`. An alert Coil used is `no`, so you don't get a second notification for a payment your bank just told you about. Anything that needs you, and every Apple Pay capture (as before), is `yes`. No reply ever includes an amount.

## Where

- `server/notifications.ts`: reading an alert (`readNotice`, `maskDigits`, `shapeOf`), layouts you've checked, Couldn't use.
- `server/captures.ts`:
  - `receiveNotice`, sources (`sourcesOn`, `setSource`, `sourceStatus`);
  - `settle` (sightings first, then the statement, then the layout and transfer questions);
  - `sightingsFor`, `linkSighting`, `sightingMatches`, `matchSighting`, `tryNotice`;
  - `unmatch` for capture-to-capture matches, `seenByOf`.
- `server/app.ts`: `PUT /api/captures/sources`, `POST /api/captures/try`, `GET` and `DELETE /api/captures/failures[/:id|all]`, `DELETE /api/captures/layouts/:id`, `POST /api/captures/:id/sighting`. `/api/captures/setup` adds `sources`, `banks` and `layouts`; `/api/captures/review` adds `sightings`; `/api/transactions/:id/match` adds `seenBy` and `between`.
- `web/components/Captures.tsx`: What your iPhone sends, Set up your iPhone (both automations), Cards and accounts, Payments to check (new: Read right?, Money moved between your accounts?, Is this the same payment?), Try a bank alert, Recent captures, Couldn't use, Bank alert layouts you've checked. `TransactionForm.tsx`'s `MatchNote` names every source that saw the payment.
- Migration v40 (additions only):
  - on `captures`: `source`, `app`, `kind`, `reference`, `parser`, `same_as`;
  - `match_decisions.other_capture_id`;
  - new tables `capture_failures` and `notification_formats`.
- `server/demo.ts`: the demo household has Apple Pay and Northbank captures, one payment seen by both, and one of each question.
- `tests/notifications.test.ts` (23 tests, six of them one per order of arrival).

## The Shortcut (iOS 27)

The steps are in Settings › iPhone › Setup steps, key and test › When it sends › Bank alerts, filled in with this Mac's address and the key:

1. **Automation › + › Notification**, choose one banking app, Run Immediately, Notify When Run off. Make one automation per app.
2. **If** Body contains `code` / `declined` / `verify` / `password` → **Stop This Shortcut**.
3. **Match Text** `[£€$]\s?\d|\d\s?(GBP|EUR|USD)` in Body; **If** there's no match → **Stop This Shortcut**.
4. **Format Date** and **Random Number** for an id.
5. **Dictionary** with `source` = `notification`, `app` (typed), `id`, `title`, `body` and `date` (ISO 8601).
6. **Text** → **Append to Text File** `Coil/waiting.txt`.
7. **Run Shortcut** Send to Coil.

Send to Coil gains one step: show the reply only when `notify` is `yes`.

The names Shortcuts gives the trigger and its fields (Title, Body) come from third-party write-ups of iOS 27, not Apple's own documentation. Check them on the iPhone before relying on these steps.

## Testing

- **Simulated** (no phone): Settings › iPhone › **Try a bank alert** reads pasted text and says what Coil would do, saving nothing. `tests/notifications.test.ts` covers parsing, every order of arrival, transfers, income, privacy and switching sources off. All alerts in it are invented for a made-up bank.
- **On the iPhone** (the real test):
  1. Tap Send to Coil for the connection test.
  2. Make a small card payment without Apple Pay.
  3. Check Recent captures, then Payments to check for the first layout from that bank.
  4. Pay with Apple Pay and check the two sightings count once.

## Limits

- No bank's alerts have been checked against real ones. Every bank starts with one question per layout, and wording the rules don't know ends up under Couldn't use. Real, redacted alerts from Lloyds, Amex, Starling and Revolut would let each be tested and marked so.
- A bank that names no card or account last four can map only one account per app.
- An alert is matched against captures and statement rows, not against a payment you added by hand.
- Apple Watch payments show no iPhone notification, so only Apple Pay sees them.
- A layout is per app: the same wording from two apps is learned twice.
- Statement import's preview labels a matched money-in capture's row as spending (`classify.ts` `fromCapture`). Linking doesn't change the purchase's kind, so nothing counts wrong.
