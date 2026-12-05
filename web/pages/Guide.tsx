import React from 'react';
import { Card } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { navigate } from '../router.ts';

/** A link to another page of the app, used inside the guide. */
function Go({ to, children }: { to: string; children: React.ReactNode }) {
  return <button className="link-btn guide-go" onClick={() => navigate(to)}>{children}</button>;
}

const SETUP: { title: string; to: string; where: string; body: React.ReactNode }[] = [
  {
    title: 'Add your accounts', to: '/accounts', where: 'Accounts',
    body: <>Add every current account, savings account, credit card and loan. Give each its balance on a date you know. Coil works forward from that number, so later imports keep it right. Pots or spaces, such as a Starling space, can belong to their main account. Mark your Stocks & Shares ISA as an investment.</>,
  },
  {
    title: 'Import your transactions', to: '/import', where: 'Import',
    body: <>Download a statement from your bank's website and drop it on Import, choosing the account it came from. Coil reads CSV, Excel (.xls), OFX, QFX and QIF files. If your bank offers OFX, sometimes called Money or Quicken, or QIF, pick that, because it reads the same from every bank. If a CSV's columns aren't recognised, you match them once. Coil spots rows you've already imported, and matches transfers between your own accounts so they aren't counted as spending.</>,
  },
  {
    title: 'Check your categories', to: '/categories', where: 'Categories',
    body: <>Look through the spending and income categories and rename, add or remove what you like. Mark rent, bills and subscriptions as <strong>Fixed</strong>, and Reports and Budgets keep them apart from day-to-day spending. Under <em>Auto-categorise rules</em>, teach Coil which shop goes where. It also learns from the categories you pick when you import.</>,
  },
  {
    title: 'Set up bills and income', to: '/bills', where: 'Bills and income',
    body: <>Add your salary, bills, subscriptions and regular savings with how often they happen. Coil suggests the ones it finds in your transactions, so you can often press Add. Free to spend, the calendar and bill reminders all use this list.</>,
  },
  {
    title: 'Set budgets', to: '/budgets', where: 'Budgets',
    body: <>Give the things you spend on day to day a monthly limit: groceries, eating out, shopping. Coil can recommend limits from your pay and what you usually spend. You'll see what's left and get a warning as you get close.</>,
  },
  {
    title: 'Add your goals and debts', to: '/goals', where: 'Goals and Debts',
    body: <>Goals track saving towards something, such as an emergency fund or a holiday, linked to the account the money is in. Debts shows cards, Pay in 3 and loans, with a payoff plan and the month you'll be debt-free.</>,
  },
  {
    title: 'Connect Trading 212 (optional)', to: '/settings?tab=trading212', where: 'Settings → Trading 212',
    body: <>In Trading 212, create an API key with read permissions and paste the key and secret here. Coil only reads. It never places, changes or cancels orders. Your holdings, returns and ISA allowance then appear under Investing, synced every 6 hours.</>,
  },
  {
    title: 'Make it yours', to: '/settings', where: 'Settings',
    body: <>Pick a theme and colour, turn on a passcode, and choose which notifications you want: bills due, payday, your week and budgets. Amounts stay hidden in notifications unless you turn them on.</>,
  },
];

