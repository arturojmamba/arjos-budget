---
name: Coil
colors:
  midnight-navy: "#0f1a2e"
  champagne-gold: "#d9c08e"
  pale-champagne: "#f1e5c6"
  ground: "#f5f5f7"
  surface: "#ffffff"
  sidebar: "#ececee"
  fill: "rgba(120,120,128,0.12)"
  border: "#e5e5ea"
  border-strong: "#d1d1d6"
  text: "#1d1d1f"
  text-secondary: "#515154"
  text-tertiary: "#6e6e73"
  good: "#34c759"
  good-text: "#1f7a37"
  warn: "#ff9500"
  warn-text: "#b25000"
  bad: "#ff3b30"
  bad-text: "#d70015"
  info: "#007aff"
  info-text: "#0066cc"
  spend-series: "#007aff"
  saved: "#30b0c7"
  saved-text: "#007a8a"
  purchase: "#af52de"
  dark-ground: "#161618"
  dark-surface: "#232325"
  dark-surface-2: "#2c2c2e"
  dark-sidebar: "#1e1e20"
  dark-text: "#f5f5f7"
typography:
  brand:
    fontFamily: "ui-serif, 'New York', 'Iowan Old Style', Georgia, serif"
    fontWeight: 650
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', Roboto, sans-serif"
    fontSize: 28px
    fontWeight: 700
    letterSpacing: -0.025em
  figure:
    fontFamily: "ui-rounded, 'SF Pro Rounded', -apple-system, sans-serif"
    fontSize: 26px
    fontWeight: 700
    letterSpacing: -0.025em
    fontFeature: tnum
  body:
    fontSize: 14px
    fontWeight: 400
  label:
    fontSize: 12.5px
    fontWeight: 500
rounded:
  sm: 8px
  md: 12px
  pill: 999px
components:
  button-primary:
    backgroundColor: "{colors.champagne-gold}"
    textColor: "{colors.midnight-navy}"
    rounded: "{rounded.pill}"
    height: 36px
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
---

# Design System: Coil

## Overview

Coil is a personal finance app used at a desk once or twice a week: import statements, check the month, run payday. It is an **Operate** surface: familiar controls, scannable numbers, and the brand carried in precise details rather than decoration.

**It looks and behaves like an app Apple made for the Mac.** The layout is Apple's: a source-list sidebar, large page titles, borderless grouped panels on a soft grey ground, filled grey controls, Apple's system colours for meaning. The brand is Coil's: champagne gold is the accent (selection, primary buttons, sidebar icons, focus, today in the calendar) and navy and gold live in the mark and the pace rings. Light mode is Apple's light grey; dark mode is graphite. The serif is for the Coil name only.
<!-- 2026-12-05: "redesign the app like it was made by apple" → chose "Apple layout, keep brand" -->

## Colors

