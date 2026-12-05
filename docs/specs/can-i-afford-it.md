# Can I afford it?

Agreed on 19 Nov 2026, built in 1.18.0. Answer and page redesigned on 3 Dec 2026. Terms are in GLOSSARY.md (Can I afford it?).

## Where it lives
- A **Can I afford it?** page in the sidebar (Plan), a button on Overview, and G then F.

## The purchase
Name, price, the date you'd buy it, and category (existing; a link to add one). One row on wide screens.

## Ways to pay (compared side by side, up to 8)
1. **Pay outright.**
2. **Buy now, pay later**, with editable presets: Pay in 3 (monthly, first payment on the day), Pay in 4 (every 2 weeks, first on the day), Pay in 30 days.
3. **Instalments**: 3, 4, 6, 12, 18, 24, 36, 48 or any number of payments.
4. **Credit card** (an existing card only): added to the card's balance; available credit checked against the limit; APR and any 0% offer; repay in full at the next statement, a fixed amount a month, minimum only, or clear it before the 0% offer ends. Payments clear the highest-rate balance first. No interest while a card is cleared each month (the grace period).
5. **Finance agreement**: interest-bearing, with an optional final (balloon) payment one period after the last.
6. **Save first**: monthly amount, months to save, the date you'd have it, other amounts to compare. Money already in a goal named like the purchase counts first.

Every financed option: number of payments, APR and how often (weekly / fortnightly / monthly); under More details, first payment date, deposit, an arrangement fee and a fee per payment. Each is labelled Interest-free (0%) finance, Buy now, pay later, or Interest-bearing credit (a BNPL plan with an APR is credit). Warnings: BNPL isn't regulated like a loan; a 0% offer ending before it's paid off; a balloon you must have ready; using most of a card's credit.

Interest: an APR becomes a rate per payment as (1 + APR)^(1/payments a year) − 1. Equal (annuity) payments; interest-free plans split equally with the odd pennies on the first payment, as Klarna and PayPal do.

## Forecast (server/afford.ts)
- Day by day from today's current-account balance to the end of the longest option (at least 12 months, at most 5 years), with and without the purchase. Every option uses the same horizon so they compare fairly.
- Pay, bills and subscriptions (your share), loan and BNPL repayments, regular saving and investing, and goals' monthly amounts (the day after the pay that funds the month), all on their real dates.
- Day-to-day spending spread evenly: your budgets for the categories they cover (less any bill inside a budget, which is already on its date), and the average of the last three full months for everything else, with bills that weren't linked yet left out. With no budgets it's the average alone. The share usually spent on cards leaves your account on each card's due date with what you owe today, so card spending and card repayments are never both counted.
- Monthly rows use the calendar month (income and saving by the month they're for), and this month matches the This month card (ADR 0001).

## The money it works with
- **Available money**: your current accounts. That's where the money goes out from, so that's what's forecast.
- **Spare savings**: savings and pots less goal money (including finished goals that still hold their money) and the emergency fund. Coil suggests moving some only when the current account would run short.
- **Saved for it**: a goal whose name matches the purchase is used before spare savings.
- **Emergency fund**: never counted on. When only it could cover a shortfall, the answer says so.
- Investments are left out.

## The answer (one per way to pay)
Each way is judged on the shortfall it adds: how far the current account would go below what you want to keep (£0 unless you change it), compared with not buying.
- **Yes, it fits in what you have free to spend**: paying outright this month for no more than Free to spend (the Overview figure). Paying in instalments (Pay in 3 or 4, 0%, finance), each month's payments fit in that month's Free to spend: the Overview figure this month, and pay less bills, saving and loan repayments in later months, as Overview would show on the 1st. It comes out of your everyday spending, so a shortfall that's there anyway doesn't turn it into a no. When it leaves less than your budgets still need, the answer says so. Skipped when you've set an amount to keep: that's checked day by day.
- **Yes**: it adds no shortfall. Titles: "Yes, you can pay for it outright", "Yes, you can manage these payments", "Yes, you can save for it by …" (or "you've already saved for it").
- **With savings**: it adds a shortfall that your goal for it or spare savings cover. The answer names the amount, where from and the date to move it by ("Move £140 from your New laptop goal into your current account before 20 Dec").
- **Not yet**: savings don't cover it, or the way can't work (over a card's limit, say). The answer says what would make it work: the date from which paying outright needs no savings, or another way to pay.
- Extra cost (interest and fees) is a reason, not a level. Missing figures are named, never guessed.
- **Best**: the first Yes, then With savings, then Not yet; then the lowest total, then the highest lowest balance. Its reason ("costs nothing extra") shows on the Best badge.
- If the account would go short **even without the purchase**, a single note says so above the answer, with spare savings to cover it if there are any; the answers are then only about what the purchase adds.

## Overrides
Under How this is worked out: pay, day-to-day spending, regular saving and investing, and Keep at least (the lowest the current account should go). Only for that simulation, and marked "Changed".

## Page
What you want to buy, the answer for the chosen way, Ways to pay (Up front, Then, Extra cost, Answer, and Best), Set up for the chosen way (not for outright), the payment schedule, the current account day by day (with and without, and the Keep at least line), and How this is worked out (collapsed).

## Saved simulations (purchase_plans)
Save, edit, compare (each planned one is worked out again against today's figures), drop, plan again and delete. A simulation is only inputs and never changes your money.

## Confirming ("I've bought it" / "Save for this")
The purchase counts once, as spending on the day you buy it.
- **Outright**: a one-off expected payment in Bills and income, matched when the import brings the real transaction in.
- **BNPL, instalments, finance**: a debt (a Pay in 3 debt for Pay in 3/4) starting at £0, the financed part recorded once as spending against it, repayments in Bills and income ending after the last one, a one-off deposit and arrangement fee, and a one-off balloon. Interest and fees are split out of each repayment as it's paid (ADR 0002).
- **Credit card**: a one-off expected payment on the card; extra repayments until it's paid off, unless the card is paid in full each month anyway. Card interest arrives with the statement import.
- **Save first**: a goal with the target, monthly amount and date, linked to the simulation.
The simulation is kept, marked bought, and can't be changed. Deleting it never removes what it created.

## Data
One table, `purchase_plans` (v17), and an optional `credit_limit` on card debt details.
