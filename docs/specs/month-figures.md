# One module for what a month's figures mean

Status: agreed and done, 2026-12-03.

## Why

ADR 0001 says every screen must agree on a month's figures, but each screen works them out with its own SQL:

- `reports.totals` repeats `monthTotals`, and about 20 more spending queries are spread over 7 files.
- Transactions groups and filters a month by date. Overview, Reports, Budgets and Plan use the month a transaction counts towards. They differ for early pay, pay-backs and transfers, so Transactions' month totals don't match the other screens.
- Saved is worked out by the month it counts in (`SAVED_SQL`) and by date (`plan.savedInto`).
- "Everyday spending" has four meanings: Plan's, Can I afford it?'s, Budgets' and the emergency fund's.
- The Interest & Fees category is found by its name in 6 files.

A shared bill's pay-backs were counted twice in Free to spend (fixed on its own before this work; see the test in `tests/bill-shares.test.ts`). It's the kind of mistake this module is meant to stop.

## Decisions

- **One month-figures module.** It owns, for a month or a range: spending, income, Saved, everyday spending, interest and fees, and their breakdowns by category. Plan, Reports, Budgets, Insights, Overview, Can I afford it? and Transactions ask it instead of writing their own SQL.
- **A month is the month a transaction counts towards, everywhere.** That includes Transactions: its month view lists, and totals, what counts in that month. A row whose date is in another month shows a "counts in December" note. A custom date range that isn't whole months still goes by date.
- **Everyday spending has one meaning:** spending that isn't on a bill you've set up, with a shared bill's pay-backs counted with the bill. Plan, Free to spend and Can I afford it? use it.
- **Other questions get their own names, defined in the same module.** Budgets' set (spending outside fixed categories and Interest & Fees) is *budgeted categories*. The emergency fund's (fixed categories plus Groceries and Transport) and the 50/30/20 split's "needs" (the same plus Education) become one set, *Essentials*, with Education.
- **Interest and fees stay in everyday spending but are given on their own line.** They still reduce Free to spend. The Interest & Fees category is found by a fixed role, not its name, so renaming it breaks nothing.
- **Saved has one definition:** money from an everyday account into savings, less money back out. Moving between savings accounts is neither. A month's Saved goes by the month it counts in; Plan's "has this saving arrived?" check keeps its date window but uses the same rule.

## Steps

1. The month-figures module with spending, income and Saved; `monthTotals`, `reports.totals` and `savedIn` become it. A test that Overview, Reports, Plan, Payday and Transactions (filtered by the month it counts towards) give the same figures for one fixture month. (Done: `server/monthfigures.ts`, `tests/month-figures.test.ts`.)
2. Transactions' month goes by the month a transaction counts towards, with the "counts in" note. The agreement test covers Transactions. (Done.)
3. Everyday spending, budgeted categories and Essentials move into the module; Plan, Can I afford it?, Budgets and Goals use them. (Done.)
4. Interest & Fees by role (a migration marks the category), and its own line in the month's figures. (Done: v25 adds `categories.role`; the line shows under Everyday spending on Bills and Overview.)
5. The rest of the screens' own spending SQL (Insights, Budgets' history, Reports' breakdowns) moves onto the module. (Done: breakdowns by category, month, week, day and posting, each adding up to the month. Left where they are, as different questions: transaction lists (Transactions, biggest purchases, merchants), card statements and interest per account (Debts), finding your pay (Payday), savings interest for the allowance, and Can I afford it?'s card share.)

Each step is its own commit, with its own tests.
