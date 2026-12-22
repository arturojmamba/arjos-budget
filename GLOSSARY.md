# Coil

A personal finance app for one person: their accounts, bills, budgets, goals, debts and investments, planned around a monthly payday.

## Investments

**Money put in**:
What the person has put into an investment account themselves: deposits and transfers in, less withdrawals. Interest, dividends and fees are never part of it.
_Avoid_: Paid in (reserved for ISA allowance use within a tax year), contributed, deposited, invested

**Contributions**:
The record of money moving into and out of an investment account by the person's own hand, from which Money put in is worked out. Trading 212's cash history is the source whenever the account is linked to Trading 212 or has an imported Trading 212 export, and has any; otherwise the matched bank transfers are. A row brought by both the sync and an export counts once.
_Avoid_: Deposits, flows, cash history

**Paid in**:
Money put into an ISA within one tax year, as counted against the ISA allowance.
_Avoid_: Money put in (that is all-time, not per tax year), subscriptions

**Earlier-year transfer**:
An ISA transferred in from another provider that holds money paid in during earlier tax years. It is Money put in, but not Paid in for this tax year.
_Avoid_: ISA transfer (too broad), carried-in subscriptions

## Pay

**Your pay**:
The person's biggest active monthly income in Bills and income, by its expected amount (a pay change counts from its date). Paydays, the pay cycle and the funded month all follow it.
_Avoid_: Salary (fine in conversation, but not every pay is a salary), income (too broad: bonuses and interest are income too)

