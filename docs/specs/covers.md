# Cover overspending

Status: done and released, 2026-12-12 (Sprint 3, 1.21.46). Terms in GLOSSARY.md (Plan › Cover, Unallocated).

## The question

"Eating Out went over. Where does that money come from this month?" A cover answers it by moving budget money, for one month, from budgets with money left (or from Unallocated) to the one that went over. It changes the plan, never money.

Arc does the same with Cover overspending (To Budget first, then any category with money left, Undo in a toast, a Moves history). Coil adds the before and after, and it judges sources by pace and bills rather than by what's left alone.

## The journey

1. On Budgets, a monthly spending budget that's over, in this month or an earlier one, has **Cover £18.00** in its footer (in place of the pace line, which says nothing useful once it's over).
2. The sheet says what's over and that this month only is affected. **Cover it from** lists every source with what it has left and why Coil does or doesn't suggest it: "£60.00 left · likely to spare £42.00", "£20.00 of bills still to pay", "Essential". Coil's suggestion is filled in; every amount can be changed or cleared. Covering only part of it is fine.
3. **Before and after** shows each budget involved, Unallocated (this month) and the month's budgets total, worked out by the server exactly as saving would (it saves the cover and rolls it back). It says why Unallocated moves or doesn't, and that Free to spend doesn't change.
4. **Cover** saves it. The toast says what was covered from where and offers **Undo** for 8 seconds.
5. The card shows "£18.00 covered this month" (or "Gave £18.00 to cover"). The budget's own sheet lists **Covers in December 2026**, both ways, with Undo for each and undone ones kept.

## Rules (server/covers.ts)

- **One month only.** A cover belongs to a month. `budget_amounts` is never touched, so the limits you set, later months and % budgets (`syncPercentBudgets`) are as they were.
- **No money moves.** No transactions or postings; the ledger isn't involved.
- **Which budgets.** Monthly spending budgets, in the current month or an earlier one. Weekly, yearly and saving budgets can't be covered or give. A month that hasn't started can't be covered.
- **No double allocation.** Checked when saving, against the figures as they are then: a source gives at most what it has left, and never more than the budget itself (refunds can push "left" above it); the total is at most what's over; a budget can't cover itself; an overspent budget can't give; each source once. A stale sheet gets "Shopping has only £10.00 left now".
- **What a budget gains is always the sum of the parts that paid for it** (never stored), so the two sides can't drift apart. Deleting a source takes its part, and what the budget gained from it, with it. Deleting the covered budget gives every source its money back. A budget that stops being a monthly spending budget undoes the covers it was part of, kept as "undone when its period changed".
- **Undo** marks a cover undone, keeping it as history. It can't be undone twice. Undo can leave the budget over again: the sheet says so before you confirm.
- **Rollover.** A cover is part of that month's money, so it's part of what rolls over: a rollover budget that gives £18 carries £18 less into next month. Overspending is still never carried.

## Unallocated as a source

An overspend has already left your cash, so it has already lowered Unallocated (which holds back only what's left in each budget, never less than £0).

- **Covering from Unallocated** leaves Unallocated as it is, and the month's budgets total goes up by the amount. Only the part of the overspend your spare cash absorbed can come from it: `min(over, max(0, Unallocated + over))`. If you're short, the rest has to come from budgets or stay over. This month only, since Unallocated is today's cash to your next pay.
- **Covering from another budget** frees what that budget was holding back, so Unallocated goes up by as much, and the month's budgets total stays the same.
- Unallocated's "Left in your budgets" lines say "Includes money covered from elsewhere this month" or "Less what it gave to cover another budget this month" (words only, so Hide balances covers every amount).
- **Assign to a budget** on Unallocated is still the permanent version: it raises the limit from this month on.

## The suggestion

In order, until the overspend is covered:

1. Unallocated, as much as it can.
2. Budgets that aren't Essentials, by what they look likely to spare: what's left, less what today's pace says they'll still spend (`pace.projected`, never less than spent) and their unpaid bills this month (bills that count inside a budget, as Plan's `coveredBy`). In an earlier month, what's left.
3. Essentials, only what they look likely to spare.
4. What's left in budgets that aren't Essentials, beyond what they look likely to spare.

A budget is an Essential when any of its categories is fixed or ticked Essential. When the suggestion falls short, the sheet says the rest would come from Essentials or money budgets look likely to need, and leaves it to you.

## What follows covers, and what doesn't

| Figure | Covers count? | Why |
|---|---|---|
| A budget's `available`, `remaining`, `status` (Budgets, notifications, Payday's close step) | Yes | It's what the budget has this month |
| Budgets summary total | Between budgets: unchanged. From Unallocated: up by the amount | |
| Unallocated | See above | |
| Can I afford it?'s `budgetLeft` | Yes | What's unspent in budgets now |
| `limit`, Payday's plan and Buffer, Afford's `everyday.budgeted` | No | They plan from the limits you set |
| Free to spend | No | It follows actual spending |
| Coil score's "a budget went over" surprise | No (`listBudgets(…, { covers: false })`) | Covering changes the plan, not what happened that week |
| Insights' track record, Budgets' Month by month | No | They judge the limit you set; the table's tooltip gives the cover |

## Database (v41, additions only)

- `budget_covers (id, month, budget_id → budgets ON DELETE CASCADE, created_at, undone_at, undo_reason)`; `undo_reason` is `you` or `period`.
- `budget_cover_parts (id, cover_id → budget_covers ON DELETE CASCADE, from_budget_id → budgets ON DELETE CASCADE (NULL = Unallocated), amount > 0)`.
- `UNDO_CAPTURES` in `tests/fixtures.ts` drops both.

## API

- `GET /api/budgets/:id/cover?month=`: sources, suggestion, history.
- `POST /api/budgets/:id/cover/preview` `{ month, parts: [{ budgetId | null, amount }] }`: before and after; saves nothing.
- `POST /api/budgets/:id/cover` (same body): saves it.
- `GET /api/budgets/:id/covers?month=`: the month's covers, either side.
- `POST /api/budgets/covers/:id/undo`.

`budgetView` and `/api/budgets` add `covered` (signed) to each budget and to each month of its history.

## Limitations

- Monthly budgets only: a week crosses months, and yearly budgets would need covers per year.
- Unallocated only for the current month.
- The suggestion's pace is a straight line through the month, so early in a month it can overstate what a budget will need.
- A budget's sheet lists covers for the month the page shows; there's no all-time list of covers.

## Where

`server/covers.ts`, `server/budgets.ts` (`coversByMonth`, `covered`), `server/unallocated.ts` (notes), `server/score.ts` (`covers: false`), `server/app.ts`, `web/components/Cover.tsx`, `web/pages/Budgets.tsx`, the toast's action in `web/App.tsx`, `tests/covers.test.ts`.
