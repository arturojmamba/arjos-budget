# Categories the app relies on are found by role or mark, not name

Status: done, 2026-12-04.

## Why

Interest & Fees (v25) and Bonuses (v26) are found by role, so renaming them breaks nothing. Four other kinds of category are still found by name:

| What | Where | How |
|---|---|---|
| Subscriptions | the year review's subscriptions total (`reports.ts`) | the top category named "Subscriptions" |
| | Insights' untracked subscriptions (`insights.ts`) | the top category named "Subscriptions" |
| | Bills' suggestions: bill or subscription? (`recurring.ts`) | the exact category |
| | the Bills form's default for a new subscription (`RecurringForm.tsx`) | the exact category |
| Savings interest | the Personal Savings Allowance tracker (`savingsinterest.ts`) | any income category with "interest" anywhere in its name or its parent's |
| Your pay's category | the Bills form's default for new income | the category named "Salary" |
| Essentials | the emergency fund and 50/30/20's "needs" (`monthfigures.ts`) | fixed categories plus the names Groceries, Transport and Education |

Renaming any of these silently changes what's counted.

Left as they are, on purpose:

- **Import's suggestions** (`importers/smart.ts`) guess a category from names like "Groceries" or "Food". They're best guesses and fall back gracefully.
- **The recommended % per category** in the budget guide (`DEFAULT_GUIDE`). A renamed category only loses its suggested %.

## Decisions

- **Two more roles**, set on upgrade like Interest & Fees and Bonuses. A role covers the category and the categories under it.
  - `subscriptions` on the Subscriptions expense category. Reports, Insights, Bills' suggestions and the Bills form use it.
  - `savings_interest` on the Interest income category. The savings allowance tracker counts income in it or under it, on accounts outside an ISA, LISA or SIPP. A category called, say, "Bank interest" elsewhere stops counting until it's moved under Interest.
- **New income in the Bills form defaults to your pay's category.** With no pay set up yet, it defaults to the category named Salary, if there is one. That fallback is only a first-time convenience.
- **Essentials are marked, not named.** Categories get an "Essential" tick, like "Fixed", on top-level expense categories. On upgrade, Groceries, Transport and Education are ticked. Fixed categories are always essential. You can tick others, such as Childcare.

## Steps

1. **Subscriptions and savings interest by role, and income defaults to your pay's category.**
   - Migration v27 sets `subscriptions` and `savings_interest`, and the seed sets them on new databases.
   - Reports, Insights, Bills' suggestions, the Bills form and the savings tracker use the roles.
   - The app's settings for the web carry your pay's category, for the form.
   - Tests: with both categories renamed and a subcategory under each, a subscription in the subcategory is counted in the year review and Insights, and interest in the subcategory counts towards the allowance; "Interest-free refund" elsewhere doesn't; new income defaults to your pay's category.
   - (Done: `tests/category-roles.test.ts`; spending rows carry `topRole`; `/api/meta` carries `payCategoryId`. Reports and Insights already counted Subscriptions by its top-level category, so subcategories counted before too. On the demo data the year review, Insights, the savings allowance and Bills' suggestions were unchanged.)
2. **An "Essential" mark.**
   - Migration v28 adds `is_essential` and ticks Groceries, Transport and Education.
   - Categories gets the tick and an "Essential" tag.
   - Essentials (`ESSENTIALS_SQL`, `isEssential`) use the mark.
   - GLOSSARY's Essentials entry says so.
   - Test: renamed Groceries is still essential; ticking Childcare adds it to the emergency fund's essentials and 50/30/20's needs.
   - (Done: `is_essential` on categories, the tick and tag in Categories (hidden for fixed categories, which are always essential), and tests in `tests/category-roles.test.ts`. Tests that rewind the database to an older version also drop the new column. On the demo data the emergency fund's essentials, 50/30/20, goals and spare savings were unchanged.)

Each step is its own commit, with its own tests.
