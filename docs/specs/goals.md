# Goals own money with a job, and count what's added by the Saved rule

Status: done, 2026-12-04.

## Why

- **"Added this month" counts any transfer in.** A goal's "Added this month", its 3-month average and its pace count every transfer into the goal's account (`transfersIn` in `server/goals.ts`). That includes moves from your other savings accounts. Moving £1,000 from Easy Access to your ISA shows as £1,000 added to the ISA's goal. The glossary's *Saved* says that isn't saving.
- **Plan already uses the Saved rule** (`savedInto` in `server/plan.ts`) for the same goal's monthly amount, so Plan and Goals can disagree about whether it's done.
- **Can I afford it? trusts Goals' figure.** It takes "added this month" off the rest of this month's goal amount (`afford.ts`), so shuffling savings looks like saving and the forecast leaves more cash than you'll have.
- **Can I afford it? re-derives money with a job.** It works out, account by account, how much is the emergency fund and how much is other goal money: the rest-of-account goal, the set-aside shares, and never more than the balance. Goals already knows how each account's balance is shared out.
- **Reading goals writes.** `listGoals` records the date a goal was reached (`completed_at`, used by the year review's goals reached), so opening Plan or Can I afford it? writes to the database.

## Decisions

- **What's added to a goal uses the Saved rule.**
  - For a goal that takes the rest of its account: new money moved into the account from a current account, cash or a card, less what goes back to one, minus what was set aside for the account's other goals. Moving between savings and investment accounts adds nothing.
  - For a set-aside goal: what was set aside, as now.
  - Months are calendar months, as in Plan.
  - A goal's saved amount still follows its balance, so a move between two goals' accounts still shows in each one's progress.
  - Goals, Plan and Can I afford it? use one function for it.
- **Goals owns money with a job.** For each account that holds goals, the Goals module says how much is the emergency fund and how much is other goals. That's never more than the balance, and finished goals count until the money's spent. Can I afford it? reads it instead of working it out.
- **The date a goal was reached is recorded by a check, not by reading.** It runs at start, when the day changes (with bill matching), and after you change a goal or move money between goals. The goals list only reads, and a goal reached since the last check shows as reached today.

## Steps

1. **Added by the Saved rule.**
   - The Saved rule for one account moves to `server/monthfigures.ts`, next to `SAVED_SQL`. Plan's `savedInto` and Goals use it, and Goals' `transfersIn` goes.
   - Can I afford it? keeps taking this month's added off the goal amount, now with the right figure.
   - Tests:
     - £500 from the current account to Easy Access, then £300 from Easy Access to the ISA: the Easy Access goal has £500 added, the ISA goal £0, and both balances move;
     - Plan's goal item and Can I afford it?'s remaining goal amount agree with Goals.
   - (Done: `savedInto` and `savedIntoByMonth` in `server/monthfigures.ts`; Plan, Payday and Goals use them; `tests/goals.test.ts`. On the demo data one month changed: July's £500 from Easy Access to the Trading 212 ISA no longer counts as taken from the Emergency fund, so July's added went from −£470 to £30. Plan, Payday and Can I afford it? were unchanged.)
2. **Money with a job in the Goals module.**
   - `listGoals` returns each account's emergency and other goal money.
   - `loadContext` in `server/afford.ts` reads it.
   - Test: an account with a rest emergency goal and a set-aside goal, and one where the set-aside is more than the balance, give the same split on Goals and in Can I afford it?.
   - (Done: `moneyWithAJob` in `server/goals.ts`; each of `listGoals`' accounts carries `withAJob`, and `loadContext` reads it. On the demo data Can I afford it?'s accounts and spare savings were unchanged.)
3. **The reached date by a check.**
   - `recordReached(db, today)` writes `completed_at`.
   - It runs at start and with the daily bill match, and after goal changes and money moves.
   - `listGoals` stops writing.
   - Tests: listing goals changes nothing in the database; a goal reached by a transaction is recorded at the next check, and shows as reached today before then.
   - (Done: `recordReached` in `server/goals.ts`, run from `start.ts` with the daily bill match and at the end of `createGoal`, `updateGoal`, `archiveGoal` and `moveMoney`. On the demo data nothing changed; with the stored date cleared, starting the app recorded New laptop as reached that day.)

Each step is its own commit, with its own tests.
