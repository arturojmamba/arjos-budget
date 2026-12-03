# One pay-back model for shared bills and split payments

Status: agreed and done, 2026-12-03. Follows [the ledger](ledger.md).

## Why

"Someone pays you back their share" worked two ways. A split payment (`owed.ts`) links each pay-back to what that person owes, files it in the payment's category and month, and can be unlinked. A shared bill (`shares.ts`) only gives matching money in the bill's category, in the month it arrives, with no link: it can't be undone, doesn't follow the bill payment when that's edited, and counts in a different month from a split payment's pay-back. The only code the two shared was the name match.

## Decisions

- **One model, two sources of what's owed.** What someone owes is always an owed entry on a payment. Split with people creates them by hand. A shared bill creates them itself: when one of its due dates is matched to a payment, each person sharing it is owed their amount on that payment. Pay-backs link, are filed, locked, unlinked and undone the same way for both.
- **A pay-back counts in the month of the payment it pays back.** For a shared bill, that's the month of the bill's payment for that cycle, even if the money arrives the month after.
- **A pay-back that arrives before its bill payment waits.** It stays plain money in. When the bill payment is matched and the owed entries are created, matching pay-backs already in are linked and refiled. A bill only marked paid by hand (no transaction) has nothing to be owed on, so its pay-backs wait the same way.
- **Missed cycles stay in Owed to you until you forget them.** A shared bill's unpaid cycle is listed with split payments, with Forget it. Nothing drops off by itself.
- **Matching.** Name in the description (any word order, or the person's own match text), no more than they still owe, and the person's account when one is set. A split payment's pay-back is looked for up to 60 days after the payment. A shared bill's is looked for in that cycle's window: from halfway since the previous due date to halfway to the next, so it can come before the bill payment.
- **Changing who shares a bill, or how much, applies to cycles not paid back yet.** Cycles with a pay-back linked keep their amount; an owed entry can't drop below what's been paid.
- **Unlinking a bill payment** (the bill's cycle is unmatched or the payment deleted) releases its pay-backs, as deleting any payment does today, and removes its owed entries.
- **Past shared-bill pay-backs are linked where they match.** A one-off migration creates owed entries on past matched bill payments and links the money in that matched by name and window. Some move from the month they arrived to the bill's month. Those that don't match keep their category, unlinked.
- **The Plan still budgets your share of a bill.** Committed money counts only your share of shared bills, from the share amounts, as before.

## Steps

1. Owed entries for shared bills: `owed` gets the share it came from; matching a bill payment creates them, unmatching removes them; share edits update unpaid cycles. (Done.)
2. One matcher for both sources, used by import, by "Paid back" and when owed entries are created. Import stops filing shared-bill money by category (`shareCategoryFor`) and links it instead. (Done.)
3. Bills page and Payday read cycles from owed entries; "apply to past" on the share form is replaced by linking. (Done.)
4. Migration of past shared-bill pay-backs. (Done: linked when the bill's cycles become owed on upgrade; those filed into the bill's category the old way are plain money in if unlinked.)

Each step is its own commit, with its own tests.
