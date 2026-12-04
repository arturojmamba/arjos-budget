# ISA Paid in from one place, and the old Trading 212 sync deleted

Status: done, 2026-12-04.

## Why

- **The year review has its own "ISA paid in".** `yearReview` in `server/reports.ts` sums bank transfers into ISA accounts with its own query. Compared with Investing's allowance card (`isaStatus` in `server/isa.ts`), it misses:
  - Trading 212's own cash record (card deposits, deposits not yet on an imported statement);
  - the rule that earlier-year transfers are money put in but not this year's allowance;
  - the flexible ISA rule that putting back money taken out uses no allowance.

  It also hard-codes £20,000 instead of `ISA_ALLOWANCE`. The same tax year can show different figures on Reports and Investing.
- **The calendar-year review shows "ISA paid in" for January to December.** That's across two tax years, so the figure mixes two allowances.
- **The ISA module only looks at ISAs that are still open.** An ISA closed later would drop out of a past year's figure.
- **The tax year is worked out twice:** `taxYear` in `server/investments.ts`, and `taxYearOf` in `web/pages/Investing.tsx`.
- **The old Trading 212 sync is dead code.** `syncTrading212` in `server/investments.ts` fetched only the account summary. `syncTrading212Full` in `server/t212.ts` replaced it, and nothing calls it, but its tests still run. Only its response parser (`parseSummary`) is still used.

## Decisions

- **The year review shows Paid in, as the glossary means it: allowance used.** It comes from the ISA module, so the tax-year review matches Investing for the same year. The allowance figure is `ISA_ALLOWANCE`.
- **Paid in is shown by tax year only.** The calendar-year view drops the number and says to switch to the tax-year view.
- **A past tax year counts every ISA that had money in or out that year,** closed ones included. Investing's card for the current year is unchanged.
- **One tax-year rule,** in `server/dates.ts`, which the web imports.
- **The old sync goes.** That's `syncTrading212`, its rate-limit map, the `Fetch` type and their tests. `parseSummary` stays, with its own tests, because the full sync uses it.

## Steps

1. **Paid in for any tax year, from the ISA module.**
   - `isaStatus` takes the tax year it's for, and counts closed ISAs that had money in or out that year.
   - The year review uses its `used` and `allowance`.
   - The calendar view says to switch to the tax-year view.
   - `taxYear` moves to `server/dates.ts`, and Investing imports it.
   - Test: in one tax year, £5,000 by bank transfer, a £1,000 Trading 212 card deposit, £2,000 taken out and put back, and a £3,000 transfer in from another ISA. The year review and Investing both show £6,000 used of £20,000.
   - (Done: `isaStatus(db, today, inYear)`; `taxYear` in `server/dates.ts`; tests in `tests/contributions.test.ts`, with one more for a closed ISA in a past year. On the demo data 2025/26 went from £1,000 to £3,200, because the bank statements start in January 2026 but Trading 212's record has every deposit from May 2025. 2026/27 was unchanged at £2,500, and the calendar view no longer shows an ISA figure.)
2. **Delete the old sync.** `syncTrading212` and its tests go; the `parseSummary` tests stay. The suite passes and nothing else changes.
   - (Done: about 50 lines gone from `server/investments.ts` and one test from `tests/investments.test.ts`. The full sync's own tests in `tests/t212.test.ts` already cover what that test did for the old one: the auth header, a rejected key, and the key never appearing in errors or status.)

Each step is its own commit, with its own tests.
