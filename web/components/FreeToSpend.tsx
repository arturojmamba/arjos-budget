/**
 * Overview's answer: what's free to spend in the month today's spending comes out of, the sum behind it,
 * and how current the statements it's built from are (server/freetospend.ts, server/freshness.ts).
 */
import React, { useState } from 'react';
import type { AccountFreshness, FreeSum, FreeToSpend, Freshness, MonthFree, SumLine } from '../api.ts';
import { ACCOUNT_TYPE_LABELS, dayShort, money, monthLabel } from '../format.ts';
import { Badge, Modal, Money } from './ui.tsx';
import { PaceKey, PaceRings, paceTone, useDrawOnce } from './PaceRings.tsx';
import { navigate } from '../router.ts';

const monthName = (m: string) => monthLabel(m).split(' ')[0];
const dm = (iso: string) => dayShort(iso).replace(/^\w+ /, ''); // "26 Nov"

export function heroLabel(f: FreeToSpend): string {
  if (f.free < 0) return `Over in ${monthName(f.month)}`;
  if (f.lastDay) return 'Free to spend today';
  return f.hasPay ? `Free to spend in ${monthName(f.month)}` : 'Free to spend this month';
}

export function FreeHero({ f, fresh, ahead, trio }: {
  f: FreeToSpend; fresh: Freshness | null; ahead: number;
  trio: { label: string; value: number; sub: string }[];
}) {
  const [sheet, setSheet] = useState<'sum' | 'fresh' | null>(null);
  const drawIn = useDrawOnce();
  const tone = paceTone(f.time, f.used, f.free < 0);
  const verdict = tone === 'bad' ? 'Over' : tone === 'warn' ? 'Spending ahead of time' : 'On track';
  const label = heroLabel(f);
  const name = monthName(f.month);
  const aheadNote = Math.abs(ahead) >= 100 ? <>, and <Money value={Math.abs(ahead)} /> {ahead > 0 ? 'more' : 'less'} spent than by this point last month</> : null;
  return (
    <section className="card hero-card" aria-label="Free to spend">
      <div className="hero-main">
        <div className="hero-body">
          <div className="hero-label">
            <p className="stat-label">{label}</p>
            <Badge tone={tone}>{verdict}</Badge>
          </div>
          <button type="button" className={`hero-value ${f.free < 0 ? 'tone-bad' : ''}`} onClick={() => setSheet('sum')} aria-haspopup="dialog"
            aria-label={`${label}: ${money(Math.abs(f.free))}. Show the sum`}>
            <Money value={Math.abs(f.free)} /><span className="hero-how" aria-hidden="true">How?</span>
          </button>
          <p className="hero-say">
            {f.free < 0
              ? <>Bills, savings and spending in {name} come to more than {name}'s money. Spend less or move a saving.</>
              : f.lastDay
                ? <>That's the last of <strong>{name}'s money</strong>, for today{aheadNote}.</>
                : <>That's <strong><Money value={f.perDay} /> a day</strong> for the {f.daysLeft} days to {dayShort(f.last)}{aheadNote}.</>}
          </p>
          {f.next && (
            <p className="hero-next">
              <Badge tone="info">{f.next.payday === f.today ? 'Payday today' : `Payday ${dm(f.next.payday)}`}</Badge>
              <span>{monthName(f.next.month)}: <Money value={f.next.free} /> free from {dayShort(f.next.first)}, <Money value={f.next.perDay} /> a day for {f.next.days} days.</span>
            </p>
          )}
          {fresh && <FreshnessLine fresh={fresh} month={f.month} onOpen={() => setSheet('fresh')} />}
        </div>
        <div className="stat-hero-rings">
          <PaceRings time={f.time} money={f.used} tone={tone} drawIn={drawIn} />
          <PaceKey time={f.time} money={f.used} />
        </div>
      </div>
      <dl className="hero-trio">
        {trio.map((t) => (
          <div key={t.label}>
            <dt>{t.label}</dt>
            <dd className="hero-trio-value"><Money value={t.value} /></dd>
            <dd className="hero-trio-sub">{t.sub}</dd>
          </div>
        ))}
      </dl>
      {sheet === 'sum' && <SumSheet f={f} fresh={fresh} label={label} onClose={() => setSheet(null)} />}
      {sheet === 'fresh' && fresh && <FreshnessSheet fresh={fresh} month={f.month} onClose={() => setSheet(null)} />}
    </section>
  );
}

/** The oldest statement behind the figures, or that they're current. Opens each account's detail. */
function FreshnessLine({ fresh, month, onOpen }: { fresh: Freshness; month: string; onOpen: () => void }) {
  const imported = fresh.accounts.filter((a) => a.source === 'import' && a.coversTo);
  const manual = fresh.accounts.filter((a) => a.source === 'manual' && !a.balanceOnly && a.lastEntry);
  let tone: 'ok' | 'warn' | 'plain', text: React.ReactNode;
  if (fresh.oldest) {
    const none = imported.every((a) => a.coversTo! < `${month}-01`);
    if (fresh.behind.length) { tone = 'warn'; text = <>{none ? `No ${monthName(month)} statements yet. ` : ''}Oldest statement: <u>{fresh.oldest.name}, to {dm(fresh.oldest.coversTo!)}</u></>; }
    else { tone = 'ok'; text = <>Statements up to date, the oldest <u>to {dm(fresh.oldest.coversTo!)}</u></>; }
  } else if (manual.length) {
    tone = 'plain';
    text = <>Added by hand, latest <u>{dm(manual.map((a) => a.lastEntry!).sort().at(-1)!)}</u></>;
  } else return null;
  return (
    <button type="button" className="hero-fresh" onClick={onOpen} aria-haspopup="dialog">
      <span className={`fresh-dot fresh-${tone}`} aria-hidden="true" /><span>{text}</span>
    </button>
  );
}

function lines(items: SumLine[], doneWord: string, todoWord: string) {
  return items.map((i) => `${i.name} ${money(i.amount)}${i.date ? `, ${i.done ? doneWord : todoWord} ${dm(i.date)}` : ''}`).join(' · ');
}

/** Everyday spending so far "Northbank to 25 Nov · Cash, by hand, to 28 Nov": what it's counted from. */
export function spendingFrom(fresh: Freshness | null): string {
  if (!fresh) return '';
  return fresh.accounts.filter((a) => ['current', 'cash', 'credit_card'].includes(a.type) && a.source !== 'none' && !a.balanceOnly && (a.coversTo || a.lastEntry))
    .map((a) => a.source === 'import' ? `${a.name} to ${dm(a.coversTo!)}` : `${a.name}, by hand, to ${dm(a.lastEntry!)}`).join(' · ');
}

function SumRows({ s, fresh }: { s: FreeSum; fresh: Freshness | null }) {
  const row = (op: string, label: string, amount: number, detail: React.ReactNode) => (
    <li>
      <span className="sum-op" aria-hidden="true">{op}</span>
      <span className="sum-label">{op === '−' ? <span className="sr-only">minus </span> : null}{label}</span>
      <Money value={amount} className="sum-amt" />
      {detail && <span className="sum-detail">{detail}</span>}
    </li>
  );
  const income = [lines(s.income.items, 'paid', 'expected'), s.income.unplanned > 0 ? `Other money in ${money(s.income.unplanned)}` : ''].filter(Boolean).join(' · ');
  const savingsNote = s.savings.saved > s.savings.planned ? `You've moved ${money(s.savings.saved)}, more than the ${money(s.savings.planned)} planned` : lines(s.savings.items, 'moved', 'due');
  const from = spendingFrom(fresh);
  return <>
    {row('', 'Income counted', s.income.total, income || 'None expected this month')}
    {row('−', 'Bills and subscriptions', s.bills.total, lines(s.bills.items, 'paid', 'due') || 'None this month')}
    {row('−', 'Savings', s.savings.total, savingsNote || 'None this month')}
    {(s.debts.total > 0 || s.debts.items.length > 0) && row('−', 'Debt repayments', s.debts.total, lines(s.debts.items, 'paid', 'due'))}
    {row('−', 'Everyday spending so far', s.everyday, from ? `From ${from}` : 'Nothing yet')}
  </>;
}

function SumSheet({ f, fresh, label, onClose }: { f: FreeToSpend; fresh: Freshness | null; label: string; onClose: () => void }) {
  const name = monthName(f.month);
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  return (
    <Modal title={`${label}: the sum`} onClose={onClose}>
      <p className="muted small sum-intro">{monthLabel(f.month)}, 1–{Number(f.last.slice(8))} {name.slice(0, 3)}: the same month as Transactions, Budgets and Reports.</p>
      <ul className="sum-list">
        <SumRows s={f.sum} fresh={fresh} />
        <li className="sum-total">
          <span className="sum-op" aria-hidden="true">=</span><span className="sum-label">{f.free < 0 ? 'Over' : 'Free to spend'}</span><Money value={Math.abs(f.free)} className="sum-amt" />
        </li>
        {f.free >= 0 && (
          <li className="sum-daily">
            <span className="sum-op" aria-hidden="true">÷</span>
            <span className="sum-label">{days(f.daysLeft)} left in {name}</span>
            <span className="sum-amt"><Money value={f.perDay} />{f.lastDay ? '' : ' a day'}</span>
            <span className="sum-detail">{f.lastDay ? `Today is the last day of ${name}: what you spend today still comes out of ${name}'s money.` : `${dayShort(f.today)} to ${dayShort(f.last)}, counting today.`}</span>
          </li>
        )}
      </ul>
      {f.next && <NextMonth m={f.next} />}
    </Modal>
  );
}

function NextMonth({ m }: { m: MonthFree & { payday: string } }) {
  const s = m.sum;
  return (
    <div className="sum-next">
      <p className="sum-next-head"><strong>Then {monthName(m.month)}</strong><Money value={m.free} /></p>
      <p className="small muted">
        Income {money(s.income.total)} − bills {money(s.bills.total)} − savings {money(s.savings.total)}{s.debts.total ? ` − debts ${money(s.debts.total)}` : ''} − spending {money(s.everyday)},
        over {m.days} days: {money(m.perDay)} a day from {dayShort(m.first)}. Pay from {dayShort(m.payday)} counts here, not in {monthName(m.payday.slice(0, 7))}.
      </p>
    </div>
  );
}

/** Each account: how current it is, and the one thing that brings it up to date. */
function FreshnessSheet({ fresh, month, onClose }: { fresh: Freshness; month: string; onClose: () => void }) {
  const go = (to: string) => { onClose(); navigate(to); };
  const detail = (a: AccountFreshness) => {
    if (a.source === 'import') {
      const none = a.coversTo! < `${month}-01` ? ` · nothing for ${monthName(month)} yet` : '';
      return <>Statement covers to <strong>{dayShort(a.coversTo!)}</strong> · imported {dm(a.importedOn!)}{none}</>;
    }
    if (a.source === 'manual') return a.balanceOnly ? <>Kept by hand · balance last set {dm(a.lastEntry!)}</> : <>Added by hand · latest entry {dm(a.lastEntry!)}</>;
    return <>No statements imported yet</>;
  };
  const action = (a: AccountFreshness) =>
    a.source === 'manual'
      ? a.balanceOnly
        ? <button className="btn btn-sm" onClick={() => go('/accounts')} aria-label={`Update ${a.name}'s balance`}>Update</button>
        : <button className="btn btn-sm" onClick={() => go(`/transactions?accountId=${a.id}`)} aria-label={`Add to ${a.name}`}>Add</button>
      : <button className={`btn btn-sm ${fresh.behind.some((b) => b.id === a.id) ? 'btn-primary' : ''}`} onClick={() => go(`/import?accountId=${a.id}`)} aria-label={`Import a statement for ${a.name}`}>Import</button>;
  return (
    <Modal title="How current these figures are" onClose={onClose}>
      <p className="muted small sum-intro">“Covers to” is the last date on a statement, not the day you imported it.{fresh.behind.length ? ` Spending after that date isn't in your figures yet.` : ''}</p>
      <ul className="fresh-list">
        {fresh.accounts.map((a) => (
          <li key={a.id}>
            <span className="fresh-name">{a.name} <span className="muted small">· {ACCOUNT_TYPE_LABELS[a.type] ?? a.type}</span></span>
            <span className="fresh-detail">{detail(a)}</span>
            <span className="fresh-act">{action(a)}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
