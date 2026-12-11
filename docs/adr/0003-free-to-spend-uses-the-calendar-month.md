# Free to spend and the pace rings use the calendar month

Status: accepted (1.21.40)

Overview's Free to spend figure, its daily amount and its pace rings now count the calendar month, 1st to last day, like the This month card (ADR 0001). Before, the figure was the calendar month's but the daily amount divided by days to payday and the rings measured the pay cycle, so the large number, the sentence under it and the rings answered three slightly different questions and the sum behind them couldn't be checked against Transactions.

## Considered options

- **A: keep the pay cycle for the daily amount and the rings.** It matches "how long until pay?", but on the 29th–31st it mixes November's money with December's days, and the hero's own sum (now one tap away) wouldn't add up.
- **B: the calendar month, with next month shown once its pay has landed (chosen).** Every figure in the hero and its sum is the same month as Transactions. On the days between pay landing and the 1st, the hero says "Free to spend today" and a second line shows next month's figure, a day, from its 1st.

## Consequences

- The daily amount is free ÷ days left in the month, today included, rounded down to the penny. On the last day it is all of what's left.
- The time ring is the share of the month gone, measured at the middle of today; the money ring is the share of the month's spending money used.
- Payday's own rings (on Payday) still follow the pay cycle: that page is about one pay.
- Don't move the hero back to the pay cycle without moving the This month card and Transactions with it.
