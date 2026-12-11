import React, { useState } from 'react';
import { api, qs, type Account, type IsaAllowance, type ValuationPoint } from '../api.ts';
import { ACCOUNT_TYPE_LABELS, money, parseAmount, penceToInput, shortDate, timeAgo, pct } from '../format.ts';
import { Card, Field, Modal, Money, useApp, useConfirm, Stat, Badge, Progress, Segmented, useData, usePageAdd } from '../components/ui.tsx';
import { ValueLine } from '../components/charts.tsx';
import { Icon } from '../components/Icon.tsx';
import { navigate } from '../router.ts';
import { useT212 } from '../components/T212.tsx';
import { LateArrivals, type LateItem } from '../components/LateArrivals.tsx';

const COLOURS = ['#006a4d', '#11b67a', '#2e77bb', '#5a9bd5', '#117aca', '#7433ff', '#e11d48', '#f97316', '#eab308', '#0ea5e9', '#14b8a6', '#64748b'];

export function Accounts() {
  const { accounts } = useApp();
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  usePageAdd('Add account', () => setEditing('new'));
  const [investing, setInvesting] = useState<Account | null>(null);
  const { data: checkins, reload: reloadCheckins } = useData<Checkin[]>(() => api.get('/api/accounts/checkins'), []);
  const due = (id: number) => checkins?.find((c) => c.id === id);
  const top = accounts.filter((a) => a.parentId === null);
  const children = (id: number) => accounts.filter((a) => a.parentId === id);
  const assets = accounts.filter((a) => !a.isLiability).reduce((s, a) => s + a.balance, 0);
  const debts = accounts.filter((a) => a.isLiability).reduce((s, a) => s + a.balance, 0);

  const groups = [
    { title: 'Everyday', items: top.filter((a) => a.type === 'current' || a.type === 'cash') },
    { title: 'Savings', items: top.filter((a) => a.type === 'savings' || a.type === 'pot' || a.type === 'other_asset') },
    { title: 'Investments', items: top.filter((a) => a.type === 'investment') },
    { title: 'Credit cards and loans', items: top.filter((a) => a.isLiability) },
  ];

  return (
    <div className="page">
      <div className="stats stats-lead">
        <Stat label="Net worth" value={<Money value={assets + debts} />} sub="What you have, less what you owe" />
        <Stat label="What you have" value={<Money value={assets} />} />
        <Stat label="What you owe" value={<Money value={-debts} />} tone={debts < 0 ? 'bad' : undefined} />
      </div>

      <LateOnAccounts />

      {groups.map((g) => g.items.length > 0 && (
        <Card key={g.title} title={g.title} pad={false}>
          <ul className="acct-list">
            {g.items.map((a) => (
              <React.Fragment key={a.id}>
                <AccountRow a={a} onEdit={() => setEditing(a)} onInvest={a.type === 'investment' ? () => setInvesting(a) : undefined} checkin={due(a.id)} onChecked={reloadCheckins} />
                {children(a.id).map((c) => <AccountRow key={c.id} a={c} child onEdit={() => setEditing(c)} checkin={due(c.id)} onChecked={reloadCheckins} />)}
              </React.Fragment>
            ))}
          </ul>
        </Card>
      ))}

      <Allowances />

      <ArchivedAccounts />

      <p className="muted small center">Coil works out each balance from one you confirm on a date, plus every transaction before or after it. Importing a CSV with a balance column keeps it up to date.</p>

      {editing && <AccountForm account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {investing && <InvestmentModal account={accounts.find((a) => a.id === investing.id) ?? investing} onClose={() => setInvesting(null)} />}
    </div>
  );
}

function AccountRow({ a, child, onEdit, onInvest, checkin, onChecked }: { a: Account; child?: boolean; onEdit: () => void; onInvest?: () => void; checkin?: Checkin; onChecked?: () => void }) {
  if (a.type === 'investment') {
    return (
      <li className="acct">
        <span className="acct-colour" style={{ background: a.colour }} />
        <button className="acct-main" onClick={onInvest}>
          <span className="acct-name">{a.name} {a.wrapper === 'isa' && <span className="tag">ISA</span>}</span>
          <span className="acct-meta">
            {a.contributed != null && <>Money put in {money(a.contributed)} · </>}
            {a.syncProvider === 'trading212'
              ? a.syncError ? <span className="tone-bad">Sync problem: {a.syncError}</span> : a.lastSyncedAt ? <>Synced with Trading 212 {timeAgo(a.lastSyncedAt)}</> : 'Not synced yet'
              : a.valuationDate ? <>Valued {shortDate(a.valuationDate)}</> : 'No valuation yet'}
          </span>
        </button>
        <span className="acct-balance">
          <Money value={a.balance} />
          {a.growth != null && <span className={`small ${a.growth >= 0 ? 'tone-good' : 'tone-bad'}`}>{money(a.growth, { sign: true })}{a.contributed ? ` (${pct(a.growth / a.contributed, 1)})` : ''}</span>}
        </span>
        <button className="icon-btn" onClick={onEdit} aria-label={`Edit ${a.name}`}><Icon name="edit" size={16} /></button>
      </li>
    );
  }
  return (
    <li className={`acct ${child ? 'acct-child' : ''} ${checkin ? 'acct-due' : ''}`}>
      <span className="acct-colour" style={{ background: a.colour }} />
      <button className="acct-main" onClick={() => navigate(`/transactions${qs({ accountId: a.id })}`)}>
        <span className="acct-name">{a.name}</span>
        <span className="acct-meta">
          {ACCOUNT_TYPE_LABELS[a.type]}{a.institution ? ` · ${a.institution}` : ''} · {a.transactionCount} transactions
          {a.anchorDate && !checkin && <> · balance confirmed {shortDate(a.anchorDate)}</>}
        </span>
      </button>
      <span className="acct-balance">
        {a.isLiability ? (
          a.balance < 0 ? <><Money value={-a.balance} /><span className="muted small">owed</span></> : a.balance === 0 ? <Badge tone="good">Paid off</Badge> : <><Money value={a.balance} /><span className="muted small">in credit</span></>
        ) : <Money value={a.balance} className={a.balance < 0 ? 'tone-bad' : ''} />}
      </span>
      <button className="icon-btn" onClick={onEdit} aria-label={`Edit ${a.name}`}><Icon name="edit" size={16} /></button>
      {checkin && <CheckinBar a={a} c={checkin} onDone={() => onChecked?.()} />}
    </li>
  );
}

interface Checkin { id: number; name: string; confirmedOn: string; days: number; balance: number; isLiability: boolean }

/**
 * Asked once a balance hasn't been checked against the bank for a month: it matches, it's different
 * (type what the bank shows), or ask again in a week.
 */
function CheckinBar({ a, c, onDone }: { a: Account; c: Checkin; onDone: () => void }) {
  const { refresh, toast } = useApp();
  const [changing, setChanging] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(path: string, body: object, done: (r: any) => void) {
    setBusy(true);
    try { done(await api.post(path, body)); refresh(); onDone(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  }
  const confirm = () => send(`/api/accounts/${a.id}/checkin`, {}, () => toast(`${a.name} checked`));
  const later = () => send(`/api/accounts/${a.id}/checkin/later`, {}, () => toast(`We'll ask about ${a.name} again in a week`));
  function save(e: React.FormEvent) {
    e.preventDefault();
    const p = parseAmount(value);
    if (p == null) return toast('Enter the balance your bank shows');
    const balance = c.isLiability ? -p : p;
    send(`/api/accounts/${a.id}/checkin`, { balance }, (r: { difference: number }) =>
      toast(r.difference === 0 ? `${a.name} checked`
        : `${a.name} updated: ${money(Math.abs(r.difference))} ${(r.difference > 0) !== c.isLiability ? 'more' : 'less'}${c.isLiability ? ' owed' : ''} than Coil had`));
  }

  if (changing) return (
    <form className="acct-check" onSubmit={save}>
      <span>{c.isLiability ? 'Your bank says you owe' : 'Your bank shows'}</span>
      <span className="amount-field acct-check-amount"><span>£</span><input autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${a.name} balance at your bank`} /></span>
      <button className="btn btn-sm btn-primary" disabled={busy}>Save</button>
      <button type="button" className="link-btn" onClick={() => setChanging(false)}>Cancel</button>
    </form>
  );
  return (
    <div className="acct-check">
      <span><span className="tone-warn">Last checked {shortDate(c.confirmedOn)}.</span> Does your bank show the same?</span>
      <button className="btn btn-sm" disabled={busy} onClick={confirm}><Icon name="check" size={14} /> Yes, it matches</button>
      <button className="btn btn-sm" disabled={busy} onClick={() => { setValue(penceToInput(Math.abs(c.balance))); setChanging(true); }}>It's different</button>
      <button className="link-btn" disabled={busy} onClick={later}>Not now</button>
    </div>
  );
}

function AccountForm({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const { accounts, meta, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState(account?.type ?? 'current');
  const [institution, setInstitution] = useState(account?.institution ?? '');
  const [parentId, setParentId] = useState<number | null>(account?.parentId ?? null);
  const [colour, setColour] = useState(account?.colour ?? COLOURS[Math.floor(Math.random() * COLOURS.length)]);
  const isLiab = ['credit_card', 'loan', 'other_liability'].includes(type);
  const initialBal = account ? (isLiab ? -account.balance : account.type === 'investment' ? account.contributed ?? 0 : account.balance) : 0;
  const [balance, setBalance] = useState(account ? penceToInput(initialBal) : '');
  const [balNegative, setBalNegative] = useState(initialBal < 0);
  const [balanceDate, setBalanceDate] = useState(meta.today);
  const [isa, setIsa] = useState(account ? account.wrapper === 'isa' : true);
  const [sync, setSync] = useState(account ? account.syncProvider === 'trading212' : false);
  const isInvestment = type === 'investment';
  const ledgerBalance = account?.type === 'investment' ? account.contributed ?? 0 : account?.balance ?? 0;
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let pence = balance.trim() === '' ? 0 : parseAmount(balance);
    if (pence === null) return setError('Enter the balance as a number, e.g. 1250.00');
    if (balNegative) pence = -pence;
    // Liabilities are stored as negative (what you owe).
    const stored = isLiab ? -pence : pence;
    const balanceChanged = !account || stored !== ledgerBalance || balanceDate !== meta.today;
    const body: any = {
      name, type, institution: institution || null, parentId: type === 'pot' ? parentId : null, colour,
      wrapper: isInvestment && isa ? 'isa' : null, syncProvider: isInvestment && sync ? 'trading212' : null,
    };
    if (balanceChanged) { body.balance = stored; body.balanceDate = balanceDate; }
    try {
      if (account) await api.put(`/api/accounts/${account.id}`, body);
      else await api.post('/api/accounts', body);
      toast(account ? 'Account updated' : 'Account added');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function archive() {
    if (!account) return;
    await api.put(`/api/accounts/${account.id}`, { archived: true });
    toast('Account archived');
    refresh();
    onClose();
  }

  async function remove() {
    if (!account) return;
    if (!(await confirm(`Delete ${account.name}? This only works for accounts with no transactions.`))) return;
    try {
      await api.del(`/api/accounts/${account.id}`);
      toast('Account deleted');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <Modal title={account ? 'Edit account' : 'Add account'} onClose={onClose}
      footer={<>
        {account && (account.transactionCount > 0
          ? <button type="button" className="btn btn-ghost" onClick={archive}><Icon name="archive" size={16} /> Archive</button>
          : <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>)}
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="acct-form" className="btn btn-primary">Save</button>
      </>}>
      <form id="acct-form" className="form" onSubmit={save}>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Current account" /></Field>
        <div className="grid-2">
          <Field label="Type">
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {meta.accountTypes.map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}
            </select>
          </Field>
          <Field label="Bank"><input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="Bank name" /></Field>
        </div>
        {type === 'pot' && (
          <Field label="Pot belongs to" hint="For pots or spaces, choose the account they belong to.">
            <select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">None</option>
              {accounts.filter((a) => a.parentId === null && !a.isLiability && a.id !== account?.id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
        )}
        <div className="grid-2">
          <Field label={isLiab ? 'Amount owed' : isInvestment ? 'Total paid in' : 'Balance'}
            hint={isLiab ? 'What the card statement says you owe' : isInvestment ? "Everything you've contributed so far, not its current value" : 'As shown in your banking app'}>
            <div className="amount-field">
              <span>£</span>
              <input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" />
            </div>
          </Field>
          <Field label="At the end of"><input type="date" value={balanceDate} onChange={(e) => setBalanceDate(e.target.value)} max={meta.today} /></Field>
        </div>
        {isInvestment && (
          <>
            <label className="check"><input type="checkbox" checked={isa} onChange={(e) => setIsa(e.target.checked)} /><span>This is an ISA (counts towards your £20,000 allowance)</span></label>
            <label className="check"><input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} /><span>Get the value from Trading 212 automatically (needs your API key: {meta.desktop ? 'add it in Settings → Trading 212' : <>in <code>.env</code></>})</span></label>
          </>
        )}
        {!isLiab && !isInvestment && (
          <label className="check"><input type="checkbox" checked={balNegative} onChange={(e) => setBalNegative(e.target.checked)} /><span>Overdrawn</span></label>
        )}
        <Field label="Colour">
          <div className="swatches">
            {COLOURS.map((c) => (
              <button type="button" key={c} className={`swatch ${c === colour ? 'on' : ''}`} style={{ background: c }} onClick={() => setColour(c)} aria-label={`Colour ${c}`} />
            ))}
          </div>
        </Field>
        {account && !isInvestment && <p className="muted small">Current balance: {money(account.balance)}. Changing the balance re-anchors the account. Past transactions are kept.</p>}
        {error && <p className="form-error">{error}</p>}
      </form>
      {confirmNode}
    </Modal>
  );
}

/** The two tax-year allowances side by side, or whichever applies. */
function Allowances() {
  const { data: isa } = useData<IsaAllowance>(() => api.get('/api/isa'), []);
  const { data: interest, reload: reloadInterest } = useData<SavingsInterest>(() => api.get('/api/savings-interest'), []);
  const showIsa = !!isa && isa.accounts.length > 0;
  const showInterest = !!interest && (interest.earned > 0 || interest.accounts.length > 0);
  if (!showIsa && !showInterest) return null;
  return (
    <div className={showIsa && showInterest ? 'grid-2-cards' : undefined}>
      {showIsa && <IsaCard data={isa!} />}
      {showInterest && <InterestCard data={interest!} onChange={reloadInterest} />}
    </div>
  );
}

interface SavingsInterest {
  taxYear: string; start: string; end: string; band: 'basic' | 'higher' | 'additional'; allowance: number; earned: number;
  remaining: number; projected: number | null; accounts: { id: number; name: string; colour: string; amount: number; payments: number }[];
}
const BANDS = [{ value: 'basic', label: 'Basic rate' }, { value: 'higher', label: 'Higher rate' }, { value: 'additional', label: 'Additional rate' }] as const;

/** Interest outside ISAs and pensions this tax year, against the Personal Savings Allowance. */
function InterestCard({ data, onChange }: { data: SavingsInterest; onChange: () => void }) {
  const { toast } = useApp();
  const over = data.remaining < 0;
  const share = data.allowance > 0 ? data.earned / data.allowance : 1;
  const setBand = async (band: SavingsInterest['band']) => {
    try { await api.put('/api/savings-interest', { band }); onChange(); } catch (e: any) { toast(e.message); }
  };
  const heading = data.allowance === 0
    ? <>At additional rate there's no tax-free allowance, so tax is due on all of it.</>
    : over
      ? <><strong className="tone-bad"><Money value={-data.remaining} /></strong> over your <Money value={data.allowance} /> tax-free allowance. Tax is due on the interest above it.</>
      : <><Money value={data.remaining} /> of your <Money value={data.allowance} /> tax-free allowance left.</>;
  return (
    <Card title={`Savings interest ${data.taxYear}`} action={<span className="muted small">Personal Savings Allowance</span>}>
      <div className="isa">
        <div className="row gap" style={{ justifyContent: 'space-between' }}>
          <span><Money value={data.earned} className="strong" /> <span className="muted">earned outside ISAs</span></span>
          <Segmented value={data.band} onChange={setBand} options={BANDS.map((b) => ({ value: b.value, label: b.label }))} />
        </div>
        {data.allowance > 0 && <Progress value={data.earned} max={data.allowance} tone={share >= 1 ? 'bad' : share >= 0.8 ? 'warn' : 'good'} />}
        <p className="small">{heading}</p>
        <p className="muted small">
          {data.projected != null && data.projected > data.earned && <>At this rate, about {money(data.projected, { whole: true })} by {shortDate(data.end)}{data.allowance > 0 && data.projected > data.allowance && !over ? ', which is over the allowance' : ''}. </>}
          {data.accounts.length > 1 && <>From {data.accounts.map((a) => a.name).join(', ')}. </>}
          Interest is income in your Interest category; ISAs and pensions are tax-free and left out.
        </p>
      </div>
    </Card>
  );
}

function IsaCard({ data }: { data: IsaAllowance }) {
  const share = data.used / data.allowance;
  return (
    <Card title={`ISA allowance ${data.taxYear}`} action={<span className="muted small">6 Apr to 5 Apr</span>}>
      <div className="isa">
        <div className="row gap" style={{ justifyContent: 'space-between' }}>
          <span><Money value={data.used} className="strong" /> <span className="muted">paid in of {money(data.allowance, { compact: true })}</span></span>
          <span className="muted small">{money(data.remaining)} left until {shortDate(data.end)}</span>
        </div>
        <Progress value={data.used} max={data.allowance} tone={share >= 1 ? 'bad' : share >= 0.9 ? 'warn' : 'good'} />
        <p className="muted small">
          {data.source === 'trading212' ? "From Trading 212's record of deposits. " : 'From transfers into your ISA this tax year. '}
          {data.replaceable ? `${money(data.replaceable)} you took out can go back in without using allowance. ` : ''}
          <button className="link-btn" onClick={() => navigate('/investing?view=isa')}>Details</button>
        </p>
      </div>
    </Card>
  );
}

function InvestmentModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const { meta, refresh, toast } = useApp();
  const { data: history, reload } = useData<ValuationPoint[]>(() => api.get(`/api/accounts/${account.id}/valuations`), [account.id]);
  const [value, setValue] = useState('');
  const [date, setDate] = useState(meta.today);
  const [error, setError] = useState<string | null>(null);
  const t212 = useT212(reload);
  const syncing = !!t212.status?.running;
  const latest = history && history.length ? history[history.length - 1] : null;

  async function addValuation(e: React.FormEvent) {
    e.preventDefault();
    const pence = parseAmount(value);
    if (pence === null) return setError('Enter the value, e.g. 12450.00');
    try {
      await api.post(`/api/accounts/${account.id}/valuations`, { date, value: pence });
      setValue('');
      toast('Value saved');
      refresh();
      reload();
    } catch (err: any) { setError(err.message); }
  }

  return (
    <Modal title={account.name} onClose={onClose} wide>
      <div className="form">
        <div className="stats stats-3">
          <Stat label="Value" value={<Money value={account.balance} />} sub={account.valuationDate ? `as of ${shortDate(account.valuationDate)}` : 'No valuation yet'} />
          <Stat label="Money put in" value={<Money value={account.contributed ?? 0} />} sub={account.contributionSource === 'trading212' ? 'from Trading 212' : 'from your bank transfers'} />
          <Stat label="Growth" value={<Money value={account.growth ?? 0} sign />} tone={(account.growth ?? 0) > 0 ? 'good' : (account.growth ?? 0) < 0 ? 'bad' : undefined}
            sub={account.contributed && account.growth != null ? pct(account.growth / account.contributed, 1) : undefined} />
        </div>
        {history && history.length >= 2 && (
          <div>
            <span className="legend"><i className="lg-income" />Value <i className="lg-contrib" />Money put in</span>
            <ValueLine points={history} />
          </div>
        )}
        {latest?.details && latest.source === 'trading212' && (
          <div className="cash-split small">
            <div><span className="muted">Invested</span><strong><Money value={latest.details.investments ?? 0} /></strong></div>
            <div><span className="muted">Cash</span><strong><Money value={latest.details.cash ?? 0} /></strong></div>
            {latest.details.unrealisedProfitLoss != null && <div><span className="muted">Unrealised</span><strong><Money value={latest.details.unrealisedProfitLoss} sign /></strong></div>}
          </div>
        )}
        {t212.status?.cash?.nudge && account.id === t212.status.accountId && (
          <p className="tone-warn small"><Icon name="info" size={14} /> {money(t212.status.cash.amount)} has been sitting uninvested for {t212.status.cash.days} days.</p>
        )}
        {account.syncProvider === 'trading212' && (
          <button className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => { onClose(); navigate('/investing'); }}>See holdings and pies →</button>
        )}
        {account.syncProvider === 'trading212' && (
          <div className="row gap">
            <button className="btn" onClick={() => t212.sync()} disabled={syncing || !meta.trading212.configured}><Icon name="refresh" size={16} /> {syncing ? 'Syncing…' : 'Sync now'}</button>
            <span className="muted small">{syncing ? `Reading ${t212.status?.step?.toLowerCase() ?? 'your account'}…` : <>{account.lastSyncedAt ? `Last synced ${timeAgo(account.lastSyncedAt)}. ` : ''}Syncs automatically every 6 hours while the app is running. Details in Settings.</>}</span>
            {!meta.trading212.configured && <span className="tone-bad small">{meta.desktop ? 'Add your API key in Settings → Trading 212' : 'No API key found in .env'}</span>}
          </div>
        )}
        <form className="row gap end" onSubmit={addValuation}>
          <Field label="Or enter the value yourself"><div className="amount-field"><span>£</span><input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="12450.00" /></div></Field>
          <Field label="On"><input type="date" value={date} max={meta.today} onChange={(e) => setDate(e.target.value)} /></Field>
          <button className="btn" type="submit">Save value</button>
        </form>
        {error && <p className="form-error">{error}</p>}
        <p className="muted small">Money you transfer in counts as saving, not spending. Changes in value are growth, never income.</p>
      </div>
    </Modal>
  );
}

/** Accounts you've archived (closed cards, paid-off loans): hidden everywhere else, kept here with their history. */
function ArchivedAccounts() {
  const { refresh, toast } = useApp();
  const { data } = useData<Account[]>(() => api.get('/api/accounts?archived=1'), []);
  const [open, setOpen] = useState(false);
  const archived = (data ?? []).filter((a) => a.archived);
  if (!archived.length) return null;
  async function restore(a: Account) {
    await api.put(`/api/accounts/${a.id}`, { archived: false });
    toast(`${a.name} is back`);
    refresh();
  }
  return (
    <Card title={`Archived (${archived.length})`} pad={false} action={<button className="link-btn" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>}>
      {open ? (
        <ul className="acct-list reveal">
          {archived.map((a) => (
            <li key={a.id} className="acct is-archived">
              <span className="acct-colour" style={{ background: a.colour }} />
              <button className="acct-main" onClick={() => navigate(`/transactions?accountId=${a.id}&month=all`)} title="See its transactions">
                <span className="acct-name">{a.name}</span>
                <span className="acct-meta">{ACCOUNT_TYPE_LABELS[a.type] ?? a.type}{a.isLiability ? (a.balance >= 0 ? ' · paid off' : ` · ${money(-a.balance)} owed`) : ` · ${money(a.balance)}`}</span>
              </button>
              <button className="btn btn-sm" onClick={() => restore(a)}><Icon name="undo" size={14} /> Unarchive</button>
            </li>
          ))}
        </ul>
      ) : <p className="muted small" style={{ padding: '0 20px 16px' }}>Paid-off loans and closed accounts. They're left out of balances and lists but keep their history.</p>}
    </Card>
  );
}

/** Bank and savings accounts with transactions that may be missing from the balance you confirmed (cards are on Debts). */
function LateOnAccounts() {
  const { data } = useData<{ accountId: number; name: string; type: string; confirmedOn: string; items: LateItem[] }[]>(() => api.get('/api/accounts/late'), []);
  const list = (data ?? []).filter((a) => !['credit_card', 'loan', 'other_liability'].includes(a.type));
  if (!list.length) return null;
  return (
    <Card title="Check these balances">
      {list.map((a) => <LateArrivals key={a.accountId} accountId={a.accountId} name={a.name} isLiability={false} confirmedOn={a.confirmedOn} items={a.items} />)}
    </Card>
  );
}
