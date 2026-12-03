# One module that classifies a statement against the ledger

Status: agreed and done, 2026-12-03.

## Why

When you import a statement, each row is checked against what's already in the ledger and given a suggested category. That logic is spread out:

- `previewImport` (`server/importers/import.ts`) runs five matching steps in one long loop, sharing a "taken" set: already imported, imported from another download, entered by hand, filed to the wrong card, the other side of a transfer. Pay-backs run after the loop in date order and override everything else.
- The suggestion order (rule, then history, then transfer hint, then smart guess, then pay-back) is split between `import.ts` and `categorise.ts`.
- `commitImport` re-checks each row's match with its own SQL, and its checks are looser than the preview's:
  - linking to a hand-entered entry doesn't check the date window or "paid outside";
  - moving a payment from the wrong card doesn't check the date or that its other side was imported;
  - pairing a transfer doesn't check the date or that it isn't already a transfer.
- The only way to test matching is to feed `previewImport` a whole CSV.

## Decisions

- **One module classifies a whole statement.** `classify(db, accountId, rows)` takes the parsed rows and gives one decision per row. The decision is either a match against the ledger (and which entry) or a new transaction with a suggestion. The module tracks which entries are already taken and handles the order pay-backs are matched in. Callers don't.
- **Matching comes first, then suggestions.** A row that matches something in the ledger gets no category suggestion. The matching order stays as today: already imported, another download, entered by hand, wrong card, other side of a transfer.
- **Suggestion order is written in one place:** rule, then history, then transfer hint, then smart guess, **with a pay-back overriding all of them**. Evidence that a payment is owed to you beats a merchant rule.
- **Import asks the module whether a match still holds.** For link, move and pair, `commitImport` calls the module's check instead of its own SQL. The rules are therefore the same as the preview's. If the match no longer holds, you still get "preview again".
- **Remembering a rule stays with Import.** Writing a rule changes your settings; the module only reads rules.
- **No change to what you see.** The preview shows the same statuses, actions and suggestions for the same file. The only behaviour change: Import now refuses a match the preview wouldn't have offered.

## Steps

1. **Matching moves into the module.** `server/importers/classify.ts` holds the five matching steps over a whole statement. `previewImport` uses it. Tests give a few rows and a small ledger, with no CSV, covering:
   - each match type;
   - two identical rows not taking the same entry;
   - an exact fingerprint beating a loose match.

   A before/after preview diff on the demo data shows no change. (Done: `server/importers/classify.ts`, `tests/import-classify.test.ts`.)
2. **Suggestions move into the module, in one stated order.** Rule, history, transfer hint, smart guess, then pay-backs (oldest first). Tests pin the order: a rule beats history, a pay-back beats a rule, and smart guesses are used only when nothing else matched. (Done: `classifyStatement` gives one decision per row; the order is written in its doc comment.)
3. **Import re-checks through the module.** Link, move and pair ask the module whether the match still holds, and the separate SQL in `commitImport` goes. Tests cover a match that changed after the preview and is refused: the hand-entered entry was moved out of the date window, the wrong-card payment was imported elsewhere, the transfer side was already paired. (Done: each loose match's conditions are written once in `classify.ts` and used both to find candidates and by `stillMatches`.)

Each step is its own commit, with its own tests.
