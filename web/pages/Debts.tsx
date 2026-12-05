import React, { useEffect, useState } from 'react';
import { api, qs, type OwedItem } from '../api.ts';
import { addMonths, money, monthLabel, parseAmount, penceToInput, pct, shortDate } from '../format.ts';
import { AccountSelect, Badge, Card, Field, Modal, Money, MoreOptions, Progress, Segmented, StepHeader, StepPane, Stat, useApp, useConfirm, useData, usePageAdd, LoadError } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { LateArrivals } from '../components/LateArrivals.tsx';
import { OutsideRepaymentForm } from '../components/OutsideRepayment.tsx';
import { navigate } from '../router.ts';
import { addDays, addMonthsToDate, nextOnDay } from '../../server/dates.ts';

type DebtType = 'credit_card' | 'pay_in_3' | 'personal_loan' | 'student_loan' | 'bnpl' | 'car_finance' | 'overdraft' | 'personal' | 'other';
type Strategy = 'minimum' | 'snowball' | 'avalanche';
interface Statement { from: string; to: string; current: boolean; purchases: number; refunds: number; interest: number; payments: number; paidForPrevious: number; closing: number }

interface Details {
  debtType: DebtType; originalBalance: number; apr: number; promoApr: number | null; promoEnd: string | null; rateNow: number;
  minType: 'fixed' | 'card'; minFixed: number; minPercent: number; minFloor: number; dueDay: number | null; frequency: string;
  paysInFull: boolean; paymentAccountId: number | null; notes: string | null; paidOff: number; progress: number;
  interestNext: number; minimum: number; nextDue: string | null;
  startDate: string | null; instalments: number | null; provider: string | null; finalDate: string | null; overdue: boolean;
  schedule: { n: number; date: string; amount: number; paid: boolean; outstanding: number }[] | null;
  statementDay: number | null; statementDue: number | null; statements: Statement[] | null;
  creditLimit: number | null; availableCredit: number | null;
  atMinimum: { months: number | null; debtFree: string | null; totalInterest: number; never: boolean } | null;
}
interface DebtItem {
  accountId: number; name: string; colour: string; accountType: string; institution: string | null; owed: number; inCredit: number; group: 'card' | 'bnpl' | 'loan';
  uncounted: { postingId: number; transactionId: number; date: string; description: string; amount: number }[];
  balanceCheck: { confirmedOn: string; confirmedOwed: number; addedSince: number; paidSince: number; countSince: number; countBefore: number };
  details: Details | null; repayments: { id: number; date: string; amount: number; from: string | null }[];
  dueRepayments: { dueDate: string; amount: number }[];
  interestPaidYear: number; repaidYear: number; history: { month: string; owed: number }[]; hasRepayment: boolean;
}
interface DebtList {
  items: DebtItem[];
  totals: { owed: number; minimums: number; statements: number; monthlyCommitment: number; paidOff: number; progress: number | null; interestNext: number; interestPaidYear: number; missingDetails: number };
  history: { month: string; owed: number }[];
}
interface Sim { strategy: Strategy; months: number | null; debtFree: string | null; totalInterest: number; totalPaid: number; order: { id: number; name: string; month: string; months: number }[]; series: { month: string; total: number }[]; shortfall: boolean; never: boolean }
interface Plan { debts: { id: number; name: string; balance: number; apr: number }[]; minimumPayment: number; monthly: number; preferred: Strategy; strategies: Record<Strategy, Sim> }

export const DEBT_LABELS: Record<DebtType, string> = {
  credit_card: 'Credit card', pay_in_3: 'Pay in 3 (Klarna, PayPal…)', personal_loan: 'Personal loan', student_loan: 'Student loan', bnpl: 'Buy now, pay later',
  car_finance: 'Car finance', overdraft: 'Overdraft', personal: 'Money owed to someone', other: 'Other',
};