const PAGES: { name: string; to: string; icon: string; what: string; tips: string[] }[] = [
  { name: 'Overview', to: '/', icon: 'dashboard', what: 'Your month at a glance: what\'s free to spend, where the money went, every account, goals, budgets and what\'s coming up.',
    tips: ['Free to spend is your pay, minus bills, savings, debt repayments and what you\'ve spent so far.',
      "The outer pace ring shows how far you are to payday. The inner ring shows how much of your spending money has gone. Inner behind outer means you're fine. Amber means you're spending faster than time is passing.",
      'Use the arrows by the month to look back at earlier months.'] },
  { name: 'Reports', to: '/reports', icon: 'chart-pie', what: 'Look back and spot patterns.',
    tips: ['Reports has four groups: Spending, Money in and out, Net worth and Summaries. Each group\'s views sit in the row below it.',
      'Pick a period of 3 months to 2 years for Spending, Money in and out and Net worth. Spending also takes dates of your own.',
      'Spending › Where it went: a sentence that sums it up, each month\'s total, and your categories biggest first with how they\'ve changed. Click a category or place to look inside.',
      'Spending › Compare puts two periods side by side and shows which categories and places made the difference. Habits and Where to cut back are beside it.',
      'Money in and out shows what came in, what went out and what you saved, month by month, and how your spending builds from payday. Net worth is what you own minus what you owe over time.',
      "Summaries › Week shows one Monday to Sunday week against the week before and a usual week, and each day's spending. It lists what stood out, such as a budget going over, a category that jumped, a big or first-time spend, or bills due next week. The arrows step back through past weeks.",
      'Summaries › Year in review sums up a whole calendar or tax year, ready to print. How each budget has gone is on Budgets.'] },
  { name: 'Transactions', to: '/transactions', icon: 'list', what: 'Every transaction, searchable and filterable.',
    tips: ['Press / to search and N to add one by hand.', 'Click a transaction to change its category, split it across categories, or turn it into a transfer.',
      'Tick several to change them all at once.'] },
  { name: 'Budgets', to: '/budgets', icon: 'wallet', what: 'Monthly, weekly or yearly limits for day-to-day spending, and the 50/30/20 split of needs, wants and savings.',
    tips: ['Amber means you\'re past 85% of a budget, red means you\'re over.', 'Budgets lists spending that no budget covers.'] },
  { name: 'Bills and income', to: '/bills', icon: 'calendar', what: 'Everything that repeats: salary, bills, subscriptions and regular savings, with a calendar of the month.',
    tips: ['Not tracked yet lists regular payments found in your transactions. Add, Edit first, or Not regular to hide one for good.',
      'Variable bills, such as energy, use a typical amount until the real one arrives.'] },
  { name: 'Payday', to: '/payday', icon: 'cash', what: 'A short routine for the day you\'re paid.',
    tips: ['Check your pay, close last month, give every pound a job, move the money, set this month\'s budgets, then finish.',
      'Add your own steps for anything else you do each payday.', 'Coil saves finished paydays so you can look back.'] },
  { name: 'Goals', to: '/goals', icon: 'gift', what: 'Saving towards something, with how far you\'ve got and whether you\'re on pace.',
    tips: ['Pick the account the money sits in. On its own, a goal follows the whole balance. To share an account between goals, set an amount aside for each, and use Add money to top one up.', 'When a goal is reached, Mark as finished moves it out of the way.', 'Give a goal a target and a date to see how much a month you need, or how soon you\'ll get there at your current pace.'] },
  { name: 'Can I afford it?', to: '/afford', icon: 'scale', what: 'Try a purchase before you buy it: pay outright, pay later, spread it, put it on a card, or save first, against your real figures.',
    tips: ['Enter the price and Coil works out each way to pay, day by day, with your pay, bills, debts, saving and normal spending on their real dates.',
      'Each way gets a plain answer, Yes, With savings or Not yet, and the reasons. With savings tells you how much to move, from where, and by when. Not yet says what would make it work.',
      "Paying outright for no more than your Free to spend is a yes, and so is a plan whose payments each fit in their month's Free to spend: it comes out of your everyday spending. Coil tells you when that leaves less than your budgets need. For everyday spending it uses your budgets where you have them, and your average for the rest.",
      "Coil only counts on spare savings, never your emergency fund, money in other goals, or investments. Change any figure for one simulation under How this is worked out.",
      "Nothing changes until you press I've bought it or Save for this. Then Coil adds the debt, repayments or goal for you, and keeps the simulation."] },
  { name: 'Accounts', to: '/accounts', icon: 'wallet', what: 'Every account, its balance and its history.',
    tips: ['If a balance looks wrong, open the account and set the balance on a date from your bank statement.'] },
  { name: 'Investing', to: '/investing', icon: 'trending-up', what: 'All your investments: value, money put in and growth, Trading 212 holdings and returns, and your ISA allowance across every ISA.',
    tips: ['Each account shows its value, the money you put in, and how far up or down you are. Holdings lists what you own biggest first. Click one for its shares, prices and orders, or open a pie to see it against its targets.',
      "Returns says how you've done, counting how long each pound has been invested, and which pies and holdings made it. Trading 212 needs its key in Settings. Coil matches its deposits to the bank transfers that paid them in.",
      'Another provider, such as Moneybox? Use Update value when you check its app, and Add money put in for what you paid in. You can mark transfers in from another ISA as not using this year\'s allowance.',
      'Set Flexible ISA on each ISA. In a flexible one, money taken out can go back in the same tax year without using allowance.'] },
  { name: 'Debts', to: '/debts', icon: 'percentage', what: 'Credit cards, Pay in 3 and loans in one place.',
    tips: ['The payoff plan shows which to clear first and when you\'ll be debt-free.', 'Cards you clear in full each month aren\'t counted as debt you\'re paying off.', "Paid someone back in cash, or by paying for something? Use Paid another way on the loan. It comes off what you owe without a transaction to link."] },
  { name: 'Import', to: '/import', icon: 'upload', what: 'Bring in bank statements as CSV, Excel, OFX, QFX or QIF files.',
    tips: ['Import every week or two so Overview and reminders stay accurate.', 'Before you save, Coil flags rows that need a look: possible duplicates, unmatched transfers and rows with no category.',
      'Show recent imports lists what you brought in, and lets you undo an import.'] },
  { name: 'Categories', to: '/categories', icon: 'tag', what: 'The categories and subcategories your money is sorted into, and the rules that sort it.',
    tips: ['Drag to reorder. Every picker uses this order.', 'Mark income that sometimes arrives a few days early as "counts next month if paid late".'] },
  { name: 'Settings', to: '/settings', icon: 'settings', what: 'Profile, appearance, privacy, passcode, notifications, budgeting months, Trading 212, data and updates.',
    tips: ['Data has health checks, a Back up now button and restore. Coil backs up every day and keeps the last 30.', 'Turn on Keep a copy off this computer to put each backup in iCloud Drive or another folder you choose as well.', 'Press H anywhere to hide or show amounts.'] },
];

