import React, { useMemo, useState } from 'react';
import { api, qs } from '../api.ts';
import { money, monthLabel, pct, shortDate } from '../format.ts';
import { Bubble, Card, Field, LoadError, Money, Segmented, Stat, useApp, useData, clickableRow } from '../components/ui.tsx';
import { LineChart, StackedBars, Waterfall, useHidden } from '../components/viz.tsx';
import { SERIES } from '../series.ts';
import { navigate } from '../router.ts';
import { type Range, monthEnd, shiftMonth, shortMonth, rangeText } from '../reportDates.ts';

/** Opens the Spending view on a category or place over a range. */
export type Look = (x: { cat?: number | null; merchant?: string | null; range?: Range }) => void;

// ---------------------------------------------------------------------------
// Date ranges

/** Two date boxes, for a period of your own. */
export function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <span className="range-dates">
      <input type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} aria-label="From" />
      <span className="muted small">to</span>
      <input type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} aria-label="To" />
    </span>
  );
}

function taxYearStart(today: string) { const y = Number(today.slice(0, 4)); return today >= `${y}-04-06` ? y : y - 1; }

function presets(today: string): { key: string; label: string; range: Range }[] {
  const m = today.slice(0, 7), y = today.slice(0, 4), ty = taxYearStart(today);
  const last = (n: number) => ({ from: `${shiftMonth(m, -(n - 1))}-01`, to: monthEnd(m) });
  return [
    { key: 'this-month', label: 'This month', range: last(1) },
    { key: 'last-month', label: 'Last month', range: { from: `${shiftMonth(m, -1)}-01`, to: monthEnd(shiftMonth(m, -1)) } },
    { key: '3m', label: 'Last 3 months', range: last(3) },
    { key: '6m', label: 'Last 6 months', range: last(6) },
    { key: '12m', label: 'Last 12 months', range: last(12) },
    { key: 'year', label: `This year (${y})`, range: { from: `${y}-01-01`, to: `${y}-12-31` } },
    { key: 'tax', label: `Tax year ${ty}/${String(ty + 1).slice(2)}`, range: { from: `${ty}-04-06`, to: `${ty + 1}-04-05` } },
  ];
}

/** A ready-made period, or dates of your own. */
function RangePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const { meta } = useApp();
  const list = presets(meta.today);
  const match = list.find((p) => p.range.from === value.from && p.range.to === value.to)?.key ?? 'custom';
  return (
    <div className="range-picker">
      <select value={match} onChange={(e) => { const p = list.find((x) => x.key === e.target.value); if (p) onChange(p.range); }} aria-label="Period">
        {list.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        <option value="custom">Custom dates</option>
      </select>
      <DateRange value={value} onChange={onChange} />
    </div>
  );
}

const signedPct = (n: number | null) => (n == null || !Number.isFinite(n) ? '–' : `${n > 0 ? '+' : ''}${pct(n)}`);

// ---------------------------------------------------------------------------
// Compare two periods

interface Totals { range: Range; income: number; spending: number; saved: number; net: number }
interface CompareData {
  a: Totals; b: Totals;
  categories: { categoryId: number | null; name: string; colour: string; a: number; b: number; diff: number; change: number | null }[];
  places: { merchant: string; label: string; category: string; colour: string; a: number; b: number; aCount: number; bCount: number; diff: number }[];
  days: { a: number; b: number }; perDay: { a: number; b: number };
}

function comparePresets(today: string): { key: string; label: string; a: Range; b: Range }[] {
  const m = today.slice(0, 7), d = Number(today.slice(8, 10));
  const lm = shiftMonth(m, -1), lm2 = shiftMonth(m, -2), ly = shiftMonth(m, -13);
  const sameDay = (month: string) => `${month}-${String(Math.min(d, Number(monthEnd(month).slice(8)))).padStart(2, '0')}`;
  const whole = (month: string) => ({ from: `${month}-01`, to: monthEnd(month) });
  return [
    { key: 'mtd', label: 'This month so far vs the same days last month', a: { from: `${m}-01`, to: today }, b: { from: `${lm}-01`, to: sameDay(lm) } },
    { key: 'lm', label: `${monthLabel(lm)} vs ${monthLabel(lm2)}`, a: whole(lm), b: whole(lm2) },
    { key: 'yoy', label: `${monthLabel(lm)} vs ${monthLabel(ly)}`, a: whole(lm), b: whole(ly) },
    { key: 'q', label: 'Last 3 months vs the 3 before', a: { from: `${shiftMonth(m, -3)}-01`, to: monthEnd(lm) }, b: { from: `${shiftMonth(m, -6)}-01`, to: monthEnd(shiftMonth(m, -4)) } },
  ];
}

