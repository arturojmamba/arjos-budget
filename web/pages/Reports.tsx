import React, { useEffect, useState } from 'react';
import { api, qs } from '../api.ts';
import { money, monthLabel, pct, shortDate, niceName } from '../format.ts';
import { Card, Empty, Money, Segmented, Stat, useApp, useData, useFitRows, usePaged, usePageAdd, clickableRow, LoadError } from '../components/ui.tsx';
import { IncomeSpendBars } from '../components/charts.tsx';
import { StackedBars, useHidden } from '../components/viz.tsx';
import { MoneyFlowChart, type MoneyFlowData } from '../components/MoneyFlow.tsx';
import { Icon, CatGlyph } from '../components/Icon.tsx';
import { SERIES } from '../series.ts';
import { navigate, setParams } from '../router.ts';
import { type Range, iso, lastMonths, shortMonth, rangeText } from '../reportDates.ts';
import { ScoreAboutButton, ScoreHistory, ScoreParts, ScoreRing, type ScoreData } from '../components/score.tsx';
import { CompareTab, CutBack, Habits, PaydayToPayday, FlowDetail, DateRange, type Look, type PaydayData, type FlowRow } from './ReportsMore.tsx';

type Tab = 'spending' | 'week' | 'compare' | 'flow' | 'networth' | 'year';
/** Phones get the short label. */
const both = (long: string, short: string) => <><span className="hide-sm-text">{long}</span><span className="sm-text">{short}</span></>;
/** The top row is grouped by the question you're asking; each group's views sit in the row below it. */
type Group = 'spending' | 'flow' | 'networth' | 'summaries';
const GROUPS: { value: Group; label: React.ReactNode }[] = [
  { value: 'spending', label: 'Spending' }, { value: 'flow', label: both('Money in and out', 'In and out') }, { value: 'networth', label: 'Net worth' }, { value: 'summaries', label: 'Summaries' },
];
const GROUP_OF: Record<Tab, Group> = { spending: 'spending', compare: 'spending', flow: 'flow', networth: 'networth', week: 'summaries', year: 'summaries' };
const TABS = Object.keys(GROUP_OF) as Tab[];
const SUMMARIES: { value: 'week' | 'year'; label: string }[] = [{ value: 'week', label: 'Week' }, { value: 'year', label: 'Year in review' }];
/** Old links still land somewhere sensible. */
const OLD: Record<string, Tab> = { trends: 'spending', merchants: 'spending', explore: 'spending', cashflow: 'flow' };

type Period = '3' | '6' | '12' | '24' | 'custom';
const PERIODS: { value: Period; label: React.ReactNode }[] = [
  { value: '3', label: both('3 months', '3m') }, { value: '6', label: both('6 months', '6m') }, { value: '12', label: both('12 months', '12m') }, { value: '24', label: both('2 years', '2y') },
];
/** Spending and Habits can also take dates of your own. */
const PERIODS_CUSTOM = [...PERIODS, { value: 'custom' as Period, label: 'Custom' }];

type View = 'where' | 'habits' | 'cutback';
const VIEWS: { value: View; label: string }[] = [{ value: 'where', label: 'Where it went' }, { value: 'habits', label: 'Habits' }, { value: 'cutback', label: 'Where to cut back' }];
/** Spending's views, in the order you'd ask: what went where, what changed, the patterns, then what to do about it. Compare is its own tab in the URL. */
const SPENDING_VIEWS: { value: View | 'compare'; label: string }[] = [VIEWS[0], { value: 'compare', label: 'Compare' }, VIEWS[1], VIEWS[2]];
const periodWords = (n: number) => (n === 24 ? '2 years' : `${n} months`);

