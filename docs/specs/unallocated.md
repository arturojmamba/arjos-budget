# Unallocated

Status: built 2026-12-12. Terms in GLOSSARY.md (Plan › Unallocated, Keep at least).

## The question

"How much of the money I have now has no job before my next pay?" Free to spend answers it for the calendar month from income; the Payday plan's Buffer from the pay itself. Unallocated answers it from the cash you actually hold.

## The sum (server/unallocated.ts)

From today to the day before your next pay (the end of the month with no pay set up):

    Available cash       current accounts, less goal money in them (as Can I afford it? counts it)
  + Coming in            income expected in the window and not in a balance yet (pay due today, before the statement)
  − Due before payday    bills and loan repayments from current accounts; card payments (below)
  − Left in your budgets this month's monthly spending budgets, what's left of each
  − Planned saving       regular saving and goals' monthly amounts dated in the window
  − Keep at least        your safety margin (a setting, £0 unless set)
  = Unallocated

- **Cards, counted once.** A card you clear each month reserves all it owes now, plus bills charged to it in the window. Spending on it from a budget moves money from "left in your budgets" to "owed on the card", so Unallocated doesn't move; spending outside a budget lowers it once. A card that carries a balance reserves only the payments due in the window; the rest is a debt (Debts).
- **Budgets follow the pay that funds them.** A month your pay no longer funds (pay on the 30th funds next month) leaves its leftover budgets free. A later month the window reaches into counts its budgets for the days before payday (30 of 31 days, say). With no monthly budgets, your usual everyday spending (as Can I afford it? works it out) stands in, and a note says so.
- **Overdue bills** count as due today.
- **The period and the data** are on the page: "Today to 30 Dec", and each account with the date its statement or entries run to. An account more than a week behind gets a note.

## Trying a move

"Try moving money" into a goal, an investment account or a budget shows Unallocated and Keep at least before and after; nothing is saved. A move comes out of Unallocated first, then out of Keep at least (amber, "would come out of what you keep"), then leaves you short (red).

## Doing it

- **Assign to a budget** raises its limit from this month on (budget_amounts, as editing it on Budgets does). It changes the plan; no money moves. Percentage budgets are changed on Budgets.
- **Record the transfer** (a goal's account or an investment account), after you've made it at your bank: a transfer from the chosen current account. A goal that shares its account also gets the money set aside; a goal inside the current account is only set aside ("Set it aside"). This is the only step here that changes balances.
- **Keep at least** is saved (setting `keep_at_least`) and is also Can I afford it?'s default, which a simulation can still change.

## Where

`server/unallocated.ts`, `/api/unallocated` (+ `/keep`, `/assign`, `/move`), `web/pages/Unallocated.tsx` (Plan › Unallocated, G then U), `tests/unallocated.test.ts`.
