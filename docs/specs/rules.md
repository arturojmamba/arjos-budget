# Rules that fix past transactions, and why a category was chosen

Status: done and released, 2026-12-12 (Sprint 4, 1.21.47). Terms are defined in GLOSSARY.md under Categories.

## The question

"I've just made a rule for Greenleaf. Can it fix the ones I already have, and show me what changes before it does?" Then later: "Why is this in Groceries?"

Arc can apply a rule to past transactions. Coil does the same, and adds three things:
- a preview of every transaction the rule would change;
- what it leaves alone, and why;
- an Undo for the whole change, at any time.

Coil also records where each category came from, so "Why this category?" says only what Coil actually stored.

## The journey

1. **Open the rule.** In Categories › Auto-categorise rules, open a new rule or an existing one and fill it in.
2. **Read the summary.** Under **Past transactions**, one sentence says what the rule matches among the transactions you already have. For example: "24 match in the last 12 months: 12 would change, 8 are already right, 2 are kept as they are and another rule handles 2."
3. **Choose what it applies to.** "New ones only" is the default. Choosing **Past ones too** opens the list. The range is **Last 12 months** (the default), **All time** or **Choose dates**.
4. **Check the lists.** There are up to three tabs, and each list pages (no scroll bar):
   - **Would change · n**: ticked. Each row reads "Groceries › **Eating Out**". It also says when pay-backs move with it, and when the rule takes over a transaction another rule set. Untick a row to leave that transaction alone.
   - **Kept · n**: unticked, with the reason: you chose it, split across categories, a refund, you left it without one, the category of its bill, or "how it was set wasn't recorded". Tick a row, or **Tick all**, to include them.
   - **Another rule · n**: no checkboxes. Each row names the rule that wins, the category it sets, and why that rule is checked first: it's longer, it's newer, or it's set to go first. Conflicts are explained here, not resolved.
5. **See the effect.** **Before and after** lists each monthly budget the change pushes over or back under, by month. It also says how many pay-backs move with their purchase. Free to spend and balances never change. The server works this out by saving and rolling back, so it is exactly what saving does.
6. **Save.** The button becomes **Save and change 12**. The toast says "Rule saved · 12 past transactions changed" and offers **Undo**.
7. **Undo later if needed.** The rule's dialog lists **Past changes**, with Undo for each. Undone changes stay greyed.
8. **Ask why.** Under a transaction's Category, **Why this category?** opens to one line, such as: "Your rule: the description contains "greenleaf" › Eating Out. It changed this past transaction 12 Dec 2026, with 11 others." It then offers **Open rule · Undo those 12**.

Rules that make a transfer, or only rename, apply to new transactions only, and the dialog says so.

## Where a category came from (`postings.category_source`)

| Source | Set by | What it keeps (`category_basis`) |
|---|---|---|
| `you` | Adding or editing by hand, bulk categorise, choosing in Needs you, deleting a category (`movedFrom`) | `movedFrom` when moved |
| `rule` | Any rule, at import, capture, receipt, or a rule run | `category_rule_id`, the rule's pattern and match type at the time, and `category_run_id` for a run |
| `history` | "Like last time" | The earlier transaction's id, date and description |
| `smart` | Coil's built-in list of well-known places | The word it recognised |
| `payback` | Money back following its purchase | — |
| `bill` | Recording a bill's payment | The bill's id and name |
| NULL | Anything categorised before 1.21.47, or no category | — |

- **The API never accepts a source from the client.** Hand entry is always `you`.
- **Editing a transaction keeps its source if the category didn't change.** A changed category becomes `you`. Splits copy the source. Transfers clear it. Undo import restores it.

There is **one categorisation path**: `categorise()` in `server/importers/categorise.ts`. Every route goes through it: statements (with the transfer hint), both Apple Pay and bank-alert capture paths, receipts, a statement row kept apart, and the suggestion while typing. It tries, in order: rule, history, transfer hint (statements only), then smart. `only: 'expense' | 'income' | 'category'` keeps a guess only if its kind fits.

## Rules (server/rulepast.ts)

**What a rule matches.** It matches the description, its normalised form, or the first part of the bank's description. Only expense and income transactions within the dates count.

**Which group each transaction falls in.** Coil checks these in order:
1. **Can't be changed** (counted, never listed): transfers, repayments paid outside your accounts, money back linked to a purchase, and transactions whose kind doesn't fit the rule's category.
2. **Another rule:** a rule that's checked earlier also matches. The order is priority, then longer text, then newer.
3. **Kept:**
   - a split;
   - already right (counted as "already right", not listed);
   - a refund;
   - skipped;
   - you chose it;
   - a bill's;
   - unrecorded (a category with no source).

   Kept transactions change only if you tick them.
4. **Would change:** everything else, including transactions another rule set. They say "takes over".

**No longer matches.** When you edit a rule, transactions it set before that no longer match are counted. They stay as they are.

**A run** is one save that changed past transactions:
- It records every posting's category, source, rule, basis and run from before the change (`rule_run_changes`).
- Each changed posting gets source `rule`, the rule's id and pattern, and the run's id.
- Pay-backs follow their purchase through `syncFor`.

**Undo** puts back what the run changed, as one operation, and marks the run undone. It skips, and counts, a posting that:
- is gone;
- has a category or run that has changed since;
- had a previous category that's been deleted, or no longer fits.

Undo can't be run twice.

**Suggested rules.** Filling in past transactions from suggested rules (Categories › Rule suggestions) makes one run per rule, so its toast offers Undo too.

**Budgets.** Only monthly budgets are checked. Covers stay as saved: if a budget that gave a cover now has less left, it simply shows as over.

## API

New endpoints:
- `POST /api/rules/preview`: body is the rule plus `past: { from, to, exclude, include }`; it returns the groups, items, counts, budgets, pay-backs, takes over and no longer matches;
- `GET /api/rules/:id/runs`;
- `POST /api/rules/runs/:id/undo`;
- `GET /api/transactions/:id/why`.

Changed endpoints:
- `POST /api/rules` and `PUT /api/rules/:id` accept `past` and return `run: { id, changed } | null`;
- `GET /api/transactions/:id` adds `categoryWhy`;
- `POST /api/rules/bulk` adds `runs`.

`POST /api/capture` is untouched.

## UI

- `web/components/RulePast.tsx`: `PastTransactions`, `PastChanges`, `WhyCategory`, `usePastPreview`.
- `web/ruleWords.ts`: the wording.
- `RuleForm` in `web/pages/Categories.tsx`.
- "Open rule" goes to `#/categories?tab=rules&rule=<id>`.