const aprText = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2)}%`;

export function Debts() {
  const { data, error } = useData<DebtList>(() => api.get('/api/debts'), []);
  const [editing, setEditing] = useState<DebtItem | 'new' | 'new-pay3' | null>(null);
  usePageAdd('Add debt', () => setEditing('new'));
  if (error) return <LoadError title="Couldn't load debts" error={error} />;
  if (!data) return <div className="loading" />;
  const { items, totals } = data;
  const active = items.filter((i) => i.owed > 0 || i.details);
  const cards = items.filter((i) => i.group === 'card');
  const bnpl = active.filter((i) => i.group === 'bnpl');
  const loans = active.filter((i) => i.group === 'loan');
  const owedIn = (list: DebtItem[]) => list.reduce((s, i) => s + i.owed, 0);
  // A card cleared in full each month is spending, not debt (DESIGN.md): only what's carried is red.
  const carried = owedIn(items.filter((i) => !i.details?.paysInFull));

  return (
    <div className="page">
      <DoubledPayments />
      <div className="stats">
        <Stat label="Total owed" value={<Money value={totals.owed} />} tone={carried > 0 ? 'bad' : undefined}
          sub={totals.interestNext > 0 ? `About ${money(totals.interestNext)} interest next month`
            : totals.owed > 0 && carried === 0 ? 'All on cards you clear each month' : 'No interest being charged'} />
        <Stat label="Monthly payments" value={<Money value={totals.monthlyCommitment} />}
          sub={totals.statements > 0 ? `${money(totals.minimums, { compact: true })} minimums + ${money(totals.statements, { compact: true })} cleared in full` : 'Minimum payments due'} />
        <Stat label="Paid off so far" value={<Money value={totals.paidOff} />} sub={totals.progress != null ? `${pct(totals.progress)} of what you borrowed` : 'Add original balances to track this'} />
        <Stat label="Interest in the last year" value={<Money value={totals.interestPaidYear} />} sub="Interest and fees in your transactions" />
      </div>

      {totals.missingDetails > 0 && (
        <div className="banner banner-info" style={{ cursor: 'default' }}>
          <Icon name="info" size={16} />
          <span>Add the APR and payment details for {totals.missingDetails} account{totals.missingDetails === 1 ? '' : 's'} to see payoff dates and interest.</span>
        </div>
      )}


      <DebtSection title="Credit cards" sub={cards.length > 1 ? `${money(owedIn(cards))} on ${cards.length} cards` : undefined}
        empty="Add your credit cards on the Accounts page." items={cards} onEdit={setEditing} />
      <DebtSection title="Pay in 3 and buy now, pay later" sub={bnpl.length > 1 ? `${money(owedIn(bnpl))} left to pay` : undefined}
        action={<button className="btn btn-sm" onClick={() => setEditing('new-pay3')}><Icon name="plus" size={14} /> Add pay in 3</button>}
        empty="Nothing to pay. Track a Klarna, PayPal or Clearpay plan here." items={bnpl} onEdit={setEditing} />
      <DebtSection title="Loans and other debts" sub={loans.length > 1 ? `${money(owedIn(loans))} owed` : undefined}
        empty="No loans. Add a loan, car finance or money you owe someone with Add debt at the top." items={loans} onEdit={setEditing} />

      <OwedToYou />

      <Timeline />
      <PayoffPlanIfUseful hasDebts={items.some((i) => i.details && !i.details.paysInFull && i.owed > 0)} />

      {editing && <DebtForm item={typeof editing === 'string' ? null : editing} startType={editing === 'new-pay3' ? 'pay_in_3' : undefined} onClose={() => setEditing(null)} />}
    </div>
  );
}

function DebtSection({ title, sub, empty, items, onEdit, action }: { title: string; sub?: string; empty: React.ReactNode; items: DebtItem[]; onEdit: (d: DebtItem) => void; action?: React.ReactNode }) {
  return (
    <section className="stack" style={{ gap: 12 }}>
      <div className="section-head"><h2>{title}</h2>{sub && <span className="muted small">{sub}</span>}{action && <><span className="spacer" />{action}</>}</div>
      {items.length === 0
        ? <p className="muted small debt-empty">{empty}</p>
        : <div className="debt-grid">{items.map((d) => d.details?.schedule ? <PayInCard key={d.accountId} d={d} onEdit={() => onEdit(d)} /> : <DebtCard key={d.accountId} d={d} onEdit={() => onEdit(d)} />)}</div>}
    </section>
  );
}

/** A split payment: what's paid, what's next and the full schedule. */
function PayInCard({ d, onEdit }: { d: DebtItem; onEdit: () => void }) {
  const { refresh, toast, meta } = useApp();
  const det = d.details!;
  const sched = det.schedule!;
  const paidCount = sched.filter((s) => s.paid).length;
  const next = sched.find((s) => !s.paid);
  const [linking, setLinking] = useState(false);
  const [outside, setOutside] = useState(false);
  async function addRepayment() {
    try {
      await api.post(`/api/debts/${d.accountId}/repayment`, {});
      toast('Payments added to Bills and income');
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <div className="card card-pad debt">
      <div className="debt-top">
        <span className="acct-colour" style={{ background: d.colour }} />
        <div className="grow">
          <div className="budget-name">{d.name}
            {d.owed === 0 ? <Badge tone="good">Paid off</Badge> : det.overdue ? <Badge tone="bad">Payment late</Badge> : null}
          </div>
          <div className="budget-cats">{det.provider ?? 'Pay in 3'} · {sched.length} {det.frequency === 'monthly' ? 'monthly' : det.frequency === 'fortnightly' ? 'fortnightly' : 'weekly'} payments · started {shortDate(det.startDate!)}</div>
        </div>
        {d.owed === 0 ? <ArchiveButton d={d} /> : <button className="btn btn-sm" onClick={onEdit}><Icon name="edit" size={14} /> Edit</button>}
      </div>
      <div className="budget-figures">
        <span className="budget-left">{money(d.owed)} <span className="muted small" style={{ fontWeight: 500, letterSpacing: 0 }}>left</span></span>
        <span className="muted small">{money(det.paidOff)} paid of {money(det.originalBalance)}</span>
      </div>
      <Progress value={det.paidOff} max={det.originalBalance} tone="good" />
      <dl className="debt-facts">
        <div><dt>Next payment</dt><dd className={det.overdue ? 'tone-bad' : ''}>{next ? <>{money(next.outstanding)} · {relativeShort(next.date, meta.today)}</> : '—'}</dd></div>
        <div><dt>Payments made</dt><dd>{paidCount} of {sched.length}</dd></div>
        <div><dt>Final payment</dt><dd>{det.finalDate ? shortDate(det.finalDate) : '—'}</dd></div>
        <div><dt>Interest</dt><dd>£0.00</dd></div>
      </dl>
      <ol className="instalments">
        {sched.map((s) => (
          <li key={s.n} className={s.paid ? 'paid' : s.date < meta.today ? 'late' : s === next ? 'next' : ''}>
            <span className="inst-mark">{s.paid ? <Icon name="check" size={14} /> : s.n}</span>
            <span className="grow">{shortDate(s.date)}</span>
            <Money value={s.amount} />
          </li>
        ))}
      </ol>
      <div className="budget-foot">
        <span>{d.repayments[0] ? <>Last paid {money(d.repayments[0].amount)} on {shortDate(d.repayments[0].date)}</> : 'Payments show here when you record or import them'}</span>
        <span className="row gap">
          <button className="link-btn" onClick={() => setLinking(true)}>Link a payment</button>
          {d.owed > 0 && <button className="link-btn" onClick={() => setOutside(true)}>Paid another way</button>}
          {!d.hasRepayment && det.paymentAccountId && d.owed > 0 && <button className="link-btn" onClick={addRepayment}>Add to bills</button>}
          <button className="link-btn" onClick={() => navigate(`/transactions${qs({ accountId: d.accountId, month: 'all' })}`)}>Transactions</button>
        </span>
      </div>
      <Uncounted d={d} />
      <BalanceNote d={d} />
      {linking && <LinkPayments d={d} onClose={() => setLinking(false)} />}
      {outside && <OutsideRepaymentForm debt={{ accountId: d.accountId, name: d.name, owed: d.owed }} due={d.dueRepayments} onClose={() => setOutside(false)} />}
    </div>
  );
}

function relativeShort(iso: string, today: string): string {
  const days = Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 0) return `${shortDate(iso)} (late)`;
  return days <= 14 ? `in ${days} days` : shortDate(iso);
}

function DebtCard({ d, onEdit }: { d: DebtItem; onEdit: () => void }) {
  const { refresh, toast } = useApp();
  const [linking, setLinking] = useState(false);
  const [outside, setOutside] = useState(false);
  const det = d.details;
  const max = Math.max(1, ...d.history.map((h) => h.owed));
  const inFull = !!det?.paysInFull;
  // A card cleared each month has no payoff, APR or interest to show, and its statements say what's due.
  const showPaidOff = !!det && det.originalBalance > 0 && !inFull;
  async function addRepayment() {
    try {
      await api.post(`/api/debts/${d.accountId}/repayment`, {});
      toast('Repayment added to Bills and income');
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <div className="card card-pad debt">
      <div className="debt-top">
        <span className="acct-colour" style={{ background: d.colour }} />
        <div className="grow">
          <div className="budget-name">{d.name}
            {det?.paysInFull && <Badge tone="good">Paid in full monthly</Badge>}
            {det?.promoApr != null && det.promoEnd && det.rateNow === det.promoApr && <Badge tone="info">{aprText(det.promoApr)} until {shortDate(det.promoEnd)}</Badge>}
          </div>
          <div className="budget-cats">{det ? DEBT_LABELS[det.debtType] : 'Debt'}{d.institution ? ` · ${d.institution}` : ''}</div>
        </div>
        {d.owed === 0 && d.group !== 'card' ? <ArchiveButton d={d} />
          : <button className="btn btn-sm" onClick={onEdit}>{det ? <><Icon name="edit" size={14} /> Edit</> : <><Icon name="plus" size={14} /> Add details</>}</button>}
      </div>

      <div className="budget-figures">
        <span className="budget-left">{money(d.owed)} <span className="muted small" style={{ fontWeight: 500, letterSpacing: 0 }}>{inFull ? 'on the card' : 'owed'}</span></span>
        {showPaidOff && <span className="muted small">{money(det!.paidOff)} paid off of {money(Math.max(det!.originalBalance, d.owed))}</span>}
      </div>
      {showPaidOff && <Progress value={det!.paidOff} max={Math.max(det!.originalBalance, d.owed)} tone="good" />}

      {det && inFull ? (
        !det.statements && (
          <dl className="debt-facts">
            <div><dt>Statement</dt><dd>{money(det.minimum)}</dd></div>
            <div><dt>Next due</dt><dd>{det.nextDue ? shortDate(det.nextDue) : <button className="link-btn" onClick={onEdit}>Set date</button>}</dd></div>
          </dl>
        )
      ) : det ? (
        <dl className="debt-facts">
          <div><dt>APR</dt><dd>{aprText(det.rateNow)}{det.rateNow !== det.apr && <span className="muted small"> then {aprText(det.apr)}</span>}</dd></div>
          <div><dt>{det.paysInFull ? 'Statement' : 'Minimum'}</dt><dd>{money(det.minimum)}</dd></div>
          <div><dt>Next due</dt><dd>{det.nextDue ? shortDate(det.nextDue) : <button className="link-btn" onClick={onEdit}>Set date</button>}</dd></div>
          <div><dt>Interest next month</dt><dd>{det.paysInFull ? '£0.00' : money(det.interestNext)}</dd></div>
        </dl>
      ) : null}

      {det && !det.paysInFull && det.atMinimum && d.owed > 0 && (
        <p className={`small ${det.atMinimum.never ? 'tone-bad' : 'muted'}`}>
          {det.atMinimum.never
            ? 'At the minimum payment this debt never clears. The payment is less than the interest.'
            : <>Paying the minimum: debt-free in <strong>{monthLabel(det.atMinimum.debtFree!)}</strong> ({det.atMinimum.months} months), costing {money(det.atMinimum.totalInterest)} in interest.</>}
        </p>
      )}

      {det?.statements ? <Statements accountId={d.accountId} list={det.statements} due={det.statementDue} nextDue={det.nextDue} />
        : d.accountType === 'credit_card' && det ? <p className="muted small">Add your statement dates (Edit) to see each statement and its transactions.</p> : null}

      {d.history.length >= 2 ? (
        <div className={`debt-history ${det?.paysInFull ? 'cleared' : ''}`} aria-label="Balance at the end of each month">
          {d.history.map((h) => (
            <span key={h.month} title={`${monthLabel(h.month)}: ${money(h.owed)}`} style={{ height: `${Math.max(2, (h.owed / max) * 36)}px` }} />
          ))}
        </div>
      ) : <p className="muted small">Balance history builds up as you import statements.</p>}

      <div className="budget-foot">
        <span>{d.repayments[0] ? <>Last repayment {money(d.repayments[0].amount)} on {shortDate(d.repayments[0].date)}{d.repaidYear ? ` · ${money(d.repaidYear, { compact: true })} this year` : ''}</> : 'No repayments recorded yet'}</span>
        <span className="row gap">
          <button className="link-btn" onClick={() => setLinking(true)}>Link a payment</button>
          {d.accountType !== 'credit_card' && d.owed > 0 && <button className="link-btn" onClick={() => setOutside(true)}>Paid another way</button>}
          {det && !d.hasRepayment && det.paymentAccountId && d.owed > 0 && <button className="link-btn" onClick={addRepayment}>Add to bills</button>}
          <button className="link-btn" onClick={() => navigate(`/transactions${qs({ accountId: d.accountId, month: 'all' })}`)}>Transactions</button>
        </span>
      </div>
      <Uncounted d={d} />
      <BalanceNote d={d} />
      {linking && <LinkPayments d={d} onClose={() => setLinking(false)} />}
      {outside && <OutsideRepaymentForm debt={{ accountId: d.accountId, name: d.name, owed: d.owed }} due={d.dueRepayments} onClose={() => setOutside(false)} />}
    </div>
  );
}

/**
 * Repayments dated on or before the day you confirmed the balance, added after you confirmed it.
 * The app can't tell whether your figure already allowed for them, so it asks.
 */
function Uncounted({ d }: { d: DebtItem }) {
  return <LateArrivals accountId={d.accountId} name={d.name} isLiability confirmedOn={d.balanceCheck.confirmedOn} items={d.uncounted} />;
}

/** Shows how "owed" is worked out, so it's clear why a purchase did or didn't change it. */
function BalanceNote({ d }: { d: DebtItem }) {
  const { meta } = useApp();
  const b = d.balanceCheck;
  const [open, setOpen] = useState(false);
  return (
    <div className="balance-note small">
      <button className="link-btn small" onClick={() => setOpen(!open)}>{open ? 'Hide breakdown' : 'How is this worked out?'}</button>
      {open && (
        <div className="muted reveal">
          <div className="bn-row"><span>Balance you confirmed on {shortDate(b.confirmedOn)}</span><Money value={b.confirmedOwed} /></div>
          <div className="bn-row"><span>+ Spent on it since ({b.countSince ? `${b.countSince} transaction${b.countSince === 1 ? '' : 's'}` : 'none yet'})</span><Money value={b.addedSince} /></div>
          <div className="bn-row"><span>− Paid off since</span><Money value={b.paidSince} /></div>
          <div className="bn-row strong" style={{ color: 'var(--text)' }}><span>Owed now</span><Money value={d.owed} /></div>
          <p style={{ marginTop: 8 }}>
            Every purchase on {d.name} adds to what you owe and every repayment takes it off.
            {b.countBefore > 0 && <> The {b.countBefore} transaction{b.countBefore === 1 ? '' : 's'} dated on or before {shortDate(b.confirmedOn)} {b.countBefore === 1 ? 'is' : 'are'} already part of the confirmed balance{b.confirmedOn === meta.today ? ' (you set it today), so they don\'t move it again' : ''}.</>}
            If the balance is wrong, update it on the Accounts page with the figure from your app or statement.
          </p>
        </div>
      )}
    </div>
  );
}

interface Candidate { id: number; date: string; description: string; kind: string; amount: number; accountName: string; categoryName: string | null; linkedTo: string | null }

/** Pick payments recorded as spending (or against the wrong debt) and make them repayments of this one. */
function LinkPayments({ d, onClose }: { d: DebtItem; onClose: () => void }) {
  const { refresh, toast } = useApp();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  // Pay-in-3 plans usually include past payments in "Already paid"; other debts usually don't.
  const [takeOff, setTakeOff] = useState(!d.details?.schedule);
  useEffect(() => { const t = setTimeout(() => setQ(search), 150); return () => clearTimeout(t); }, [search]);
  const { data } = useData<Candidate[]>(() => api.get(`/api/debts/${d.accountId}/candidates${qs({ search: q || undefined })}`), [q]);
  const toggle = (id: number) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const confirmed = d.balanceCheck.confirmedOn;
  const early = (data ?? []).filter((c) => picked.has(c.id) && c.date <= confirmed);
  const needsChoice = early.length > 0 && d.accountType !== 'credit_card';
  async function save() {
    try {
      await api.post(`/api/debts/${d.accountId}/link`, { transactionIds: [...picked], takeOff: needsChoice ? takeOff : undefined });
      toast(`Linked ${picked.size} payment${picked.size === 1 ? '' : 's'} to ${d.name}`);
      refresh();
      onClose();
    } catch (e: any) { setError(e.message); }
  }
  return (
    <Modal title={`Link payments to ${d.name}`} onClose={onClose}
      footer={<><span className="muted small">They'll count as repayments, not spending.</span><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={picked.size === 0} onClick={save}>Link {picked.size || ''} payment{picked.size === 1 ? '' : 's'}</button></>}>
      <div className="form">
        <div className="search-field">
          <Icon name="search" size={16} />
          <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search, e.g. paypal or klarna" />
        </div>
        {!data ? <div className="loading" /> : data.length === 0 ? <p className="muted small">No payments found{q ? ` matching "${q}"` : ''}.</p> : (
          <ul className="link-list">
            {data.map((c) => (
              <li key={c.id}>
                <label className="check">
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                  <span className="grow">
                    <span>{c.description}</span>
                    <span className="muted small">{shortDate(c.date)} · {c.accountName} · {c.linkedTo ? `now linked to ${c.linkedTo}` : c.categoryName ?? 'Uncategorised'}</span>
                  </span>
                  <Money value={c.amount} />
                </label>
              </li>
            ))}
          </ul>
        )}
        {needsChoice && (
          <label className="check"><input type="checkbox" checked={takeOff} onChange={(e) => setTakeOff(e.target.checked)} />
            <span><strong>Take {money(early.reduce((t, c) => t + c.amount, 0))} off what I owe</strong><br />
              <span className="muted small">{early.length === 1 ? 'This payment is' : `${early.length} of these are`} from on or before {shortDate(confirmed)}, when you set the amount owed. Untick if that amount already allowed for {early.length === 1 ? 'it' : 'them'}.</span></span>
          </label>
        )}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}

function Statements({ accountId, list, due, nextDue }: { accountId: number; list: Statement[]; due: number | null; nextDue: string | null }) {
  const [open, setOpen] = useState(false);
  const cur = list[0];
  const last = list.find((s) => !s.current);
  const view = (s: Statement) => navigate(`/transactions${qs({ accountId, from: s.from, to: s.to })}`);
  const range = (s: Statement) => `${shortDate(s.from)} – ${shortDate(s.to)}`;
  // Payments made by the last statement's due date pay that statement; anything after counts towards this one.
  const forLast = last ? cur.paidForPrevious : 0;
  const forThis = cur.payments - forLast;
  return (
    <div className="statements">
      <div className="stmt-now">
        {last && (
          <div className="stmt-box">
            <span className="muted small">Last statement · {range(last)}</span>
            <span className="strong"><Money value={last.closing} /></span>
            <span className="small">
              {due != null && due > 0 ? <>{money(due)} to pay{nextDue ? ` by ${shortDate(nextDue)}` : ''}</> : <span className="tone-good">Paid</span>}
              {forLast > 0 && <span className="muted"> · {money(forLast)} paid since it closed</span>}
            </span>
            <button className="link-btn small" onClick={() => view(last)}>View transactions</button>
          </div>
        )}
        <div className="stmt-box">
          <span className="muted small">This statement · {range(cur)}</span>
          <span className="strong"><Money value={cur.purchases - cur.refunds} /> <span className="muted small" style={{ fontWeight: 500 }}>spent so far</span></span>
          <span className="small muted">{forThis > 0 ? `${money(forThis)} paid towards it` : 'No payments yet'}</span>
          <button className="link-btn small" onClick={() => view(cur)}>View transactions</button>
        </div>
      </div>
      <button className="link-btn small" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} past statements</button>
      {open && (
        <table className="stmt-table reveal">
          <thead><tr><th>Statement</th><th>Spent</th><th>Paid in</th><th>Balance</th><th /></tr></thead>
          <tbody>
            {list.filter((s) => !s.current).map((s) => (
              <tr key={s.to}>
                <td>{range(s)}</td>
                <td><Money value={s.purchases - s.refunds + s.interest} /></td>
                <td className="muted">{s.payments ? money(s.payments) : '—'}</td>
                <td><Money value={s.closing} /></td>
                <td><button className="link-btn small" onClick={() => view(s)}>Transactions</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function PayoffPlan({ hasDebts }: { hasDebts: boolean }) {
  const { toast, version } = useApp();
  const [monthly, setMonthly] = useState<string>('');
  const [applied, setApplied] = useState<number | null>(null);
  const { data: plan } = useData<Plan>(() => api.get(`/api/debts/plan${qs({ monthly: applied ?? undefined })}`), [applied]);
  const [strategy, setStrategy] = useState<Strategy>('avalanche');
  useEffect(() => { if (plan) { setStrategy(plan.preferred === 'minimum' ? 'avalanche' : plan.preferred); if (!monthly) setMonthly(penceToInput(plan.monthly)); } }, [plan?.preferred, version]); // eslint-disable-line

  if (!hasDebts) return null;
  if (!plan) return <div className="loading" />;
  const s = plan.strategies;
  const chosen = s[strategy];
  // Paying no more than the minimums: every column would show the same date and interest.
  const sameAsMinimum = !chosen.never && chosen.months === s.minimum.months && chosen.totalInterest === s.minimum.totalInterest;
  const single = plan.debts.length === 1;

  async function apply() {
    const p = parseAmount(monthly);
    if (p === null) return toast('Enter a monthly amount', 'error');
    setApplied(p);
    await api.put('/api/debts/plan', { monthly: p, strategy });
    toast('Plan saved');
  }

  return (
    <Card title="Payoff plan">
      <div className="plan-controls">
        <Field label="Put towards debts each month" hint={`Minimums next month: ${money(plan.minimumPayment)}`}>
          <div className="row gap">
            <div className="amount-field" style={{ width: 160 }}><span>£</span><input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} /></div>
            <button className="btn" onClick={apply}>Update</button>
          </div>
        </Field>
        {!single && <Field label="Strategy">
          <Segmented<Strategy> value={strategy} onChange={(v) => { setStrategy(v); api.put('/api/debts/plan', { strategy: v }); }}
            options={[{ value: 'avalanche', label: 'Avalanche' }, { value: 'snowball', label: 'Snowball' }]} />
        </Field>}
      </div>

      {chosen.shortfall && <p className="form-error">That's less than the minimum payments. Minimums are still paid, so this is the same as minimums only.</p>}

      {sameAsMinimum ? (
        <p className="small" style={{ marginTop: 12 }}>
          {chosen.shortfall ? '' : 'That covers the minimums and no more. '}{single ? '' : <>At the minimums you'll pay <strong>{money(s.minimum.totalInterest)}</strong> in interest and be clear in {s.minimum.months} months. </>}Put in more each month to see how much sooner you'd be debt-free and how much interest you'd save.
        </p>
      ) : <StrategyComparison plan={plan} strategy={strategy} />}
      <p className="muted small" style={{ marginTop: 12 }}>Estimates assume no new spending on these debts, monthly interest at the APR, and rates staying the same. Cards paid in full each month aren't included.</p>
    </Card>
  );
}

const STRATEGY_COLUMNS: { key: Strategy; title: string; note: string }[] = [
  { key: 'minimum', title: 'Minimums only', note: 'What happens if you only ever pay the minimum' },
  { key: 'snowball', title: 'Snowball', note: 'Smallest balance first: quick wins' },
  { key: 'avalanche', title: 'Avalanche', note: 'Highest interest first: cheapest overall' },
];

/** When each way of paying clears the debts and what it costs, the order they clear in, and the total owed over time. */
function StrategyComparison({ plan, strategy }: { plan: Plan; strategy: Strategy }) {
  const s = plan.strategies;
  const chosen = s[strategy];
  const single = plan.debts.length === 1;
  // With one debt, snowball and avalanche are the same plan: show it once, as yours.
  const columns = single
    ? [STRATEGY_COLUMNS[0], { ...STRATEGY_COLUMNS[2], title: 'Your plan', note: `Paying ${money(plan.monthly)} a month` }]
    : STRATEGY_COLUMNS;
  return (
    <>
      <div className="strategy-grid">
        {columns.map((c) => {
          const r = s[c.key];
          const saves = s.minimum.totalInterest - r.totalInterest;
          return (
            <div key={c.key} className={`strategy ${c.key === strategy ? 'on' : ''} ${c.key === 'minimum' ? 'baseline' : ''}`}>
              <p className="strategy-title">{c.title}</p>
              <p className="muted small">{c.note}</p>
              <p className="strategy-date">{r.never ? 'Never' : r.debtFree ? monthLabel(r.debtFree) : '—'}</p>
              <p className="muted small">{r.never ? "Payments don't cover the interest" : `${r.months} months · ${money(r.totalInterest)} interest`}</p>
              {c.key !== 'minimum' && !r.never && saves > 0 && <Badge tone="good">Saves {money(saves)}{s.minimum.months && r.months ? ` and ${s.minimum.months - r.months} months` : ''}</Badge>}
            </div>
          );
        })}
      </div>

      <div className={single ? '' : 'cols-2'} style={{ marginTop: 18 }}>
        {!single && <div>
          <p className="field-label" style={{ marginBottom: 8 }}>Order you'll clear them ({strategy})</p>
          <ol className="payoff-order">
            {chosen.order.map((o) => (
              <li key={o.id}><span className="grow">{o.name}</span><span className="muted small">{monthLabel(o.month)} · {o.months} month{o.months === 1 ? '' : 's'}</span></li>
            ))}
            {chosen.never && <li className="tone-bad small">Some debts never clear at this amount.</li>}
          </ol>
        </div>}
        <div>
          <span className="legend"><i style={{ background: 'var(--text-3)' }} />Minimums {single ? <><i style={{ background: 'var(--good)' }} />Your plan</> : <><i style={{ background: 'var(--accent-line)' }} />Snowball <i style={{ background: 'var(--good)' }} />Avalanche</>}</span>
          <PayoffChart series={[
            { colour: 'var(--text-3)', points: s.minimum.series, dashed: true },
            { colour: 'var(--accent-line)', points: s.snowball.series },
            { colour: 'var(--good)', points: s.avalanche.series },
          ]} />
        </div>
      </div>
    </>
  );
}

function PayoffChart({ series }: { series: { colour: string; points: { month: string; total: number }[]; dashed?: boolean }[] }) {
  // Scale to the planned strategies (not the much longer minimums-only line), with some room after.
  const longest = Math.max(...series.map((s) => s.points.length));
  const planned = Math.max(...series.filter((s) => !s.dashed).map((s) => s.points.length));
  const cap = Math.min(longest, Math.max(12, Math.round(planned * 1.6)));
  const max = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.total)));
  const x = (i: number) => (i / Math.max(1, cap - 1)) * 100;
  const y = (v: number) => 100 - (v / max) * 96;
  const first = series[0].points[0]?.month;
  const lastMonth = series.reduce((a, s) => (s.points.length > a.length ? s.points : a), series[0].points)[Math.min(cap, longest) - 1]?.month;
  return (
    <div className="value-line">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ height: 170 }} role="img" aria-label="Total owed over time by strategy">
        {series.map((s, i) => (
          <path key={i} d={s.points.slice(0, cap).map((p, j) => `${j ? 'L' : 'M'}${x(j)},${y(p.total)}`).join(' ')}
            fill="none" stroke={s.colour} strokeWidth={i === 1 ? 3.5 : 2} strokeOpacity={i === 1 ? 0.7 : 1} strokeDasharray={s.dashed ? '4 3' : undefined} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="bars-labels">
        <span style={{ width: '50%', textAlign: 'left' }}>{first ? monthLabel(first) : ''}</span>
        <span style={{ width: '50%', textAlign: 'right' }}>{lastMonth ? monthLabel(lastMonth) : ''}{longest > cap ? ' (minimums only continues beyond)' : ''}</span>
      </div>
    </div>
  );
}


const PROVIDERS = ['Klarna', 'PayPal', 'Clearpay', 'Monzo Flex', 'Zilch', 'Other'];

function DebtForm({ item, startType, onClose }: { item: DebtItem | null; startType?: DebtType; onClose: () => void }) {
  const { accounts, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const det = item?.details;
  const defaultType: DebtType = item ? (item.accountType === 'credit_card' ? 'credit_card' : item.accountType === 'loan' ? 'personal_loan' : 'other') : 'personal_loan';
  const [name, setName] = useState('');
  const [owed, setOwed] = useState('');
  const { meta } = useApp();
  const [debtType, setDebtType] = useState<DebtType>(det?.debtType ?? startType ?? defaultType);
  const isPay3 = debtType === 'pay_in_3';
  const [provider, setProvider] = useState(det?.provider ?? item?.institution ?? 'Klarna');
  const [instalments, setInstalments] = useState(String(det?.instalments ?? 3));
  const [startDate, setStartDate] = useState(det?.startDate ?? meta.today);
  const [paidSoFar, setPaidSoFar] = useState(det && item ? penceToInput(Math.max(0, det.originalBalance - item.owed)) : '');
  const [dueDate, setDueDate] = useState(det?.nextDue ?? (det?.dueDay ? nextOnDay(meta.today, det.dueDay) : ''));
  const lastStmt = det?.statements?.find((s) => !s.current);
  const [stmtFrom, setStmtFrom] = useState(lastStmt?.from ?? '');
  const [stmtTo, setStmtTo] = useState(lastStmt?.to ?? '');
  const [original, setOriginal] = useState(det ? penceToInput(det.originalBalance) : item ? penceToInput(item.owed) : '');
  const [apr, setApr] = useState(det ? String(det.apr / 100) : '');
  const [hasPromo, setHasPromo] = useState(det?.promoApr != null);
  const [promoApr, setPromoApr] = useState(det?.promoApr != null ? String(det.promoApr / 100) : '0');
  const [promoEnd, setPromoEnd] = useState(det?.promoEnd ?? '');
  const isCard = debtType === 'credit_card';
  const [minType, setMinType] = useState<'fixed' | 'card'>(det?.minType ?? (isCard ? 'card' : 'fixed'));
  const [minFixed, setMinFixed] = useState(det && det.minFixed ? penceToInput(det.minFixed) : '');
  const [minPercent, setMinPercent] = useState(det ? String(det.minPercent / 100) : '1');
  const [minFloor, setMinFloor] = useState(det ? penceToInput(det.minFloor) : '25.00');
  const [frequency, setFrequency] = useState(det?.frequency ?? 'monthly');
  const [paysInFull, setPaysInFull] = useState(det?.paysInFull ?? false);
  const [creditLimit, setCreditLimit] = useState(det?.creditLimit != null ? penceToInput(det.creditLimit) : '');
  const [payFrom, setPayFrom] = useState<number | null>(det?.paymentAccountId ?? accounts.find((a) => a.type === 'current')?.id ?? null);
  const [notes, setNotes] = useState(det?.notes ?? '');
  const [addRepayment, setAddRepayment] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const go = (to: number) => { setError(null); setDir(to > step ? 1 : -1); setStep(to); };

  const bp = (s: string) => { const n = Number(s.replace('%', '')); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (isPay3) {
      const total = parseAmount(original);
      if (!total) return setError('Enter the total you are paying');
      const paid = parseAmount(paidSoFar || '0') ?? 0;
      const body3 = {
        debtType, originalBalance: total, apr: 0, minType: 'fixed', instalments: Number(instalments), startDate, frequency,
        provider: provider === 'Other' ? null : provider, paymentAccountId: payFrom, notes, paidSoFar: paid,
      };
      try {
        if (item) await api.put(`/api/debts/${item.accountId}`, body3);
        else await api.post('/api/debts', { ...body3, name: name || provider, addRepayment: addRepayment && !!payFrom });
        toast(item ? 'Saved' : 'Pay in 3 added');
        refresh();
        onClose();
      } catch (err: any) { setError(err.message); }
      return;
    }
    const body: any = {
      debtType, originalBalance: parseAmount(original) ?? 0, apr: bp(apr || '0'),
      promoApr: hasPromo ? bp(promoApr || '0') : null, promoEnd: hasPromo ? promoEnd || null : null,
      minType: isCard ? minType : 'fixed', minFixed: parseAmount(minFixed) ?? 0, minPercent: bp(minPercent || '0'), minFloor: parseAmount(minFloor) ?? 0,
      dueDay: dueDate ? Number(dueDate.slice(8, 10)) : null, statementDay: isCard && stmtTo ? Number(stmtTo.slice(8, 10)) : null, frequency: minType === 'fixed' || !isCard ? frequency : 'monthly',
      paysInFull: isCard && paysInFull, paymentAccountId: payFrom, notes,
      creditLimit: isCard && creditLimit.trim() ? parseAmount(creditLimit) : null,
    };
    if (isCard && creditLimit.trim() && body.creditLimit == null) return setError('Credit limit should be an amount, e.g. 4000');
    if ([body.apr, body.minPercent].some((v) => Number.isNaN(v))) return setError('Rates should be numbers, e.g. 24.9');
    try {
      if (item) await api.put(`/api/debts/${item.accountId}`, body);
      else {
        const o = parseAmount(owed);
        if (o === null) return setError('Enter how much you owe');
        await api.post('/api/debts', { ...body, name, owed: o, originalBalance: parseAmount(original) ?? o, addRepayment: addRepayment && !!payFrom });
      }
      toast(item ? 'Saved' : 'Debt added');
      refresh();
      onClose();
    } catch (err: any) { setError(err.message); }
  }

  async function remove() {
    if (!item) return;
    if (!(await confirm(`Remove the debt details for ${item.name}? The account and its transactions stay.`))) return;
    await api.del(`/api/debts/${item.accountId}`);
    toast('Details removed');
    refresh();
    onClose();
  }

  const pay3Props = { item, name, setName, provider, setProvider, original, setOriginal, instalments, setInstalments, startDate, setStartDate, frequency, setFrequency, paidSoFar, setPaidSoFar, today: meta.today };
  const debtWhat = <>
        <div className="grid-2">
          {!item && <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Car loan" /></Field>}
          <Field label="Type">
            <select value={debtType} onChange={(e) => { const t = e.target.value as DebtType; setDebtType(t); setMinType(t === 'credit_card' ? 'card' : 'fixed'); if (t === 'pay_in_3') setFrequency('monthly'); }}>
              {(Object.keys(DEBT_LABELS) as DebtType[]).map((t) => <option key={t} value={t}>{DEBT_LABELS[t]}</option>)}
            </select>
          </Field>
          {!item && <Field label="Owed now"><div className="amount-field"><span>£</span><input inputMode="decimal" value={owed} onChange={(e) => setOwed(e.target.value)} placeholder="4500.00" /></div></Field>}
          {!(isCard && paysInFull) && <Field label="APR"><div className="amount-field"><input inputMode="decimal" value={apr} onChange={(e) => setApr(e.target.value)} placeholder="24.9" /><span>%</span></div></Field>}
        </div>
        {isCard && (
          <label className="check"><input type="checkbox" checked={paysInFull} onChange={(e) => setPaysInFull(e.target.checked)} />
            <span>I pay the full balance every month<br /><span className="muted small">No interest, and it's left out of payoff plans.</span></span></label>
        )}
  </>;
  const debtPay = <>
        {!(isCard && paysInFull) && (isCard ? (
          <>
            <Field label="Minimum payment">
              <Segmented value={minType} onChange={setMinType} options={[{ value: 'card', label: '% of balance + interest' }, { value: 'fixed', label: 'Fixed amount' }]} />
            </Field>
            {minType === 'card' ? (
              <div className="grid-2">
                <Field label="Percent of balance"><div className="amount-field"><input inputMode="decimal" value={minPercent} onChange={(e) => setMinPercent(e.target.value)} /><span>%</span></div></Field>
                <Field label="Or at least"><div className="amount-field"><span>£</span><input inputMode="decimal" value={minFloor} onChange={(e) => setMinFloor(e.target.value)} /></div></Field>
              </div>
            ) : (
              <Field label="Monthly payment"><div className="amount-field"><span>£</span><input inputMode="decimal" value={minFixed} onChange={(e) => setMinFixed(e.target.value)} /></div></Field>
            )}
          </>
        ) : (
          <div className="grid-2">
            <Field label="Payment" hint={debtType === 'student_loan' ? 'Your monthly payslip deduction, or £0 to track only the balance.' : undefined}><div className="amount-field"><span>£</span><input inputMode="decimal" value={minFixed} onChange={(e) => setMinFixed(e.target.value)} placeholder="250.00" /></div></Field>
            <Field label="Every">
              <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="monthly">Month</option><option value="four_weekly">4 weeks</option><option value="fortnightly">2 weeks</option><option value="weekly">Week</option>
              </select>
            </Field>
          </div>
        ))}
        <div className="grid-2">
          <Field label={isCard ? 'Next payment due' : 'Next payment date'} hint="Repeats on that day each month.">
            <div className="row gap" style={{ flexWrap: 'nowrap' }}>
              <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              {dueDate && <button type="button" className="link-btn" onClick={() => setDueDate('')}>Clear</button>}
            </div>
          </Field>
          <Field label="Paid from"><AccountSelect value={payFrom} onChange={setPayFrom} filter={(a) => !a.isLiability} /></Field>
        </div>
        {!item && payFrom && <label className="check"><input type="checkbox" checked={addRepayment} onChange={(e) => setAddRepayment(e.target.checked)} /><span>Add the repayment to Bills and income</span></label>}
  </>;
  const debtExtras = <>
          <Field label="Original balance" hint="What you borrowed, to show progress. Blank uses what you owe now.">
            <div className="amount-field"><span>£</span><input inputMode="decimal" value={original} onChange={(e) => setOriginal(e.target.value)} placeholder="6000.00" /></div>
          </Field>
          {!(isCard && paysInFull) && <>
            <label className="check"><input type="checkbox" checked={hasPromo} onChange={(e) => setHasPromo(e.target.checked)} /><span>Promotional rate, such as a 0% balance transfer</span></label>
            {hasPromo && (
              <div className="grid-2">
                <Field label="Promo rate"><div className="amount-field"><input inputMode="decimal" value={promoApr} onChange={(e) => setPromoApr(e.target.value)} /><span>%</span></div></Field>
                <Field label="Until"><input type="date" value={promoEnd} onChange={(e) => setPromoEnd(e.target.value)} /></Field>
              </div>
            )}
          </>}
          {isCard && (
            <Field label="Credit limit" hint="Lets Can I afford it? check a purchase fits on the card.">
              <div className="amount-field"><span>£</span><input inputMode="decimal" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} placeholder="4000.00" /></div>
            </Field>
          )}
          {isCard && (
            <Field label="Latest statement" hint="Each statement runs to the same day every month.">
              <div className="row gap">
                <input type="date" aria-label="Statement from" value={stmtFrom} style={{ maxWidth: 180 }}
                  onChange={(e) => { setStmtFrom(e.target.value); if (e.target.value) setStmtTo(addDays(addMonthsToDate(e.target.value, 1), -1)); }} />
                <span className="muted small">to</span>
                <input type="date" aria-label="Statement to" value={stmtTo} style={{ maxWidth: 180 }}
                  onChange={(e) => { setStmtTo(e.target.value); if (e.target.value) setStmtFrom(addDays(addMonthsToDate(e.target.value, -1), 1)); }} />
                {stmtTo && <button type="button" className="link-btn" onClick={() => { setStmtFrom(''); setStmtTo(''); }}>Clear</button>}
              </div>
            </Field>
          )}
          <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Balance transfer fee 3%" /></Field>
  </>;
  const pay3What = <PayInFields {...pay3Props} part="what" />;
  const pay3When = <>
          <PayInFields {...pay3Props} part="when" />
          <Field label="Paid from"><AccountSelect value={payFrom} onChange={setPayFrom} filter={(a) => !a.isLiability} /></Field>
          {!item && payFrom && <label className="check"><input type="checkbox" checked={addRepayment} onChange={(e) => setAddRepayment(e.target.checked)} /><span>Add the repayment to Bills and income</span></label>}
          <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
  </>;

  // Adding a new debt goes in steps; editing one is a single screen.
  const stepped = !item;
  const screens = isPay3 ? [pay3What, pay3When] : [debtWhat, debtPay, debtExtras];
  const titles = isPay3 ? ['What it is', 'Payments'] : ['The debt', 'Repayments', 'Extras (optional)'];
  const lastRequired = 1;
  function submit(e: React.FormEvent) {
    if (stepped && step < lastRequired) {
      e.preventDefault();
      setError(null);
      if (isPay3 ? !parseAmount(original) : parseAmount(owed) === null) return setError(isPay3 ? 'Enter the total you are paying' : 'Enter how much you owe');
      return go(step + 1);
    }
    return save(e);
  }

  return (
    <Modal title={item ? `${item.name}: ${isPay3 ? 'pay in 3' : 'debt details'}` : isPay3 ? 'Add pay in 3' : 'Add a debt'} onClose={onClose}
      footer={<>
        {item && det && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Remove details</button>}
        {stepped && step > 0 && <button type="button" className="btn" onClick={() => go(step - 1)}>Back</button>}
        <span className="spacer" />
        {(!stepped || step === 0) && <button type="button" className="btn" onClick={onClose}>Cancel</button>}
        {stepped && step === 1 && !isPay3 && <button type="button" className="btn" onClick={() => go(2)}>Add extras</button>}
        <button type="submit" form="debt-form" className="btn btn-primary">{stepped && step < lastRequired ? 'Next' : 'Save'}</button>
      </>}>
      <form id="debt-form" className="form" onSubmit={submit}>
        {stepped ? <>
          <StepHeader step={Math.min(step, titles.length - 1)} titles={titles} />
          <StepPane key={step} dir={dir}>{screens[Math.min(step, screens.length - 1)]}</StepPane>
        </> : isPay3 ? <>{pay3What}{pay3When}</> : <>
          {debtWhat}
          {debtPay}
          <MoreOptions open={!!item && (!!det?.notes || det?.promoApr != null || (isCard && (det?.creditLimit != null || !!lastStmt)) || (!!item && !!det && det.originalBalance !== item.owed))}>{debtExtras}</MoreOptions>
        </>}
        {error && <p className="form-error">{error}</p>}
      </form>
      {confirmNode}
    </Modal>
  );
}

function PayInFields(p: {
  item: DebtItem | null; today: string;
  name: string; setName: (v: string) => void; provider: string; setProvider: (v: string) => void;
  original: string; setOriginal: (v: string) => void; instalments: string; setInstalments: (v: string) => void;
  startDate: string; setStartDate: (v: string) => void; frequency: string; setFrequency: (v: string) => void;
  paidSoFar: string; setPaidSoFar: (v: string) => void;
  /** Which half to show: what it is, or when it's paid. */
  part: 'what' | 'when';
}) {
  const total = parseAmount(p.original) ?? 0;
  const n = Math.max(2, Math.min(60, Number(p.instalments) || 3));
  const base = Math.floor(total / n);
  const amounts = Array.from({ length: n }, (_, i) => (i === 0 ? total - base * (n - 1) : base));
  const dates = amounts.map((_, i) => stepDate(p.startDate || p.today, p.frequency, i));
  const paid = parseAmount(p.paidSoFar || '0') ?? 0;
  // Quick fill: everything due up to today counts as paid.
  const dueByToday = amounts.reduce((s, a, i) => s + (dates[i] <= p.today ? a : 0), 0);
  let left = paid;
  if (p.part === 'what') return (
      <div className="grid-2">
        {!p.item && <Field label="What's it for?"><input value={p.name} onChange={(e) => p.setName(e.target.value)} placeholder="Currys TV on Klarna" /></Field>}
        <Field label="Provider">
          <select value={p.provider} onChange={(e) => p.setProvider(e.target.value)}>{PROVIDERS.map((x) => <option key={x}>{x}</option>)}</select>
        </Field>
        <Field label="Total amount"><div className="amount-field"><span>£</span><input inputMode="decimal" value={p.original} onChange={(e) => p.setOriginal(e.target.value)} placeholder="450.00" /></div></Field>
        <Field label="Number of payments"><input type="number" min={2} max={60} value={p.instalments} onChange={(e) => p.setInstalments(e.target.value)} /></Field>
      </div>
  );
  return (
    <>
      <div className="grid-2">
        <Field label="First payment (date started)"><input type="date" value={p.startDate} onChange={(e) => p.setStartDate(e.target.value)} /></Field>
        <Field label="Then every">
          <select value={p.frequency} onChange={(e) => p.setFrequency(e.target.value)}>
            <option value="monthly">Month</option><option value="fortnightly">2 weeks</option><option value="weekly">Week</option>
          </select>
        </Field>
      </div>
      <Field label="Already paid" hint={total > 0 ? `${money(Math.max(0, total - paid))} left to pay` : undefined}>
        <div className="row gap">
          <div className="amount-field" style={{ maxWidth: 200 }}><span>£</span><input inputMode="decimal" value={p.paidSoFar} onChange={(e) => p.setPaidSoFar(e.target.value)} placeholder="0.00" /></div>
          {total > 0 && dueByToday > 0 && <button type="button" className="link-btn" onClick={() => p.setPaidSoFar(penceToInput(dueByToday))}>Everything due so far ({money(dueByToday)})</button>}
        </div>
      </Field>
      {total > 0 && (
        <div className="schedule-box">
          <p className="small strong" style={{ marginBottom: 8 }}>Schedule · interest-free</p>
          <ol className="instalments compact">
            {amounts.map((a, i) => {
              const covered = Math.min(a, Math.max(0, left)); left -= covered;
              return (
                <li key={i} className={covered >= a ? 'paid' : ''}>
                  <span className="inst-mark">{covered >= a ? <Icon name="check" size={14} /> : i + 1}</span>
                  <span className="grow">{shortDate(dates[i])}</span>
                  <span className="money">{money(a)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </>
  );
}

function stepDate(start: string, freq: string, i: number): string {
  return freq === 'monthly' ? addMonthsToDate(start, i) : addDays(start, i * (freq === 'fortnightly' ? 14 : 7));
}


/** Paid off: move it out of the way. It stays in Accounts → Archived with its history. */
function ArchiveButton({ d }: { d: DebtItem }) {
  const { refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  async function go() {
    if (!(await confirm(`Archive ${d.name}? It's paid off, so it moves to the Archived list in Accounts with its history, and its repayments stop showing on Bills and income.`, { label: 'Archive' }))) return;
    try {
      await api.post(`/api/debts/${d.accountId}/archive`, {});
      toast(`${d.name} archived`);
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return <><button className="btn btn-sm" onClick={go}><Icon name="archive" size={14} /> Archive</button>{confirmNode}</>;
}

