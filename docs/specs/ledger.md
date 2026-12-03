# The ledger owns every change to a transaction

Status: agreed 2026-12-03, landing in steps.

## Why

Writes to `transactions` and `postings` were spread over nine files, and each rule a transaction must obey was applied only where a caller remembered it. Three code paths turned a payment into a transfer with three different month rules. Recategorising in bulk or fixing a doubled card payment left pay-backs behind. Undoing an import left links, moves and merges in place. Bill matching ran only for transactions added from the form or an import.

## Decisions

- **Only writer.** `server/ledger.ts` is the only module that writes `transactions` and `postings`. Other modules call named ledger operations (create, edit, recategorise, make a transfer, move a posting, attach a fingerprint, delete). A test lists any raw write outside the ledger and must stay empty.
- **A transfer counts in the month the money left.** When a payment becomes a transfer (a card repayment matched from both sides, a payment linked to a debt), its funded month is that of the paying side's date.
- **Pay-backs follow their original, or the change is refused.** Recategorising, changing the month or deleting a category moves linked pay-backs with the original. Turning a payment that people owe you part of into a transfer is refused with a message naming them: who paid back (unlink that first), or who still owes (remove Split with people first). Deleting the payment itself still releases its pay-backs, as before.
- **A linked pay-back's category and month are locked.** Its description, date and notes can change. Its category and month stay tied to the original, and an amount above what's owed is refused. Unlinking ("Not a pay-back") frees them.
- **Bill matching happens for every new transaction.** Matching moves into the ledger. Interest and fees the app records itself are marked so they never tick off a bill.
- **Undoing an import reverses everything it did.** Each change an import makes (a link to a hand-entered transaction, a card move, a transfer merge, an attached fingerprint) is recorded with its batch, so Undo can put it back. Imports made before this change keep the old partial undo.
- **Shared-bill pay-backs come afterwards.** This work only routes their category rewrites through the ledger. Merging them with split-payment pay-backs into one model is a separate change.

## Steps

1. Ledger operations, the import change log, and the test that lists raw writes outside the ledger. (Done: `recategorise`, `moveCategory`, `makeTransfer`, `movePosting`, `attachImport`, `undoImportBatch`, `createOutsideEntry`, `updateOutsideEntry`, `refile`.)
2. Import (link, move, merge, undo). (Done.)
3. Debts (link to a debt, outside repayments). (Done.)
4. Money put in. (Done.)
5. Card payments (the doubled-payment fix). (Done.)
6. Admin and rules (bulk recategorise, delete a category, rule fill-in) and shared bills. (Done.)
7. Pay-backs (owed.ts) and bill matching moved inside the ledger. (Done.)

Each step is its own commit, with its own tests.
