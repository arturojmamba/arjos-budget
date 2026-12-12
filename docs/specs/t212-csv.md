# Trading 212's CSV export, alongside the sync

Status: done, 2026-12-12.

## Why

- The read-only sync needs an API key, and Trading 212's API only reaches back so far. The export (History › Export) has everything, and some people would rather not make a key.
- Both can be used: an export for the past, the sync from now on. Neither may double anything.

## Decisions

- **One record.** Export rows go into the same history the sync fills (orders, dividends, cash), so Money put in, the ISA allowance, holdings and returns read one record whichever way each row arrived.
- **A row is known by what it is,** not by an id, because the export's ids and the API's differ: a deposit or withdrawal by type, amount and time (within 2 minutes), an order by ticker, side, shares and time, a dividend by ticker, amount and day, interest by amount and day. The same export twice, two exports that overlap, or an export of what the sync already has adds nothing.
- **The API's copy wins.** When the sync brings a row an export gave, the export's copy is removed: the API's has more in it.
- **Only deposits, withdrawals and transfers in are Money put in.** Dividends, interest and sales are returns; currency conversions move money inside the account. None of them use ISA allowance. A transfer in from another ISA can be marked "Not this year's allowance" as before.
- **Every row is shown before importing**, as New, Already imported, From the sync, No effect (currency conversion), Not imported (with why: card spending, cashback, stock splits, adjustments) or Can't read. Nothing is skipped silently.
- **Pounds only.** A row whose total isn't in GBP is shown as unreadable rather than converted.
- **Holdings without the sync** are shares bought less shares sold, at the average price paid. The sync's holdings, with today's prices, replace them.
- **Times are UTC,** as Trading 212 exports them, and become UK dates the way the sync's do.
- **Each export can be undone** from Investing, removing only the rows it added.

## Where

- `server/t212csv.ts`; `dropCsvTwin` is called by the sync in `server/t212.ts`.
- `server/contributions.ts` and `server/performance.ts` read an account with an imported export like a synced one.
- `web/components/T212Csv.tsx`, on Import and Investing.
- `tests/t212csv.test.ts`.