interface TimelineData {
  debts: { accountId: number; name: string; colour: string; group: string; owed: number; apr: number | null; source: 'bills' | 'schedule' | 'minimum' | 'none'; payments: { date: string; amount: number }[]; finalDate: string | null; unscheduled: number }[];
  byMonth: { month: string; total: number }[];
  debtFree: string | null; scheduledEnd: string | null; monthlyNow: number; unscheduled: string[]; interestBearing: boolean;
}

/** When each debt is cleared, from what's actually scheduled, and what that frees up. */
function Timeline() {
  const { data } = useData<TimelineData>(() => api.get('/api/debts/timeline'), []);
  if (!data || data.debts.length === 0) return null;
  const max = Math.max(1, ...data.byMonth.map((m) => m.total));
  const after = data.debtFree ? addMonths(data.debtFree.slice(0, 7), 1) : null;
  return (
    <Card title="When you'll be debt-free" action={<span className="muted small">Loans, pay in 3 and money owed. Cards you clear in full each month aren't included.</span>}>
      <div className="tl-head">
        <div>
          <span className="muted small">{data.debtFree ? 'Debt-free after' : 'Last scheduled payment'}</span>
          <strong className="tl-date">{data.debtFree || data.scheduledEnd ? shortDate((data.debtFree ?? data.scheduledEnd)!) : 'Not scheduled yet'}</strong>
          {after && data.monthlyNow > 0 && <span className="small">From {monthLabel(after)}, <Money value={data.monthlyNow} className="strong amt-saved" /> a month is free for savings</span>}
          {data.unscheduled.length > 0 && <span className="small tone-warn">{data.unscheduled.join(', ')} {data.unscheduled.length === 1 ? 'has' : 'have'} no repayments set. Add them on Bills and income, or give a monthly payment in Edit.</span>}
        </div>
        <LeftToPay byMonth={data.byMonth} end={data.debtFree ?? data.scheduledEnd} owed={data.debts.reduce((t, d) => t + d.owed, 0)} />
      </div>
      {/* With one fully scheduled debt, its row would only repeat the card above and the date on the left. */}
      {!(data.debts.length === 1 && data.debts[0].finalDate) && <ul className="tl-list">
        {data.debts.map((d) => (
          <li key={d.accountId}>
            <span className="dot dot-debt" style={{ background: d.colour }} />
            <span className="grow"><strong>{d.name}</strong>
              <span className="muted small"> · <Money value={d.owed} /> left · {d.payments.length} payment{d.payments.length === 1 ? '' : 's'}{d.payments.length ? ` (next ${money(d.payments[0].amount)} on ${shortDate(d.payments[0].date)})` : ''}</span>
            </span>
            {d.finalDate
              ? <span className="small">Cleared <strong>{shortDate(d.finalDate)}</strong></span>
              : <Badge tone="warn">{d.unscheduled ? `${money(d.unscheduled)} not scheduled` : 'No payments set'}</Badge>}
          </li>
        ))}
      </ul>}
    </Card>
  );
}

/** What's still to pay at the start of each month, falling to nothing on the day you're debt-free. */
function LeftToPay({ byMonth, end, owed }: { byMonth: { month: string; total: number }[]; end: string | null; owed: number }) {
  if (byMonth.length === 0) return null;
  let left = byMonth.reduce((t, m) => t + m.total, 0);
  const points = byMonth.map((m) => { const p = { month: m.month, left }; left -= m.total; return p; });
  points.push({ month: addMonths(byMonth[byMonth.length - 1].month, 1), left: 0 });
  const W = 600, H = 120, top = 8, bottom = 22;
  const max = Math.max(1, points[0].left);
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => top + (1 - v / max) * (H - top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.left).toFixed(1)}`).join(' ');
  const area = `${line} L${W} ${H - bottom} L0 ${H - bottom} Z`;
  // Label the start, each January, and the end, so the years are never ambiguous.
  const gap = Math.max(2, Math.round(points.length * 0.12)); // keep labels apart
  const ticks = points.map((p, i) => ({ i, p })).filter(({ i, p }) => i === 0 || i === points.length - 1 || (p.month.endsWith('-01') && i >= gap && i <= points.length - 1 - gap));
  const label = `What's left to pay falls from ${money(points[0].left)} now to nothing${end ? ` by ${monthLabel(end.slice(0, 7))}` : ''}`;
  return (
    <figure className="left-to-pay" role="img" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <path d={area} className="ltp-area" />
        <path d={line} className="ltp-line" vectorEffect="non-scaling-stroke" />
        <circle cx={x(points.length - 1)} cy={y(0)} r="4" className="ltp-end" />
      </svg>
      <div className="ltp-ticks" aria-hidden="true">
        {ticks.map(({ i, p }) => (
          <span key={p.month} style={{ left: `${(x(i) / W) * 100}%` }} className={i === 0 ? 'first' : i === points.length - 1 ? 'last' : ''}>
            {i === points.length - 1 ? 'Debt-free' : monthLabel(p.month, true)} {i === points.length - 1 ? '' : p.month.slice(0, 4)}
          </span>
        ))}
      </div>
      {/* Only worth saying when interest makes it more than what's owed today (shown on the cards above). */}
      {Math.abs(points[0].left - owed) >= 100 && <figcaption className="muted small">Left to pay, including interest: <Money value={points[0].left} /> now</figcaption>}
    </figure>
  );
}