const FAQ: { q: string; a: React.ReactNode }[] = [
  { q: 'What does "day-to-day spending" mean?', a: <>Everything you spend except fixed costs: the categories marked Fixed, such as rent, bills and subscriptions. It's the part you can change week to week, so Reports and Budgets look at it on its own. Change what counts as fixed under <Go to="/categories">Categories</Go>.</> },
  { q: 'Why does my salary count towards next month?', a: <>You're paid on the last working day, so pay that lands in the last few days of a month funds the next one. October's payday pays for November. You can change this in <Go to="/settings?tab=budgeting">Settings, under Budgeting</Go>.</> },
  { q: 'A balance is wrong. What do I do?', a: <>Usually a statement is missing. Import it, or open the account under <Go to="/accounts">Accounts</Go> and set the balance on a date from your bank statement.</> },
  { q: 'How often should I import?', a: <>Every week or two is plenty. Before payday is a good habit, so the Payday steps see the whole month.</> },
  { q: 'Where is my data?', a: <>In one file on this computer, never online. See <Go to="/settings?tab=data">Settings, under Data</Go> for where it is, backups and export. If you turn it on there, a copy of each backup also goes to iCloud Drive or a folder you choose.</> },
  { q: 'How do updates work?', a: <>Coil checks for new versions and shows Restart to update when one is ready. <Go to="/settings?tab=whatsnew">What's new</Go> lists every change.</> },
];

export function Guide() {
  return (
    <div className="guide">
      <Card title="Set up Coil, step by step">
        <ol className="guide-steps">
          {SETUP.map((s, i) => (
            <li key={s.title}>
              <span className="guide-num">{i + 1}</span>
              <div>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
                <Go to={s.to}>Open {s.where} <Icon name="chevron-right" size={14} /></Go>
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <Card title="Every page">
        <div className="guide-pages">
          {PAGES.map((p) => (
            <details key={p.name} className="guide-page">
              <summary><Icon name={p.icon} size={16} /><strong>{p.name}</strong><span className="muted">{p.what}</span><Icon name="chevron-down" size={16} className="guide-chev" /></summary>
              <ul>{p.tips.map((t) => <li key={t}>{t}</li>)}</ul>
              <Go to={p.to}>Open {p.name} <Icon name="chevron-right" size={14} /></Go>
            </details>
          ))}
        </div>
      </Card>

      <Card title="Common questions">
        <dl className="guide-faq">
          {FAQ.map((f) => <React.Fragment key={f.q}><dt>{f.q}</dt><dd>{f.a}</dd></React.Fragment>)}
        </dl>
      </Card>
    </div>
  );
}
