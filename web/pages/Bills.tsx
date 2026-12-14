import React, { useEffect, useRef, useState } from 'react';
import { api, qs, type MergeRequest, type MergeSuggestion, type Occurrence, type Plan, type Recurring, type Suggestion } from '../api.ts';
import { amountsHidden as amountsHiddenNow } from '../format.ts';
import { FREQUENCY_LABELS, privateLabel, addMonths, dayMonth, money, monthLabel, pct, relativeDay, shortDate } from '../format.ts';
import { Badge, Bubble, Card, Empty, Modal, Money, Stat, useApp, useData, useFitRows, usePaged, usePageAdd, clickableRow, LoadError, useConfirm } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { SERIES } from '../series.ts';
import { dueView, inOut, longDay, stepDate } from '../billsCalendar.ts';
import { RecurringForm, type RecurringDraft } from '../components/RecurringForm.tsx';
import { goBack, navigate, useRoute } from '../router.ts';
import { NEEDS_DONE, notYetSeen } from '../needs.ts';
import { MergeSheet } from '../components/Merge.tsx';
import { suggestionDetail, suggestionTitle } from '../mergeWords.ts';

const TYPE_ICON: Record<string, string> = { bill: 'bolt', subscription: 'repeat', saving: 'piggy-bank', income: 'briefcase' };
const TYPE_COLOUR: Record<string, string> = { bill: SERIES.bills.colour, subscription: SERIES.subscriptions.colour, saving: SERIES.savings.colour, income: SERIES.income.colour };
/** Debt repayments are 'saving' transfers to a card or loan: show them as debt, not savings. */
const occIcon = (o: { type: string; isDebt?: boolean }) => (o.isDebt ? 'percentage' : TYPE_ICON[o.type]);
const occColour = (o: { type: string; isDebt?: boolean }) => (o.isDebt ? SERIES.debts.colour : TYPE_COLOUR[o.type]);