/** Snowball/avalanche only helps when something charges interest; otherwise it's tucked away. */
function PayoffPlanIfUseful({ hasDebts }: { hasDebts: boolean }) {
  const { data } = useData<TimelineData>(() => api.get('/api/debts/timeline'), []);
  const [show, setShow] = useState(false);
  if (!data) return null;
  if (data.interestBearing) return <PayoffPlan hasDebts={hasDebts} />;
  if (!hasDebts) return null; // only cards cleared each month: there's no order to pay them in
  return (
    <div>
      <button className="link-btn small" onClick={() => setShow(!show)}>{show ? 'Hide payoff plan' : 'Show payoff plan (snowball and avalanche)'}</button>
      {!show && <p className="muted small">None of your debts charge interest, so the order you pay them in doesn't change the cost.</p>}
      {show && <PayoffPlan hasDebts={hasDebts} />}
    </div>
  );
}

interface Doubled { keepId: number; dropId: number; amount: number; bankAccount: string; bankDate: string; bankDescription: string; filedTo: string; paidTo: string; cardDate: string; guessedFrom: string }

/** Card payments recorded twice (once from the bank statement, once from the card's): Coil finds them, you confirm. */
/** People who owe you their share of something you paid for, oldest first. */
function OwedToYou() {
  const { toast, refresh } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const { data, reload } = useData<{ items: OwedItem[] }>(() => api.get('/api/owed'), []);
  const [paying, setPaying] = useState<OwedItem | null>(null);
  if (!data?.items.length) return null;
  const items = data.items;
  const total = items.reduce((s, o) => s + o.remaining, 0);
  async function forget(o: OwedItem) {
    if (!(await confirm(`Stop waiting for ${o.name}'s ${money(o.remaining)}? It stays counted as your spending on ${o.description}.`, { label: 'Forget it' }))) return;
    try {
      await api.post(`/api/owed/${o.id}/forgive`, {});
      toast(`Stopped waiting for ${o.name}`);
      reload(); refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title="Owed to you" action={items.length > 1 ? <span className="muted small">{money(total)} from {new Set(items.map((o) => o.name.toLowerCase())).size} {new Set(items.map((o) => o.name.toLowerCase())).size === 1 ? 'person' : 'people'}</span> : undefined}>
      <p className="muted small">Shares of things you paid for. Your spending comes down when they pay you back.</p>
      <ul className="owed-list">
        {items.map((o) => (
          <li key={o.id}>
            <span className="owed-text">
              <strong>{o.name}</strong> owes <strong>{money(o.remaining)}</strong>
              <span className="muted small"> for {o.description}, {shortDate(o.date)}{o.paid > 0 ? ` (paid ${money(o.paid)} of ${money(o.amount)})` : ''}</span>
            </span>
            <button className="btn btn-sm" onClick={() => setPaying(o)}>Paid back</button>
            <button className="btn btn-sm btn-ghost" onClick={() => forget(o)}>Forget it</button>
          </li>
        ))}
      </ul>
      {paying && <PaidBack o={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); reload(); refresh(); }} />}
      {confirmNode}
    </Card>
  );
}