export function CompareTab({ look }: { look: Look }) {
  const { meta } = useApp();
  const list = comparePresets(meta.today);
  const [key, setKey] = useState('mtd');
  const [custom, setCustom] = useState<{ a: Range; b: Range }>({ a: list[1].a, b: list[1].b });
  const { a, b } = key === 'custom' ? custom : list.find((p) => p.key === key)!;
  const { data, loading, error } = useData<CompareData>(() => api.get(`/api/reports/compare2${qs({ aFrom: a.from, aTo: a.to, bFrom: b.from, bTo: b.to })}`), [a.from, a.to, b.from, b.to]);
  const steps = useMemo(() => {
    if (!data) return [];
    const top = data.categories.filter((c) => c.diff !== 0).slice(0, 7);
    const rest = data.categories.filter((c) => !top.includes(c)).reduce((n, c) => n + c.diff, 0);
    return [...top.map((c) => ({ key: String(c.categoryId), label: c.name, value: c.diff })), ...(rest ? [{ key: '__rest', label: 'Everything else', value: rest }] : [])];
  }, [data]);
  const cell = (va: number, vb: number, goodWhenUp = false) => {
    const d = va - vb;
    return <td className={`num ${d === 0 ? 'muted' : (d > 0) !== goodWhenUp ? 'tone-bad' : 'tone-good'}`}><Money value={d} sign /></td>;
  };
  const diff = data ? data.a.spending - data.b.spending : 0;
  return (
    <div className="stack">
      <div className="report-filters">
        <select value={key} onChange={(e) => setKey(e.target.value)} aria-label="What to compare">
          {list.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          <option value="custom">Choose two periods…</option>
        </select>
      </div>
      {key === 'custom' && (
        <Card>
          <div className="compare-pickers">
            <Field label="This period"><RangePicker value={custom.a} onChange={(r) => setCustom({ ...custom, a: r })} /></Field>
            <Field label="Against"><RangePicker value={custom.b} onChange={(r) => setCustom({ ...custom, b: r })} /></Field>
          </div>
        </Card>
      )}
      {error && !data ? <Card><LoadError title="Couldn't compare these periods" error={error} /></Card> : !data ? <div className="loading" /> : (
        <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
          <div className="stats">
            <Stat label="Spending" value={<Money value={data.a.spending} />} tone={diff > 0 ? 'bad' : 'good'}
              sub={<span className={diff > 0 ? 'tone-bad' : 'tone-good'}>{money(diff, { sign: true })} vs {money(data.b.spending)}</span>} />
            <Stat label="Per day" value={<Money value={data.perDay.a} />} sub={`vs ${money(data.perDay.b)} (${data.days.a} vs ${data.days.b} days)`} />
            <Stat label="Money in" value={<Money value={data.a.income} />} sub={`vs ${money(data.b.income)}`} />
            <Stat label="Saved and invested" value={<Money value={data.a.saved} />} sub={`vs ${money(data.b.saved)}`} />
          </div>
          <Card title="What made the difference" action={<span className="muted small">{rangeText(b)} → {rangeText(a)}</span>}>
            <Waterfall start={{ label: 'Before', value: data.b.spending }} end={{ label: 'Now', value: data.a.spending }} steps={steps}
              onStepClick={(k) => k !== '__rest' && k !== 'null' && look({ cat: Number(k), range: a })} />
          </Card>
          <div className="grid-2-cards">
            <Card pad={false} title="By category">
              <div className="table-wrap">
                <table className="report-table">
                  <thead><tr><th>Category</th><th className="num">Now</th><th className="num">Before</th><th className="num">Difference</th></tr></thead>
                  <tbody>
                    {data.categories.slice(0, 15).map((c) => (
                      <tr key={String(c.categoryId)} className={c.categoryId ? 'clickable' : ''} {...(c.categoryId ? clickableRow(() => look({ cat: c.categoryId, range: a }), `Look inside ${c.name}`) : {})}>
                        <td><span className="row gap nowrap"><i className="key-box" style={{ background: c.colour }} /><span className="ellipsis">{c.name}</span></span></td>
                        <td className="num"><Money value={c.a} /></td>
                        <td className="num muted"><Money value={c.b} /></td>
                        {cell(c.a, c.b)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card pad={false} title="Places that made the difference">
              <div className="table-wrap">
                <table className="report-table">
                  <thead><tr><th>Place</th><th className="num">Now</th><th className="num">Before</th><th className="num">Difference</th></tr></thead>
                  <tbody>
                    {data.places.map((p) => (
                      <tr key={p.merchant} className="clickable" {...clickableRow(() => look({ merchant: p.merchant, range: a }), `Look inside ${p.label}`)}>
                        <td><span className="stack" style={{ gap: 0 }}><span className="ellipsis" title={p.label}>{p.label}</span><span className="muted small">{p.category} · {p.aCount} vs {p.bCount} visits</span></span></td>
                        <td className="num"><Money value={p.a} /></td>
                        <td className="num muted"><Money value={p.b} /></td>
                        {cell(p.a, p.b)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
          <Card pad={false} title="Totals">
            <div className="table-wrap">
              <table className="report-table">
                <thead><tr><th /><th className="num" title={rangeText(a)}>Now</th><th className="num" title={rangeText(b)}>Before</th><th className="num">Difference</th></tr></thead>
                <tbody>
                  <tr><td>Money in</td><td className="num"><Money value={data.a.income} /></td><td className="num"><Money value={data.b.income} /></td>{cell(data.a.income, data.b.income, true)}</tr>
                  <tr><td>Spending</td><td className="num"><Money value={data.a.spending} /></td><td className="num"><Money value={data.b.spending} /></td>{cell(data.a.spending, data.b.spending)}</tr>
                  <tr><td>Saved and invested</td><td className="num"><Money value={data.a.saved} /></td><td className="num"><Money value={data.b.saved} /></td>{cell(data.a.saved, data.b.saved, true)}</tr>
                  <tr><td>Money in minus spending</td><td className="num"><Money value={data.a.net} /></td><td className="num"><Money value={data.b.net} /></td>{cell(data.a.net, data.b.net, true)}</tr>
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Habits

interface HabitData {
  range: Range; days: number; total: number; count: number;
  weekday: { day: string; short: string; total: number; count: number; perDay: number; days: number }[];
  weekdayVsWeekend: { weekday: number; weekend: number }; busiest: string | null;
  sizes: { label: string; count: number; total: number }[];
  frequent: { merchant: string; label: string; category: string; colour: string; visits: number; perWeek: number; average: number; total: number }[];
  noSpendDays: number; typicalSpend: number; oneOffs: { count: number; total: number; threshold: number };
}

export function Habits({ range, look }: { range: Range; look: Look }) {
  const { data, loading, error } = useData<HabitData>(() => api.get(`/api/reports/habits${qs({ from: range.from, to: range.to })}`), [range.from, range.to]);
  if (error && !data) return <Card><LoadError title="Couldn't load your habits" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  const maxCount = Math.max(1, ...data.sizes.map((s) => s.count));
  const maxTotal = Math.max(1, ...data.sizes.map((s) => s.total));
  return (
    <div className={`stale-wrap stack ${loading ? 'stale' : ''}`}>
      <p className="muted small">Day-to-day spending only: rent, bills and subscriptions are left out{data.oneOffs.count ? `, and so ${data.oneOffs.count === 1 ? 'is 1 one-off' : `are ${data.oneOffs.count} one-offs`} of ${money(data.oneOffs.threshold)} or more (${money(data.oneOffs.total)})` : ''}.</p>
      <div className="stats">
        <Stat label="On a weekday" value={<Money value={data.weekdayVsWeekend.weekday} />} sub="per day, on average" />
        <Stat label="At the weekend" value={<Money value={data.weekdayVsWeekend.weekend} />} sub="per day, on average" />
        <Stat label="Typical spend" value={<Money value={data.typicalSpend} />} sub={`half of your ${data.count} spends are less`} />
        <Stat label="No-spend days" value={String(data.noSpendDays)} sub={`of ${data.days} days`} />
      </div>
      <div className="grid-2-cards">
        <Card title="By day of the week" action={data.busiest && <span className="muted small">Busiest: {data.busiest}</span>}>
          <StackedBars labels={data.weekday.map((d) => d.short)} titles={data.weekday.map((d) => `${d.day}s · ${d.count} spends over ${d.days} days`)}
            series={[{ key: 'perDay', label: 'Average per day', colour: 'var(--spend)', values: data.weekday.map((d) => d.perDay) }]} legend={false} height={220} />
        </Card>
        <Card title="How big your spends are" pad={false}>
          <div className="table-wrap">
            <table className="report-table sizes">
              <thead><tr><th>Size</th><th>How many</th><th>How much in total</th></tr></thead>
              <tbody>
                {data.sizes.map((s) => (
                  <tr key={s.label}>
                    <td className="nowrap">{s.label}</td>
                    <td><span className="hbar"><span style={{ width: `${(s.count / maxCount) * 100}%` }} /></span><span className="small">{s.count}</span></td>
                    <td><span className="hbar total"><span style={{ width: `${(s.total / maxTotal) * 100}%` }} /></span><span className="small">{money(s.total)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small pad">Lots of small spends can add up to as much as a few big ones.</p>
        </Card>
      </div>
      <Card title="Where you go most" pad={false}>
        <div className="table-wrap">
          <table className="report-table">
            <thead><tr><th>Place</th><th className="habit-extra">Category</th><th className="num">Visits</th><th className="num habit-extra">Per week</th><th className="num">Usual spend</th><th className="num">Total</th></tr></thead>
            <tbody>
              {data.frequent.map((f) => (
                <tr key={f.merchant} className="clickable" {...clickableRow(() => look({ merchant: f.merchant }), `Look inside ${f.label}`)}>
                  <td><span className="row gap nowrap"><i className="key-box" style={{ background: f.colour }} /><span className="ellipsis">{f.label}</span></span></td>
                  <td className="muted habit-extra">{f.category}</td>
                  <td className="num">{f.visits}</td>
                  <td className="num habit-extra">{f.perWeek >= 1 ? f.perWeek.toFixed(1) : f.perWeek.toFixed(2)}</td>
                  <td className="num"><Money value={f.average} /></td>
                  <td className="num strong"><Money value={f.total} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Where to cut back

interface CutData {
  recent: Range; before: Range; enoughHistory: boolean;
  risingCategories: { categoryId: number; name: string; colour: string; icon: string | null; fixed: boolean; now: number; was: number; extra: number; change: number | null }[];
  risingPlaces: { merchant: string; label: string; category: string; colour: string; visits: number; visitsBefore: number; now: number; was: number; extra: number; change: number | null }[];
  smallSpends: { merchant: string; label: string; category: string; colour: string; visits: number; average: number; total: number; perYear: number }[];
  subscriptions: { list: { id: number; name: string; monthly: number; yearly: number; amount: number; yourShare: number; shared: boolean; account: string; since: string; lastPaid: string | null; priceChanges: number }[]; monthly: number; yearly: number; untracked: { merchant: string; label: string; count: number; total: number; last: string }[] };
  potential: number;
}

const monthsText = (r: Range) => `${monthLabel(r.from.slice(0, 7), true)} – ${monthLabel(r.to.slice(0, 7), true)}`;

export function CutBack({ look }: { look: Look }) {
  const { data, error } = useData<CutData>(() => api.get('/api/reports/cutback'), []);
  if (error && !data) return <Card><LoadError title="Couldn't look for savings" error={error} /></Card>;
  if (!data) return <div className="loading" />;
  const recentText = monthsText(data.recent), beforeText = monthsText(data.before);
  const both = { from: data.before.from, to: data.recent.to };
  const maxSmall = Math.max(1, ...data.smallSpends.map((s) => s.perYear));
  return (
    <div className="stack">
      {data.enoughHistory && data.potential > 0 && (
        <div className="cut-hero">
          <span className="cut-hero-num">{money(data.potential)}<span className="muted small"> a month</span></span>
          <span>is how much more you've been spending on day-to-day categories over {recentText} than over {beforeText}. Getting back to your usual would free that up.</span>
        </div>
      )}
      {!data.enoughHistory && <Card><p className="muted">Comparing needs about six months of history. The small spends and subscriptions below work now.</p></Card>}
      <div className="grid-2-cards">
        {data.enoughHistory && (
          <Card title="Categories creeping up" pad={false} action={<span className="muted small">a month, {recentText} vs {beforeText}</span>}>
            {data.risingCategories.length === 0 ? <p className="muted pad">Nothing has crept up noticeably.</p> : (
              <ul className="cut-list">
                {data.risingCategories.map((c) => (
                  <li key={c.categoryId}>
                    <button onClick={() => look({ cat: c.categoryId, range: both })}>
                      <Bubble colour={c.colour} icon={c.icon} size={32} />
                      <span className="grow"><strong>{c.name}</strong>{c.fixed && <span className="tag">Fixed</span>}<span className="muted small">{money(c.was)} → {money(c.now)} a month</span></span>
                      <span className="cut-delta tone-bad">+{money(c.extra)}<span className="muted small">{c.change != null ? signedPct(c.change) : 'new'}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        {data.enoughHistory && (
          <Card title="Places you're spending more at" pad={false} action={<span className="muted small">a month</span>}>
            {data.risingPlaces.length === 0 ? <p className="muted pad">No place stands out.</p> : (
              <ul className="cut-list">
                {data.risingPlaces.map((p) => (
                  <li key={p.merchant}>
                    <button onClick={() => look({ merchant: p.merchant, range: both })}>
                      <i className="key-box" style={{ background: p.colour }} />
                      <span className="grow"><strong className="ellipsis" title={p.label}>{p.label}</strong><span className="muted small">{p.category} · {p.visitsBefore} → {p.visits} visits</span></span>
                      <span className="cut-delta tone-bad">+{money(p.extra)}<span className="muted small">{money(p.was)} → {money(p.now)}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        <Card title="Small spends that add up" pad={false} action={<span className="muted small">last 90 days</span>}>
          {data.smallSpends.length === 0 ? <p className="muted pad">No frequent small spends.</p> : (
            <ul className="cut-list">
              {data.smallSpends.map((s) => (
                <li key={s.merchant}>
                  <button onClick={() => look({ merchant: s.merchant })}>
                    <span className="grow">
                      <strong className="ellipsis" title={s.label}>{s.label}</strong>
                      <span className="muted small">{s.visits} × {money(s.average)} = {money(s.total)} · {s.category}</span>
                      <span className="year-bar"><span style={{ width: `${(s.perYear / maxSmall) * 100}%`, background: s.colour }} /></span>
                    </span>
                    <span className="cut-delta"><span>{money(s.perYear)}</span><span className="muted small">a year</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Subscriptions" pad={false} action={<span className="muted small">{money(data.subscriptions.monthly)} a month · {money(data.subscriptions.yearly)} a year</span>}>
          {data.subscriptions.list.length === 0 ? <p className="muted pad">No subscriptions set up in Bills.</p> : (
            <ul className="cut-list">
              {data.subscriptions.list.map((s) => (
                <li key={s.id}>
                  <button onClick={() => navigate('/bills')}>
                    <span className="grow"><strong className="ellipsis" title={s.name}>{s.name}</strong>
                      <span className="muted small">{s.shared ? `your share of ${money(s.amount)}` : s.account}{s.lastPaid ? ` · last paid ${shortDate(s.lastPaid)}` : ' · no payment found yet'}{s.priceChanges ? ' · price has changed' : ''}</span></span>
                    <span className="cut-delta"><span>{money(s.yearly)}</span><span className="muted small">a year</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {data.subscriptions.untracked.length > 0 && (
            <p className="muted small pad">Also charged under Subscriptions but not set up as one: {data.subscriptions.untracked.map((u) => `${u.label} (${money(u.total)})`).join(', ')}. Add them in Bills so they're counted.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Money in and out: payday to payday, fixed and flexible, savings rate

interface Curve { usual: number[]; now: number[]; usualToday: number; usualEnd: number; spentToday: number; projected: number; firstWeekShare: number | null; midMonthShare: number | null }
export interface PaydayData { month: string; today: number; days: number; months: string[]; income: { usual: number; thisMonth: number }; all: Curve; flexible: Curve }
export interface FlowRow { month: string; income: number; spending: number; saved: number; fixed: number; flexible: number; savingsRate: number | null; current: boolean }

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function PaydayToPayday({ pd }: { pd: PaydayData }) {
  const [mode, setMode] = useState<'flexible' | 'all'>('flexible');
  const [hidden, toggle] = useHidden();
  const c = pd[mode];
  const dayLabels = Array.from({ length: pd.days + 1 }, (_, d) => (d === 0 ? 'Pay' : String(d)));
  const dayTitles = dayLabels.map((_, d) => (d === 0 ? 'Payday (end of last month)' : `${d} ${monthLabel(pd.month, true)}`));
  const ahead = c.spentToday - c.usualToday;
  return (
    <Card title="Payday to payday" action={<Segmented value={mode} onChange={setMode} options={[{ value: 'flexible', label: 'Day-to-day' }, { value: 'all', label: 'Everything' }]} />}>
      <div className="payday-summary">
        <div><span className="muted small">Spent so far this month</span><strong>{money(c.spentToday)}</strong>
          <span className={`small ${ahead > 0 ? 'tone-bad' : 'tone-good'}`}>{money(Math.abs(ahead))} {ahead > 0 ? 'more' : 'less'} than usual by the {ordinal(pd.today)}</span></div>
        <div><span className="muted small">On this pace, the month ends at</span><strong>{money(c.projected)}</strong><span className="muted small">usually {money(c.usualEnd)}</span></div>
        <div><span className="muted small">Usually spent by the 7th</span><strong>{c.firstWeekShare != null ? pct(c.firstWeekShare) : '–'}</strong><span className="muted small">and {c.midMonthShare != null ? pct(c.midMonthShare) : '–'} by the 15th</span></div>
      </div>
      <LineChart labels={dayLabels} titles={dayTitles} height={250} hidden={hidden} onToggle={toggle} markLast area="now"
        series={[
          { key: 'now', label: `${monthLabel(pd.month, true)} so far`, colour: 'var(--accent)', values: dayLabels.map((_, d) => (d <= pd.today ? c.now[d] ?? null : null)) },
          { key: 'usual', label: `Usual, the average of ${pd.months.length} month${pd.months.length === 1 ? '' : 's'}`, colour: 'var(--text-3)', values: dayLabels.map((_, d) => c.usual[d] ?? null), dashed: true },
        ]}
        reference={mode === 'all' && pd.income.usual ? { value: pd.income.usual, label: `usual money in ${money(pd.income.usual)}` } : undefined} />
      <p className="muted small">How your spending builds up from payday through the month. Your salary lands at the end of the month before, so day "Pay" is the last working day.{mode === 'flexible' ? ' Day-to-day leaves out rent, bills and subscriptions.' : ''}</p>
    </Card>
  );
}

/** Fixed against flexible spending, and the share of money in that was saved, month by month. */
export function FlowDetail({ flow, averageSpending, savingsRate }: { flow: FlowRow[]; averageSpending: number; savingsRate: number | null }) {
  const labels = flow.map((x) => shortMonth(x.month));
  const titles = flow.map((x) => `${monthLabel(x.month)}${x.current ? ' (so far)' : ''}`);
  return (
    <div className="grid-2-cards">
      <Card title="Fixed and flexible spending">
        <StackedBars labels={labels} titles={titles} height={220}
          series={[
            { key: 'fixed', label: 'Fixed: rent, bills, subscriptions, loans', colour: SERIES.bills.colour, values: flow.map((x) => x.fixed) },
            { key: 'flexible', label: 'Flexible: everything else', colour: SERIES.spending.colour, values: flow.map((x) => x.flexible) },
          ]}
          reference={{ value: averageSpending, label: 'average' }} />
      </Card>
      <Card title="Savings rate">
        <LineChart labels={labels} titles={titles} height={220} format={(n) => `${n.toFixed(0)}%`} axisFormat={(n) => `${n}%`} legend={false}
          series={[{ key: 'rate', label: 'Saved, as % of money in', colour: 'var(--saved)', values: flow.map((x) => (x.savingsRate == null ? null : Math.round(x.savingsRate * 1000) / 10)) }]}
          reference={savingsRate != null ? { value: Math.round(savingsRate * 100), label: 'average' } : undefined} />
      </Card>
    </div>
  );
}
