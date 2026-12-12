import { PARTS, ScoreAboutButton, ScoreRing, SurpriseNote, type ScoreData } from '../components/score.tsx';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, qs, type Summary, type Plan, type Occurrence, type MonthSpending, type FreeToSpend, type Freshness, type SetupStatus } from '../api.ts';
import { money, monthLabel, pct, dayMonth, dayShort, relativeDay, shortDate, privateLabel } from '../format.ts';
import { FreeHero } from '../components/FreeToSpend.tsx';
import { SetupGuide } from '../components/SetupGuide.tsx';
import { NEEDS_DONE, fillPages, notYetSeen } from '../needs.ts';
import { Badge, Card, Empty, Money, Stat, useApp, useData, Bubble, Progress, usePaged, LoadError } from '../components/ui.tsx';
import { Donut } from '../components/charts.tsx';
import { GoalStrip, type GoalList } from './Goals.tsx';
import { amountsHidden as amountsHiddenNow } from '../format.ts';
import type { BudgetList } from './Budgets.tsx';
import { Icon } from '../components/Icon.tsx';
import { navigate } from '../router.ts';

export function Overview({ month }: { month: string }) {
  const { categories, meta } = useApp();
  const { data: s, error } = useData<Summary>(() => api.get(`/api/summary${qs({ month })}`), [month]);
  const { data: plan } = useData<Plan>(() => api.get(`/api/plan${qs({ month })}`), [month]);
  const { data: upcoming } = useData<Occurrence[]>(() => api.get('/api/upcoming?days=35'), []);
  const { data: budgets } = useData<BudgetList>(() => api.get(`/api/budgets${qs({ month })}`), [month]);
  const { data: free } = useData<FreeToSpend>(() => api.get('/api/free-to-spend'), []);
  const { data: fresh } = useData<Freshness>(() => api.get('/api/freshness'), []);
  const { data: setup } = useData<SetupStatus>(() => api.get('/api/setup'), []);
  if (error) return <LoadError title="Couldn't load your summary" error={error} />;
  if (!s || !plan) return <div className="loading" />;
  const isCurrent = month === meta.currentMonth;
  const open = (upcoming ?? []).filter((o) => o.status !== 'paid' && o.status !== 'skipped');
  const dueSoon = open.filter((o) => o.dueDate <= addDays(meta.today, 30)).slice(0, 8);
  // This month with a plan: one figure answers "how am I doing?", and the rest sit quietly under it.
  const heroOn = isCurrent && plan.incomeExpected > 0 && (plan.billsTotal > 0 || plan.savingsTotal > 0);
  const showBudgets = !!budgets && budgets.budgets.some((b) => b.kind !== 'saving');
  const showDue = isCurrent && dueSoon.length > 0;

  const hasData = s.history.some((h) => h.income || h.spending) || s.accounts.some((a) => a.balance !== 0);
  const left = s.income - s.spending;
  const paceDiff = s.pace.lastMonthToDate > 0 ? s.pace.spentToDate - s.pace.lastMonthToDate : null;
  const incomeSub = plan.incomeExpected > s.income ? `${money(plan.incomeExpected - s.income, { compact: true })} still expected`
    : plan.incomeExtra > 0 ? `Incl. ${money(plan.incomeExtra, { compact: true })} above usual pay`
    : s.incomeByCategory.slice(0, 2).map((c) => `${c.name} ${money(c.amount, { compact: true })}`).join(' · ') || 'Nothing yet';
  const netSub = s.netWorthChange === 0 ? 'Same as last month' : `${s.netWorthChange > 0 ? 'Up' : 'Down'} ${money(Math.abs(s.netWorthChange), { compact: true })} on last month`;

  const budgetsCard = showBudgets && budgets && (
    <Card title="Budgets" action={<button className="link-btn" onClick={() => navigate(`/budgets${qs({ m: isCurrent ? undefined : month })}`)}>All budgets</button>}>
      <div className="stack" style={{ gap: 12 }}>
        <div className="row gap" style={{ justifyContent: 'space-between' }}>
          <span><Money value={Math.abs(budgets.summary.remaining)} className={`strong ${budgets.summary.remaining < 0 ? 'tone-bad' : ''}`} /> <span className="strong">{privateLabel(budgets.summary.remaining >= 0, 'left', 'over', '')}</span> <span className="muted small">of {money(budgets.summary.total)}</span></span>
          {!amountsHiddenNow() && <span className="small muted">{pct(budgets.summary.pct)} used</span>}
        </div>
        <Progress value={budgets.summary.spent} max={budgets.summary.total} />
        <ul className="budget-mini">
          {budgets.budgets.filter((b) => b.kind !== 'saving').sort((a, b) => b.pct - a.pct).slice(0, 6).map((b) => (
            <li key={b.id}>
              <span className="grow">{b.name}{b.period !== 'monthly' && <span className="muted small"> · {b.period === 'weekly' ? 'this week' : 'this year'}</span>}</span>
              <span className={`small ${b.remaining < 0 ? 'tone-bad' : 'muted'}`}>{money(Math.abs(b.remaining))} {privateLabel(b.remaining >= 0, 'left', 'over', '')}</span>
              <span className="budget-mini-bar"><Progress value={b.spent} max={b.available} /></span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
  const dueCard = showDue && (
    <Card title="Coming up" pad={false} action={<button className="link-btn" onClick={() => navigate('/bills')}>Bills and income</button>}>
      <ul className="due-list compact">
        {dueSoon.map((o) => {
          const dm = dayMonth(o.dueDate);
          const soon = o.status !== 'overdue' && o.dueDate <= addDays(meta.today, 1);
          return (
            <li key={`${o.recurringId}-${o.dueDate}`} className={`due status-${o.status}`}>
              <span className="due-date"><strong>{dm.day}</strong><span>{dm.month}</span></span>
              <span className="grow"><span className="due-name">{o.name}</span><span className={`small ${soon ? 'tone-warn' : 'muted'}`}>{relativeDay(o.dueDate, meta.today)}</span></span>
              {o.status === 'overdue' && <Badge tone="bad">Overdue</Badge>}
              <span className={`money ${o.type === 'income' ? 'amt-in' : ''}`}>{o.type === 'income' ? '+' : ''}{money(o.expected)}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
  // Pairs, so cards side by side end level: spending beside budgets, then what's due beside the score and goals.
  const besideSpending = budgetsCard || dueCard;
  const dueLater = budgetsCard ? dueCard : null;

  return (
    <div className="page">
      {setup?.show && <SetupGuide status={setup} />}

      {/* First the answer, then what needs you */}
      <div className="ov-top">
        {heroOn && free ? (
          <FreeHero f={free} fresh={fresh ?? null} ahead={s.pace.isCurrent && s.pace.lastMonthToDate > 0 ? s.pace.spentToDate - s.pace.lastMonthToDate : 0} trio={[
            { label: 'Came in', value: s.income, sub: incomeSub },
            { label: 'Spent', value: s.spending, sub: `${money(s.fixed, { compact: true })} on fixed costs` },
            { label: 'Net worth', value: s.netWorth, sub: netSub },
          ]} />
        ) : (
          <div className="stats">
            <Stat label="Income" value={<Money value={s.income} />} sub={incomeSub} />
            <Stat label="Spent" value={<Money value={s.spending} />} sub={paceDiff != null
              ? `${money(Math.abs(paceDiff), { compact: true })} ${privateLabel(paceDiff <= 0, 'less', 'more', 'difference')} ${amountsHiddenNow() ? 'vs' : 'than'} ${s.pace.isCurrent ? 'by this point last month' : 'the month before'}`
              : `${money(s.fixed, { compact: true })} fixed · ${money(s.variable, { compact: true })} variable`} />
            {plan.incomeExpected > 0 && (plan.billsTotal > 0 || plan.savingsTotal > 0) ? (
              <Stat label={privateLabel(plan.freeToSpend >= 0, 'Free to spend', 'Over budget', 'After bills and spending')} value={<Money value={Math.abs(plan.freeToSpend)} />} tone={plan.freeToSpend >= 0 ? 'good' : 'bad'}
                sub={`After ${money(plan.committed, { compact: true })} of bills and savings`} />
            ) : (
              <Stat label={privateLabel(left >= 0, 'Left over', 'Overspent', 'Income minus spending')} value={<Money value={Math.abs(left)} />} tone={left > 0 ? 'good' : left < 0 ? 'bad' : undefined} sub={`Savings rate ${pct(s.savingsRate)}`} />
            )}
            <Stat label="Net worth" value={<Money value={s.netWorth} />} sub={netSub} />
          </div>
        )}
        {hasData && isCurrent && <NeedsYou uncategorised={s.uncategorised} due={open} fresh={fresh ?? null} />}
      </div>

      {/* This month: where it went and what's left, then what's coming */}
      <p className="ov-kicker">{isCurrent ? 'This month' : monthLabel(month)}</p>
      <div className={`ov-row ${besideSpending ? 'ov-even' : ''}`}>
        <SpendingByCategory s={s} month={month} />
        {besideSpending}
      </div>
      <div className="ov-row ov-even ov-pair">
        {dueLater}
        <div className="ov-stack">
          {hasData && isCurrent && <ScoreCard />}
          <GoalStrip list />
        </div>
      </div>

      {/* Then what you have */}
      <p className="ov-kicker">What you have</p>
      <MoneyAndDebt s={s} />

      {/* The longer view lives on the pages that own it */}
      <nav className="ov-more" aria-label="More detail">
        <span className="muted">The longer view:</span>
        <a className="chip-link" href="#/reports?tab=flow&months=6"><Icon name="trending-up" size={14} /> Income vs spending, 6 months</a>
        <a className="chip-link" href={`#/transactions${qs({ month: isCurrent ? undefined : month })}`}><Icon name="list" size={14} /> Latest transactions</a>
      </nav>
    </div>
  );
}

type Due = Occurrence;
type Need = { key: string; icon: string; tone: 'warn' | 'info' | 'good' | 'accent'; what: React.ReactNode; why?: React.ReactNode; action: string; label?: string; onAct: () => void };

const dm = (iso: string) => dayShort(iso).replace(/^\w+ /, '');

/**
 * Everything that wants something from you right now, in one list with one button each, most pressing
 * first: payments due or not yet seen, statements to import, payday, then sorting and the health checks.
 * Each payment opens that payment in Bills. It isn't shown when there's nothing to do.
 */
function NeedsYou({ uncategorised, due, fresh }: { uncategorised: number; due: Due[]; fresh: Freshness | null }) {
  const { meta, refresh, toast } = useApp();
  const { data: health } = useData<{ id: string; level: string; title: string; detail: string; link: string; linkLabel: string }[]>(() => api.get('/api/health'), []);
  const { data: payday } = useData<{ period: string; daysSince: number; stepsDone: number; stepsTotal: number; show: boolean }>(() => api.get('/api/payday/status'), []);
  const { data: goals } = useData<GoalList>(() => api.get('/api/goals'), []);
  const { data: captures } = useData<{ review: number }>(() => api.get('/api/captures'), []);
  const listRef = useRef<HTMLUListElement>(null);
  const [justDone, setJustDone] = useState<string | null>(() => sessionStorage.getItem(NEEDS_DONE));
  const needs: Need[] = [];

  // 1. Payments: overdue, due, or due by tomorrow.
  for (const o of due.filter((d) => d.type !== 'income' && (d.status === 'overdue' || d.status === 'due' || d.dueDate <= addDays(meta.today, 1))).slice(0, 3)) {
    const unseen = notYetSeen(o) && o.dueDate <= meta.today;
    const open = () => navigate(`/bills${qs({ day: o.dueDate, focus: o.recurringId, from: 'needs' })}`);
    const amount = money(o.expected);
    if (unseen) needs.push({ key: `due-${o.recurringId}-${o.dueDate}`, icon: 'alert', tone: 'warn', what: <>{o.name}, <Money value={o.expected} />, due {dayShort(o.dueDate)}</>,
      why: <>Payment not yet seen: your {o.accountName} statement covers to {dm(o.seenTo!)}.</>, action: 'Check', label: `Check the ${o.name} payment of ${amount}`, onAct: open });
    else if (o.status === 'overdue') needs.push({ key: `due-${o.recurringId}-${o.dueDate}`, icon: 'alert', tone: 'warn', what: <>{o.name}, <Money value={o.expected} />, overdue since {dayShort(o.dueDate)}</>,
      why: o.seenTo ? <>Not on your {o.accountName} statement, which covers to {dm(o.seenTo)}.</> : 'Mark it paid if it went out, or under another name.', action: 'Check', label: `Check the ${o.name} payment of ${amount}`, onAct: open });
    else needs.push({ key: `due-${o.recurringId}-${o.dueDate}`, icon: 'calendar', tone: 'info', what: <>{o.name}, <Money value={o.expected} />, due {relativeDay(o.dueDate, meta.today).toLowerCase()}</>,
      why: <>From {o.accountName}.</>, action: 'Open', label: `Open the ${o.name} payment`, onAct: open });
  }
  // 2. Statements a week or more behind.
  // One row for all of them, so the list stays short beside Free to spend.
  const behind = fresh?.behind ?? [];
  if (behind.length === 1) {
    const a = behind[0];
    needs.push({ key: `fresh-${a.id}`, icon: 'upload', tone: 'info', what: `${a.name}, covers to ${dm(a.coversTo!)}`,
      why: `Spending after ${dm(a.coversTo!)} isn't counted yet.`, action: 'Import', label: `Import a statement for ${a.name}`, onAct: () => navigate(`/import${qs({ accountId: a.id })}`) });
  } else if (behind.length > 1) {
    needs.push({ key: 'fresh', icon: 'upload', tone: 'info', what: `${behind.length} statements to import`,
      why: behind.map((a) => `${a.name} to ${dm(a.coversTo!)}`).join(', '), action: 'Import', label: `Import ${behind.length} statements`, onAct: () => navigate(`/import${qs({ accountId: behind[0].id })}`) });
  }
  // Captures from your iPhone (Apple Pay, bank alerts) and statement rows Coil couldn't settle on its own.
  if (captures && captures.review > 0) needs.push({ key: 'captures', icon: 'phone', tone: 'warn', what: `${captures.review} payment${captures.review === 1 ? '' : 's'} from your iPhone to check`,
    why: 'A detail missing, a new bank alert to check, or Coil can’t tell whether two sightings are one payment.', action: 'Check', label: `Check ${captures.review} payments from your iPhone`, onAct: () => navigate('/import') });
  // 3. Payday, then sorting.
  if (payday?.show) needs.push({ key: 'payday', icon: 'cash', tone: 'accent', what: payday.daysSince === 0 ? "It's payday" : `Run payday for ${monthLabel(payday.period)}`, why: `${payday.stepsDone} of ${payday.stepsTotal} steps done`, action: payday.stepsDone ? 'Carry on' : 'Start', onAct: () => navigate('/payday') });
  if (uncategorised > 0) needs.push({ key: 'uncat', icon: 'tag', tone: 'warn', what: `${uncategorised} transaction${uncategorised === 1 ? '' : 's'} need${uncategorised === 1 ? 's' : ''} a category`, why: 'This month. Until then they show as Uncategorised in budgets and reports.', action: 'Sort', onAct: () => navigate(`/transactions${qs({ uncategorised: 1 })}`) });
  const behindIds = new Set((fresh?.behind ?? []).map((a) => `stale-${a.id}`));
  for (const h of (health ?? []).filter((x) => x.id !== 'uncategorised' && x.id !== 'overdue' && !behindIds.has(x.id))) {
    needs.push({ key: h.id, icon: h.id === 'checkin' ? 'wallet' : h.level === 'warn' ? 'alert' : 'info', tone: h.level === 'warn' ? 'warn' : 'info', what: h.title, why: firstSentence(h.detail), action: h.linkLabel, onAct: () => navigate(h.link) });
  }
  for (const g of (goals?.goals ?? []).filter((x) => !x.archived && x.status === 'done')) {
    needs.push({ key: `goal-${g.id}`, icon: 'check', tone: 'good', what: `${g.name} goal reached`, why: <><Money value={g.saved} /> saved{g.target ? ` of ${money(g.target, { compact: true })}` : ''}</>, action: 'Mark finished', onAct: async () => { await api.put(`/api/goals/${g.id}`, { archived: true }); toast(`${g.name} moved to finished goals`); refresh(); } });
  }
  const ready = !!health && !!goals;
  // Beside Free to spend: as many as fit its height, then arrows (the Line-Up Rule). Rows differ in
  // height, so each page is filled from a hidden copy of every row, measured at the card's width.
  const fitRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLUListElement>(null);
  const [starts, setStarts] = useState<number[]>([0]);
  const [page, setPage] = useState(0);
  const needKeys = needs.map((n) => n.key).join('|');
  useEffect(() => setPage(0), [needs.length]);
  useLayoutEffect(() => {
    const fill = fitRef.current, list = measureRef.current;
    if (!fill || !list) return;
    const measure = () => {
      const next = fillPages([...list.children].map((li) => li.getBoundingClientRect().height),
        getComputedStyle(fill.parentElement!).contain.includes('size') ? fill.clientHeight : null);
      setStarts((cur) => (cur.join() === next.join() ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(fill);
    ro.observe(list);
    return () => ro.disconnect();
  }, [ready, needKeys]);
  const at = Math.min(page, starts.length - 1);
  const first = starts[at], end = starts[at + 1] ?? needs.length;
  const rows = needs.slice(first, end);
  // Back from marking a payment paid: say so, and put you on the next thing.
  useEffect(() => {
    if (!ready || !justDone) return;
    sessionStorage.removeItem(NEEDS_DONE);
    requestAnimationFrame(() => {
      const next = listRef.current?.querySelector('.needs-what')?.textContent;
      toast(next ? `${justDone}. Next: ${next}` : `${justDone}. Nothing else needs you.`);
      listRef.current?.querySelector<HTMLButtonElement>('li .btn')?.focus();
    });
    const t = window.setTimeout(() => setJustDone(null), 2400);
    return () => window.clearTimeout(t);
  }, [ready]);
  if (!ready || needs.length === 0) return null;
  return (
    <Card className="needs-card fit-row" pad={false} title="Needs you" action={<span className="needs-count" aria-label={`${needs.length} things`}>{needs.length}</span>}>
      <div className="fit-fill needs-fill" ref={fitRef}>
        <ul className="needs-list" ref={listRef}>
          {rows.map((n, i) => (
            <li key={n.key} className={justDone && i === 0 && first === 0 ? 'needs-next' : ''}>
              <span className={`needs-icon tone-${n.tone}`} aria-hidden="true"><Icon name={n.icon} size={16} /></span>
              <span className="needs-text"><span className="needs-what" id={`need-${n.key}`}>{n.what}</span>{n.why && <span className="needs-why">{n.why}</span>}</span>
              <button className={`btn btn-sm ${n === needs[0] ? 'btn-primary' : ''}`} onClick={n.onAct} aria-label={n.label} aria-describedby={`need-${n.key}`}>{n.action}</button>
            </li>
          ))}
        </ul>
        {starts.length > 1 && (
          <nav className="card-pager" aria-label="Pages">
            <span className="muted small">{first + 1}–{end} of {needs.length}</span>
            <span className="row">
              <button className="icon-btn" onClick={() => setPage(at - 1)} disabled={at === 0} aria-label="Previous page"><Icon name="chevron-left" size={16} /></button>
              <button className="icon-btn" onClick={() => setPage(at + 1)} disabled={at >= starts.length - 1} aria-label="Next page"><Icon name="chevron-right" size={16} /></button>
            </span>
          </nav>
        )}
        {/* Every row, unseen, so each page can be filled to the card's height. */}
        <ul className="needs-list needs-measure" ref={measureRef} aria-hidden="true">
          {needs.map((n) => (
            <li key={n.key}>
              <span className="needs-icon" />
              <span className="needs-text"><span className="needs-what">{n.what}</span>{n.why && <span className="needs-why">{n.why}</span>}</span>
              <span className="btn btn-sm">{n.action}</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/** The first sentence of a health check's detail: enough to say why, short enough to scan. */
function firstSentence(text: string) {
  const m = text.match(/^.*?[.!?](\s|$)/);
  let first = (m ? m[0] : text).trim();
  // "Car loan, Easy Access Saver: not checked…": the names are in the title's count; keep the reason.
  const colon = first.indexOf(': ');
  if (colon > 0) first = first.slice(colon + 2, colon + 3).toUpperCase() + first.slice(colon + 3);
  return first;
}

const GROUPS: { key: string; title: string; match: (a: Summary['accounts'][number]) => boolean }[] = [
  { key: 'everyday', title: 'Everyday', match: (a) => a.type === 'current' || a.type === 'cash' },
  { key: 'savings', title: 'Savings and investments', match: (a) => ['savings', 'pot', 'investment', 'other_asset'].includes(a.type) },
  { key: 'debt', title: 'Cards and loans', match: (a) => a.isLiability },
];

/** Accounts grouped by what they are, each group with its own total. */
/** An account list that pages when it's longer than `size`. */
function PagedAccounts<T extends { id: number }>({ items, size, resetKey, children }: { items: T[]; size: number; resetKey: string; children: (a: T) => React.ReactNode }) {
  const { rows, pager } = usePaged(items, size, resetKey);
  return <><ul className="acct-mini">{rows.map(children)}</ul>{pager}</>;
}

function MoneyAndDebt({ s }: { s: Summary }) {
  const top = s.accounts.filter((a) => a.parentId === null);
  const children = (id: number) => s.accounts.filter((a) => a.parentId === id);
  const rowsOf = (g: (typeof GROUPS)[number]) => Math.max(1, top.filter(g.match).reduce((n, a) => n + 1 + children(a.id).length, 0));
  const counts = GROUPS.map((g) => ({ key: g.key, rows: rowsOf(g) })).sort((x, y) => y.rows - x.rows);
  const restRows = counts.slice(1).reduce((n, c) => n + c.rows, 0);
  // One long group beside two short ones leaves big gaps under the short ones: stack those instead,
  // and page the long one so the card stays as tall as the stacked pair however many accounts you add.
  const stack = counts[0].rows >= restRows + 1 ? counts[0].key : null;
  const pageSize = Math.max(4, stack ? restRows + 1 : (counts[1]?.rows ?? 0) + 1);
  const groups = GROUPS.map((g) => {
    const el = (() => {
      const list = top.filter(g.match);
      const all = s.accounts.filter(g.match);
      const total = all.reduce((sum, a) => sum + a.balance, 0);
      const isDebt = g.key === 'debt';
      return (
        <section key={g.key} className="money-group">
          <header>
            <span className="field-label">{g.title}</span>
            {isDebt
              ? <button className="money-group-link" onClick={() => navigate('/debts')} title="See debts"><Money value={-total} className={`strong ${total < 0 ? 'tone-bad' : ''}`} /></button>
              : <Money value={total} className="strong" />}
          </header>
          {list.length === 0 ? <p className="muted small">None yet</p> : (
            <PagedAccounts items={list} size={g.key === counts[0].key ? pageSize : 999} resetKey={g.key}>
              {(a) => (
                <React.Fragment key={a.id}>
                  <li>
                    <button onClick={() => navigate(`/transactions${qs({ accountId: a.id })}`)}>
                      <span className={`dot ${a.isLiability ? 'dot-debt' : ''}`} style={{ background: a.colour }} />
                      <span className="grow">{a.name}</span>
                      {a.isLiability
                        ? <span className="money">{a.balance < 0 ? money(-a.balance) : a.balance === 0 ? <span className="muted">Paid off</span> : `${money(a.balance)} credit`}</span>
                        : <Money value={a.balance} />}
                    </button>
                  </li>
                  {children(a.id).map((c) => (
                    <li key={c.id} className="acct-mini-child">
                      <button onClick={() => navigate(`/transactions${qs({ accountId: c.id })}`)}>
                        <span className="dot" style={{ background: c.colour }} />
                        <span className="grow">{c.name}</span>
                        <Money value={c.balance} />
                      </button>
                    </li>
                  ))}
                </React.Fragment>
              )}
            </PagedAccounts>
          )}
        </section>
      );
    })();
    return { key: g.key, el };
  });
  return (
    <Card title="Money and debt" action={<button className="link-btn" onClick={() => navigate('/accounts')}>Accounts</button>}>
      <div className={`money-groups ${stack ? 'stacked' : ''}`}>
        {stack ? <>
          <div className="money-col">{groups.filter((g) => g.key !== stack).map((g) => g.el)}</div>
          <div className="money-col">{groups.find((g) => g.key === stack)!.el}</div>
        </> : groups.map((g) => g.el)}
      </div>
    </Card>
  );
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const CAT_LIMIT = 6;

/** Category breakdown with its own month arrows, so you can look back without leaving the current month. */
function SpendingByCategory({ s, month }: { s: Summary; month: string }) {
  const { categories, meta } = useApp();
  const [m, setM] = useState(month);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setM(month), [month]);
  const { data: other } = useData<MonthSpending | null>(() => (m === month ? Promise.resolve(null) : api.get(`/api/spending${qs({ month: m })}`)), [m, month]);
  const view: MonthSpending | null = m === month ? { month, spending: s.spending, byCategory: s.byCategory, daily: s.daily } : other;
  const earliest = meta.months[meta.months.length - 1] ?? month;
  const catIcon = (id: number | null) => { const c = categories.find((x) => x.id === id); return c?.icon ?? categories.find((x) => x.id === c?.parentId)?.icon ?? 'dots'; };
  const cats = (view?.byCategory ?? []).filter((c) => c.amount > 0);
  const shown = showAll ? cats : cats.slice(0, CAT_LIMIT);
  const hiddenTotal = cats.slice(CAT_LIMIT).reduce((t, c) => t + c.amount, 0);

  return (
    <Card className="spend-card" title="Spending by category" action={<button className="link-btn" onClick={() => navigate('/reports')}>Where the money went</button>}>
      {!view ? <div className="loading" /> : cats.length === 0 ? (
        <Empty icon="shopping-bag" title={`No spending recorded in ${monthLabel(m)}`}>Import a statement or add a transaction, and it's split by category here.</Empty>
      ) : (
        <>
          <div className="cat-breakdown">
            <Donut size={124} thickness={16}
              items={cats.map((c) => ({ label: c.name, value: c.amount, colour: c.colour }))}
              // This month's total is in the Spent tile; the centre only repeats it for another month.
              centre={m === month
                ? <><span className="donut-value">{cats.length}</span><span className="donut-label">{cats.length === 1 ? 'category' : 'categories'}</span></>
                : <><span className="donut-label">Spent in {monthLabel(m, true).split(' ')[0]}</span><span className="donut-value">{money(view.spending)}</span></>}
            />
            <ul className="cat-list">
              {shown.map((c) => (
                <li key={c.categoryId ?? 'none'}>
                  <button className="cat-row" onClick={() => navigate(`/transactions${qs({ month: m, categoryId: c.categoryId ?? undefined, uncategorised: c.categoryId == null ? 1 : undefined })}`)}>
                    <Bubble colour={c.colour} icon={catIcon(c.categoryId)} size={30} />
                    <span className="cat-name" title={c.name}>{c.name}{c.isFixed && <span className="tag">Fixed</span>}</span>
                    <span className="cat-amt"><Money value={c.amount} /><span className="muted small">{view.spending ? Math.round((c.amount / view.spending) * 100) : 0}%</span></span>
                    <span className="cat-bar"><Progress value={c.amount} max={cats[0].amount} colour={c.colour} /></span>
                  </button>
                </li>
              ))}
              {cats.length > CAT_LIMIT && (
                <li>
                  <button className="link-btn cat-more" onClick={() => setShowAll(!showAll)}>
                    {showAll ? 'Show fewer' : <>{cats.length - CAT_LIMIT} more categories · <Money value={hiddenTotal} /></>}
                  </button>
                </li>
              )}
            </ul>
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * The Coil score on Overview: last week's ring (a full week, as a night is for sleep), how it moved
 * from the week before, and the weeks behind it. Opens the weekly summary.
 */
function ScoreCard() {
  const { data } = useData<ScoreData>(() => api.get('/api/score?weeks=12'), []);
  if (!data || !data.lastFull) return null;
  const s = data.lastFull;
  const i = data.history.findIndex((h) => h.from === s.from);
  const before = i > 0 ? data.history[i - 1] : null;
  const change = before ? s.score - before.score : null;
  const now = data.week && data.week.current ? data.week : null;
  // This week is the report's default, so it opens without a week in the address.
  const open = (from: string) => navigate(`/reports${qs({ tab: 'week', week: from === now?.from ? undefined : from })}`);
  return (
    <Card title="Coil score" action={<span className="row gap"><ScoreAboutButton /><button className="link-btn" onClick={() => open(s.from)}>Last week</button></span>}>
      <div className="ov-score">
        <button type="button" className="ov-score-ring" onClick={() => open(s.from)} aria-label={`Open last week: ${s.score}, ${s.band}`}>
          <ScoreRing score={s} size={104} label="Last week's Coil score" />
        </button>
        <div className="ov-score-text">
          <p className="score-band">{s.band}</p>
          <p className="score-when">Last week · {shortDate(s.from)} – {shortDate(s.to)}</p>
          {change != null && <p className="small muted">{change === 0 ? 'Same as the week before' : `${change > 0 ? 'Up' : 'Down'} ${Math.abs(change)} on the week before`}</p>}
          <ul className="ov-score-parts">
            {PARTS.map((p) => <li key={p.key}><i style={{ background: p.colour }} aria-hidden="true" />{p.label} <strong>{s.parts[p.key]}</strong><span className="muted">/{p.max}</span></li>)}
          </ul>
          {now && <p className="small muted">This week so far: <strong className="ov-score-now">{now.score}</strong> · {now.band}</p>}
        </div>
      </div>
      <SurpriseNote score={s} />
    </Card>
  );
}