export function Reports({ params }: { params: URLSearchParams }) {
  usePageAdd(null);
  const raw = params.get('tab') ?? 'spending';
  const tab: Tab = OLD[raw] ?? (TABS.includes(raw as Tab) ? raw as Tab : 'spending');
  const group = GROUP_OF[tab];
  const { meta } = useApp();
  const view: View = VIEWS.some((v) => v.value === params.get('view')) ? params.get('view') as View : 'where';
  const custom = tab === 'spending' && params.get('months') === 'custom';
  // Custom dates only apply on Spending; elsewhere fall back to 12 months.
  const months = (custom ? 'custom' : PERIODS.some((p) => p.value === params.get('months')) ? params.get('months') : '12') as Period;
  const range: Range = custom ? { from: params.get('from') || lastMonths(meta.today, 12).from, to: params.get('to') || lastMonths(meta.today, 12).to } : lastMonths(meta.today, months === 'custom' ? 12 : Number(months));
  // Budget track record now lives on Budgets.
  useEffect(() => { if (params.get('view') === 'budgets') navigate('/budgets'); }, [params]);
  const go = (extra: Record<string, string | number | undefined | null>) => {
    const keep = { tab: tab === 'spending' ? undefined : tab, months: months === '12' ? undefined : months, from: custom ? range.from : undefined, to: custom ? range.to : undefined,
      view: view === 'where' ? undefined : view, cat: params.get('cat'), merchant: params.get('merchant') };
    setParams('/reports', { ...keep, ...extra });
  };
  /** From Compare, Habits or Cut back into Where it went, on that category or place. */
  const look: Look = ({ cat = null, merchant = null, range: r }) => go({ tab: undefined, view: undefined, cat, merchant, ...(r ? { months: 'custom', from: r.from, to: r.to } : {}) });
  /** Move to another tab, leaving behind what only made sense on the old one. */
  const switchTo = (t: Tab) => go({ tab: t === 'spending' ? undefined : t, cat: null, merchant: null, kind: null, year: null, week: null, view: null, months: months === 'custom' ? undefined : months === '12' ? undefined : months, from: null, to: null });
  const periodPicker = <Segmented<Period> value={months} onChange={(m) => go({ months: m === '12' ? undefined : m, ...(m === 'custom' ? range : { from: null, to: null }) })} options={tab === 'spending' ? PERIODS_CUSTOM : PERIODS} />;
  return (
    <div className="page">
      <div className="report-tabs no-print">
        <Segmented<Group> value={group} onChange={(g) => { if (g !== group) switchTo(g === 'spending' ? 'spending' : g === 'summaries' ? 'week' : g); }} options={GROUPS} />
        {(tab === 'flow' || tab === 'networth') && <><span className="spacer" />{periodPicker}</>}
      </div>
      {group === 'spending' && (
        <div className="report-sub no-print">
          <Segmented<View | 'compare'> value={tab === 'compare' ? 'compare' : view}
            onChange={(v) => v === 'compare' ? switchTo('compare') : go({ tab: undefined, view: v === 'where' ? undefined : v, cat: null, merchant: null })} options={SPENDING_VIEWS} />
          {tab === 'spending' && view !== 'cutback' && <><span className="spacer" />{periodPicker}{custom && <DateRange value={range} onChange={(r) => go({ from: r.from, to: r.to })} />}</>}
        </div>
      )}
      {group === 'summaries' && (
        <div className="report-sub no-print">
          <Segmented<'week' | 'year'> value={tab === 'year' ? 'year' : 'week'} onChange={switchTo} options={SUMMARIES} />
          {tab === 'week' && <><span className="spacer" /><WeekPicker week={params.get('week')} onChange={(week) => go({ tab: 'week', week })} /></>}
        </div>
      )}
      {tab === 'spending' && view === 'where' && <Spending range={range} params={params} go={go} />}
      {tab === 'spending' && view === 'habits' && <Habits range={range} look={look} />}
      {tab === 'spending' && view === 'cutback' && <CutBack look={look} />}
      {tab === 'week' && <Week week={params.get('week')} />}
      {tab === 'compare' && <CompareTab look={look} />}
      {tab === 'flow' && <MoneyInOut months={Number(months)} />}
      {tab === 'networth' && <NetWorth months={Number(months)} />}
      {tab === 'year' && <YearReview params={params} onChange={(kind, year) => go({ tab: 'year', kind, year })} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dates

const txLink = (r: Range, extra: Record<string, string | number | undefined> = {}) => navigate(`/transactions${qs({ from: r.from, to: r.to, month: 'all', ...extra })}`);

// ---------------------------------------------------------------------------
// Spending: one chart, one ranked list, top places. Click a row to look inside.

interface Series { key: string; label: string; colour: string; icon: string | null; drill: { categoryId?: number; merchant?: string } | null; values: number[]; total: number; count: number; share: number; prev: number | null; change: number | null }
interface SpendData {
  range: Range; previous: Range; months: string[]; level: 'category' | 'subcategory' | 'merchant' | 'transactions';
  crumbs: { label: string; categoryId?: number | null; merchant?: string | null }[];
  category: { id: number; name: string; colour: string; icon: string | null } | null;
  total: number; prevTotal: number | null; change: number | null; compared: boolean; perMonth: number; count: number; average: number; monthTotals: number[];
  series: Series[];
  places: { merchant: string; label: string; total: number; count: number; average: number; last: string; values: number[]; category: string }[];
  transactions: { id: number; date: string; description: string; amount: number; category: string; colour: string }[];
}

function Spending({ range, params, go }: { range: Range; params: URLSearchParams; go: (x: Record<string, string | number | undefined | null>) => void }) {
  const { meta } = useApp();
  const cat = params.get('cat') ? Number(params.get('cat')) : null;
  const merchant = params.get('merchant');
  const { data, loading, error } = useData<SpendData>(() => api.get(`/api/reports/spending${qs({ from: range.from, to: range.to, categoryId: cat ?? undefined, merchant: merchant ?? undefined })}`), [range.from, range.to, cat, merchant]);
  if (error && !data) return <Card><LoadError title="Couldn't load your spending" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  const drill = (d: Series['drill']) => { if (d?.merchant) go({ merchant: d.merchant }); else if (d?.categoryId) go({ cat: d.categoryId, merchant: null }); };
  const here = data.crumbs[data.crumbs.length - 1].label;
  const n = data.months.length;
  const openMonth = (i: number) => { const m = data.months[i]; if (m) navigate(`/transactions${qs({ month: m, categoryId: cat ?? undefined, merchant: merchant ?? undefined })}`); };
  const thisMonth = meta.today.slice(0, 7);
  return (
    <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
      {data.crumbs.length > 1 && (
        <nav className="crumbs" aria-label="Where you are">
          {data.crumbs.map((c, i) => (
            <React.Fragment key={i}>
              {i > 0 && <Icon name="chevron-right" size={14} />}
              {i === data.crumbs.length - 1 ? <strong>{c.label}</strong>
                : <button className="link-btn" onClick={() => go({ cat: c.categoryId ?? null, merchant: c.merchant ?? null })}>{c.label}</button>}
            </React.Fragment>
          ))}
        </nav>
      )}
      {data.count === 0 ? <Card><Empty icon="search" title="No spending here">Try a longer period.</Empty></Card> : <>
        <p className="report-lede"><SpendingSentence data={data} here={here} /></p>
        {data.level === 'category' ? <WhereItWent range={range} onCategory={(id) => go({ cat: id, merchant: null })} /> : (
        <Card title="Month by month" action={<span className="muted small">Click a month to see its transactions</span>}>
          <StackedBars labels={data.months.map(shortMonth)} titles={data.months.map((m) => `${monthLabel(m)}${m === thisMonth ? ' (so far)' : ''}`)} legend={false} height={220}
            series={[{ key: 'all', label: here, colour: data.category?.colour ?? 'var(--spend)', values: data.monthTotals }]}
            reference={n > 1 ? { value: data.perMonth, label: 'average' } : undefined}
            onBarClick={openMonth} barHint="Click to see these transactions" />
        </Card>
        )}
        {data.level === 'transactions' ? <Latest data={data} range={range} /> : (
          <div className="grid-main">
            <Card pad={false} title={data.level === 'category' ? 'By category' : data.level === 'subcategory' ? 'By subcategory' : 'By place'}
              action={<span className="muted small">{data.compared ? `Change vs ${rangeText(data.previous)}` : ''}</span>}>
              <Ranked data={data} drill={drill} />
            </Card>
            {data.level === 'merchant' ? <Latest data={data} range={range} fit /> : (
              <Card pad={false} className="fit-row" title="Top places">
                <FitList items={data.places} resetKey={data.places.map((p) => p.merchant).join('|')} className="place-list" render={(p) => (
                  <li key={p.merchant} data-fit-row>
                    <button onClick={() => go({ merchant: p.merchant })}>
                      <span className="grow"><strong className="ellipsis" title={p.label}>{p.label}</strong><span className="muted small">{p.count} {p.count === 1 ? 'visit' : 'visits'} · {p.category}</span></span>
                      <strong><Money value={p.total} /></strong>
                    </button>
                  </li>
                )} />
              </Card>
            )}
          </div>
        )}
      </>}
    </div>
  );
}

/** Everything at once: money in, what it paid for, and the categories it went on. Looking inside a category goes back to its months. */
function WhereItWent({ range, onCategory }: { range: Range; onCategory: (id: number) => void }) {
  const { data, loading, error } = useData<MoneyFlowData>(() => api.get(`/api/reports/flow${qs({ from: range.from, to: range.to })}`), [range.from, range.to]);
  return (
    <Card title="Where the money went" action={<span className="muted small"><span className="no-phone">Point at a stream to follow it · click a category to look inside</span><span className="phone-only">Tap a category to look inside</span></span>}>
      {error && !data ? <LoadError title="Couldn't load where the money went" error={error} />
        : !data ? <div className="loading" style={{ minHeight: 372 }} />
        : <div className={`stale-wrap ${loading ? 'stale' : ''}`}><MoneyFlowChart data={data} onCategory={onCategory} /></div>}
    </Card>
  );
}

/** The whole picture in a sentence: per month, the change, the biggest part and what's gone up most. */
function SpendingSentence({ data, here }: { data: SpendData; here: string }) {
  const { meta } = useApp();
  const last = lastMonths(meta.today, data.months.length);
  const recent = data.range.from === last.from && data.range.to === last.to;
  const n = data.months.length;
  const vs = data.compared && data.prevTotal ? (() => {
    const d = data.total - data.prevTotal;
    if (Math.abs(d) < data.prevTotal * 0.02) return <>, about the same as the {periodWords(n)} before</>;
    return <>, <strong className={d > 0 ? 'tone-bad' : 'tone-good'}>{pct(Math.abs(d) / data.prevTotal)} {d > 0 ? 'more' : 'less'}</strong> than the {periodWords(n)} before</>;
  })() : null;
  const top = data.level !== 'transactions' ? data.series[0] : null;
  const risers = data.series.filter((s) => s.prev != null && s.total - s.prev >= 100 * n).sort((a, b) => (b.total - b.prev!) - (a.total - a.prev!));
  const up = data.compared ? risers[0] : undefined;
  return <>
    You spent <strong>{money(data.perMonth, { whole: true })} a month</strong>{data.crumbs.length > 1 ? ` on ${here}` : ''} {recent ? <>over the last {periodWords(n)}</> : <>from {rangeText(data.range)}</>}{vs}.
    {top && top.share >= 0.15 && <> {top.label} is {pct(top.share)} of it.</>}
    {up && up !== top && <> {up.label} has gone up the most, by <strong className="tone-bad">{money(Math.round((up.total - up.prev!) / n), { whole: true })} a month</strong>.</>}
  </>;
}

/** Biggest first, ten at a time: name, share, amount and change. */
function Ranked({ data, drill }: { data: SpendData; drill: (d: Series['drill']) => void }) {
  const { ref, size } = useFitRows(data.series.length, 10);
  const { rows, pager } = usePaged(data.series, size, data.series.map((s) => s.key).join('|'));
  return (
    <div className="fit-fill" ref={ref}>
      <div className="table-wrap">
        <table className="report-table breakdown">
          <tbody>
            {rows.map((s) => (
              <tr data-fit-row key={s.key} className={s.drill ? 'clickable' : ''} {...(s.drill ? clickableRow(() => drill(s.drill), `Look inside ${s.label}`) : {})}>
                <td>
                  <span className="row gap nowrap"><CatGlyph icon={s.icon} /><span className="ellipsis" title={s.label}>{s.label}</span></span>
                  <span className="share-line"><span style={{ width: `${Math.max(1, Math.round(s.share * 100))}%`, background: s.colour }} /></span>
                </td>
                <td className="num"><strong><Money value={s.total} /></strong><div className="muted small">{pct(s.share)}</div></td>
                {data.compared && <td className={`num small ${changeTone(s)}`}>{changeText(s)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </div>
  );
}

const changeTone = (s: Series) => (s.prev == null || s.prev === 0 || s.change == null ? 'muted' : s.change > 0.05 ? 'tone-bad' : s.change < -0.05 ? 'tone-good' : 'muted');
function changeText(s: Series) {
  if (s.prev == null) return '–';
  if (s.prev === 0) return 'new';
  if (s.change == null || Math.abs(s.change) <= 0.05) return 'same';
  return `${s.change > 0 ? '+' : '−'}${pct(Math.abs(s.change))}`;
}

function Latest({ data, range, fit }: { data: SpendData; range: Range; fit?: boolean }) {
  const last = data.crumbs[data.crumbs.length - 1];
  const list = data.transactions;
  const { ref, size } = useFitRows(list.length, 10);
  const { rows, pager } = usePaged(list, size, String(list.length));
  return (
    <Card pad={false} className={fit ? 'fit-row' : undefined} title="Transactions" action={<button className="link-btn small" onClick={() => txLink(range, { categoryId: data.category?.id, merchant: last.merchant ?? undefined })}>Open in Transactions</button>}>
      <div className="fit-fill" ref={ref}>
        <ul className="tx-mini">
          {rows.map((t) => (
            <li key={t.id} data-fit-row>
              <span className="date muted small">{shortDate(t.date)}</span>
              <span className="grow ellipsis" title={t.description}>{niceName(t.description)}</span>
              <strong className={t.amount < 0 ? 'tone-good' : ''}>{t.amount < 0 ? money(-t.amount, { sign: true }) : money(t.amount)}</strong>
            </li>
          ))}
        </ul>
        {pager}
      </div>
    </Card>
  );
}

/** A list that fills its .fit-row card (height from the card beside it) and pages the rest. */
function FitList<T>({ items, resetKey, className, render }: { items: T[]; resetKey: string; className?: string; render: (item: T) => React.ReactNode }) {
  const { ref, size } = useFitRows(items.length, 10);
  const { rows, pager } = usePaged(items, size, resetKey);
  return (
    <div className="fit-fill" ref={ref}>
      <ul className={className}>{rows.map(render)}</ul>
      {pager}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Week: one Monday-to-Sunday week, what stood out, day by day and where it went.

type Part = string | { money: number };
interface WeekInsight { key: string; tone: 'good' | 'bad' | 'neutral'; icon: string; parts: Part[]; link?: { label: string; to: string } }
interface WeekData {
  from: string; to: string; upTo: string; current: boolean; isLastWeek: boolean;
  spent: number; dayToDay: number; fixed: number; count: number;
  last: { spent: number; dayToDay: number; sameDays: boolean; fullWeek: number };
  typical: { spent: number; dayToDay: number; weeks: number } | null;
  days: { date: string; label: string; spent: number; dayToDay: number; future: boolean; today: boolean }[];
  categories: { categoryId: number | null; name: string; colour: string; icon: string | null; fixed: boolean; total: number; previous: number; change: number }[];
  insights: WeekInsight[];
}

/** The Monday of the week a date is in. */
function mondayOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return iso(d);
}
const plusDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
/** "This week", "Last week", or "9 – 15 Nov". */
function weekName(from: string, today: string): string {
  const now = mondayOf(today);
  if (from === now) return 'This week';
  if (from === plusDays(now, -7)) return 'Last week';
  const to = plusDays(from, 6);
  const day = (d: string) => Number(d.slice(8));
  return from.slice(0, 7) === to.slice(0, 7) ? `${day(from)} – ${shortDate(to)}` : `${shortDate(from)} – ${shortDate(to)}`;
}

function WeekPicker({ week, onChange }: { week: string | null; onChange: (week: string | undefined) => void }) {
  const { meta } = useApp();
  const now = mondayOf(meta.today);
  const from = week ? mondayOf(week) : now;
  const to = plusDays(from, 6);
  const step = (n: number) => { const next = plusDays(from, 7 * n); onChange(next >= now ? undefined : next); };
  return (
    <div className="month-nav week-nav">
      <button className="icon-btn" aria-label="Previous week" onClick={() => step(-1)}><Icon name="chevron-left" /></button>
      <span title={`${shortDate(from)} to ${shortDate(to)}`}>{weekName(from, meta.today)}</span>
      <button className="icon-btn" aria-label="Next week" onClick={() => step(1)} disabled={from >= now}><Icon name="chevron-right" /></button>
    </div>
  );
}

function Week({ week }: { week: string | null }) {
  const { data, loading, error } = useData<WeekData>(() => api.get(`/api/reports/week${qs({ week: week ?? undefined })}`), [week]);
  if (error && !data) return <Card><LoadError title="Couldn't load this week" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  const range = { from: data.from, to: data.upTo };
  const openDay = (i: number) => { const d = data.days[i]; if (d && !d.future) txLink({ from: d.date, to: d.date }); };
  return (
    <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
      {data.count === 0 ? (
        <Card><Empty icon="calendar" title={data.current ? 'No spending yet this week' : 'No spending this week'}>
          {data.current ? 'Spending shows here as you add or import it.' : 'Try another week with the arrows above.'}
        </Empty></Card>
      ) : <>
        <p className="report-lede"><WeekSentence data={data} /></p>
        <WeekScoreCard week={data.from} current={data.current} />
        {data.insights.length > 0 && (
          <Card title="What stood out" pad={false}>
            <ul className="insight-list">
              {data.insights.map((i) => (
                <li key={i.key}>
                  <span className={`insight-icon ${i.tone}`}><Icon name={i.icon} size={16} /></span>
                  <span className="grow">{i.parts.map((p, n) => (typeof p === 'string' ? <React.Fragment key={n}>{p}</React.Fragment> : <strong key={n}><Money value={p.money} /></strong>))}</span>
                  {i.link && <button className="link-btn small" onClick={() => navigate(i.link!.to)}>{i.link.label}</button>}
                </li>
              ))}
            </ul>
          </Card>
        )}
        <div className="grid-main">
          <Card title="Day by day" action={<span className="muted small">Click a day to see its transactions</span>}>
            <StackedBars labels={data.days.map((d) => d.label)} titles={data.days.map((d) => `${shortDate(d.date)}${d.today ? ' (today)' : ''}`)} height={220}
              series={[
                { key: 'day', label: 'Day-to-day', colour: 'var(--spend)', values: data.days.map((d) => Math.max(0, d.dayToDay)) },
                { key: 'fixed', label: 'Bills and fixed costs', colour: 'var(--track)', values: data.days.map((d) => Math.max(0, d.spent - d.dayToDay)) },
              ]}
              legend={data.fixed > 0}
              onBarClick={openDay} barHint="Click to see this day's transactions" />
          </Card>
          <Card pad={false} className="fit-row" title="Where it went" action={<span className="muted small">vs {data.current && data.last.sameDays && data.days.some((d) => d.future) ? 'the same days last week' : 'the week before'}</span>}>
            <WeekCategories data={data} range={range} />
          </Card>
        </div>
      </>}
    </div>
  );
}

/** Day-to-day spending against last week and a usual week, then the fixed costs, each figure once. */
/** The week's Coil score: the ring and what made it, then the weeks before as points on a line. */
function WeekScoreCard({ week, current }: { week: string; current: boolean }) {
  const { meta } = useApp();
  const { data } = useData<ScoreData>(() => api.get(`/api/score${qs({ week, weeks: 26 })}`), [week]);
  if (!data) return null;
  const s = data.week;
  const pick = (from: string) => setParams('/reports', { tab: 'week', week: from >= mondayOf(meta.today) ? undefined : from });
  return (
    <Card title="Coil score" action={<ScoreAboutButton />}>
      {s ? (
        <div className="score-card">
          <div className="score-side">
            <ScoreRing score={s} />
            <p className="score-band">{s.band}</p>
            <p className="score-when">{current ? `This week so far · ${s.days} of 7 days` : `${shortDate(s.from)} – ${shortDate(s.to)}`}</p>
          </div>
          <div className="score-body">
            <ScoreParts score={s} />
          </div>
        </div>
      ) : <p className="muted">Your Coil score starts once there are two full weeks of spending before this one. It compares each week with your own usual week.</p>}
      {data.history.length > 1 && <>
        <p className="field-label score-history-head">Last {data.history.length} weeks</p>
        <ScoreHistory history={data.history} selected={week} onPick={pick} />
      </>}
    </Card>
  );
}

function WeekSentence({ data }: { data: WeekData }) {
  const partWeek = data.current && data.days.some((d) => d.future);
  const when = data.current ? (partWeek ? 'So far this week' : 'This week') : data.isLastWeek ? 'Last week' : `In the week of ${shortDate(data.from)}`;
  const prev = data.last.dayToDay;
  const diff = data.dayToDay - prev;
  const vs = prev > 0 ? (Math.abs(diff) < Math.max(500, prev * 0.05)
    ? <>, about the same as {partWeek ? 'the same days last week' : 'the week before'}</>
    : <>, <strong className={diff > 0 ? 'tone-bad' : 'tone-good'}><Money value={Math.abs(diff)} /> {diff > 0 ? 'more' : 'less'}</strong> than {partWeek ? 'the same days last week' : 'the week before'}</>) : null;
  return <>
    {when} you spent <strong><Money value={data.dayToDay} /></strong> on day-to-day things{vs}.
    {data.typical && data.typical.dayToDay > 0 && <> A usual week is <Money value={data.typical.dayToDay} />{partWeek ? ' in all' : ''}.</>}
    {data.fixed > 0 && <> Bills and other fixed costs came to <Money value={data.fixed} />.</>}
  </>;
}

/** Categories this week, biggest first, with the change; click one for its transactions. */
function WeekCategories({ data, range }: { data: WeekData; range: Range }) {
  const list = data.categories.filter((c) => c.total > 0);
  const { ref, size } = useFitRows(list.length, 10);
  const { rows, pager } = usePaged(list, size, `${data.from}|${list.length}`);
  return (
    <div className="fit-fill" ref={ref}>
      <ul className="place-list">
        {rows.map((c) => {
          const tone = c.fixed || c.previous === 0 || Math.abs(c.change) < Math.max(100, c.previous * 0.05) ? 'muted' : c.change > 0 ? 'tone-bad' : 'tone-good';
          const change = c.previous === 0 ? 'new' : Math.abs(c.change) < Math.max(100, c.previous * 0.05) ? 'same' : `${c.change > 0 ? '+' : '−'}${money(Math.abs(c.change), { whole: true })}`;
          return (
            <li key={c.categoryId ?? 'none'} data-fit-row>
              <button onClick={() => txLink(range, c.categoryId ? { categoryId: c.categoryId } : { uncategorised: 1 })}>
                <CatGlyph icon={c.icon} />
                <span className="grow"><strong className="ellipsis" title={c.name}>{c.name}</strong>{c.fixed && <span className="muted small">Fixed cost</span>}</span>
                <span className="num"><strong><Money value={c.total} /></strong><div className={`small ${tone}`}>{change}</div></span>
              </button>
            </li>
          );
        })}
      </ul>
      {pager}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Money in and out

interface FlowData { flow: FlowRow[]; averages: { income: number; spending: number; saved: number; fixed: number; flexible: number }; savingsRate: number | null; payday: PaydayData }

function MoneyInOut({ months }: { months: number }) {
  const { data, loading, error } = useData<FlowData>(() => api.get(`/api/reports/cashflow${qs({ months })}`), [months]);
  const [hidden, toggle] = useHidden();
  if (error && !data) return <Card><LoadError title="Couldn't load money in and out" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  const f = data.flow;
  const a = data.averages;
  const left = a.income - a.spending - a.saved;
  return (
    <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
      <p className="report-lede">
        On average over the last {periodWords(months)}, {left >= 0
          ? <><strong className="tone-good">{money(left, { whole: true })} a month</strong> was left after spending and saving.</>
          : <>you spent and saved <strong className="tone-bad">{money(-left, { whole: true })} a month more</strong> than came in.</>}
        {' '}{money(a.fixed, { whole: true })} a month of your spending went on fixed costs: rent, bills, subscriptions and loans.
      </p>
      <div className="stats">
        <Stat label="Money in" value={<Money value={a.income} />} sub="a month, on average" />
        <Stat label="Spending" value={<Money value={a.spending} />} sub={`${money(a.fixed, { whole: true })} fixed · ${money(a.flexible, { whole: true })} flexible`} />
        <Stat label="Saved and invested" value={<Money value={a.saved} />} sub="a month, on average" />
        <Stat label="Savings rate" value={data.savingsRate != null ? pct(data.savingsRate) : '–'} sub="of money in" />
      </div>
      <PaydayToPayday pd={data.payday} />
      <Card title="Month by month">
        <StackedBars grouped labels={f.map((x) => shortMonth(x.month))} titles={f.map((x) => `${monthLabel(x.month)}${x.current ? ' (so far)' : ''}`)} hidden={hidden} onToggle={toggle} height={260}
          series={[
            { key: 'income', label: 'Money in', colour: 'var(--income)', values: f.map((x) => x.income) },
            { key: 'spending', label: 'Spending', colour: 'var(--spend)', values: f.map((x) => x.spending) },
            { key: 'saved', label: 'Saved and invested', colour: SERIES.savings.colour, values: f.map((x) => x.saved) },
          ]} />
      </Card>
      <FlowDetail flow={f} averageSpending={a.spending} savingsRate={data.savingsRate} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Net worth

interface NWPoint { month: string; cash: number; savings: number; investments: number; cards: number; loans: number; assets: number; debts: number; netWorth: number }
interface NWData { points: NWPoint[]; changes: { month: string; change: number; saved: number; growth: number; debtPaid: number }[]; milestones: { month: string; label: string }[]; high: { month: string; value: number } | null }

const NW_GROUPS: { key: keyof NWPoint; label: string; colour: string }[] = [
  { key: 'cash', label: 'Current accounts', colour: 'var(--spend)' },
  { key: 'savings', label: 'Savings and pots', colour: 'var(--saved)' },
  { key: 'investments', label: 'Investments', colour: 'var(--nw-investments)' },
  { key: 'cards', label: 'Credit cards', colour: 'var(--nw-cards)' },
  { key: 'loans', label: 'Loans and other debts', colour: 'var(--nw-loans)' },
];

function NetWorth({ months }: { months: number }) {
  const { data, loading, error } = useData<NWData>(() => api.get(`/api/reports/networth${qs({ months })}`), [months]);
  const [hidden, toggle] = useHidden();
  const [detail, setDetail] = useState(false);
  if (error && !data) return <Card><LoadError title="Couldn't load net worth" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  if (!data.points.length) return <Card><Empty icon="trending-up" title="Not enough history yet" /></Card>;
  const p = data.points;
  const last = p[p.length - 1], first = p[0];
  const change = last.netWorth - first.netWorth;
  return (
    <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
      <div className="stats">
        <Stat label="Net worth" value={<Money value={last.netWorth} />} sub={<span className={change >= 0 ? 'tone-good' : 'tone-bad'}>{money(change, { sign: true })} since {monthLabel(first.month, true)}</span>} />
        <Stat label="What you own" value={<Money value={last.assets} />} sub="Cash, savings and investments" />
        <Stat label="What you owe" value={<Money value={-last.debts} />} sub="Cards and loans" />
      </div>
      <Card title="Month by month" action={<span className="muted small">Click the key to hide a type of account</span>}>
        <StackedBars labels={p.map((x) => shortMonth(x.month))} titles={p.map((x) => monthLabel(x.month))} height={280} hidden={hidden} onToggle={toggle}
          series={NW_GROUPS.map((g) => ({ key: g.key as string, label: g.label, colour: g.colour, values: p.map((x) => x[g.key] as number) }))}
          line={{ label: 'Net worth', colour: 'var(--text)', values: p.map((x) => x.netWorth) }} />
      </Card>
      {data.milestones.length > 0 && (
        <Card title="Milestones">
          <ul className="insights">{data.milestones.map((m, i) => <li key={i}><Icon name="trending-up" size={16} className="tone-good" /><span className="grow">{m.label}</span><span className="muted small">{monthLabel(m.month)}</span></li>)}</ul>
        </Card>
      )}
      <Card title="What changed it each month" pad={false} action={<button className="link-btn small" aria-expanded={detail} onClick={() => setDetail(!detail)}>{detail ? 'Hide' : 'Show'}</button>}>
        {detail && <>
          <div className="table-wrap reveal">
            <table className="report-table">
              <thead><tr><th>Month</th><th className="num">Change</th><th className="num">Saved</th><th className="num">Investment growth</th><th className="num">Debt paid down</th></tr></thead>
              <tbody>
                {[...data.changes].reverse().map((c) => (
                  <tr key={c.month}>
                    <td>{monthLabel(c.month)}</td>
                    <td className={`num strong ${c.change >= 0 ? 'tone-good' : 'tone-bad'}`}><Money value={c.change} sign /></td>
                    <td className="num"><Money value={c.saved} /></td>
                    <td className={`num ${c.growth >= 0 ? 'tone-good' : 'tone-bad'}`}><Money value={c.growth} sign /></td>
                    <td className="num"><Money value={c.debtPaid} sign /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small pad">Debt paid down: positive means you owe less than the month before.</p>
        </>}
      </Card>
    </div>
  );
}


// ---------------------------------------------------------------------------
// Year in review

interface YearData {
  kind: 'calendar' | 'tax'; year: number; label: string; range: Range; partial: boolean; through: string;
  income: number; spending: number; saved: number; net: number; savingsRate: number | null;
  categories: { categoryId: number | null; name: string; colour: string; isFixed: boolean; amount: number; count: number }[];
  fixed: number;
  merchants: { merchant: string; total: number; count: number; category: string }[];
  monthly: { month: string; income: number; spending: number; saved: number }[];
  biggest: { id: number; date: string; description: string; amount: number; category: string }[];
  interest: number; subscriptions: number;
  debt: { start: number; end: number; paidDown: number };
  netWorth: { start: number; end: number };
  /** ISA Paid in (allowance used): tax-year reviews only. */
  isa: { paidIn: number; allowance: number } | null;
  goals: { name: string; icon: string | null; target: number | null; date: string }[];
  noSpendDays: number; days: number; transactions: number;
}

function YearReview({ params, onChange }: { params: URLSearchParams; onChange: (kind: 'calendar' | 'tax', year: number) => void }) {
  const { data: years } = useData<{ calendar: number[]; tax: number[] }>(() => api.get('/api/reports/years'), []);
  const kind = (params.get('kind') as 'calendar' | 'tax') || 'calendar';
  const year = Number(params.get('year')) || (years ? (kind === 'tax' ? years.tax[0] : years.calendar[0]) : 0);
  const { data } = useData<YearData | null>(() => (year ? api.get(`/api/reports/year${qs({ kind, year })}`) : Promise.resolve(null)), [kind, year]);
  if (!years || !data) return <div className="loading" />;
  const list = kind === 'tax' ? years.tax : years.calendar;
  const maxCat = Math.max(1, ...data.categories.map((c) => c.amount));
  return (
    <div className="year-review">
      <div className="row gap no-print" style={{ justifyContent: 'space-between' }}>
        <div className="row gap">
          <Segmented value={kind} onChange={(k) => onChange(k, k === 'tax' ? years.tax[0] : years.calendar[0])} options={[{ value: 'calendar', label: 'Calendar year' }, { value: 'tax', label: 'Tax year' }]} />
          <select value={year} onChange={(e) => onChange(kind, Number(e.target.value))} aria-label="Year">
            {list.map((y) => <option key={y} value={y}>{kind === 'tax' ? `${y}/${String(y + 1).slice(2)}` : y}</option>)}
          </select>
        </div>
        <button className="btn btn-primary" onClick={() => window.print()}><Icon name="download" size={16} /> Download PDF</button>
      </div>

      <header className="yr-head">
        <p className="muted small">Year in review</p>
        <h1>{data.label}</h1>
        <p className="muted">{shortDate(data.range.from)} – {shortDate(data.range.to)}{data.partial ? ` · so far, up to ${shortDate(data.through)}` : ''}</p>
      </header>

      <div className="stats">
        <Stat label="Money in" value={<Money value={data.income} />} sub={`${data.transactions.toLocaleString('en-GB')} transactions`} />
        <Stat label="Money out" value={<Money value={data.spending} />} sub={`${money(data.fixed, { compact: true })} of it fixed costs`} />
        <Stat label="Saved and invested" value={<Money value={data.saved} />} sub={data.savingsRate != null ? `Savings rate ${pct(data.savingsRate)}` : ''} />
        <Stat label="Net worth" value={<Money value={data.netWorth.end} />} sub={<span className={data.netWorth.end - data.netWorth.start >= 0 ? 'tone-good' : 'tone-bad'}>{money(data.netWorth.end - data.netWorth.start, { sign: true })} over the year</span>} />
      </div>

      <Card title="Month by month" action={<span className="legend"><i className="lg-income" />In <i className="lg-spend" />Out <i className="lg-saved" />Saved</span>}>
        <IncomeSpendBars data={data.monthly} height={200} />
      </Card>

      <div className="yr-grid">
        <Card title="Where it went">
          <ul className="yr-cats">
            {data.categories.map((c) => (
              <li key={String(c.categoryId)}>
                <span className="grow"><span className="dot" style={{ background: c.colour }} /> {c.name}</span>
                <Money value={c.amount} className="strong" />
                <span className="yr-bar"><span style={{ width: `${(c.amount / maxCat) * 100}%`, background: c.colour }} /></span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Top places">
          <ol className="yr-list">
            {data.merchants.map((m) => <li key={m.merchant}><span className="grow">{m.merchant} <span className="muted small">· {m.count} times</span></span><Money value={m.total} /></li>)}
          </ol>
          <p className="field-label" style={{ margin: '14px 0 6px' }}>Biggest single purchases</p>
          <ol className="yr-list">
            {data.biggest.map((b) => <li key={b.id}><span className="grow">{niceName(b.description)} <span className="muted small">· {shortDate(b.date)}</span></span><Money value={b.amount} /></li>)}
          </ol>
        </Card>
      </div>

      <div className="yr-facts">
        <div><span className="muted small">Debt</span><strong>{data.debt.paidDown >= 0 ? <>Paid down <Money value={data.debt.paidDown} /></> : <>Up <Money value={-data.debt.paidDown} /></>}</strong><span className="muted small"><Money value={data.debt.start} /> → <Money value={data.debt.end} /></span></div>
        <div><span className="muted small">Interest and fees</span><strong><Money value={data.interest} /></strong><span className="muted small">Charged on cards and loans</span></div>
        <div><span className="muted small">Subscriptions</span><strong><Money value={data.subscriptions} /></strong><span className="muted small">Across the year</span></div>
        <div><span className="muted small">ISA paid in</span>{data.isa
          ? <><strong><Money value={data.isa.paidIn} /></strong><span className="muted small">of the {money(data.isa.allowance, { compact: true })} allowance</span></>
          : <><strong className="muted">By tax year</strong><span className="muted small">The allowance runs 6 April to 5 April. Switch to the tax year view</span></>}</div>
        <div><span className="muted small">No-spend days</span><strong>{data.noSpendDays}</strong><span className="muted small">of {data.days} days</span></div>
        <div><span className="muted small">Goals reached</span><strong>{data.goals.length}</strong><span className="muted small">{data.goals.map((g) => g.name).join(', ') || 'None yet'}</span></div>
      </div>
      <p className="muted small print-only">Generated {new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. Transfers between your own accounts and card repayments aren't counted as money in or out.</p>
    </div>
  );
}

