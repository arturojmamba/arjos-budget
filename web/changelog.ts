/** Every released version, newest first. Add the new version at the top before each release (a test checks it). */
export interface Release { version: string; date: string; changes: string[] }

export const RELEASES: Release[] = [
  {
    "version": "1.21.52",
    "date": "2026-12-23",
    "changes": [
      "Settings is shorter: 8 sections instead of 13, with everything still there. Profile, appearance and budgeting are under General, the passcode and hiding amounts under Privacy, other devices and iPhone capture under iPhone, and What's new under About & updates",
      "On the iPhone section, payments to check and recent ones come first, and the setup steps fold away once your phone has connected",
      "Trading 212 sums up what it reads in one line, and opens the full list by itself if something isn't working"
    ]
  },
  {
    "version": "1.21.51",
    "date": "2026-12-22",
    "changes": [
      "Paid early, as in December? Pay that lands up to two weeks before your usual payday now counts for the month that payday pays for. Bills marks it paid, and Payday and the next month's Free to spend open straight away. Early pay you've already recorded is moved for you",
      "A statement you imported in the last week isn't asked for again, however long ago its last transaction was, and one with nothing new on it can be marked as imported",
      "Coil no longer reminds you about uninvested cash in Trading 212 unless you turn that on in Settings, Trading 212"
    ]
  },
  {
    "version": "1.21.50",
    "date": "2026-12-17",
    "changes": [
      "Touch ID (and unlocking with an Apple Watch through the same Mac prompt) no longer unlocks Coil: the lock screen asks for your passcode only"
    ]
  },
  {
    "version": "1.21.49",
    "date": "2026-12-14",
    "changes": [
      "Splitting a purchase that's matched to its statement row no longer upsets the match: undoing that import, or choosing Not the same purchase, takes back only what the statement changed and keeps your split as you made it",
      "Before this, undoing the import could count more spending than you made (a £40 purchase split £25 and £15 showed £55), and Not the same purchase could be refused"
    ]
  },
  {
    "version": "1.21.48",
    "date": "2026-12-14",
    "changes": [
      "Coil spots a subscription that turns up under another description or card, like a streaming service that moved from your credit card to your current account, and counts it once instead of showing it overdue",
      "Review before merging: price now, total paid, next payment, every price change and every payment with what changed, then what it does to Bills still to pay and Free to spend",
      "Separate plans from one provider stay apart, and Coil says why; mark any suggestion Not the same",
      "Add another description by hand in a subscription's More options, or merge two you track; undo a merge from the message or later from its History. Nothing in Transactions changes"
    ]
  },
  {
    "version": "1.21.47",
    "date": "2026-12-12",
    "changes": [
      "A rule can now fix the transactions you already have: choose Past ones too and see every one it would change, from what to what, before you save",
      "Coil leaves alone what you chose yourself, splits, refunds and older categories unless you tick them, and shows where another rule wins and why",
      "See which budgets it pushes over or back under, then undo the whole change from the message or later from the rule's Past changes",
      "Why this category? under a transaction's category says what set it (you, a rule, like last time or a well-known place) with a link to the rule"
    ]
  },
  {
    "version": "1.21.46",
    "date": "2026-12-12",
    "changes": [
      "Cover overspending: a monthly budget that's gone over has a Cover button on Budgets, which moves money from other budgets (or from Unallocated, this month) to it for that month only",
      "Coil suggests where it can come from, leaving what a budget is on pace to need and Essentials for last, and shows every budget, Unallocated and the month's total before and after you confirm",
      "Cover part of it or all of it, undo it from the message straight away or later from the budget's own sheet, where every cover that month is listed",
      "Nothing moves between your accounts, next month's limits stay as they are, and Free to spend doesn't change"
    ]
  },
  {
    "version": "1.21.45",
    "date": "2026-12-12",
    "changes": [
      "Needs you fits as many things on each page as there's room for beside Free to spend, measuring each one, so short items no longer leave a gap",
      "Paging through Needs you no longer slides the first item under the heading"
    ]
  },
  {
    "version": "1.21.44",
    "date": "2026-12-12",
    "changes": [
      "Needs you on the Overview stays level with Free to spend: it shows as many things as fit beside it, with arrows for the rest, instead of making the top of the page taller"
    ]
  },
  {
    "version": "1.21.43",
    "date": "2026-12-12",
    "changes": [
      "Payments your banking apps tell you about: on iOS 27, a Shortcut sends each bank alert to Coil, which reads it on this Mac and counts card payments, direct debits, refunds and money in straight away",
      "Apple Pay and your bank's alert for the same payment count once, whichever arrives first, and the statement confirms both",
      "Coil never guesses: codes, declined and pending payments and offers are turned away, a move between your own accounts waits for the statement, and the first alert in a new layout asks you to check it was read right",
      "Settings › iPhone capture switches Apple Pay and bank alerts on or off separately, shows how Coil would read an alert you paste in, and lists the alerts it couldn't use and why",
      "Apple Pay to check is now Payments to check"
    ]
  },
  {
    "version": "1.21.42",
    "date": "2026-12-12",
    "changes": [
      "Apple Pay purchases are only matched to a statement row when the names agree too: two different purchases at the same price, on the same card and day, stay two",
      "When Coil can't tell, it asks: Apple Pay to check shows your purchase and the statement row side by side, says why, and offers Same purchase, Different purchases or Review later. It remembers what you said about the names",
      "A purchase from your iPhone that arrives after its statement row is matched the same careful way, and one sent twice under a new id waits for you instead of counting twice",
      "Not the same purchase: open a confirmed purchase to see why it was matched, and split it back into two, keeping your category, notes and pictures",
      "Undoing an import no longer removes a purchase from your iPhone that arrived after it"
    ]
  },
  {
    "version": "1.21.41",
    "date": "2026-12-12",
    "changes": [
      "Apple Pay purchases from your iPhone: a Shortcut sends each one as you pay, it counts straight away, and importing the card's statement confirms it (Settings › iPhone purchases sets it up)",
      "Import reads PDF statements, screenshots of your banking app and receipt photos on this Mac, and keeps the original with the transaction or import",
      "Import takes Trading 212's CSV export as well as the sync, without doubling anything, and each export can be undone from Investing",
      "New Unallocated page: the cash nothing is waiting for before your next pay, worked out line by line, with a safe way to try moving money into a goal, investment or budget",
      "Try Coil with demo data from Settings › Data: a made-up household, kept apart from your own data and backups",
      "The Overview's top row is back to the size it was"
    ]
  },
  {
    "version": "1.21.40",
    "date": "2026-12-11",
    "changes": [
      "Free to spend counts the calendar month: tap the amount to see the sum behind it, and once pay lands you see next month's figure from the 1st",
      "Overview says how far your oldest statement goes, and a payment after that date shows as not seen yet instead of overdue",
      "A short guide sets up a new Coil: your main account, a statement or adding by hand, then your pay and when your next payday is",
      "Needs you lists payments first: each one opens that bill, and marking it paid brings you back to the next thing",
      "A purchase you planned in Can I afford it? and confirmed as bought no longer counts as a surprise in your Coil score",
      "On your phone, Budgets lists your budgets first and Payday starts with your next step"
    ]
  },
  {
    "version": "1.21.39",
    "date": "2026-12-11",
    "changes": [
      "Overview leads with what's free to spend, then a Needs you list with one button for each thing that wants you",
      "Where the money went: clicking a category opens it",
      "After an import, Coil says what it added and matched, where to check it, and exactly what Undo puts back",
      "Bills shows one month at a time: pick a day on the calendar to see what's due, move with the arrow keys and Page Up or Page Down, or go back to today",
      "Transactions on a narrow screen or your phone puts payments first, with Out, In and Net at the top and spending by category one tap away"
    ]
  },
  {
    "version": "1.21.38",
    "date": "2026-12-07",
    "changes": [
      "Reports › Spending shows where your money went as a flow: money in, what it paid for (fixed costs, saving, flexible spending, what was left) and each category. Point at a stream to follow it, click a category to look inside",
      "Keep pictures with a transaction, such as receipts: Add picture under its notes, or take a photo on your phone. Transactions with pictures show a paperclip"
    ]
  },
  {
    "version": "1.21.37",
    "date": "2026-12-05",
    "changes": [
      "On your phone, dialogs fill the screen and the page behind stays still while one is open",
      "Phone fixes: Coming up no longer overlaps amounts and names, date fields fit their card, ISA deposits read properly, and the notifications bell matches the buttons beside it"
    ]
  },
  {
    "version": "1.21.36",
    "date": "2026-12-05",
    "changes": [
      "Coil fits your phone: a tab bar at the bottom with More for the other pages, dialogs that slide up as sheets with Save always in reach, bigger buttons for fingers, and fields that don't make Safari zoom. Add it to your Home Screen from Safari's Share menu and it opens full screen with its own icon"
    ]
  },
  {
    "version": "1.21.35",
    "date": "2026-12-05",
    "changes": [
      "Open Coil from your phone: Settings › Other devices lets you allow your Tailscale address, so with tailscale serve running you can use Coil on your phone while it's open on your computer. Other sites are still kept out, and it suggests turning on a passcode"
    ]
  },
  {
    "version": "1.21.34",
    "date": "2026-12-05",
    "changes": [
      "Notifications on Overview: a bell in the top bar, red when something's unread, opens your bills, payday, weekly summary, budget and import notices, newest first, a page at a time. They stay until you delete them",
      "One refund for several purchases: pick more than one purchase for money in (an employer paying back two expenses at once). It's split so each purchase gets its part back in its own month, and unlinking joins it back into one payment"
    ]
  },
  {
    "version": "1.21.33",
    "date": "2026-12-05",
    "changes": [
      "The weekly score is now called the Coil score",
      "A refunded purchase now shows its refunds: the Transactions list says \"Refunded £…\", and its edit dialog lists each refund. Click one to open it, and the refund links back to the purchase"
    ]
  },
  {
    "version": "1.21.32",
    "date": "2026-12-05",
    "changes": [
      "Money score: every week gets a score out of 100, like Health's sleep score, from your day-to-day spending (50 points), how steady it was (30) and surprises like a budget going over (20). It's on the weekly report and Overview, with your past weeks on a chart and the (i) explaining how it works",
      "Charts are in Apple blue for spending and teal for savings, and bars step back when you point at one",
      "Reports tabs are grouped by question: Spending, Money in and out, Net worth and Summaries",
      "The sidebar is regrouped by task: Budgets sits under Everyday and Import under Manage",
      "New category and New goal go in steps too, and every edit dialog keeps less-used fields under More options"
    ]
  },
  {
    "version": "1.21.31",
    "date": "2026-12-05",
    "changes": [
      "Adding a bill or a debt now goes in short steps: what it is, when it's paid, then optional extras you can skip. Pay in 3 takes two steps",
      "Editing a bill or debt keeps everything on one screen, with the less-used fields tucked under More options",
      "New budget is tidier: categories show as chips you can remove, and the labels are shorter",
      "Liquid glass: the sidebar floats as a glass pane, the top bar's buttons are glass with a light that follows your pointer, and menus, notifications and the segmented controls' selection are glass too"
    ]
  },
  {
    "version": "1.21.30",
    "date": "2026-12-05",
    "changes": [
      "A new look, in the style of Apple's own Mac apps: a Finder-style sidebar, large page titles, panels without borders on a soft grey background, and graphite in dark mode. Gold stays the accent",
      "The top bar stays at the top as you scroll, with the page showing through it",
      "Buttons, cards and rows respond the moment you press them. Dialogs and menus close the way they opened, and segmented controls slide to your choice",
      "The bills calendar looks like Calendar's month view, with today circled",
      "Account colours show as dots, and big figures use Apple's rounded numbers",
      "Respects Reduce motion, Reduce transparency and Increase contrast in your Mac's Accessibility settings; switching light and dark fades smoothly"
    ]
  },
  {
    "version": "1.21.29",
    "date": "2026-12-05",
    "changes": [
      "Can I afford it?: paying outright for no more than your Free to spend is a yes, even when your account is already heading short. The shortfall is shown on its own above the options",
      "Can I afford it?: Pay in 3 and other plans are a yes when each month's payments fit in that month's Free to spend",
      "Can I afford it?: the answer tells you when a purchase leaves less than your budgets still need",
      "Can I afford it?: everyday spending in the forecast follows your budgets where you have them, and your average for the rest"
    ]
  },
  {
    "version": "1.21.28",
    "date": "2026-12-05",
    "changes": [
      "A calmer look: links are plain text, so the gold only marks the main button and where you are",
      "Text uses fewer sizes and weights, spacing follows one even grid, and icons come in three sizes",
      "Overview is titled Overview, and section labels are in sentence case",
      "A zero change is shown plainly, not in green",
      "Payday: past paydays scroll sideways on a narrow window instead of running off the page",
      "Plain sentences across the app, and the Guide covers Compare, Habits, custom dates and the payday curve"
    ]
  },
  {
    "version": "1.21.27",
    "date": "2026-12-05",
    "changes": [
      "Import: flipping signs keeps the categories and choices you'd already made on each row",
      "Transactions: \"Skip for now\" leaves a transaction without a category without it being flagged. Skipped ones stop counting on the Overview, in the health check and in Payday's loose ends, still show under Needs category, labelled, and Undo brings them back",
      "Reports: a Compare tab puts two periods side by side, ready-made or your own dates, with what made the difference by category and place",
      "Reports: Spending has Habits and Where to cut back again, and a Custom period with dates of your own",
      "Reports: Money in and out shows your savings rate, spending from payday to payday, fixed against flexible spending, and the savings rate month by month. A big refund no longer pulls the payday curve below zero",
      "Overview: this month comes first, with each figure shown once and your biggest spends",
      "Bills and income: one table for every regular item, with ended ones folded away and Mark paid or Mark received on each row",
      "Budgets: simpler cards, each figure once, and a budget spent exactly is all used (green), not over",
      "Debts: a card you clear each month reads as spending, not debt",
      "Transactions: on narrower windows the summary sits above the list"
    ]
  },
  {
    "version": "1.21.26",
    "date": "2026-12-04",
    "changes": [
      "Investing: holdings are grouped under their pie, with the pie's value, return and goal in its heading, and a holding off its pie target says so in its row. The separate Pies card is gone",
      "Investing: Returns opens with one sentence that explains how its figure differs from the one at the top, and the yearly rate only shows once there's a year to go on",
      "Investing: Activity has its own tab, and the ISA tab folds away deposits that match your bank, keeping any that don't in view",
      "Investing: the holdings table fits narrower windows"
    ]
  },
  {
    "version": "1.21.25",
    "date": "2026-12-04",
    "changes": [
      "Bills and income: a bill or subscription whose amount varies lists only the payments linked to it in History, so other charges with the same name (another Apple subscription, say) don't show up there",
      "Reports: Cut back's \"last paid\" for a subscription comes only from payments linked to it"
    ]
  },
  {
    "version": "1.21.24",
    "date": "2026-12-04",
    "changes": [
      "Bills and income: a bill's or subscription's History shows its earlier payments too, including ones from before you added it, found the same way bills are matched (its name, at about its usual amount)",
      "Bills and income: an income's History leaves out small payments from the same name that aren't pay, as matching does",
      "Bills and income: History says which payments it lists"
    ]
  },
  {
    "version": "1.21.23",
    "date": "2026-12-04",
    "changes": [
      "Transactions: money in has one \"Money back for\" choice, for someone paying you back their share or a refund for a purchase, with a search across both. It opens by itself when someone owes you enough to cover it"
    ]
  },
  {
    "version": "1.21.22",
    "date": "2026-12-04",
    "changes": [
      "Transactions: a refund linked to a purchase says so in the list (\"Refund for …\"), as pay-backs do",
      "Bills: money back for a bill or subscription payment (a refund, or someone paying you back) comes off the bill, not your everyday spending",
      "A payment in can be a refund or someone paying you back, never both"
    ]
  },
  {
    "version": "1.21.21",
    "date": "2026-12-04",
    "changes": [
      "Transactions: money back for something you bought (a return, a cancelled booking, an insurance payout) can be linked to the purchase with \"This refunds a purchase\". It then counts against that purchase, in its category and month, instead of as income or in the month it arrived"
    ]
  },
  {
    "version": "1.21.20",
    "date": "2026-12-04",
    "changes": [
      "Updates: checking for updates no longer stops at GitHub's hourly limit, from the next version on, and if it's hit the message says when to try again instead of \"GitHub answered 403\""
    ]
  },
  {
    "version": "1.21.19",
    "date": "2026-12-04",
    "changes": [
      "Bills and income: an income's history lists every payment into its account that matches its name, including pay from before you added it, not only the paydays it was linked to"
    ]
  },
  {
    "version": "1.21.18",
    "date": "2026-12-04",
    "changes": [
      "Bills and income: a debt repayment's history lists every repayment on the debt, the same ones Accounts shows, including ones made before you added it to Bills, after you archived it, or for a different amount"
    ]
  },
  {
    "version": "1.21.17",
    "date": "2026-12-04",
    "changes": [
      "Reports: the tax-year review's ISA paid in is the allowance used, the same figure as Investing: Trading 212 deposits count, money transferred in from another ISA and money put back into a flexible ISA don't, and ISAs you've since closed still count in their year",
      "Reports: the calendar-year review no longer shows an ISA figure, since the allowance runs 6 April to 5 April"
    ]
  },
  {
    "version": "1.21.16",
    "date": "2026-12-04",
    "changes": [
      "Goals: added this month, the 3-month average and pace count new money saved, not moves between your savings accounts (moving from Easy Access to your ISA no longer looks like taking money out of one goal and adding it to another)",
      "Can I afford it?: moving money between savings accounts no longer counts as this month's goal saving, so the forecast keeps back the rest of each goal's monthly amount"
    ]
  },
  {
    "version": "1.21.15",
    "date": "2026-12-04",
    "changes": [
      "Categories: tick a spending category as Essential (like Childcare) and it counts towards your emergency fund and the needs in Budgets' 50/30/20. Groceries, Transport and Education start ticked",
      "Renaming Subscriptions, Interest or Groceries no longer changes what Reports, Insights, the savings allowance or your emergency fund count",
      "Savings allowance: interest counts when it's in your Interest category or one under it, not any category with \"interest\" in its name",
      "Bills and income: new income starts in the category your pay uses"
    ]
  },
  {
    "version": "1.21.14",
    "date": "2026-12-04",
    "changes": [
      "Budgets and Goals: take-home pay counts every regular income in Bills and income, so a second job or side income raises % budgets and goals (it used to be left out next to a salary)",
      "Payday and take-home pay follow a pay rise entered in Bills and income from its date",
      "Bonuses can be renamed, and categories under it count as bonuses everywhere: never part of take-home, and shown as extra in Plan",
      "Income landing in the last few days of a month counts towards the same month in Bills and income as on its transaction"
    ]
  },
  {
    "version": "1.21.13",
    "date": "2026-12-04",
    "changes": [
      "Debts: interest is worked out from the APR the way lenders state it (24.9% APR is 1.87% a month, not 2.08%), so interest next month and payoff figures come down a little and match Can I afford it?",
      "Can I afford it?: with no statement day set, a card purchase goes on the payment for the statement it's assumed to land on (25 days before the due date), as in the card's forecast",
      "Debts and Can I afford it? agree on a card's statement dates and on a payment up to 3 days late still counting for its statement"
    ]
  },
  {
    "version": "1.21.12",
    "date": "2026-12-04",
    "changes": [
      "Debts: a repayment paid in cash or by someone else now splits out the interest on a finance purchase, so the debt clears to exactly £0. Ones you've already recorded are fixed when you update",
      "Bills and income: unticking a repayment, or deleting the transaction it was matched to, also removes the interest it split out",
      "Can I afford it?: a bill that's more than 5 days overdue stays in the forecast until you tick it off or skip it, as on Bills",
      "Overdue means the same everywhere: 3 days after the due date, for up to a month",
      "Debts: the timeline uses each repayment's current amount, so a price change moves the date you're debt-free"
    ]
  },
  {
    "version": "1.21.11",
    "date": "2026-12-03",
    "changes": [
      "Import: if something changed after the preview, a row is only linked, moved to this card or paired as one transfer when the preview would still offer it; otherwise you're asked to preview again"
    ]
  },
  {
    "version": "1.21.10",
    "date": "2026-12-03",
    "changes": [
      "Free to spend no longer goes up when someone sharing a bill pays you back: the bill was already planned at your share",
      "Transactions: a month shows what counts towards it, so its totals match Overview, Reports and Plan. Pay that lands a few days early, a pay-back that arrives after the month and a transfer counted when the money left sit in the month they count in",
      "Bills and Overview: everyday spending shows how much of it was interest and fees",
      "Interest & Fees can be renamed without anything losing track of it",
      "Budgets: the 50/30/20 split counts savings the same way as everywhere else, Interest & Fees is never suggested as a budget, and it's no longer listed as spending no budget covers",
      "Goals and Budgets: the emergency fund and the 50/30/20 needs use the same essentials: fixed costs, groceries, transport and education"
    ]
  },
  {
    "version": "1.21.9",
    "date": "2026-12-03",
    "changes": [
      "Shared bills work like Split with people: each time the bill is paid, the people sharing it owe their part, and their payment counts in the month the bill was paid, even if it arrives later",
      "Shared bills: a payment that arrives before the bill is linked once the bill is paid, unpaid months show in Owed to you with Forget it, and Not a pay-back undoes a link",
      "Editing a pay-back keeps its category and month tied to what it pays back, and an amount above what's still owed is refused",
      "Undo on an import now also takes back the links, card moves and transfers it made",
      "A payment turned into a transfer counts in the month the money left, the same everywhere",
      "Recategorising in bulk, deleting a category and fixing a doubled card payment now take linked pay-backs with them",
      "Every new transaction can tick off the bill it pays, however it was added"
    ]
  },
  {
    "version": "1.21.8",
    "date": "2026-12-03",
    "changes": [
      "Desktop app: your mouse's back and forward buttons move between pages, as do Back and Forward in the View menu (⌘[ and ⌘], or Alt+← and Alt+→)",
      "Transactions: search and month stay up front, the other filters open from Filters, and export and page size are in the ⋯ menu",
      "The main button at the top fits each page: Choose a statement on Import, Sync now or Update value on Investing, and nothing on Reports and Settings",
      "Import lists the file types it reads (CSV, Excel, OFX, QFX and QIF) instead of naming banks",
      "Overview: the warning about current accounts going below zero before payday is gone"
    ]
  },
  {
    "version": "1.21.7",
    "date": "2026-12-03",
    "changes": [
      "Overview: a warning when your current accounts could go below zero before payday, with the day and what's going out",
      "Transactions: split one payment across categories, such as a supermarket shop that's part groceries, part household",
      "Transactions: split a payment with people. Their share comes off your spending when they pay you back, in the month you paid, and Debts shows who still owes you",
      "Import: OFX, QFX and QIF statement files from any bank, including the closing balance where the file has one"
    ]
  },
  {
    "version": "1.21.6",
    "date": "2026-12-03",
    "changes": [
      "Import: Santander's Excel download (.xls) imports too, and rows already brought in from a different download of the same statement are skipped",
      "Reports: a Week tab with what stood out, day by day spending and where the money went",
      "Accounts: once a month, each balance asks whether it still matches your bank, with Yes, It's different, or Not now",
      "Accounts: savings interest earned outside ISAs this tax year, against your Personal Savings Allowance",
      "Bills: add when a contract ends (broadband, mobile, insurance, energy) and get a reminder a month before",
      "Bills: Review subscriptions shows each one's yearly cost, last charge and price changes, with a tick for the ones to cancel",
      "Overview and Bills: each figure shows once instead of in two places",
      "Security: other websites open in your browser can no longer reach Coil's local server"
    ]
  },
  {
    "version": "1.21.5",
    "date": "2026-12-03",
    "changes": [
      "Import: Santander CSVs (the Midata download from Online Banking) are recognised on their own, including £ amounts and the overdraft-limit line at the end",
      "Import: a single Debit/Credit column from any bank is read as money in and out, and files saved in older encodings no longer lose their £ amounts",
      "Back link: open an account, category or list from another page and a link above the title takes you back to where you were",
      "Reports: four tabs (Spending, Money in and out, Net worth, Year in review) and one period picker instead of nine screens; budget history moved to Budgets",
      "Investing: one headline per account (value, money put in, up or down) with simpler Holdings, Returns and ISA allowance tabs",
      "Goals: simpler cards, Mark as finished for reached goals, a four-field New goal form with the rest tucked away, and Add money with one-tap amounts"
    ]
  },
  {
    "version": "1.21.4",
    "date": "2026-12-03",
    "changes": [
      "Can I afford it?: a plain answer for each way to pay (Yes, With savings, or Not yet), worked out from your current account day by day",
      "With savings tells you how much to move, from which goal or savings, and by when; Not yet says what would make it work, such as the date you could pay outright",
      "Money in goals (finished ones too) and your emergency fund is never treated as spare, and a goal named after the purchase is used first",
      "If your account would run short even without the purchase, one note says so instead of every answer blaming the purchase",
      "Simpler page: a one-row form, a Ways to pay table with the best one marked, a day-by-day chart, and How this is worked out tucked away, with Keep at least to set the lowest your account should go",
      "Charts: the last date on the axis no longer overlaps the one before it on phones"
    ]
  },
  {
    "version": "1.21.3",
    "date": "2026-12-03",
    "changes": [
      "Dialogs: Tab stays inside the dialog, Escape closes only the top one, and closing returns you to where you were",
      "Keyboard: clickable rows in Bills, Investing, Reports and Can I afford it? open with Enter or Space, and the import drop zone works from the keyboard",
      "Top bar and sidebar fit mid-size windows: buttons wrap instead of falling off the page, and Settings fits on 768–800px tall screens",
      "Phones: Reports, Payday and Import tables no longer widen or clip the page; the More sheet has section labels and closes when you change page",
      "Transactions: Export now uses the same filters as the list; Transactions, Bills and Can I afford it? show what went wrong, with Try again, if they can't load",
      "Each figure shows once per screen: Overview, Payday, Goals, Investing, Debts, Reports and Can I afford it? no longer repeat numbers the tiles already show",
      "Overview: no blank gap beside the This month card, and new users see one next step instead of several",
      "Debts: a payoff plan at the minimums is one line instead of identical tiles, and a single debt skips the order list",
      "Line icons replace emoji throughout, chart labels fit their column, and cut-off names show in full on hover"
    ]
  },
  {
    "version": "1.21.2",
    "date": "2026-12-02",
    "changes": [
      "Overview: Biggest spends is no longer cut off when the month card has a lot in it; the card grows to show at least three",
      "Settings: the Layout options (text size, density, reduce motion) are gone, and everything uses the normal size. Animations still turn off if your computer is set to reduce motion"
    ]
  },
  {
    "version": "1.21.1",
    "date": "2026-12-02",
    "changes": [
      "Overview: net worth for past months now counts debts you've since paid off and archived, so it matches \"on last month\" and the net worth report"
    ]
  },
  {
    "version": "1.21.0",
    "date": "2026-12-01",
    "changes": [
      "Debts: changing a card's or loan's due day now moves its repayment in Bills and income too, from the next due date on, keeping the ones already paid where they were",
      "Repayments that were already on the wrong day are moved to the debt's due day once, when you update",
      "Import: a Remember tick in the column header ticks or unticks every row shown, including Suggested ones",
      "Import: + New category at the bottom of any category list adds one there and then, without losing your import",
      "Import: a Recorded as filter shows only Spending, Income, Transfer, Skip and so on, with how many of each"
    ]
  },
  {
    "version": "1.20.0",
    "date": "2026-12-01",
    "changes": [
      "Investing now covers every investment account: total value, money put in and growth at the top, then each account",
      "For providers Coil can't read (Moneybox, say): Update value, and Add money put in with a date, from one of your accounts or from outside Coil",
      "If you'd typed an account's value in as its balance, Coil asks whether it's the value or money you put in",
      "The ISA allowance adds up all your ISAs, with a line for each, and money transferred in from another ISA can be marked as not using this year's allowance",
      "Each ISA has a Flexible ISA setting: on for Trading 212, off for others unless you turn it on"
    ]
  },
  {
    "version": "1.19.0",
    "date": "2026-11-30",
    "changes": [
      "Loans and other debts: Paid another way records a repayment made in cash, by paying for something instead, or any other way, without a transaction to link",
      "It comes off what you owe and counts as a debt repayment, not spending, and can tick off the repayment due in Bills and income",
      "These repayments show in Transactions as Cash or In kind, and open in their own small form to change or delete"
    ]
  },
  {
    "version": "1.18.2",
    "date": "2026-11-23",
    "changes": [
      "Transactions that turn up after you confirmed a balance but are dated before it (usually card charges that were still pending) are now asked about, instead of quietly left out",
      "Count them or say they were already included, from the card on Debts or from Accounts; the import tells you when there are some to check",
      "Data health lists any accounts waiting for that decision"
    ]
  },
  {
    "version": "1.18.1",
    "date": "2026-11-23",
    "changes": [
      "Card payments recorded twice (once from your bank, once from the card's statement, sometimes filed to the wrong card) are listed on Debts with a Fix button",
      "Importing a card statement now spots a payment your bank statement filed to another card and offers to move it, instead of recording it again",
      "When a bank description has paid more than one card (both Amex cards look the same), the import picks the card due around that date, or asks",
      "A payment made by a card's due date now counts towards the statement it pays, not the next one",
      "Data health flags a card payment that isn't on that card's own statement"
    ]
  },
  {
    "version": "1.18.0",
    "date": "2026-11-19",
    "changes": [
      "New: Can I afford it? Try a purchase before you buy it, against your real balances, pay, bills, debts, saving and spending, day by day",
      "Compare paying outright, pay in 3 or 4, pay in 30 days, instalments, finance (with a balloon payment), a credit card or saving first, side by side",
      "Each way to pay gets a clear result with the reasons, what would make it work, and the effect on your goals; the best balance is pointed out",
      "Your emergency fund, goal money and investments aren't counted as spare unless you choose to, and you can change any figure for one simulation",
      "Save simulations to compare later; I've bought it adds the debt, repayments or one-off payment for you, and Save for this adds a goal",
      "Interest on a finance plan is recorded as each payment is made, so the debt clears exactly and the purchase is only counted once",
      "Credit cards can have a credit limit (Debts → card details)"
    ]
  },
  {
    "version": "1.17.0",
    "date": "2026-11-14",
    "changes": [
      "Settings → Data can keep a copy of every backup in iCloud Drive (or any folder you choose), so your data survives losing this computer",
      "The last 30 copies are kept there, and Settings shows when the last copy was made or why it failed",
      "Two backups in the same second no longer clash"
    ]
  },
  {
    "version": "1.16.0",
    "date": "2026-11-14",
    "changes": [
      "This month uses the calendar month for everything, the same as Transactions, Budgets and Reports",
      "Click any figure in This month to see exactly the transactions behind it; they add up to the figure",
      "Savings shows what you actually saved this month (new money in), not progress capped at your goal amounts",
      "A bill marked paid by hand is linked to its transaction once it's imported, even from another account, so it's never counted twice",
      "The 'Debt Repayment' category is now 'Paying people back', so it isn't confused with your tracked debt repayments"
    ]
  },
  {
    "version": "1.15.1",
    "date": "2026-11-14",
    "changes": [
      "Savings moved this month counts only new money: moving between your own savings and investment accounts (say Chase to Trading 212) no longer counts as saving",
      "Money saved just before payday counts towards the month it came from, not the next one"
    ]
  },
  {
    "version": "1.15.0",
    "date": "2026-11-14",
    "changes": [
      "Overview, Bills and income, and Payday now show the same bills, savings and debt repayments for the month",
      "Shared bills count only your share everywhere",
      "Savings include your goals' monthly amounts, and tick off when the money arrives",
      "Payday plans the month its pay is for, the same month Overview shows",
      "Bills and income: Savings and Debt repayments are separate groups",
      "Weekly budgets count as a month the same way everywhere (× 52 ÷ 12)"
    ]
  },
  {
    "version": "1.14.0",
    "date": "2026-11-14",
    "changes": [
      "Paydays come from one place, bank holidays included: the Overview and Payday rings always show the same cycle",
      "A bonus or interest payment can no longer be mistaken for payday",
      "Your pay always counts towards next month when it lands in the last few days, even if its category isn't marked",
      "Payday's back arrow goes to the exact previous payday"
    ]
  },
  {
    "version": "1.13.0",
    "date": "2026-11-14",
    "changes": [
      "Money put in comes from one place: Accounts, its chart, Investing, Performance and the ISA allowance always agree",
      "Each Money put in figure says where it comes from (Trading 212, or your bank transfers)",
      "A failed Trading 212 sync no longer switches your ISA allowance to bank transfers",
      "Trading 212 deposits just after midnight now land on the right UK day and tax year",
      "ISA allowance: mark a transfer in from another provider as From earlier years so it doesn't use this year's allowance"
    ]
  },
  {
    "version": "1.12.0",
    "date": "2026-11-14",
    "changes": [
      "Accounts shows the same money put in and return for your Trading 212 ISA as Investing does",
      "Debts: when you'll be debt-free is now a line of what's left to pay falling to zero, with years marked",
      "One Add button per page again on Bills, Budgets and Categories (New category asks spending or income)",
      "Numbers are no longer cut short: Payday step summaries wrap, calendar amounts read £1.3k, and bill and account details wrap on a phone, with Paid still there",
      "No more empty space under Pending orders on Investing or beside Top places on Reports",
      "Savings are the same blue everywhere, and Payday uses the same colours as Overview",
      "Budgets turn amber when you're on pace to go over, and over-limit months are marked with ▲",
      "Press ← and → to change month on Overview and Budgets",
      "Smaller fixes: easier to read past days on the calendar, debt repayments show a debt icon, the spending line stops at today, and goal milestones end with a flag"
    ]
  },
  {
    "version": "1.11.1",
    "date": "2026-11-14",
    "changes": [
      "Accounts: the top tiles fill the row again",
      "Investing: pie returns show in full; long holding names give way instead",
      "Categories: Income categories stay in view as you scroll the spending list"
    ]
  },
  {
    "version": "1.11.0",
    "date": "2026-11-14",
    "changes": [
      "Overview has one month picker, at the top",
      "One Add button per page: no more repeats on Accounts, Goals and Debts",
      "Goals and Debts line up with no gaps: cards in a row match, and an odd one out spans the row",
      "Categories: the top button says New category, and the icon picker offers line icons (emoji are under More)",
      "Credit cards you clear in full each month show their history in a neutral colour instead of red",
      "Easier to read goal milestones, and the Free to spend sentence is never cut off on a phone",
      "Budgets: money carried over from last time is marked with * (hover to see how much)"
    ]
  },
  {
    "version": "1.10.0",
    "date": "2026-11-14",
    "changes": [
      "The pace rings draw themselves the first time you see Overview after opening Coil",
      "Payday steps and Guide sections open smoothly",
      "Messages slide up from the bottom and slide back down when they go",
      "Dialogs open a little faster without the wobble, and instantly when you use a keyboard shortcut",
      "No more grey placeholder flashing as pages load",
      "Arrow and icon buttons press in when you click them"
    ]
  },
  {
    "version": "1.9.1",
    "date": "2026-11-14",
    "changes": [
      "The Coil snake now coils clockwise, head first, the same way the pace rings fill"
    ]
  },
  {
    "version": "1.9.0",
    "date": "2026-11-14",
    "changes": [
      "Settings → What's new lists every version, what changed and when",
      "A guide to every page and how to set Coil up, step by step (Settings → Guide)",
      "Overview: the Income, Spent and Net worth notes wrap instead of being cut off",
      "Money and debt: a long list of cards and loans shows a page at a time, so the card stays the same size",
      "Reports: the Day-to-day tile says what it leaves out"
    ]
  },
  {
    "version": "1.8.1",
    "date": "2026-11-14",
    "changes": [
      "Pace rings no longer fill in solid when you're spending ahead of time",
      "Goal icons sit in the middle of their rings again",
      "This month shows as many biggest spends as fit, and Money and debt stacks short groups beside a long one"
    ]
  },
  {
    "version": "1.8.0",
    "date": "2026-11-14",
    "changes": [
      "Navy sidebar and a navy band at the top of Overview",
      "Categories now use clean line icons instead of emoji",
      "New pace rings show time to payday against spending money used, on Overview and Payday"
    ]
  },
  {
    "version": "1.7.0",
    "date": "2026-11-14",
    "changes": [
      "Bills and income lists subscriptions, bills and salary from your transactions that aren't tracked yet: add them in one click, edit first, or mark them as not regular",
      "This week explains what's in the fixed-costs total, and shows when a bill was paid at a different amount",
      "The Add button follows the page you're on: Add bill, New budget, New goal and so on",
      "Easier to use by touch and keyboard: bigger tap areas, labels for screen readers, and Reduce motion is respected"
    ]
  },
  {
    "version": "1.6.0",
    "date": "2026-11-14",
    "changes": [
      "Overview opens with one answer: what's free to spend, whether you're on track, and how much a day you have until payday",
      "Transactions shows its totals once, with a tidier toolbar",
      "Payday shows its steps once, with progress above them",
      "Shop and bank names show in normal case instead of capitals",
      "The savings-rate chart no longer spikes in months with almost no income"
    ]
  },
  {
    "version": "1.5.0",
    "date": "2026-11-14",
    "changes": [
      "Easier to read in light mode: grey captions and green, amber, red and blue amounts are darker",
      "Colour now means one thing everywhere: green is money in or on track, red is over a limit or owed, amber is getting close, blue is saved",
      "Category bars use each category's own colour, and normal mid-month figures are no longer red",
      "A clear focus ring when you use the keyboard",
      "Gold buttons no longer flash coral when you hover"
    ]
  },
  {
    "version": "1.4.3",
    "date": "2026-11-14",
    "changes": [
      "Reports: the breakdown fills its space down to the bottom of Top places, with arrows only when there's more",
      "Bills and income: no more scroll bar in the rest of the month. It shows as many as fit beside the calendar, with arrows for the rest"
    ]
  },
  {
    "version": "1.4.2",
    "date": "2026-11-14",
    "changes": [
      "Bills and income: a tidier layout. The rest of the month sits next to the calendar and scrolls inside, and This month runs across the page",
      "Cards side by side now line up on every page, with no gaps",
      "Import: recent imports are hidden until you click Show recent imports, 8 at a time"
    ]
  },
  {
    "version": "1.4.1",
    "date": "2026-11-14",
    "changes": [
      "Budgets: the Needs, Wants and Savings bars show again",
      "Reports: the breakdown shows 10 categories at a time, with arrows for the rest",
      "Settings: the app is always called Coil, and Settings says who made it",
      "Windows: if Windows blocks an update, Coil stays open and explains what to do"
    ]
  },
  {
    "version": "1.4.0",
    "date": "2026-11-13",
    "changes": [
      "Ledger is now Coil: a new icon, a mamba coiled round a £",
      "Navy and champagne gold, for light and dark mode",
      "Your data, passcode and settings carry over. A colour or name you chose yourself is kept",
      "On a Mac the app is renamed to Coil in Applications the first time it opens",
      "You may need to add your Trading 212 key again (Settings → Trading 212)"
    ]
  },
  {
    "version": "1.3.0",
    "date": "2026-11-13",
    "changes": [
      "Notifications for bills due, payday, your week, budgets and imports (Settings → Notifications)",
      "Amounts are hidden in notifications unless you turn them on",
      "Quiet hours, 10pm to 8am by default",
      "Open at login, in the background",
      "Windows: closing the window keeps Ledger running by the clock while notifications are on"
    ]
  },
  {
    "version": "1.2.1",
    "date": "2026-11-13",
    "changes": [
      "Check for Updates… in the app menu (Ledger menu on a Mac, Help on Windows)",
      "Settings… opens with ⌘, on a Mac"
    ]
  },
  {
    "version": "1.2.0",
    "date": "2026-11-13",
    "changes": [
      "Ledger now updates itself: when a new version is out you get a Restart to update banner (Settings → About & updates to check by hand or turn automatic checks off)",
      "The passcode lock can lock the app after no use: 15 minutes by default, up to 1 hour 30, or never"
    ]
  },
  {
    "version": "1.1.0",
    "date": "2026-11-13",
    "changes": [
      "Desktop app builds for Mac (Apple Silicon and Intel) and Windows"
    ]
  },
  {
    "version": "1.0.0",
    "date": "2026-11-13",
    "changes": [
      "The first desktop app for Mac and Windows"
    ]
  }
];
