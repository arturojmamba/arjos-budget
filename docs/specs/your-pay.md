# Your pay and take-home in one module

Status: done, 2026-12-04.

## Why

Two figures each work out pay on their own.

| | Your pay (`server/paycycle.ts`) | Take-home (`server/budgets.ts`) |
|---|---|---|
| What it is | the biggest active monthly income | regular income as a monthly amount, or your own figure (Budgets → guide). If any income's category is marked "counts next month if paid late" (Salary is), only those count |
| Used by | paydays, the pay cycle, the funded month, Payday, Can I afford it? | Budget % limits, the 50/30/20 guide, Goal % amounts |
| Amount | the stored amount (a pay change in Bills and income is ignored) | the stored amount |
| Bonuses | not counted (only one income is) | left out if the category is named exactly "Bonuses" |

With one salary these agree. With two incomes they differ, and that's right: a second job should raise % budgets. But nothing names Take-home, the two live in different modules, and Take-home quietly leaves out a second income in a category like Freelance or Rental income.

There are also four smaller problems:

- **Payday ignores pay changes.** Its expected pay is the stored amount, so a pay rise in Bills and income doesn't show. Can I afford it? already uses the new amount. Picking the biggest income also uses the stored amount.
- **"Which month does this income count towards" is written three times:** `paycycle.fundedMonth`, `ledger.resolvePeriod` and `recurring.incomePeriod`. Only the last two know about categories marked "counts next month if paid late".
- **Bonuses are found by name, two different ways.** Plan's "extra" matches the top category (so "Bonuses › Annual" is a bonus). Take-home matches the exact name (so the same income counts as pay). Bills' "Expected bonus" button also looks for the name.
- **`paydayIn` repeats Bills' date rules** for fixed-day and last-working-day pay. `plan.ts` imports `yourPay` and doesn't use it.

## Decisions

- **One pay module** (`server/paycycle.ts`) owns:
  - Your pay;
  - Take-home;
  - paydays and the pay cycle;
  - which month any income counts towards.

  Budgets, Goals, Payday, Plan, Can I afford it?, Bills and the ledger ask it.
- **Both figures stay.** Take-home is every regular income (all active repeating income except bonuses and one-offs), so a second income raises % budgets and goals. The "counts next month if paid late" mark goes back to meaning only which month income counts towards. Take-home gets a glossary entry, and screens say which one they show.
- **Amounts are the expected amount on the date** (Bills' `expectedOn`), for:
  - choosing Your pay;
  - Payday's expected pay;
  - Take-home.

  A pay rise shows from its date.
- **A bonus is found by role.** On upgrade the Bonuses income category gets the role `bonus`, the same way Interest & Fees got `interest` (v25). It and its subcategories are bonuses everywhere, and renaming it breaks nothing. This takes the bonus piece out of review candidate 4.
- **One rule for which month income counts towards:** income landing in the last few days of a month funds the next month when it's your pay or its category is marked "counts next month if paid late". Transactions, Bills' expected income and the pay cycle all use it.
- **Paydays use Bills' own date rule** for your pay's payment dates, instead of a copy.

- **Pay that lands early is still its payday's** (added 2026-12-22: December's pay came before Christmas and counted in December, on top of November's). Up to 14 days before the payday, in the same month, in your pay's category and account, and at least 80% of the usual amount, it funds the month the payday would have. It isn't taken as early when another income in that category is due about then, or when something else already paid that payday. Bills links it to the payday, so that pay isn't expected again, and the pay cycle starts the day it landed. Payday's ticks and log stay under the usual date. A month chosen under Counts towards always wins. On the first start after updating, pay from the last 31 days is moved (`repairEarlyPay`); linking also reaches earlier early paydays from the past year or so. Not covered: a payday early in a month whose pay lands in the month before. Tests: `tests/early-pay.test.ts`.

## Steps

1. **Your pay, its paydays and the funded month in the pay module.**
   - The pay module gets one function for which month an income counts towards. `ledger.resolvePeriod` and `recurring.incomePeriod` use it.
   - Your pay is chosen by its expected amount today. Payday's expected pay is the expected amount on the payday.
   - `paydayIn` uses Bills' date rule.
   - The unused import in `plan.ts` goes.
   - Tests:
     - after a pay rise, Payday expects the new amount;
     - a second income doesn't move paydays;
     - a transaction and its bill payment count towards the same month.
   - (Done: `incomeMonth` in `server/paycycle.ts`; `dateInMonth` in `server/recurring.ts` is the date rule `dueDates` and `paydayIn` share; `tests/your-pay.test.ts`. One behaviour change: a second income sharing your pay's category, when that category isn't marked, now counts towards next month in Bills too when it lands late, as its transaction already did. On the demo data (one salary, no pay changes) nothing changed.)
2. **Bonuses by role.** Migration v26 gives the Bonuses income category the role `bonus`. Plan's extra, Take-home and Bills' "Expected bonus" button find it by role, and the Bills form's hint stops naming the category. Test: rename Bonuses, add a subcategory, and a bonus in it is still extra in Plan and still left out of Take-home. (Done: migration v26 and the seed set the role; Plan and Take-home match the top category's role; categories carry `role` to the web. On the demo data nothing changed apart from Bonuses getting its role.)
3. **Take-home in the pay module.**
   - `takeHome` moves from `budgets.ts` to the pay module, counts every regular income (no longer only categories marked "counts next month") and uses expected amounts.
   - Budgets and Goals import it from there.
   - GLOSSARY gets a Take-home entry.
   - Test: with a salary and a second monthly income in an unmarked category, Your pay is the salary, Take-home is both, and Payday, Budget % and Goal % each show the figure the glossary says.
   - (Done: `takeHome` in `server/paycycle.ts`; its source "salary" is now "income", and Budgets says "your regular income in Bills and income" and "Use Bills and income". The budgets test that raised pay by editing the stored amount now records the rise as Bills does. On the demo data (one salary) every figure was unchanged.)

Each step is its own commit, with its own tests.