### Primary
- **Champagne Gold** (#d9c08e): primary buttons (with navy text), the selected nav item's tint, the logo tile in light mode. The accent is a user setting; text on it and text in it are computed for contrast (`--accent-ink`, `--accent-text`).
- **Midnight Navy** (#0f1a2e): text on the gold accent, and the mark's tile in dark mode.

### Neutral
- **Ground / surface / surface-2** (#f5f5f7 / #ffffff / #f5f5f7; dark #161618 / #232325 / #2c2c2e): page, panels, insets. The sidebar is a shade darker than the ground (#ececee; dark #1e1e20).
- **Fill** (grey at 12%, 20% for `--fill-2`): secondary buttons, the segmented well, the month picker, hover and selected rows. It reads on any surface.
- **Text** (#1d1d1f), **secondary** (#515154) and **tertiary** (#6e6e73): tertiary is the lightest grey allowed for text, 4.5:1 on every light surface.
- **Status colours are Apple's system colours**: green, orange, red and blue, with darker `-text` variants for text in light mode.

### Named Rules

**The Colour Means Something Rule.** Colour is never decoration on a number or bar:
- **Green** (good / good-text): money coming in, on track, target reached.
- **Red** (bad / bad-text): over a limit, debt you're carrying, a real problem.
- **Amber** (warn / warn-text): getting close to a limit (85% or more).
- **Teal** (`--saved`, text in `--saved-text`): money saved or moved to savings and investments.
- **A category's own colour**: only to identify that category (dots, share bars, chart series).
- **Apple blue** (`--spend`): spending as a series, and any chart of plain amounts that isn't a verdict (card statements, spending by weekday, a category's months). Blue is the chart colour; it never means good or bad.
- **Neutral** (text colours): everything else that isn't a judgement, such as a mid-month net or a change in net worth.
- **Purple** (`--purchase`): a purchase you're simulating in Can I afford it?

**Plan series have one colour each** (web/series.ts): Bills `--bills`, Subscriptions `--subscriptions`, Savings `--saved`, Debt repayments `--bad`, Everyday spending and budgets `--spend`, Income `--income`. A purchase being simulated (Can I afford it?) is `--purchase` (teal). Pages never write a hex colour for a series; `tests/design.test.ts` checks.

**Charts are Apple-style.** Bars have rounded tops; pointing at a bar keeps it solid and fades every other bar, as in Health and Screen Time. In a short history (card statements) the latest bar is solid and earlier ones are a light tint of the same colour.
<!-- 2026-12-05: "the bar charts on debts, reports and other pages are a bland grey… maybe use apple blue" → chose "Spending blue, savings teal" -->

**Where the money went (Reports › Spending) is a flow, not bars.** Money in by income category, into Money in, out to Fixed costs (`--bills`), Saved and invested (`--saved`), Flexible spending (`--spend`) and Left in your accounts (neutral), then on to each spending category in its own colour. Streams take the colour of what they pay for; money from your balances when more went out than came in is red, from savings teal. Streams are faint; pointing at one or a bar traces its whole path and fades the rest. Click a category to look inside it, where its months are bars again. Where the card is narrow (a phone) it starts at Fixed costs and the rest, with what came in as a line above. Worked out in server/moneyflow.ts.
  <!-- 2026-12-07: "in reports in spending, instead of having a barchart, i want to create something similar to this sankey diagram" -->

**Status text uses the -text variants.** The fills (good, warn, bad, info) are for bars, dots and charts; text in those meanings uses `--good-text` and friends, which pass 4.5:1 in light mode. In dark mode both are the same.

- **Red is for debt you're carrying.** A credit card paid in full each month is spending, not debt: its balance history is spending blue (`--spend`), never red.
  Why: clearing a card every month is a good habit, and showing it red reads as a warning.
  <!-- 2026-11-14: chose "Neutral when paid in full" for credit-card history bars -->

**Never colour alone.** A status colour comes with words ("over", "left", "Paid") or a sign, so it reads without colour.

## Typography

System sans for everything in the app; tabular numbers for every amount. The serif appears only in the Coil wordmark (sidebar, lock screen, settings credit).

### Hierarchy
- **Headline** (700, 24px, -0.02em): page titles.
- **Figure** (700, 26px, -0.03em, tabular): headline amounts in stat tiles.
- **Title** (600, 15px): card titles.
- **Body** (400, 14px): rows, descriptions.
- **Label** (500, 12px): captions under figures, table headers, hints.
- **Sizes** come from one scale: 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 32, and for a page's one lead figure 34 (phone), 40 and 48 (Overview's Free to spend). No half pixels.
- **Weights** are 400, 500, 600 and 700 only; 700 is for headlines and figures. Bold inside a figure inherits its weight.
- **Tracking follows size**: `--track-display` (-0.025em) at 26px and up, `--track-title` (-0.02em) at 20-24px, `--track-head` (-0.01em) at 15-18px, 0 for body and small text. Never write a letter-spacing value by hand.
- **Money** shows pence in figures and rows. Captions, calendar cells and chart labels round to whole pounds.

### Named Rules

- **Text that tells you something is never cut off with "…".** It wraps: up to two lines in stat tiles (`.stat-sub`), and a headline sentence (the Free to spend sentence in `.hero-say`) wraps in full. "…" is only for names in dense lists (transactions, accounts, categories), and the full name must be in a `title` so it shows on hover.
  Why: a cut-off note hides exactly the detail you were looking for.
  <!-- 2026-11-14: "in the overview page where it says income, loan repayment - you cant fully see the text, please fix" -->

## Layout

A source-list sidebar (Overview and Reports, then Everyday, Plan, Wealth and Manage, grouped by what you're doing and ordered by how often you use them; 13px labels, icons in the accent, the current page a grey fill), a large title (28px) in the top bar, content in a grid of borderless panels with an 18px gap. Rows inside a panel are separated by hairlines inset 20px from each edge; the first row has none.

Spacing is on a 4px grid (4, 8, 12, 16, 20, 24, 32), with 2px for hairline gaps. The one exception is 18px: the gap between cards and the padding inside them.

### Overview: the answer, then what needs you

Overview answers "am I OK?" and "what do I need to do?" before anything else, and shows each number once. Top to bottom:

1. **Free to spend** (`FreeHero`, web/components/FreeToSpend.tsx): the one large figure (48px) for the calendar month (ADR 0003), a sentence with the daily amount to the month's end, the pace rings, and Came in, Spent and Net worth as a quiet row of three under a hairline in the same card. In a past month, or with no plan, the four plain stat tiles show instead.
   - **The figure is a button** ("How?"): it opens the sum, Income − Bills − Savings − Debts − Everyday spending so far, each line with what's in it, then the daily amount and, once next month's pay has landed, next month's figure from its 1st. Every amount goes through `money()`, so Hide balances covers it.
   - **Keep the card the height it was.** The hero and Needs you share a row, and it should stay about 380px tall at 1280×800 so the month below starts on the first screen. Extra lines in the hero are one plain line each (the next month's payday line, the freshness line), never boxed.
   - **Freshness line** under the sentence: the oldest statement's "covers to" date for the accounts you spend from (current, cash, card), amber when it's 7+ days behind. It opens a sheet listing each account with Import or Add.
2. **Needs you** (`NeedsYou`), beside it: everything that wants something from you now, one sentence and one button each, in this order: **payments first** (not seen yet, overdue, or due by tomorrow; at most three), then statements behind (one row for all of them when more than one is behind), payday, transactions without a category, the health checks (server/health.ts), and goals reached. The first button is the primary one. A payment's button opens Bills on that day with that payment picked out (`/bills?day=…&focus=…&from=needs`); marking it paid there comes straight back, says what's next in a toast and puts focus on the next item's button. Buttons say one short word (Open, Check, Import), with the detail in their accessible name, so they fit beside the words; only below 300px (a container query) does each button go under its words. It shows as many as fit beside Free to spend, then pages, so it never makes the top row taller: rows differ in height, so a hidden copy of every row is measured and each page is filled greedily (`fillPages` in web/needs.ts, with a slimmer pager); in one column it shows five a page; the count beside its title is the total. The card isn't shown when there's nothing to do.
3. **Setup guide** (`SetupGuide`), first-run only, above everything: three steps (an account and its balance, a statement or by hand, your pay with a live "your next payday is…" preview), each skippable with Later, which leaves a one-line Resume card. Focus moves to each step's heading. It doesn't show for a household that already has transactions or pay.
3. **This month:** Spending by category beside Budgets, then Coming up beside the Coil score and Goals (stacked so the pair ends level).
4. **What you have:** Money and debt.
5. Links to the longer view: income against spending (Reports › Money in and out) and the latest transactions. The six-month chart, Biggest spends, "where this month's income goes" and recent transactions belong to Reports, Bills and Transactions, not here.

On a phone the order is the same, single column; the category donut, the trio's captions and the longer-view links are left out, and Coming up stops at six.
<!-- 2026-12-11: redesign from a refactoring-ui and ux-heuristics review: "Lead with one answer", "Put what needs you in one place", "Show each number once"; approved from a side-by-side preview ("Yes, build it") -->

### Named Rules

- **The Line-Up Rule. Cards side by side always end level, and so do columns inside a card.** When one card, column or group is longer than its neighbours, it pages (`usePaged`) at a size that matches them; beside a fixed-height card it fills the card and then pages (`.fit-row` + `useFitRows`). An odd card at the end of a grid spans the full row (`:last-child:nth-child(odd) { grid-column: 1 / -1 }`). Never leave empty space under a shorter card or column, however much data the user adds. The one exception: a short reference card beside a long list the user works through (the Transactions summary, Income categories) stays in view as you scroll (`position: sticky`) instead of paging. A row of stat tiles shares its width between however many tiles it has.
  Why: "uniform with everything else". Gaps make the page look broken and grow as the data grows.
  <!-- 2026-11-14: "theres a huge gap between that and the thing below it… I want it to be uniform with everything else… please keep note of this when designing new pages". Repeated the same day for Reports' breakdown, Overview's This month, and Money and debt ("will the card continue to grow… wont there be more empty space") -->
- **Never a vertical scroll bar inside a card or page section.** A list shows as many rows as fit, then pages with arrows. Horizontal scrolling is fine for wide tables and tab rows on narrow screens. Enforced by `tests/design.test.ts`.
  Why: a scroll bar inside a card hides rows and fights the page's own scrolling.
  <!-- 2026-11-14: "the scroll wheel introduced in bills and income under the rest of month year section, can this be redesigned?" -->

## Elevation & Depth

Tonal layering: panels are white (graphite in dark mode) on the grey ground with no border, just a hairline shadow. Dialogs are sheets with the larger shadow over a light scrim.

**Liquid glass is for the layer that floats over content and controls it**, never the content itself:
- **The sidebar** is a glass pane inset 8px from the window with 16px corners; the current page is a denser glass pill.
- **The top bar** isn't a slab: what scrolls under it softens out of focus and fades at its edge (a scroll-edge effect), and its controls (month picker, hide balances, Can I afford it?) are glass capsules over that. The primary Add is the gold with the same lit edge.
- **The segmented thumb** is a drop of glass that lifts and swells a little while it slides, then settles.
- **Menus and toasts** are denser glass so their text reads over anything. Error toasts stay solid red.
- Cards, tables and dialogs stay solid: numbers and forms are read, not looked through.

Glass is the surface tint (`--glass`, `--glass-strong`) blurred and brightened (blur 16-24px, saturate 180%), with an edge that catches the light: bright at the top (`--glass-hi`), faint at the bottom (`--glass-lo`). Controls marked `.lit` carry a soft highlight that follows the pointer (`useGlassLight`). Never put glass on glass. With Reduce transparency everything glass goes solid; with Increase contrast it goes solid with a real edge, and cards get the strong border; with Reduce motion the thumb doesn't swell.
<!-- 2026-12-05: "could you add some liquid glass elements to the app" -->

## Shapes

Panels 12px radius; inputs and insets 8px; dialogs 16px; buttons, badges, chips and segmented controls are capsules.

## Components

- **Buttons:** capsule, 36px. Primary is gold with navy text; hover darkens the accent; secondary is a grey fill with no border.
- **Segmented controls** are a grey well with a glass thumb (white, #636366 in dark mode) that slides to the selection.
- **Dialogs that add something go in steps when one screen would be too much** (Add bill, Add a debt, Pay in 3, New category, New goal): a step header ("Step 2 of 3 · When"), Next, Back, and optional extras last, which can be skipped. `useSteps`, `StepHeader` and `StepPane` do this. Short dialogs (Add transaction, Add account, New budget, rules) stay one screen. Editing is always one screen, with less-used fields under **More options** (`MoreOptions`), open when they already hold something; the icon picker always sits under its own section. No hand-made "show more" links in dialogs.
  Why: "make the popups consistent throughout the app meaning using steps when the popups are too overbearing".
  <!-- 2026-12-05 -->
- **Coil score:** one number out of 100 for each Monday-to-Sunday week, like Health's sleep score: Spending 50, Steadiness 30, Surprises 20, in bands Very low 0–40, Low 41–60, OK 61–80, High 81–95, Very high 96+. The ring (`ScoreRing`) has a segment per part, sized by what it's worth and filled clockwise from the top, each in its own colour (`--score-spending`, `--score-steadiness`, `--score-surprises`); it is not a pace ring. Past weeks are points on a thin line with the axis on the right (`ScoreHistory`), in the weekly report. Overview shows last week's full score as a ring and its parts, without the history, since this week isn't over; the weekly report shows its own week, "so far" while it's running. The (i) opens the explainer (`ScoreAbout`). A one-off you planned in Can I afford it?, confirmed as bought and matched to its transaction, isn't a surprise: it shows under the score as "Not a surprise: …, planned on …" (`SurpriseNote`). Worked out in server/score.ts.
  <!-- 2026-12-05 -->
- **Notifications:** a bell in Overview's top bar. It's red while something is unread and plain otherwise; opening it reads everything, and what was new keeps a blue dot until it closes. The popover is anchored to the bell, newest first, 5 to a page. Notices stay until deleted (each one, or Delete all after a confirm). The inbox holds everything Coil works out to tell you, whether or not system notifications are on (server/inbox.ts).
  <!-- 2026-12-05 -->
- **Pictures on a transaction** (receipts) sit under its notes, in "Notes, pictures and month": square thumbnails, Add picture (on a phone it offers the camera), up to 10. A photo is shrunk on the device to 2,000px on its longest side before it's sent, and kept in the database so backups carry it. A picture opens in a viewer as large as the window, with arrows between them; deleting asks first. A transaction with pictures shows a paperclip in the list (server/pictures.ts, Pictures.tsx).
  <!-- 2026-12-07: "let transactions able to hold pictures in their notes, for example receipts users might want to store" -->
- **Figures** (stat tiles and other headline amounts) use SF Pro Rounded, as Apple's Health and Fitness do.
- **A page's headline figures lead with one answer** (`.stats.stats-lead`): one card, the page's main figure first and large (40px; 34px on a phone), the others smaller (20px; 16px) beside it, split by hairlines. On a phone the lead takes the top row and the rest share the row below without their captions. Accounts leads with Net worth, Bills with Bills still to pay this month, Debts with Total owed, Goals with In your goals, Investing with Value, Budgets with what's left. Use it for any new page's headline figures; plain `.stats` tiles are for reports, where the figures are equals.
- **Colour tags:** an account's colour is a 10px dot, never a bar.
- **Calendar:** cells have no box; today is the date in an accent circle; the picked day is a grey fill with a thin accent ring.
- **Text links** (`.link-btn`) are secondary text with a faint underline that darkens on hover. The accent is kept for the primary button, the selected item and focus, so it stays rare on a screen.
- **Icons** are 14px beside small text, 16px in rows and buttons, 18px in navigation; larger only in empty states.
- **Focus:** a 2px ring in `--accent-text`, offset 2px, on every focusable element.
- **Progress bars:** against a limit they turn green, amber at 85%, red when over; a share uses its category colour; savings use blue.
- **Badges:** soft background of the status colour with its -text colour.
- **One control per job per page.** The top-bar Add is the page's Add (`usePageAdd`), labelled for that page ("Add bill", "New category"); there is no second Add for the same thing inside the page, and no second month picker. An Add for a different kind of thing (e.g. "Add pay in 3" on Debts) sits in its own section's heading.
  Why: two controls for one job makes you wonder whether they do different things.
  <!-- 2026-11-14: chose to fix "two month pickers on Overview" and "Add buttons duplicated on Accounts, Goals and Debts" -->

## Do's and Don'ts

- Do show a number once per screen.
- Do use the -text colour for any coloured text.
- Don't use green for "big" or red for "small": colour is a verdict, not a size.
- Don't colour a zero. No change is neutral.
- Don't introduce a new hex in a component; add a token here and in `styles.css`.

## Brand surfaces (1.8)

- The sidebar and Overview no longer carry navy surfaces (until 1.21: a navy sidebar and a navy band behind Overview's headline tiles). The brand is the gold accent, the mark and the pace rings.
- **Category icons** are line icons. Stored emoji map to icons through `iconFor` (Icon.tsx); unmapped emoji still show as emoji. Use `CatGlyph` for inline icons, `Bubble` for tinted circles.
- **Anything that coils or fills a circle goes clockwise from the top**: the snake in the mark (tail at the top right, head leading clockwise), the pace rings, goal and progress rings.
  Why: so the snake "goes better with the ring".
  <!-- 2026-11-14: "can we redraw the app logo so the snake goes clockwise rather than counter clockwise, it goes better with the ring in the overview page" -->
- **The £ in the Coil mark is a bold sans (Inter Bold), never a serif.** The serif is only for the word "Coil".
  Why: the serif £ looked off inside the coil; a bold sans holds its shape at small sizes.
  <!-- 2026-11-13: "the £ sign looks weird" → "bold sans is the best" -->
- **Pace rings** are Coil's signature: outer gold ring = time through the month on Overview (the pay cycle on Payday), inner ring = share of spending money used, with the snake's head at its tip. Inner is green while behind time, amber when 10+ points ahead, red when over. Shown in Overview's Free to spend card and at the top of Payday. Don't use them for anything else.

## Motion (1.10)

Coil is used every day, so most things don't move. Motion has to have a purpose: feedback, showing where something came from, or bridging a change that would otherwise jump.

- Easing: `--spring` (a critically damped spring: no overshoot, 350ms) for anything that appears from somewhere or slides to a new place: dialogs, menus, the segmented control's thumb, switches, toasts, revealed sections. `--ease-out` (cubic-bezier(0.23, 1, 0.32, 1)) for fades and colour. Never `ease-in`, never `transition: all`. No bounce: nothing in Coil is flicked, so nothing overshoots.
- Durations: presses 120ms, fades 200ms, springs 350ms, accordions 220ms. Nothing else over 350ms except the pace-ring draw-in (650ms, once per launch).
- **Feedback on the press.** Everything clickable reacts when the button goes down: buttons and chips scale to 0.97-0.98, cards to 0.99, rows and menu items darken.
- **Leave the way you came.** A dialog or menu that animated in plays the same motion backwards when it goes (`useLeaveTrail`). Menus grow out of the button that opened them and shrink back into it. The leaving copy can't be clicked, so nothing waits for it.
- **Start from where it is.** Use transitions, not keyframes, for anything that can change again mid-way (the segmented thumb, switches), so a second click re-targets from the current position.
- What a "Show" link reveals fades in with a 4px drop (`.reveal`); hiding is instant.
- Switching light and dark cross-fades (250ms).
- Never animate: page switches, month and pager arrows, charts, numbers, list rows, or anything opened from a keyboard shortcut (`kbd-open` makes those dialogs instant).
- Hover effects are colour only and sit behind `@media (hover: hover) and (pointer: fine)`.
- Reduce motion (the system setting) stops anything moving: no slides, scales or springs. Dialogs, menus, toasts and revealed sections cross-fade instead, so you still see that something changed.

### On a phone

Coil is also opened on an iPhone (Safari, through Tailscale, or saved to the Home Screen). Everything at 760px wide or less lives in the last section of `web/styles.css`, after every desktop rule, so it wins; desktop widths don't change.

- **Navigation is a tab bar at the bottom** (Overview, Transactions, Budgets, Bills, More), in glass, clear of the home indicator. More opens as a sheet with a grabber.
- **Dialogs take the whole screen**, with the title and the Save bar pinned, and the page behind can't scroll while one (or the More sheet) is open. A tall dialog scrolls with its overlay, never inside itself, so the no-scroll-bar rule above still holds.
  <!-- 2026-12-05: "when on phone, just make them full sized. Them popping up lets me still scroll the background and its not very nice" -->
- **Fingers, not pointers.** Buttons are at least 40px tall (icon buttons 40px, small ones 32px), fields use 16px text so Safari doesn't zoom, and nothing relies on hover or drag: drag handles hide and the arrows do the job.
- **Safe areas.** The top bar, tab bar, sheets and toasts pad by `env(safe-area-inset-*)` for the Dynamic Island and home indicator.
- **Lead with the thing you came to do.** Budgets lists budgets first, closest to its limit at the top, with the 50/30/20 plan behind an "Edit budget plan" button. Payday starts with a "Next step · N of 6 done" card and Carry on, then At a glance as one line that opens; the side cards are left out. Transactions puts the list of payments before the summary (1.21.39). Use `useNarrow()` (ui.tsx) when the order itself changes; CSS alone when only the layout does.
- Check new screens at 393×852 (iPhone 15 Pro) as well as 1280 and 800.
  <!-- 2026-12-05: "Now that the app can be accessed through my phone, please audit the app screens and develop it to be accessible on phones. i have an iphone 15 pro" -->

## Privacy

- **Anything Coil shows outside its own window hides amounts unless the user turns them on**: notifications, the tray or menu bar, and anything added later (widgets, badges). Show what happened ("A bill is due tomorrow"), not how much.
  Why: notifications can be seen by people near the screen or on a locked screen.
  <!-- 2026-11-13: "hide amounts by default yes" (notifications) -->

## Interaction

- **Bills and income: one month drives the calendar and the list.** The arrows change both, and the list says which month it shows ("Rest of December 2026", "Due in January 2027"). Every day opens, in any month; the list then names the day in full ("Friday 29 January 2027") with that day's in and out, and a day with nothing due says so. A payday shows its income and anything going out that day, each on its own line (+£3.4k, £85), never just "Pay". Arrow keys move a day or a week, Page Up and Page Down a month. When the columns stack (1100px and narrower) the calendar comes first and picking a day scrolls the list into view. Entries in a future month have no Mark paid. Rules in `web/billsCalendar.ts`.
  <!-- 2026-12-11: from the six-screen review: "find the £85 bill on payday next month… keep the selected date, month heading and due list in sync" -->
- **Transactions puts payments first where the side summary doesn't fit.** From 1280px the summary sits beside the list. Narrower, the totals become one line under the toolbar (Out, In, Net) and Spending by category waits behind a toggle that names the biggest category; on a phone the toolbar and totals stay at the top as the list scrolls, and a lone month's header is left out because the totals line already gives it. Category rows are one column: the name wraps, at least 16px from its amount.
  <!-- 2026-12-11: from the six-screen review: "find a recent payment on my phone without scrolling past a category report" -->
- **After an import, say what happened and where to check it.** The Import page shows a summary card (`ImportResult`): Created, Matched to existing entries and Left out, each with its rows, then the balance it set, rules it made and how many came in without a category. Its main button opens Transactions for that account by the statement's dates (the whole calendar month when the statement sits in one), not the month filter, which would hide a late salary that counts next month (`web/importCheck.ts`). Undo's wording says what `undoImportBatch` does: created entries are deleted, matched ones stay but are put back as they were, and the balance and rules stay (`UndoImportMessage`, used here and in Recent imports).
  <!-- 2026-12-11: from the statement-import redesign review: "find the imported entries without having to set the filters myself", and Undo wording that matches the code -->
- **When Coil asks "is this the same purchase?", it shows both side by side.** Each sighting gets its source as a small label ("From your iPhone", "Rewards Credit Card statement"), its name, amount and day, in two columns split by a hairline on a `surface-2` inset (`Compare`, Captures.tsx), with one sentence of why under them in the matcher's own words. The answer for that pair (Same purchase, primary) sits in the inset; the answers for the whole question (Different purchases, Review later) sit under it. Nothing counts twice while it waits, and the wording says so ("It doesn't count until you say"). A match can always be split again from the purchase ("Not the same purchase").
  <!-- 2026-12-12: Sprint 1 (matching): "Provide a clear review interface showing both transactions side by side, the reason a match was suggested and the available actions" -->
- **Something from outside Coil that it can't be sure of is shown as it arrived, then as Coil read it.** A bank alert in a new layout shows its message (digits masked) on a `surface-2` inset labelled with where it came from, then one line "Coil read: …", then the answer that teaches Coil (Yes, count it) and the one that doesn't (Not a payment). Anything Coil turned away is listed with the reason, not hidden (Couldn't use).
  <!-- 2026-12-12: Sprint 2 (bank notifications): "clear explanations of why something needs review" -->
- **A change to the plan shows its before and after, then offers Undo.** Covering overspending (`CoverSheet`, web/components/Cover.tsx) fills in Coil's suggestion, says beside each source why it is or isn't suggested ("likely to spare £42.00", "Essential"), and shows every figure it changes, then each figure after the change ("£18.00 over › All used", Unallocated, the month's total), worked out by the server exactly as saving would. After saving, the toast offers **Undo** (`toast(msg, 'ok', { label, run })`, 8 seconds), and the thing's own sheet keeps the history with Undo for each, undone ones greyed. A button inside a clickable card stops its click and Enter from reaching the card.
  <!-- 2026-12-12: Sprint 3 (cover overspending): "Show the before-and-after impact before confirming", "support partial coverage and undo", "keep an adjustment history" -->
- **A change to many past things shows each one first, grouped by what will happen.** A rule's Past transactions (`PastTransactions`, web/components/RulePast.tsx) says in one sentence how many match and what happens to each group. Below it, paged tabs list them: **Would change** (ticked, "Groceries › **Eating Out**"), **Kept** (unticked, with the reason, and Tick all), and **Another rule** (no checkbox; names the rule that wins and why). Then comes the before-and-after of anything it pushes over or back under. The button says how many will change ("Save and change 12"). After saving, the toast offers Undo, and the rule keeps **Past changes**, with Undo for each.
  <!-- 2026-12-12: Sprint 4 (retroactive rules): "preview affected transactions", "show conflicts", "undo as one operation" -->
- **Joining two things shows the whole history it makes, then offers Undo.** A subscription merge (`MergeSheet`, web/components/Merge.tsx) leads with one sentence on what happens, and a warning with Coil's reason when it thinks they're two. Then three figures (Price now, Paid in total, Next payment), the price changes, Paid as (each description and account), the paged payments with marks (Up from £10.99, Moved from a card, Back after a gap), and the before-and-after (`cover-impact` rows). Footer: Not the same · Cancel · **Merge**. Found in your transactions lists merges first, with Review and Not the same. The item's History keeps **Merged**, with Undo for each.
  <!-- 2026-12-14: Sprint 5 (subscription merging): preview grouped transactions, combined history, price changes, frequency, total, next payment; merge, dismiss, by hand, undo -->
- **"Why" says only what Coil stored.** Under a transaction's category, **Why this category?** stays closed until asked. It then gives one sentence ("Your rule: the description contains "greenleaf" › Eating Out…") and the links that act on it (Open rule · Undo those 12). When nothing was recorded it says "Coil didn't record how this got its category"; it never guesses.
- **Coil finds, the user confirms.** Wherever Coil can work something out from transactions (bills, subscriptions, salary, debts, goals, categories), it suggests it with one-click Add, Edit first, and a way to dismiss for good, rather than asking the user to type it in. A manual form is the fallback, not the start.
  Why: "Instead of me manually adding them, they should show up."
  <!-- 2026-11-14: "let expenses categorised as subscriptions or bills, basically anything recurring, including salary . have an option to add it in the bills and income page. Instead of me manually adding them, they should show up". Confirmed to apply everywhere. -->