/** Pick the money in that was their pay-back. */
function PaidBack({ o, onClose, onDone }: { o: OwedItem; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const { data, error } = useData<{ items: { id: number; date: string; description: string; amount: number; accountName: string; likely: boolean }[] }>(
    () => api.get(`/api/owed/${o.id}/payments-in`), [o.id]);
  const [busy, setBusy] = useState(false);
  async function link(transactionId: number) {
    setBusy(true);
    try {
      await api.post(`/api/owed/${o.id}/link`, { transactionId });
      toast(`Linked ${o.name}'s pay-back`);
      onDone();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  }
  return (
    <Modal title={`${o.name} paid you back`} onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button></>}>
      <p className="muted small">Choose the payment that came in from {o.name}. It comes off what you spent on {o.description}, in {monthLabel(o.date.slice(0, 7))}.</p>
      {error ? <p className="form-error">{error}</p>
        : !data ? <div className="loading" />
        : !data.items.length ? <p className="muted">No money in since {shortDate(o.date)} of {money(o.remaining)} or less. Once it reaches your account and you import it, it'll show here (or be suggested on import).</p>
        : (
          <ul className="owed-pick">
            {data.items.map((t) => (
              <li key={t.id}>
                <button type="button" className="owed-pick-row" disabled={busy} onClick={() => link(t.id)}>
                  <span><span className="owed-pick-desc">{t.description}</span><span className="muted small">{shortDate(t.date)} · {t.accountName}</span></span>
                  {t.likely && <Badge tone="info">Has their name</Badge>}
                  <span className="tone-good">{money(t.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </Modal>
  );
}

function DoubledPayments() {
  const { toast, refresh } = useApp();
  const { data, reload } = useData<Doubled[]>(() => api.get('/api/card-payments/doubled'), []);
  const [busy, setBusy] = useState(false);
  if (!data?.length) return null;
  async function fix(list: Doubled[]) {
    setBusy(true);
    try {
      for (const d of list) await api.post('/api/card-payments/merge', { keepId: d.keepId, dropId: d.dropId });
      toast(list.length === 1 ? 'Payment sorted out' : `${list.length} payments sorted out`);
      reload(); refresh();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  }
  return (
    <Card title={`${data.length} card payment${data.length === 1 ? '' : 's'} recorded twice`} className="doubled"
      action={data.length > 1 ? <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => fix(data)}>Fix all {data.length}</button> : undefined}>
      <p className="muted small">Each was recorded once from your bank statement and again from the card's statement. Fixing keeps your bank's payment, files it to the card whose statement shows it, and removes the copy.</p>
      <ul className="doubled-list">
        {data.map((d) => (
          <li key={d.keepId}>
            <span>
              <strong>{money(d.amount)}</strong> from {d.bankAccount} on {shortDate(d.bankDate)}
              {d.filedTo !== d.paidTo
                ? <> is filed to <strong>{d.filedTo}</strong>, but {d.paidTo}'s statement shows it ({shortDate(d.cardDate)}).</>
                : <>, and again on {d.paidTo}'s statement as if from {d.guessedFrom}.</>}
            </span>
            <button className="btn btn-sm" disabled={busy} onClick={() => fix([d])}>Fix</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