export function Bills() {
  const { meta, categories, refresh } = useApp();
  const { data: items, error: itemsError } = useData<Recurring[]>(() => api.get('/api/recurring'), []);
  const { data: monthItems, error: monthError } = useData<Occurrence[]>(() => api.get(`/api/upcoming${qs({ month: meta.currentMonth })}`), []);
  // One month drives the calendar and the list; a picked day narrows the list to that day.
  // Opened from Needs you, it starts on that payment's day with the payment picked out (?day=&focus=).
  const { params } = useRoute();
  const askedDay = /^\d{4}-\d{2}-\d{2}$/.test(params.get('day') ?? '') ? params.get('day')! : null;
  const focus = askedDay ? Number(params.get('focus')) || null : null;
  const fromNeeds = params.get('from') === 'needs';
  const [month, setMonth] = useState(askedDay ? askedDay.slice(0, 7) : meta.currentMonth);
  const [day, setDay] = useState<string | null>(askedDay);
  const { data: otherMonth } = useData<Occurrence[]>(() => (month === meta.currentMonth ? Promise.resolve([]) : api.get(`/api/upcoming${qs({ month })}`)), [month]);
  const dueRef = useRef<HTMLDivElement>(null);
  const { data: plan, error: planError } = useData<Plan>(() => api.get(`/api/plan${qs({ month: meta.currentMonth })}`), []);
  const { data: suggestions } = useData<Suggestion[]>(() => api.get('/api/recurring/suggestions'), []);
  const { data: merges } = useData<MergeSuggestion[]>(() => api.get('/api/recurring/merges'), []);
  const [merging, setMerging] = useState<{ request: MergeRequest; dismiss?: { a: string; b: string } | null } | null>(null);
  const [editing, setEditing] = useState<{ item?: Recurring; draft?: RecurringDraft } | null>(null);
  usePageAdd('Add bill', () => setEditing({}));
  const [paying, setPaying] = useState<Occurrence | null>(null);
  const [reviewing, setReviewing] = useState(false);

  const loadError = itemsError ?? monthError ?? planError;
  if (loadError && (!items || !monthItems || !plan)) return (
    <div className="page"><Card><LoadError title="Couldn't load your bills and income" error={loadError} onRetry={refresh} /></Card></div>
  );
  if (!items || !monthItems || !plan) return <div className="loading" />;
  const shownItems = month === meta.currentMonth ? monthItems : (otherMonth ?? []);
  const focused = focus != null ? shownItems.find((o) => o.recurringId === focus && o.dueDate === askedDay) ?? null : null;
  const { mode, list: upcoming } = dueView(shownItems, { month, day, today: meta.today, current: meta.currentMonth });
  const leftOut = monthItems.filter((o) => o.type !== 'income' && o.dueDate >= meta.today && o.status !== 'paid' && o.status !== 'skipped').reduce((s, o) => s + o.expected, 0);
  const shownTotals = inOut(upcoming);
  const monthName = monthLabel(month).split(' ')[0];
  const changeMonth = (m: string) => { setMonth(m); if (day && !day.startsWith(m)) setDay(null); };
  const pickDay = (d: string) => {
    const next = d === day ? null : d;
    setDay(next);
    // Where the list sits under the calendar (narrow windows, phones), bring the day's entries into view.
    if (next && window.matchMedia('(max-width: 1100px)').matches) {
      requestAnimationFrame(() => dueRef.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    }
  };

  // One group per Plan series; savings and debt repayments are separate.
  const groups: Group[] = [
    { key: 'bills', type: 'bill', title: 'Bills' }, { key: 'subscriptions', type: 'subscription', title: 'Subscriptions' },
    { key: 'savings', type: 'saving', debt: false, title: 'Savings' }, { key: 'debts', type: 'saving', debt: true, title: 'Debt repayments' },
    { key: 'income', type: 'income', title: 'Income' },
  ];
  const ending = items.filter((i) => i.active && i.contractDays != null);
  const rises = items.filter((i) => i.active && i.type !== 'income' && i.lastChange && i.lastChange.to > i.lastChange.from && i.lastChange.date >= addDaysIso(meta.today, -120));

  return (
    <div className="page">
      <div className="stats stats-lead">
        <Stat label="Bills still to pay this month" value={<Money value={plan.billsRemaining} />} sub={`${money(plan.billsPaid, { compact: true })} of ${money(plan.billsTotal, { compact: true })} bills paid so far`} />
        <Stat label="Committed this month" value={<Money value={plan.committed} />}
          sub={plan.committedShare != null ? `${pct(plan.committedShare)} of income · bills, savings${plan.debtTotal ? ', debts' : ''}` : 'Bills and savings due'} />
        <Stat label="Regular costs per month" value={<Money value={plan.monthly.bills + plan.monthly.subscriptions} />}
          sub="Bills and subscriptions, yearly ones spread out" />
        <Stat label="Income this month" value={<Money value={plan.incomeExpected} />}
          sub={`${money(plan.incomeReceived, { compact: true })} received${plan.incomeExtra > 0 ? ` · incl. ${money(plan.incomeExtra, { compact: true })} above usual pay` : ''}`} />
      </div>

      {rises.length > 0 && (
        <div className="banner banner-warn" style={{ cursor: 'default' }}>
          <Icon name="trending-up" size={16} />
          <span>{rises.map((r) => `${r.name} went up from ${money(r.lastChange!.from)} to ${money(r.lastChange!.to)}`).join(' · ')}</span>
        </div>
      )}
      {ending.length > 0 && (
        <div className="banner banner-warn" style={{ cursor: 'default' }}>
          <Icon name="calendar" size={16} />
          <span>{ending.map((i) => `${i.name}'s contract ${endsIn(i.contractDays!)}`).join(' · ')}. Prices usually go up afterwards: compare deals, or ask for a better one.</span>
        </div>
      )}
      {((suggestions?.length ?? 0) + (merges?.length ?? 0)) > 0 && (
        <Found suggestions={suggestions ?? []} merges={merges ?? []} onEdit={(s) => setEditing({ draft: s })}
          onMerge={(request, dismiss) => setMerging({ request, dismiss })} />
      )}

      <div className="grid-main">
        <div className="bills-due" ref={dueRef}>
        <Card className="fit-row" title={<span key={`${month}|${day ?? ''}`} className={`due-title ${month !== meta.currentMonth || day ? 'changed' : ''}`}>{day ? longDay(day, meta.today) : mode === 'rest' ? `Rest of ${monthLabel(meta.currentMonth)}` : `Due in ${monthLabel(month)}`}</span>} pad={false}
          action={<span className="due-head-actions">
            {day
              ? <button className="link-btn" onClick={() => setDay(null)}>{mode === 'day' && month === meta.currentMonth ? `Show the rest of ${monthName}` : `Show all of ${monthName}`}</button>
              : mode === 'rest'
                ? <span className="muted small">{money(leftOut)} still to go out, incl. savings and debts</span>
                : <span className="muted small">{money(shownTotals.out)} out · <span className="amt-in">{money(shownTotals.in)}</span> in</span>}
          </span>}>
          {focused && <PaymentStatus o={focused} today={meta.today} fromNeeds={fromNeeds} />}
          {day && upcoming.length > 0 && (
            <p className="due-day-sum small" aria-live="polite">
              {shownTotals.in > 0 && <span>In <Money value={shownTotals.in} sign className="amt-in" /></span>}
              {shownTotals.out > 0 && <span>Out <Money value={shownTotals.out} /></span>}
              <span className="muted">{upcoming.length === 1 ? '1 entry' : `${upcoming.length} entries`}</span>
            </p>
          )}
          {upcoming.length === 0 ? (
            day
              ? <Empty icon="calendar" title="Nothing due that day" />
              : mode === 'month'
                ? <Empty icon="calendar" title={`Nothing due in ${monthLabel(month)}`} />
              : items.length === 0
                ? <Empty icon="calendar" title="Nothing due">Add your bills, subscriptions and salary to see what's coming.</Empty>
                : <Empty icon="check" title="All done for this month">Nothing else is due before the end of {monthLabel(meta.currentMonth)}.</Empty>
          ) : (
            <DueList upcoming={upcoming} resetKey={`${month}|${day ?? ''}`} render={(o) => {
                const dm = dayMonth(o.dueDate);
                const done = o.status === 'paid' || o.status === 'skipped';
                return (
                  <li data-fit-row key={`${o.recurringId}-${o.dueDate}`} className={`due status-${o.status} ${o === focused ? 'due-focus' : ''}`}>
                    <span className="due-date"><strong>{dm.day}</strong><span>{dm.month}</span></span>
                    <Bubble colour={o.categoryColour ?? occColour(o)} icon={o.categoryIcon ?? occIcon(o)} size={34} />
                    <span className="grow">
                      <span className="due-name">{o.name}</span>
                      <span className="muted small">{o.accountName} · {o.status === 'paid' && o.paidDate ? `paid ${shortDate(o.paidDate)}` : relativeDay(o.dueDate, meta.today)}</span>
                    </span>
                    <StatusBadge o={o} />
                    <span className={`money due-amt ${o.type === 'income' ? 'amt-in' : ''}`}>
                      {o.type === 'income' ? '+' : ''}{money(done && o.paidAmount != null ? o.paidAmount : o.expected)}
                    </span>
                    {o.dueDate.slice(0, 7) <= meta.currentMonth
                      ? <button className="btn btn-sm" onClick={() => setPaying(o)}>{done ? 'Change' : o.type === 'income' ? 'Mark received' : 'Mark paid'}</button>
                      : null}
                  </li>
                );
              }} />
          )}
        </Card>
        </div>

        <BillCalendar month={month} items={shownItems} today={meta.today} current={meta.currentMonth} selected={day} onSelect={pickDay} onMonth={changeMonth} />
      </div>

      <Card title="This month" className="plan-wide">
        <PlanBreakdown plan={plan} incomeShown />
      </Card>

      {items.length > 0 && (
        <Card title="Regular payments and income" pad={false}>
          <RegularTable items={items} groups={groups} plan={plan} onEdit={(i) => setEditing({ item: i })}
            actions={{
              subscription: items.some((i) => i.type === 'subscription' && i.active)
                ? <button className="btn btn-sm" onClick={() => setReviewing(true)}>Review</button> : null,
              income: <button className="btn btn-sm" onClick={() => setEditing({ draft: { type: 'income', oneOff: true, name: 'Bonus', categoryId: categories.find((c) => c.role === 'bonus')?.id ?? null } })}><Icon name="plus" size={14} /> Expected bonus</button>,
            }} />
        </Card>
      )}

      {items.length === 0 && (
        <Card><Empty icon="repeat" title="Track your regular payments">Add rent, council tax, utilities, subscriptions, your salary and regular savings. Payments are matched to your transactions automatically.</Empty></Card>
      )}

      {editing && <RecurringForm item={editing.item} draft={editing.draft} onClose={() => setEditing(null)}
        others={items.filter((i) => i.active && (i.type === 'bill' || i.type === 'subscription'))}
        onMerge={(request) => { setEditing(null); setMerging({ request }); }} />}
      {merging && <MergeSheet request={merging.request} dismiss={merging.dismiss} onClose={() => setMerging(null)} />}
      {paying && <PaymentModal o={paying} onClose={() => setPaying(null)} />}
      {reviewing && <SubscriptionReview items={items.filter((i) => i.type === 'subscription' && i.active && !i.oneOff)} onClose={() => setReviewing(false)} />}
    </div>
  );
}

type Group = { key: keyof Plan['monthly']; type: Recurring['type']; debt?: boolean; title: string };

/**
 * Every regular item in one table, a heading row per kind (bills, subscriptions, savings, debt
 * repayments, income), so the columns line up across them. Ended items fold away under their kind.
 */
function RegularTable({ items, groups, plan, onEdit, actions }: {
  items: Recurring[]; groups: Group[]; plan: Plan; onEdit: (i: Recurring) => void; actions: Partial<Record<Recurring['type'], React.ReactNode>>;
}) {
  const { meta } = useApp();
  const [showEnded, setShowEnded] = useState<Set<string>>(new Set());
  const perMonth = items.some((x) => x.active && x.frequency !== 'monthly' && !x.oneOff);
  const cols = perMonth ? 6 : 5;
  const toggle = (key: string) => setShowEnded((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  return (
    <table className="rec-table">
      <thead><tr><th>Name</th><th>How often</th><th className="num">Amount</th>{perMonth && <th className="num">Per month</th>}<th>Next due</th><th className="rec-acct">Account</th></tr></thead>
      <tbody>
        {groups.map((g) => {
          const list = items.filter((i) => i.type === g.type && (g.debt === undefined || !!i.isDebt === g.debt));
          if (list.length === 0 && g.type !== 'income') return null;
          const active = list.filter((i) => i.active);
          const ended = list.length - active.length;
          const open = showEnded.has(g.key);
          const shown = open ? list : active;
          const anyShared = active.some((i) => i.sharedBack > 0);
          const total = plan.monthly[g.key];
          return (
            <React.Fragment key={g.key}>
              <tr className="rec-group">
                <td colSpan={cols}>
                  <span className="rec-group-head">
                    <strong>{g.title}</strong>
                    <span className="muted small grow">
                      {active.length === 0 ? (list.length ? 'Nothing regular now' : 'None yet')
                        : `${money(total)} a month${g.type === 'income' ? ' regular pay' : anyShared ? ' (your share)' : ''}`}
                    </span>
                    {actions[g.type] ?? null}
                  </span>
                </td>
              </tr>
              {shown.map((i) => <RegularRow key={i.id} i={i} perMonth={perMonth} today={meta.today} onEdit={onEdit} />)}
              {ended > 0 && (
                <tr className="rec-ended">
                  <td colSpan={cols}>
                    <button className="link-btn small" onClick={() => toggle(g.key)}>
                      {open ? 'Hide ended' : `Show ${ended} ended`}
                    </button>
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function RegularRow({ i, perMonth, today, onEdit }: { i: Recurring; perMonth: boolean; today: string; onEdit: (i: Recurring) => void }) {
  return (
    <tr className={i.active ? '' : 'is-inactive'} {...clickableRow(() => onEdit(i), `Edit ${i.name}`)}>
      <td>
        <span className="rec-name">
          <Bubble colour={i.categoryColour ?? TYPE_COLOUR[i.type]} icon={i.categoryIcon ?? TYPE_ICON[i.type]} size={30} />
          <span>{i.name}
            {i.lastChange && i.lastChange.to > i.lastChange.from && <Badge tone="warn">↑ {money(i.lastChange.to - i.lastChange.from)}</Badge>}
            {!i.active && <Badge>Cancelled</Badge>}
            {i.active && i.toCancel && <Badge tone="warn">To cancel</Badge>}
            {i.active && i.contractEnd && i.contractDays == null && i.contractEnd > today && <span className="tag">Contract to {shortDate(i.contractEnd)}</span>}
            {i.variable && <span className="tag">Varies</span>}
            {i.oneOff && <span className="tag">One-off</span>}
            {i.active && i.sharedBack > 0 && <SharedTag i={i} />}
            {i.type === 'income' && i.extrasThisYear > 0 && <Badge tone="good">+{money(i.extrasThisYear, { compact: true })} extra this year</Badge>}
          </span>
        </span>
      </td>
      <td className="muted">{i.oneOff ? 'Once' : FREQUENCY_LABELS[i.frequency]}{i.schedule === 'last_working_day' ? ', last working day' : ''}</td>
      <td className="num">{i.sharedBack > 0
        ? <span className="shared-amt"><span>{money(i.yourShare)}</span><span className="muted small">of {money(i.amount)}</span></span>
        : money(i.amount)}</td>
      {perMonth && <td className="num muted">{i.frequency === 'monthly' || i.oneOff ? '' : money(i.monthlyNet)}</td>}
      <td className="nowrap">{i.next ? <>{shortDate(i.next.dueDate)} {i.next.status === 'overdue' && <Badge tone="bad">Overdue</Badge>}</> : '—'}</td>
      <td className="muted rec-acct">{i.type === 'saving' ? `${i.accountName} → ${i.transferAccountName}` : i.accountName}</td>
    </tr>
  );
}

/** "Shared · 4 of 5 paid" for the latest due date that has started collecting. */
function SharedTag({ i }: { i: Recurring }) {
  const { meta } = useApp();
  // Most recent due date the bill has been paid for, else the most recent one, else the next.
  const c = i.shareCycles.find((x) => x.dueDate <= meta.today && x.matched) ?? i.shareCycles.find((x) => x.dueDate <= meta.today) ?? i.shareCycles[0];
  if (!c) return null;
  const all = c.paidCount === i.shares.length;
  return <span className={`tag ${all ? 'tag-good' : ''}`} title={`${shortDate(c.dueDate)}: ${c.people.filter((p) => p.paid > 0).map((p) => p.name).join(', ') || 'nobody yet'}`}>
    Shared · {c.paidCount}/{i.shares.length} paid {shortDate(c.dueDate)}
  </span>;
}

function StatusBadge({ o }: { o: Occurrence }) {
  switch (o.status) {
    case 'paid': return <Badge tone="good"><Icon name="check" size={14} /> {o.type === 'income' ? 'Received' : 'Paid'}</Badge>;
    case 'skipped': return <Badge>Skipped</Badge>;
    case 'overdue': return <Badge tone="bad">Overdue</Badge>;
    case 'due': return notYetSeen(o) ? <Badge tone="info">Not seen yet</Badge> : <Badge tone="warn">Due</Badge>;
    default: return null; // "In 3 days" beside the name already says it's coming
  }
}

/**
 * The payment you came to check (from Needs you): what Coil knows about it, and the one thing to do next.
 * A payment after the account's last statement can't have been seen yet, so it isn't called overdue.
 */
function PaymentStatus({ o, today, fromNeeds }: { o: Occurrence; today: string; fromNeeds: boolean }) {
  const { refresh, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('.btn')?.focus(); }, []);
  const done = o.status === 'paid' || o.status === 'skipped';
  const amount = money(o.expected);
  async function markPaid() {
    setBusy(true);
    try {
      await api.post(`/api/recurring/${o.recurringId}/payment`, { dueDate: o.dueDate, status: 'paid' });
      if (fromNeeds) { sessionStorage.setItem(NEEDS_DONE, `${o.name} marked paid`); refresh(); goBack(); return; }
      toast(`${o.name} marked paid`);
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }
  const importBtn = (primary: boolean) => <button className={`btn ${primary ? 'btn-primary' : ''}`} onClick={() => navigate(`/import${qs({ accountId: o.accountId })}`)}>Import {o.accountName} statement</button>;
  const markBtn = (primary: boolean) => <button className={`btn ${primary ? 'btn-primary' : ''}`} disabled={busy} onClick={markPaid}>It went out: mark paid</button>;
  let head: string, body: React.ReactNode, acts: React.ReactNode;
  if (done) {
    head = o.status === 'skipped' ? 'Skipped' : 'Paid';
    body = o.transactionId ? <>Linked to the {money(o.paidAmount ?? o.expected)} payment on {shortDate(o.paidDate!)}.</> : <>Marked paid. Coil links it to the payment when a statement with it comes in.</>;
    acts = null;
  } else if (notYetSeen(o) && o.dueDate <= today) {
    const before = Math.max(1, Math.round((Date.parse(o.dueDate) - Date.parse(o.seenTo!)) / 86400000));
    head = 'Payment not yet seen';
    body = <>Your {o.accountName} statement covers to <strong>{longDay(o.seenTo!, today)}</strong>, {before === 1 ? 'the day before this was due' : `${before} days before this was due`}, so Coil can't tell yet whether it went out. It isn't overdue: that waits until a statement covers {shortDate(addDaysIso(o.dueDate, 3))}.</>;
    acts = <>{importBtn(true)}{markBtn(false)}</>;
  } else if (o.status === 'overdue') {
    head = 'Not seen on your statements';
    body = o.seenTo
      ? <>Your {o.accountName} statement covers to {longDay(o.seenTo, today)} and no {amount} payment matched it. If it went out under another name, mark it paid.</>
      : <>{o.accountName} is kept by hand, so Coil goes by the date. Mark it paid once it's gone out.</>;
    acts = <>{markBtn(true)}{o.seenTo ? importBtn(false) : null}</>;
  } else {
    head = o.dueDate > today ? `Due ${relativeDay(o.dueDate, today).toLowerCase()}` : 'Due';
    body = <>From {o.accountName}. {o.seenTo ? 'It ticks itself off when a statement with it comes in.' : 'Mark it paid once it has gone out.'}</>;
    acts = o.dueDate <= today ? markBtn(true) : null;
  }
  return (
    <div className="pay-status" ref={ref} aria-live="polite">
      <p className="pay-status-head">{head}</p>
      <p className="pay-status-body">{body}</p>
      {acts && <div className="pay-status-acts">{acts}</div>}
    </div>
  );
}

/** The rest of the month: as many as fit beside the calendar, then arrows. */
function DueList({ upcoming, resetKey, render }: { upcoming: Occurrence[]; resetKey: string; render: (o: Occurrence) => React.ReactNode }) {
  const { ref, size } = useFitRows(upcoming.length, 8);
  const { rows, pager } = usePaged(upcoming, size, resetKey);
  return (
    <div className="fit-fill" ref={ref}>
      <ul className="due-list">{rows.map(render)}</ul>
      {pager}
    </div>
  );
}

/**
 * Income, what's committed out of it, and what's free. A page whose tiles already show the
 * income or the free amount leaves that line out here, so each figure shows once.
 */
export function PlanBreakdown({ plan, incomeShown, freeShown, explain = true }: { plan: Plan; incomeShown?: boolean; freeShown?: boolean; explain?: boolean }) {
  const income = Math.max(plan.incomeExpected, 1);
  // Each figure opens Transactions with exactly the transactions behind it (same month, same rules).
  const tx = (q: Record<string, string>) => `#/transactions${qs({ month: 'all', period: plan.month, ...q })}`;
  const parts: { label: string; value: number; colour: string; sub?: string; href: string; title: string }[] = [
    { label: 'Bills and subscriptions', value: plan.billsTotal, colour: SERIES.bills.colour, sub: `${money(plan.billsPaid, { compact: true })} paid`,
      href: tx({ linked: 'bills' }), title: 'See the bill payments so far. Bills and income shows what\'s still due.' },
    { label: 'Savings', value: plan.savingsTotal, colour: SERIES.savings.colour, sub: `${money(plan.savingsDone, { compact: true })} saved`,
      href: tx({ kind: 'saving' }), title: 'Planned from your goals and regular savings. See the new money saved this month.' },
    ...(plan.debtTotal > 0 ? [{ label: 'Debt repayments', value: plan.debtTotal, colour: SERIES.debts.colour, sub: `${money(plan.debtDone, { compact: true })} paid`,
      href: tx({ linked: 'debts' }), title: 'See the debt repayments paid so far' }] : []),
    { label: 'Everyday spending so far', value: Math.max(0, plan.otherSpending), colour: SERIES.spending.colour,
      sub: plan.interestSpending > 0 ? `incl. ${money(plan.interestSpending, { compact: true })} interest and fees` : undefined,
      href: tx({ kind: 'expense', linked: 'not-bills' }), title: 'All spending except bills and subscriptions linked in Bills and income' },
  ];
  const free = plan.freeToSpend;
  const savingsCounted = Math.max(plan.savingsTotal, plan.savingsDone);
  return (
    <div className="plan">
      {incomeShown
        ? <a className="plan-head plan-link" href={tx({ kind: 'income' })} title="See the income counted towards this month"><span className="muted small">Where this month's income goes</span></a>
        : <a className="plan-head plan-link" href={tx({ kind: 'income' })} title="See the income counted towards this month">
            <span className="muted small">Income this month</span>
            <Money value={plan.incomeExpected} className="strong" />
          </a>}
      <div className="plan-bar" aria-hidden="true">
        {parts.map((p) => <span key={p.label} style={{ width: `${Math.min(100, (p.value / income) * 100)}%`, background: p.colour }} />)}
      </div>
      <ul className="plan-list">
        {parts.map((p) => (
          <li key={p.label}><a className="plan-link" href={p.href} title={p.title}><i style={{ background: p.colour }} /><span className="grow">{p.label}{p.sub && <span className="muted small plan-sub">{p.sub}</span>}</span><Money value={p.value} /><Icon name="chevron-right" size={14} className="plan-chev" /></a></li>
        ))}
        {!freeShown && <li className="plan-free" title={`Income ${money(plan.incomeExpected)} − bills ${money(plan.billsTotal)} − savings ${money(savingsCounted)} − debts ${money(plan.debtTotal)} − everyday spending ${money(Math.max(0, plan.otherSpending))}`}>
          <i style={{ background: free >= 0 ? 'var(--good)' : 'var(--bad)' }} /><span className="grow"><strong>{privateLabel(free >= 0, 'Free to spend', 'Over budget', 'After bills and spending')}</strong></span><Money value={Math.abs(free)} className={free >= 0 ? 'tone-good strong' : 'tone-bad strong'} /></li>}
      </ul>
      {explain && <p className="muted small plan-how">Free to spend is income, less bills, savings (or what you saved, if more), debt repayments and everyday spending. Click any figure to see the transactions behind it.</p>}
    </div>
  );
}

function PaymentModal({ o, onClose }: { o: Occurrence; onClose: () => void }) {
  const { refresh, toast } = useApp();
  const done = o.status === 'paid' || o.status === 'skipped';
  const [mode, setMode] = useState<'record' | 'mark' | 'skip'>(o.status === 'skipped' ? 'skip' : 'mark');
  const [amount, setAmount] = useState((o.paidAmount ?? o.expected) / 100 + '');
  const [error, setError] = useState<string | null>(null);

  async function save(status: 'paid' | 'skipped' | 'unpaid') {
    try {
      const pence = Math.round(Number(amount) * 100);
      const body: any = { dueDate: o.dueDate, status };
      if (status === 'paid' && mode === 'record') body.record = { amount: pence > 0 ? pence : undefined };
      await api.post(`/api/recurring/${o.recurringId}/payment`, body);
      toast(status === 'unpaid' ? 'Marked as not paid' : status === 'skipped' ? 'Skipped' : 'Marked as paid');
      refresh();
      onClose();
    } catch (e: any) { setError(e.message); }
  }

  return (
    <Modal title={`${o.name} · ${shortDate(o.dueDate)}`} onClose={onClose}
      footer={<>
        {done && <button className="btn btn-ghost" onClick={() => save('unpaid')}><Icon name="undo" size={16} /> Mark as not {o.type === 'income' ? 'received' : 'paid'}</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => save(mode === 'skip' ? 'skipped' : 'paid')}>Save</button>
      </>}>
      <div className="form">
        {o.status === 'paid' && o.transactionId && <p className="hint-box"><Icon name="link" size={16} />Linked to a {money(o.paidAmount ?? 0)} transaction on {shortDate(o.paidDate!)}.</p>}
        <label className="check"><input type="radio" name="m" checked={mode === 'mark'} onChange={() => setMode('mark')} />
          <span><strong>Mark as {o.type === 'income' ? 'received' : 'paid'}</strong><br /><span className="muted small">It'll be matched automatically when you import the bank statement.</span></span></label>
        <label className="check"><input type="radio" name="m" checked={mode === 'record'} onChange={() => setMode('record')} />
          <span><strong>Also record the transaction now</strong><br /><span className="muted small">For cash or accounts you don't import. A later import will link to it, not duplicate it.</span></span></label>
        {mode === 'record' && (
          <div className="amount-field" style={{ maxWidth: 200 }}><span>£</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" /></div>
        )}
        <label className="check"><input type="radio" name="m" checked={mode === 'skip'} onChange={() => setMode('skip')} />
          <span><strong>Skip this one</strong><br /><span className="muted small">Not due this time (a payment holiday, or paid another way).</span></span></label>
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}

/**
 * What Coil found in your transactions (docs/specs/subscriptions.md), in one card:
 * - payments that look like one subscription with something you track (another description, another card, or two
 *   items that are one): Review opens the merge sheet; Not the same keeps them apart for good;
 * - payments that look regular but aren't tracked: anything in a Fixed category, regular pay, or anything that repeats,
 *   grouped across the descriptions one subscription is paid as. Add tracks it in one click; Edit first opens the
 *   form; Not regular hides it for good.
 */
type FoundRow = { kind: 'merge'; m: MergeSuggestion } | { kind: 'new'; s: Suggestion };
function Found({ suggestions, merges, onEdit, onMerge }: {
  suggestions: Suggestion[]; merges: MergeSuggestion[]; onEdit: (s: Suggestion) => void;
  onMerge: (r: MergeRequest, dismiss?: { a: string; b: string } | null) => void;
}) {
  const { accounts, refresh, toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const all: FoundRow[] = [...merges.map((m) => ({ kind: 'merge' as const, m })), ...suggestions.map((s) => ({ kind: 'new' as const, s }))];
  const { rows, pager } = usePaged(all, 5, String(all.length));
  async function add(s: Suggestion) {
    setBusy(s.key);
    try {
      const r = await api.post<{ id: number }>('/api/recurring', {
        name: s.name, type: s.type, amount: s.amount, variable: s.variable, frequency: s.frequency, startDate: s.startDate,
        schedule: s.schedule, accountId: s.accountId, categoryId: s.categoryId, matchPattern: s.matchPattern,
        names: s.names.map((n) => ({ pattern: n.pattern, accountId: n.accountId })),
      });
      toast(`${s.name} is now tracked in ${s.type === 'income' ? 'Income' : s.type === 'subscription' ? 'Subscriptions' : 'Bills'}`);
      refresh();
      // It looks like one you cancelled coming back: offer to bring that one's history, with the preview first.
      if (s.resumes) onMerge({ into: r.id, from: s.resumes.id });
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(null); }
  }
  async function dismiss(s: Suggestion) {
    await api.post('/api/recurring/suggestions/dismiss', { keys: s.keys?.length ? s.keys : [s.key] });
    toast(`${s.name} won't be suggested again`);
    refresh();
  }
  async function notSame(m: MergeSuggestion) {
    try {
      await api.post('/api/recurring/merges/dismiss', { a: m.a, b: m.b });
      toast("Kept apart. Coil won't suggest these together again");
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title={`Found in your transactions (${all.length})`} pad={false}
      action={<span className="muted small">Coil finds, you confirm</span>}>
      <ul className="untracked">
        {rows.map((row) => row.kind === 'merge' ? (
          <li key={row.m.key}>
            <Bubble colour={TYPE_COLOUR.subscription} icon="link" size={32} />
            <span className="grow">
              <strong>{suggestionTitle(row.m)}</strong>
              <span className="muted small">{suggestionDetail(row.m)}</span>
            </span>
            <span className="untracked-actions">
              <button className="btn btn-sm btn-primary" onClick={() => onMerge(row.m.request, { a: row.m.a, b: row.m.b })}
                aria-label={`Review merging ${row.m.kind === 'items' ? row.m.from!.name : row.m.names[0].description} into ${row.m.into.name}`}>Review</button>
              <button className="link-btn small" onClick={() => notSame(row.m)}>Not the same</button>
            </span>
          </li>
        ) : (
          <li key={row.s.key}>
            <Bubble colour={TYPE_COLOUR[row.s.type]} icon={TYPE_ICON[row.s.type]} size={32} />
            <span className="grow">
              <strong>{row.s.name}</strong>
              <span className="muted small">
                {row.s.type === 'income' ? 'Income' : row.s.type === 'subscription' ? 'Subscription' : 'Bill'} · {FREQUENCY_LABELS[row.s.frequency].toLowerCase()}{row.s.schedule === 'last_working_day' ? ', last working day' : ''}
                {' · '}{row.s.count > 1 ? `${row.s.count} payments` : `paid ${shortDate(row.s.lastDate)}`} · {accounts.find((a) => a.id === row.s.accountId)?.name}{row.s.categoryName ? ` · ${row.s.categoryName}` : ''}
                {row.s.names?.length ? ` · also paid as ${row.s.names.map((n) => `${n.description}${n.accountId !== row.s.accountId ? ` on ${accounts.find((a) => a.id === n.accountId)?.name ?? 'another account'}` : ''}`).join(', ')}` : ''}
                {row.s.resumes ? ` · looks like ${row.s.resumes.name} back again` : ''}
              </span>
            </span>
            <span className={`money ${row.s.type === 'income' ? 'amt-in' : ''}`}>{row.s.variable ? '~' : ''}{money(row.s.amount)}</span>
            <span className="untracked-actions">
              <button className="btn btn-sm btn-primary" onClick={() => add(row.s)} disabled={busy === row.s.key}><Icon name="plus" size={14} /> Add</button>
              <button className="btn btn-sm" onClick={() => onEdit(row.s)}>Edit first</button>
              <button className="link-btn small" onClick={() => dismiss(row.s)}>Not regular</button>
            </span>
          </li>
        ))}
      </ul>
      {pager}
    </Card>
  );
}

const PER_YEAR: Record<string, number> = { weekly: 52, fortnightly: 26, four_weekly: 13, monthly: 12, quarterly: 4, annually: 1 };
const PERIOD_DAYS: Record<string, number> = { weekly: 7, fortnightly: 14, four_weekly: 28, monthly: 31, quarterly: 92, annually: 366 };

/**
 * Every subscription on one screen: what it costs a year, when it was last charged, whether the price
 * went up, and a tick for the ones to cancel. Ticks are saved, so the list is there when you get round
 * to cancelling; "Mark cancelled" then stops them here (their history is kept).
 */
function SubscriptionReview({ items, onClose }: { items: Recurring[]; onClose: () => void }) {
  const { meta, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const [ticked, setTicked] = useState(() => new Set(items.filter((i) => i.toCancel).map((i) => i.id)));
  const perYear = (i: Recurring) => i.yourShare * PER_YEAR[i.frequency];
  const rows = [...items].sort((a, b) => perYear(b) - perYear(a));
  const total = rows.reduce((t, i) => t + perYear(i), 0);
  const chosen = rows.filter((i) => ticked.has(i.id));
  const saving = chosen.reduce((t, i) => t + perYear(i), 0);
  const yearAgo = addDaysIso(meta.today, -365);

  async function toggle(i: Recurring) {
    const on = !ticked.has(i.id);
    setTicked((prev) => { const next = new Set(prev); if (on) next.add(i.id); else next.delete(i.id); return next; });
    try { await api.put(`/api/recurring/${i.id}/review`, { toCancel: on }); refresh(); }
    catch (e) { toast((e as Error).message); setTicked((prev) => { const next = new Set(prev); if (on) next.delete(i.id); else next.add(i.id); return next; }); }
  }

  async function markCancelled() {
    const names = chosen.map((i) => i.name);
    const ok = await confirm(`Only do this once you've cancelled ${names.length === 1 ? names[0] : 'them'} with the company. ${names.length === 1 ? 'It stops' : 'They stop'} showing as due; past payments are kept.`, { label: `Mark ${chosen.length} cancelled` });
    if (!ok) return;
    try {
      for (const i of chosen) await api.put(`/api/recurring/${i.id}/review`, { cancelled: true });
      toast(`${names.length === 1 ? names[0] : `${names.length} subscriptions`} marked cancelled`);
      refresh();
      onClose();
    } catch (e) { toast((e as Error).message); refresh(); }
  }

  return (
    <Modal title="Review subscriptions" wide onClose={onClose}
      footer={<>
        <span className="muted small">{chosen.length ? `${chosen.length} ticked: ${money(saving)} a year back` : 'Tick the ones you want to cancel'}</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn btn-primary" disabled={!chosen.length} onClick={markCancelled}>Mark cancelled</button>
      </>}>
      <p className="muted">{rows.length === 1 ? 'One subscription costs' : `${rows.length} subscriptions cost`} <strong>{money(total)}</strong> a year{rows.some((i) => i.sharedBack > 0) ? ' (your share)' : ''}.</p>
      <table className="rec-table sub-review">
        <thead><tr><th>Cancel?</th><th>Name</th><th className="num">Per year</th><th>Last charged</th><th>Price in the last year</th></tr></thead>
        <tbody>
          {rows.map((i) => {
            const last = i.history.find((h) => h.status === 'paid');
            const lastDate = last ? last.paidDate ?? last.dueDate : null;
            const quiet = lastDate != null && addDaysIso(lastDate, PERIOD_DAYS[i.frequency] * 2) < meta.today;
            const rises = i.priceChanges.filter((c) => c.date >= yearAgo);
            const change = rises.reduce((t, c) => t + c.to - c.from, 0);
            return (
              <tr key={i.id}>
                <td><input type="checkbox" checked={ticked.has(i.id)} onChange={() => toggle(i)} aria-label={`Cancel ${i.name}`} /></td>
                <td>{i.name} <span className="muted small">{money(i.yourShare)} {FREQUENCY_LABELS[i.frequency].toLowerCase()}</span></td>
                <td className="num">{money(perYear(i))}</td>
                <td>{lastDate ? <>{shortDate(lastDate)}{quiet && <span className="tone-warn small"> · nothing since: cancelled already?</span>}</> : <span className="muted">No payment matched yet</span>}</td>
                <td>{change > 0 ? <span className="tone-warn">Up {money(change)} since {shortDate(rises[0].date)}</span>
                  : change < 0 ? <span className="tone-good">Down {money(-change)}</span>
                  : <span className="muted">No change</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {confirmNode}
    </Modal>
  );
}

function endsIn(days: number): string {
  if (days < 0) return `ended ${days === -1 ? 'yesterday' : `${-days} days ago`}`;
  return `ends ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`;
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/** Month grid of what's due each day. Steps through months; picking a day in this month filters the list. */
/**
 * The month's bills and income by day. The page owns the month and the picked day, so the list beside it
 * always shows the same month. Every day opens, in any month. A payday shows its income and anything
 * going out that day, each on its own line. Arrow keys move a day or a week, Page Up and Page Down a
 * month; Enter or Space opens the focused day.
 */
function BillCalendar({ month, items, today, current, selected, onSelect, onMonth }: {
  month: string; items: Occurrence[]; today: string; current: string; selected: string | null;
  onSelect: (d: string) => void; onMonth: (m: string) => void;
}) {
  const byDay = new Map<string, Occurrence[]>();
  for (const o of items) {
    if (!o.dueDate.startsWith(month)) continue;
    byDay.set(o.dueDate, [...(byDay.get(o.dueDate) ?? []), o]);
  }
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  while (cells.length % 7) cells.push(null);
  const totals = inOut([...byDay.values()].flat());
  // One day in the grid takes Tab: the picked day, else today, else the 1st.
  const tabDay = selected?.startsWith(month) ? selected : today.startsWith(month) ? today : `${month}-01`;
  const gridRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingFocus.current) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${pendingFocus.current}"]`)?.focus();
    pendingFocus.current = null;
  }, [month]);
  function onKeyDown(e: React.KeyboardEvent) {
    const from = (e.target as HTMLElement).dataset.date;
    const next = from ? stepDate(from, e.key) : null;
    if (!next) return;
    e.preventDefault();
    if (!next.startsWith(month)) { pendingFocus.current = next; onMonth(next.slice(0, 7)); return; }
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${next}"]`)?.focus();
  }

  return (
    <Card className="bill-cal" title="Calendar" action={
      <span className="month-step">
        {month !== current && <button className="link-btn small" onClick={() => onMonth(current)}>Back to today</button>}
        <button className="icon-btn" onClick={() => onMonth(addMonths(month, -1))} aria-label="Previous month"><Icon name="chevron-left" size={16} /></button>
        <span className="small strong" aria-live="polite">{monthLabel(month)}</span>
        <button className="icon-btn" onClick={() => onMonth(addMonths(month, 1))} aria-label="Next month"><Icon name="chevron-right" size={16} /></button>
      </span>
    }>
      <div className="cal" role="group" aria-label={`Bills and income in ${monthLabel(month)}`} ref={gridRef} onKeyDown={onKeyDown}>
        {WEEKDAYS.map((w, i) => <span key={i} className="cal-wd" aria-hidden="true">{w}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={i} className="cal-cell empty" aria-hidden="true" />;
          const list = byDay.get(d) ?? [];
          const { in: income, out } = inOut(list);
          const allDone = list.length > 0 && list.every((o) => o.status === 'paid' || o.status === 'skipped');
          const late = list.some((o) => o.status === 'overdue');
          const said = list.map((o) => `${o.name} ${o.type === 'income' ? '+' : ''}${money(o.paidAmount ?? o.expected)}${o.status === 'paid' ? ' (paid)' : ''}`);
          return (
            <button key={d} type="button" data-date={d} tabIndex={d === tabDay ? 0 : -1} aria-pressed={d === selected}
              aria-label={`${longDay(d, today)}: ${said.length ? said.join(', ') : 'nothing due'}`}
              className={`cal-cell ${d === today ? 'today' : ''} ${d < today ? 'past' : ''} ${d === selected ? 'on' : ''} ${list.length ? 'has' : ''} ${allDone ? 'done' : ''} ${late ? 'late' : ''}`}
              title={said.join('\n') || undefined}
              onClick={() => onSelect(d)}>
              <span className="cal-day">{Number(d.slice(8))}</span>
              {list.length > 0 && (
                <span className="cal-dots" aria-hidden="true">{list.slice(0, 4).map((o, j) => <i key={j} style={{ background: o.categoryColour ?? occColour(o) }} />)}</span>
              )}
              {income > 0 && <span className="cal-amt amt-in" aria-hidden="true">+{calAmount(income)}</span>}
              {out > 0 && <span className="cal-amt" aria-hidden="true">{calAmount(out)}</span>}
            </button>
          );
        })}
      </div>
      <div className="cal-foot small">
        <span className="muted">{money(totals.out)} out{totals.in ? <> · <span className="amt-in">{money(totals.in)}</span> in</> : null}</span>
        <span className="muted">Pick a day to see what's due</span>
      </div>
    </Card>
  );
}

/** Calendar cells are small: £86, £378, £1.3k. Never cut short, and hidden like every amount when amounts are hidden. */
function calAmount(p: number): string {
  if (amountsHiddenNow() || p < 100000) return money(p, { compact: true });
  return `£${(p / 100000).toFixed(1).replace(/\.0$/, '')}k`;
}