**Take-home**:
Every regular income the person has, as a monthly amount (bonuses and one-offs left out), or their own figure if they set one. With two jobs it's both; Your pay is only the bigger. Budget % limits, the 50/30/20 guide and goals' % amounts use it.
_Avoid_: Your pay (that's one income), salary, net pay

**Bonus**:
Income in the Bonuses category or one under it (found by its role, so renaming it is fine). It's never part of Take-home, and Plan shows it as extra.
_Avoid_: Extra (that's Plan's word for anything above what's expected)

**Payday**:
The date your pay lands: the last working day of the month (bank holidays included) or a fixed day of the month. Pay that lands early (up to two weeks before, in the same month, for about the usual amount) is still that payday's: the pay cycle starts the day it landed.
_Avoid_: Cycle (in the code this used to mean the payday date), pay date

**Pay cycle**:
The stretch from one payday to the next. The pace rings measure time through it.
_Avoid_: Cycle on its own, pay period

**Funded month**:
The month a payday pays for. Pay that lands in the last few days of a month (Settings → Budgeting, 5 by default) funds the next month; otherwise it funds the month it lands in. Pay that lands early funds the month its usual payday would have.
_Avoid_: Period (in the code this is the funded month), budget month

## Bills and income

**Payment** (of a bill):
One due date of a bill, subscription, saving, debt repayment or income in Bills and income. It's paid, skipped or unpaid. Marking it paid also splits out a finance purchase's interest, follows a price change, and records what people sharing the bill owe; unpaid undoes all of that.
_Avoid_: Occurrence (fine in the code), instalment (that's a finance plan's own word)

**Overdue**:
A payment not paid or skipped 3 days after its due date. Direct debits can take a day or two to show. For an account you import statements for, it's only overdue once a statement covers those 3 days; until then it's not seen yet.
_Avoid_: Late, missed (a payment over a month overdue is taken as missed)

**Not seen yet**:
A payment from an imported account whose due date is after the latest statement's last day, so Coil can't tell whether it went out. Import a newer statement, or mark it paid.
_Avoid_: Missing, pending

**Covers to**:
The last date on an imported statement (its latest row, even one skipped as a duplicate), not the day you imported it. Spending after it isn't in your figures yet. A statement a week or more behind is asked for again, unless you imported it in the last week.
_Avoid_: Last import, synced to, up to date

**Still to pay**:
Payments not paid or skipped from today on, plus overdue ones from the last 31 days. Every screen that forecasts or lists what's due uses it. Income whose date has passed counts as arrived.
_Avoid_: Upcoming (that's only the ones not yet due), outstanding

**Paid as**:
A description a bill or subscription also turns up under, on one account (STREAMIX INTERNATIONAL on Everyday Current). Payments under it count as that item's. Added by a merge or by hand in More options › Also paid as.
_Avoid_: Alias (that's Sprint 1's merchant alias, for matching purchases), nickname

**Merge** (of subscriptions):
Telling Coil two descriptions, or two items, are one subscription so it counts once. It adds a Paid as name, or ends the other item and shows its payments under the one kept. Nothing in Transactions changes, and it can be undone at any time. See docs/specs/subscriptions.md.
_Avoid_: Combine, join, dedupe

**One subscription**:
Coil's test for a merge: the names agree, the frequency matches, they're never both charged in the same period more than once, and the price moves by at most half (or £1). Separate plans from one provider fail it, and Coil says why.
_Avoid_: Same merchant (one provider can have several subscriptions)

## Payments from your iPhone

**Capture**:
One payment your iPhone sent to Coil as it happened: an Apple Pay purchase (merchant, amount, card and time, from the Wallet transaction automation) or a **Bank alert**. Each capture says which **Source** it came from. A capture that has everything Coil needs becomes an ordinary purchase (or money in) straight away, so budgets count it. One that's missing something, or that Coil isn't sure of, waits in **Payments to check** and asks only that.
_Avoid_: Sync, feed (nothing is pulled from the bank)

**Source**:
Where a capture came from: Apple Pay, or Bank notifications. Each can be switched off on its own in Settings › iPhone capture; what a switched-off source sends is turned away and not kept. A statement import and a hand-entered payment are sightings too, but not captures.
_Avoid_: Channel, integration

**Bank alert**:
A banking app's notification about a payment, sent by an iPhone Shortcut (iOS 27's notification automation) and read on the Mac with rules, never AI. Only a completed payment becomes a capture: codes, security alerts, declined, pending and upcoming payments, offers and balances are turned away. Its full text isn't kept.
_Avoid_: Push, SMS, notification (on its own, that's one Coil shows you)

**Layout**:
The shape of a bank's alert with its amount, name and numbers taken out ("you spent £… at … with your card ending #"). The first alert in a layout Coil hasn't seen from that app waits for you to say it was read right; after that, alerts in that layout count on their own. Forget one in Settings › iPhone capture.
_Avoid_: Template, format (Coil claims no bank's format: it learns layouts from you)

**Second sighting**:
A capture of a payment another capture already counts: Apple Pay and the bank's alert for one card payment. It joins that purchase and adds nothing. "Not the same payment" on the purchase splits it back off.
_Avoid_: Duplicate, copy

**Payments to check**:
The list of captures and statement rows Coil couldn't settle on its own, each with why and the answers it needs (on Import and in Settings › iPhone capture; Needs you links to it). Until 1.21.43, "Apple Pay to check".

**Awaiting statement**:
A captured purchase no imported statement has confirmed yet. Importing the card's statement links the statement row to it when it's the **Same purchase** (same amount and names that agree, within 4 days after it, 1 before), and it becomes **Statement confirmed**: one purchase, keeping its category, notes and pictures. A name Coil doesn't know, a tip, or two captures that could both be the row go to Payments to check instead of guessing.
_Avoid_: Pending (that's the bank's word for an authorisation), unverified

**Same purchase**:
Two sightings of one payment (an Apple Pay capture, a bank alert, a statement row, a hand-entered payment) that Coil counts once. Coil decides only when amount, account, direction and currency agree, the dates are close and the names agree (or you said they're one place); otherwise it asks. Amount and date alone never make two payments one.
_Avoid_: Duplicate (that's a row imported twice), merge (nothing is merged: the statement row is attached to the purchase)

**Not the same purchase**:
Splitting a match Coil or you made: each becomes its own purchase again, yours keeping its category, notes and pictures.
_Avoid_: Unlink (that's for money back), unmerge

**Capture key**:
The key a Shortcut sends with each capture. It can add captures and nothing else, works while Coil is locked, and can be revoked in Settings › iPhone capture. One key serves both sources. Coil keeps only its fingerprint.
_Avoid_: Token, password, API key

## Cards and debts

**Statement** (of a card):
What a card's lender says you owe when its statement closes, on its statement day (or, if that isn't set, assumed to be 25 days before the due date). It's due on the next due day; a payment up to 3 days late still counts for it.
_Avoid_: Bill (that's in Bills and income), cycle (fine in the code)

**Interest a month**:
What a debt's APR comes to each month, compounded the way UK lenders state it: (1 + APR)^(1/12) − 1. A 24.9% APR is 1.87% a month, not 2.08%.
_Avoid_: APR ÷ 12, monthly rate (ambiguous)

## Plan

**Plan**:
What a funded month's money is committed to: bills and subscriptions, savings and debt repayments, with what's done and what's left of each. Every screen reads the same Plan for the same month.
_Avoid_: Budget (budgets are limits on everyday spending), schedule

**Committed**:
Bills and subscriptions plus savings plus debt repayments in a Plan, counting only your share of shared bills.
_Avoid_: Fixed costs (that's a category marking), outgoings

**Saved**:
New money moved into a savings or investment account from an everyday account (current account, cash or card), less any moved back out to one. Moving between two savings or investment accounts is not saving.
_Avoid_: Moved (any transfer), deposited

**Everyday spending**:
Spending that isn't on a bill or subscription you've set up, counted in the month it counts towards. What people sharing a bill pay you back belongs to the bill, not here. Interest and fees are part of it but shown on their own line.
_Avoid_: Variable spending, discretionary, other spending

**Budgeted categories**:
The spending categories Budgets covers: everything except fixed categories and Interest & Fees.
_Avoid_: Everyday spending (that's wider)

**Essentials**:
What you'd still pay in a lean month: fixed categories plus those marked Essential in Categories (Groceries, Transport and Education to start with). The emergency fund is sized on them, and they're the "needs" in Budgets' 50/30/20 split.
_Avoid_: Everyday spending

**Free to spend**:
What's left of a calendar month's income after what's committed and what's already been spent day to day. Divided by the days left in the month (today included), it's the daily amount. When pay for next month has landed, next month's figure is shown beside it from its 1st.
_Avoid_: Left over, disposable income, buffer

**Buffer**:
What's left of your pay after the Payday plan gives every pound a job: committed money plus budgets.
_Avoid_: Free to spend (that's after actual spending, not budgets), spare

**Cover**:
Moving budget money, for one month only, to a monthly budget that went over: from other monthly budgets with money left, or from Unallocated (this month). It changes the plan, not money: no money moves between accounts, the limits you set and later months stay as they were, and Free to spend doesn't change. A budget gives at most what it has left; a cover is at most what's over. It can be partial and undone (kept as history). Covering from another budget raises Unallocated by as much; covering from Unallocated leaves it as it is, since the overspend already lowered it. See docs/specs/covers.md.
_Avoid_: Transfer, move (those move money between accounts), reallocate, Assign (that raises a limit from this month on)

**Unallocated**:
The cash in your current accounts that nothing is waiting for before your next pay: available cash, plus income still to come in before then, less what's due (card payments counted once), what's left in your budgets, planned saving and Keep at least. Assigning it to a budget changes the plan; only a recorded transfer moves it.
_Avoid_: Free to spend (that's the month's income less spending), Buffer (that's the pay's leftover after the plan), spare cash

## Categories

**Rule**:
"When the description contains this, set this category (or make it a transfer, or rename it)." Rules are checked in order: priority, then longer text, then newer. The first rule that sets a category or a transfer wins.
_Avoid_: Filter, automation

**Where a category came from**:
What set a transaction's category, recorded from 1.21.47:
- you;
- a rule;
- like last time (history);
- a well-known place (smart);
- money back following its purchase (pay-back);
- a bill's payment.

Categories set earlier have none recorded, and Coil says so rather than guessing. See docs/specs/rules.md.
_Avoid_: Confidence, reason (it's a fact Coil kept, not a guess)

**Past changes** (rule run):
One save of a rule that changed past transactions. Coil keeps what each transaction was before, so the whole change can be undone at once, any time. Undo leaves alone anything you've changed since.
_Avoid_: Batch, bulk edit

**Kept**:
A past transaction a rule matches but leaves as it is unless you tick it: you chose its category, it's split, a refund, skipped, a bill's, or its source wasn't recorded.
_Avoid_: Ignored, excluded (those are the ones you untick)

## Goals

**Added** (to a goal):
New money saved towards a goal in a month, by the Saved rule: for a goal that takes the rest of its account, money moved in from a current account, cash or a card, less what goes back, less what was set aside for that account's other goals; for a set-aside goal, what was set aside. Moving between savings accounts adds nothing (each goal's saved amount still follows its balance).
_Avoid_: Contributed, paid in (that's ISA allowance), moved

**Money with a job**:
The part of an account's balance that belongs to goals: the emergency fund, and other goals' money (finished goals included until it's spent). Never more than the balance. Can I afford it? never counts it as spare.
_Avoid_: Ring-fenced, reserved, locked

## Paying you back

**Owed to you**:
Someone's share of a payment you made for them: recorded on the payment with "Split with people", or created for each person sharing a bill when that bill's payment is matched. It isn't money back until it arrives: your spending doesn't change until then.
_Avoid_: Debt (that's money you owe), receivable, IOU

**Pay-back**:
Money in that is someone paying you back their share. It becomes a refund in the original payment's category and counts in the original's funded month, so that month's spending shows only your share. It can pay back part of a share; the rest is still owed. A shared bill's pay-backs are the same: they pay back what's owed on that cycle's bill payment.
_Avoid_: Refund (a shop giving money back), reimbursement, repayment (that's paying off a debt)

**Money back**:
Money in filed against an earlier payment: a Pay-back or a Refund for a purchase. It counts in that payment's category and month, follows the payment if that changes, and goes back to what it was if unlinked or if the payment is deleted. A payment in is money back for one payment at most. Money back for a bill or subscription payment comes off the bill.
_Avoid_: Credit, reimbursement

**Refund**:
Money back for something you bought: a return, a cancelled booking, an insurance payout. On its own it comes off spending in the month it arrives. Linked to the purchase it refunds ("This refunds a purchase"), it counts in that purchase's category and month instead, and follows the purchase if that changes. It can be more than the purchase cost. Money back from a person sharing a payment is a Pay-back, not a refund.
_Avoid_: Reimbursement, payout (as a kind of money in), reversal (that's income taken back)

**Forget it**:
Stop waiting for what someone still owes. What's left stays as your spending.
_Avoid_: Write off, forgive (fine in the code)

## Can I afford it?

**Simulation**:
A purchase you're trying out, with the ways you might pay for it. Only inputs: saving, changing or deleting one never changes your money.
_Avoid_: Scenario, plan (Plan is the This month card)

**Available money**:
What a simulation forecasts: your current accounts. **Spare savings** (savings less goal money and the emergency fund) can be moved in if it runs short; the emergency fund and investments are never counted on.
_Avoid_: Balance, disposable income, spare cash

**Way to pay**:
One option in a simulation: pay outright, buy now pay later, instalments, a finance agreement, a credit card, or save first.
_Avoid_: Payment method, plan

**Interest-free (0%) finance**:
Regulated credit with no interest (a credit agreement). Different from **Buy now, pay later** (short, unregulated, interest-free split payments such as Pay in 3) and **Interest-bearing credit** (an APR above 0%).

**Result**:
A simulation's answer for a way to pay: Yes, With savings (move a named amount from savings first), or Not yet.
_Avoid_: Score, rating

**Keep at least**:
Your safety margin: the lowest you want your current account to go. Set on Unallocated (where it's held back) and used by Can I afford it?, where a simulation can change it for itself. £0 unless you set it.
_Avoid_: Buffer (that's the Payday plan's leftover), floor, safety buffer

## Investments you keep up to date

**Value**:
What an investment account is worth on a date (Update value, or Trading 212's figure). Each one is kept.

**Money put in** (on an account Coil can't read):
What you record paying in: a date and an amount, from one of your accounts (a transfer) or from outside Coil. Growth is value minus money put in.

**Not this year's allowance**:
Money transferred into an ISA from another ISA: it's money put in but doesn't use this tax year's allowance. Money paid in during an earlier tax year doesn't need marking: its date puts it in that year.

**Flexible ISA**:
An ISA where money taken out can go back in the same tax year without using allowance. Trading 212's is; Moneybox's isn't.
