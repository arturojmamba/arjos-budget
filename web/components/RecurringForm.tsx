import React, { useState } from 'react';
import { api, type MergeRequest, type Recurring, type RecurringType, type Frequency } from '../api.ts';
import { FREQUENCY_LABELS, money, parseAmount, penceToInput, shortDate } from '../format.ts';
import { AccountSelect, Badge, CategorySelect, Field, Modal, MoreOptions, Segmented, StepHeader, StepPane, useSteps, useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { MergeHistory } from './Merge.tsx';

export interface RecurringDraft {
  oneOff?: boolean;
  name?: string; type?: RecurringType; amount?: number; variable?: boolean; frequency?: Frequency; startDate?: string;
  accountId?: number; categoryId?: number | null; transferAccountId?: number | null; matchPattern?: string | null;
  /** Other descriptions it's paid as, each on its account. */
  names?: { pattern: string; accountId: number }[];
}
interface NameDraft { pattern: string; accountId: number | null }

const STEPS = ['What it is', 'When', 'Extras (optional)'];
const TYPE_TITLE: Record<RecurringType, string> = { bill: 'New bill', subscription: 'New subscription', saving: 'New saving or debt payment', income: 'New income' };

export function RecurringForm({ item, draft, onClose, others = [], onMerge }: {
  item?: Recurring | null; draft?: RecurringDraft; onClose: () => void;
  /** Bills and subscriptions it could be merged with (Merge with…). */
  others?: Recurring[]; onMerge?: (r: MergeRequest) => void;
}) {
  const { meta, accounts, categories, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const src = item ?? draft ?? {};
  const [type, setType] = useState<RecurringType>(src.type ?? 'bill');
  const [name, setName] = useState(src.name ?? '');
  const [amount, setAmount] = useState(src.amount ? penceToInput(src.amount) : '');
  const [variable, setVariable] = useState(src.variable ?? false);
  const [frequency, setFrequency] = useState<Frequency | 'once'>(item?.oneOff || draft?.oneOff ? 'once' : src.frequency ?? 'monthly');
  const [startDate, setStartDate] = useState(src.startDate ?? meta.today);
  const [lastWorking, setLastWorking] = useState(item?.schedule === 'last_working_day');
  const [endDate, setEndDate] = useState(item?.oneOff ? '' : item?.endDate ?? '');
  const [contractEnd, setContractEnd] = useState(item?.contractEnd ?? '');
  const [accountId, setAccountId] = useState<number | null>(src.accountId ?? accounts.find((a) => a.type === 'current')?.id ?? null);
  const [categoryId, setCategoryId] = useState<number | null>(src.categoryId ?? null);
  const [transferAccountId, setTransfer] = useState<number | null>(src.transferAccountId ?? null);
  const [matchPattern, setMatch] = useState(src.matchPattern ?? '');
  const [names, setNames] = useState<NameDraft[]>((item?.names ?? draft?.names ?? []).map((n) => ({ pattern: n.pattern, accountId: n.accountId })));
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [active, setActive] = useState(item?.active ?? true);
  const [tab, setTab] = useState<'details' | 'history'>('details');
  const [shares, setShares] = useState<ShareDraft[]>((item?.shares ?? []).map((x) => ({ id: x.id, name: x.name, amount: penceToInput(x.amount), accountId: x.accountId, matchPattern: x.matchPattern ?? '' })));
  const shareable = type === 'bill' || type === 'subscription';
  const [error, setError] = useState<string | null>(null);

  function changeType(t: RecurringType) {
    setType(t);
    setCategoryId(null);
    if (t === 'income' && !item) {
      // Your pay's category; with no pay set up yet, Salary if there is one.
      const pay = meta.payCategoryId ?? categories.find((c) => c.name === 'Salary' && c.kind === 'income')?.id;
      if (pay) setCategoryId(pay);
    }
    if (t === 'subscription' && !item) {
      const subs = categories.find((c) => c.role === 'subscriptions');
      if (subs) setCategoryId(subs.id);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const pence = parseAmount(amount);
    if (!pence) return setError(variable ? 'Enter a typical amount' : 'Enter the amount');
    if (!accountId) return setError('Choose an account');
    const once = frequency === 'once';
    const body = {
      name, type, amount: pence, variable, frequency: once ? 'annually' : frequency, startDate,
      schedule: frequency === 'monthly' && lastWorking ? 'last_working_day' : 'fixed',
      endDate: once ? startDate : endDate || null, accountId,
      contractEnd: shareable && !once ? contractEnd || null : null,
      categoryId: type === 'saving' ? null : categoryId,
      transferAccountId: type === 'saving' ? transferAccountId : null,
      matchPattern: matchPattern.trim() || null, notes: notes.trim() || null, active,
      ...(shareable ? { names: names.filter((n) => n.pattern.trim()).map((n) => ({ pattern: n.pattern.trim(), accountId: n.accountId ?? accountId })) } : {}),
    };
    const shareBody: { id?: number; name: string; amount: number; accountId: number | null; matchPattern: string | null }[] = [];
    if (shareable) {
      for (const sh of shares) {
        if (!sh.name.trim() && !sh.amount.trim()) continue;
        const p = parseAmount(sh.amount);
        if (!sh.name.trim()) return setError('Each person who pays you back needs a name');
        if (!p || p <= 0) return setError(`Enter how much ${sh.name.trim()} pays you`);
        shareBody.push({ id: sh.id, name: sh.name.trim(), amount: p, accountId: sh.accountId, matchPattern: sh.matchPattern.trim() || null });
      }
      if (shareBody.reduce((n, x) => n + x.amount, 0) > pence) return setError('Other people pay back more than it costs. Check the amounts.');
    }
    try {
      let rid = item?.id;
      if (item) await api.put(`/api/recurring/${item.id}`, body);
      else rid = (await api.post<{ id: number }>('/api/recurring', body)).id;
      if (rid && (shareBody.length || item?.shares.length)) {
        await api.put(`/api/recurring/${rid}/shares`, { shares: shareable ? shareBody : [] });
      }
      toast(item ? 'Saved' : `${name} added`);
      refresh();
      onClose();
    } catch (err: any) { setError(err.message); }
  }

  async function remove() {
    if (!item) return;
    if (!(await confirm(`Delete ${item.name}? Its payment history links are removed; your transactions stay.`))) return;
    await api.del(`/api/recurring/${item.id}`);
    toast('Deleted');
    refresh();
    onClose();
  }

  const accountLabel = type === 'income' ? 'Paid into' : type === 'saving' ? 'From' : 'Paid from';

  // Adding something new goes in steps: what it is, when it's paid, then anything extra (optional).
  const stepped = !item;
  const { step, dir, go } = useSteps(setError);

  const whatFields = <>
          <Segmented<RecurringType> value={type} onChange={changeType} options={[
            { value: 'bill', label: 'Bill' }, { value: 'subscription', label: 'Subscription' },
            { value: 'saving', label: 'Saving or debt' }, { value: 'income', label: 'Income' },
          ]} />
          {type === 'saving' && <p className="form-note">A regular transfer to savings or towards a card or loan. It counts as committed money, not spending.</p>}
          <div className="grid-2">
            <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder={type === 'income' ? 'Salary' : type === 'saving' ? 'ISA contribution' : 'Council tax'} /></Field>
            <Field label={variable ? 'Typical amount' : 'Amount'}>
              <div className="amount-field"><span>£</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
            </Field>
          </div>
  </>;
  const whenFields = <>
          <div className="grid-2">
            <Field label="How often">
              <select value={frequency === 'monthly' && lastWorking ? 'last_working' : frequency}
                onChange={(e) => { const v = e.target.value; setLastWorking(v === 'last_working'); setFrequency(v === 'last_working' ? 'monthly' : v as Frequency | 'once'); }}>
                {meta.frequencies.map((f) => <React.Fragment key={f}>
                  <option value={f}>{FREQUENCY_LABELS[f]}</option>
                  {f === 'monthly' && <option value="last_working">Monthly, last working day</option>}
                </React.Fragment>)}
                <option value="once">Once (one-off)</option>
              </select>
            </Field>
            <Field label={frequency === 'once' ? (type === 'income' ? 'Expected on' : 'Due on') : item || draft ? 'First due date' : 'Next due date'} hint={frequency === 'monthly' && lastWorking ? 'Any day that month; it moves to the last working day.' : undefined}>
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
          </div>
          <div className="grid-2">
            <Field label={accountLabel}><AccountSelect value={accountId} onChange={setAccountId} exclude={type === 'saving' ? transferAccountId : null} /></Field>
            {type === 'saving' ? (
              <Field label="To"><AccountSelect value={transferAccountId} onChange={setTransfer} exclude={accountId} /></Field>
            ) : (
              <Field label="Category"><CategorySelect kind={type === 'income' ? 'income' : 'expense'} value={categoryId} onChange={setCategoryId} /></Field>
            )}
          </div>
  </>;
  const extraFields = <>
            <label className="check"><input type="checkbox" checked={variable} onChange={(e) => setVariable(e.target.checked)} />
              <span>The amount varies<br /><span className="muted small">For energy, water or phone usage. Any amount matches, and price changes aren't flagged.</span></span></label>
            <Field label="Bank description contains" hint={type === 'saving' ? 'Leave blank to match any transfer between these accounts.' : `How Coil spots the payment. Blank uses "${name || 'the name'}".`}>
              <input value={matchPattern} onChange={(e) => setMatch(e.target.value)} placeholder={type === 'income' ? 'ACME LTD' : 'NETFLIX'} />
            </Field>
            {shareable && frequency !== 'once' && <PaidAs names={names} setNames={setNames} accountId={accountId} />}
            {item && shareable && onMerge && others.some((o) => o.id !== item.id) && <MergeWith item={item} others={others.filter((o) => o.id !== item.id)} onMerge={onMerge} />}
            {type === 'income' && frequency !== 'once' && (
              <p className="form-note">A bonus paid with your salary shows as extra that month. Paid separately, categorise it as {categories.find((c) => c.role === 'bonus')?.name ?? 'Bonuses'}.</p>
            )}
            {shareable && frequency !== 'once' && (
              <SharedWith shares={shares} setShares={setShares} total={parseAmount(amount) ?? 0} />
            )}
            {frequency !== 'once' && (
              <div className="grid-2">
                {shareable && <Field label="Contract ends" hint="You'll get a reminder a month before.">
                  <input type="date" value={contractEnd} onChange={(e) => setContractEnd(e.target.value)} />
                </Field>}
                <Field label={shareable ? 'Payments stop' : 'Ends'}><input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
              </div>
            )}
            <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={shareable ? 'Account number, how to cancel' : undefined} /></Field>
            {item && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span>Active<br /><span className="muted small">Untick when it's cancelled; its history is kept.</span></span></label>}
  </>;

  function submit(e: React.FormEvent) {
    if (stepped && step === 0) {
      e.preventDefault();
      if (!parseAmount(amount)) return setError(variable ? 'Enter a typical amount' : 'Enter the amount');
      return go(1);
    }
    return save(e);
  }

  return (
    <Modal title={item ? item.name : TYPE_TITLE[type]} onClose={onClose}
      footer={tab === 'details' ? <>
        {item && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>}
        {stepped && step > 0 && <button type="button" className="btn" onClick={() => go(step - 1)}>Back</button>}
        <span className="spacer" />
        {(!stepped || step === 0) && <button type="button" className="btn" onClick={onClose}>Cancel</button>}
        {stepped && step === 1 && <button type="button" className="btn" onClick={() => { if (!accountId) return setError('Choose an account'); go(2); }}>Add extras</button>}
        <button type="submit" form="rec-form" className="btn btn-primary">{stepped && step === 0 ? 'Next' : 'Save'}</button>
      </> : undefined}>
      {item && (
        <div style={{ marginBottom: 16 }}>
          <Segmented value={tab} onChange={setTab} options={[{ value: 'details', label: 'Details' }, { value: 'history', label: `History (${item.history.length})` }]} />
        </div>
      )}
      {tab === 'history' && item ? <History item={item} /> : (
        <form id="rec-form" className="form" onSubmit={submit}>
          {stepped ? <>
            <StepHeader step={step} titles={STEPS} />
            <StepPane key={step} dir={dir}>{[whatFields, whenFields, extraFields][step]}</StepPane>
          </> : <>
            {whatFields}
            {whenFields}
            <MoreOptions open={!!item && (item.variable || !!item.matchPattern || item.names.length > 0 || item.shares.length > 0 || !!item.contractEnd || (!item.oneOff && !!item.endDate) || !!item.notes || !item.active)}>{extraFields}</MoreOptions>
          </>}
          {error && <p className="form-error">{error}</p>}
        </form>
      )}
      {confirmNode}
    </Modal>
  );
}

interface ShareDraft { id?: number; name: string; amount: string; accountId: number | null; matchPattern: string }

/** People who pay you back for their part of this bill. */
function SharedWith({ shares, setShares, total }: {
  shares: ShareDraft[]; setShares: (s: ShareDraft[]) => void; total: number;
}) {
  const { accounts } = useApp();
  const [open, setOpen] = useState(shares.length > 0);
  const defaultAccount = accounts.find((a) => a.type === 'current')?.id ?? null;
  const set = (i: number, patch: Partial<ShareDraft>) => setShares(shares.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const back = shares.reduce((n, s) => n + (parseAmount(s.amount) ?? 0), 0);
  const last = shares[shares.length - 1];
  function add() {
    setShares([...shares, { name: '', amount: last?.amount ?? '', accountId: last?.accountId ?? defaultAccount, matchPattern: '' }]);
    setOpen(true);
  }
  function splitEvenly() {
    if (!total || !shares.length) return;
    const each = Math.floor(total / (shares.length + 1));
    setShares(shares.map((s) => ({ ...s, amount: penceToInput(each) })));
  }
  if (!open) {
    return <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={add}><Icon name="plus" size={14} /> Others pay me back for this (shared or family plan)</button>;
  }
  return (
    <fieldset className="share-box">
      <legend>Shared with</legend>
      <p className="muted small">People who pay you back for their part. Each time it's paid, they owe you their share, and their payment is linked to it when it comes in, so your spending shows only your share.</p>
      {shares.map((s, i) => (
        <div key={i} className="share-row">
          <input aria-label="Name" value={s.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Name on their payment" />
          <div className="amount-field"><span>£</span><input aria-label="Amount" inputMode="decimal" value={s.amount} onChange={(e) => set(i, { amount: e.target.value })} placeholder="0.00" /></div>
          <select aria-label="Paid into" title="The account they pay into" value={s.accountId ?? ''} onChange={(e) => set(i, { accountId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Into any account</option>
            {accounts.filter((a) => !a.isLiability).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <button type="button" className="icon-btn" aria-label={`Remove ${s.name || 'person'}`} onClick={() => setShares(shares.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button>
        </div>
      ))}
      <div className="row gap">
        <button type="button" className="btn btn-sm" onClick={add}><Icon name="plus" size={14} /> Add person</button>
        {shares.length > 0 && total > 0 && <button type="button" className="btn btn-sm" onClick={splitEvenly}>Split evenly with me</button>}
        <span className="spacer" />
        {shares.length > 0 && total > 0 && (
          <span className={`small ${back > total ? 'tone-bad' : 'muted'}`}>They pay {money(back)} · <strong>you pay {money(Math.max(0, total - back))}</strong></span>
        )}
      </div>
    </fieldset>
  );
}

/**
 * Other bank descriptions this is paid as, each on its account: when a subscription changes its name on the
 * statement, or moves to another card (docs/specs/subscriptions.md). A description only matches on its own account.
 */
function PaidAs({ names, setNames, accountId }: { names: NameDraft[]; setNames: (n: NameDraft[]) => void; accountId: number | null }) {
  const { accounts } = useApp();
  const set = (i: number, patch: Partial<NameDraft>) => setNames(names.map((n, j) => (j === i ? { ...n, ...patch } : n)));
  const add = () => setNames([...names, { pattern: '', accountId }]);
  if (!names.length) {
    return <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={add}><Icon name="plus" size={14} /> It's also paid under another description or card</button>;
  }
  return (
    <fieldset className="share-box">
      <legend>Also paid as</legend>
      <p className="muted small">Other descriptions on your statements, each on the account it's paid from. Payments under them count as this, once.</p>
      {names.map((n, i) => (
        <div key={i} className="share-row paid-as-row">
          <input aria-label="Bank description contains" value={n.pattern} onChange={(e) => set(i, { pattern: e.target.value })} placeholder="NETFLIX INTERNATIONAL" />
          <select aria-label="Paid from" value={n.accountId ?? ''} onChange={(e) => set(i, { accountId: Number(e.target.value) })}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <button type="button" className="icon-btn" aria-label={`Remove ${n.pattern || 'description'}`} onClick={() => setNames(names.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button>
        </div>
      ))}
      <div className="row gap"><button type="button" className="btn btn-sm" onClick={add}><Icon name="plus" size={14} /> Add another</button></div>
    </fieldset>
  );
}

/** Merge another bill or subscription into this one by hand; the sheet shows what it does first. */
function MergeWith({ item, others, onMerge }: { item: Recurring; others: Recurring[]; onMerge: (r: MergeRequest) => void }) {
  const [other, setOther] = useState<number | ''>('');
  return (
    <Field label="Merge with another" hint="When two of these are really one subscription. You'll see what changes first.">
      <div className="row gap merge-with">
        <select value={other} onChange={(e) => setOther(e.target.value ? Number(e.target.value) : '')} aria-label={`Merge ${item.name} with`}>
          <option value="">Choose…</option>
          {others.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.accountName}</option>)}
        </select>
        <button type="button" className="btn btn-sm" disabled={other === ''} onClick={() => other !== '' && onMerge({ into: item.id, from: other })}>Review</button>
      </div>
    </Field>
  );
}

function History({ item }: { item: Recurring }) {
  return (
    <div className="form">
      <MergeHistory item={item} />
      {item.shareCycles.length > 0 && <ShareGrid item={item} />}
      {item.priceChanges.length > 0 && (
        <div className="price-changes">
          {item.priceChanges.slice().reverse().map((c) => (
            <div key={c.date} className={`price-change ${c.to > c.from ? 'up' : 'down'}`}>
              <Icon name={c.to > c.from ? 'trending-up' : 'chevron-down'} size={16} />
              <span>{c.to > c.from ? 'Price went up' : 'Price went down'} from {money(c.from)} to <strong>{money(c.to)}</strong></span>
              <span className="muted small">{shortDate(c.date)}</span>
            </div>
          ))}
        </div>
      )}
      {item.history.length === 0 ? <p className="muted">Nothing yet. {historyRule(item)}</p> : (
        <><p className="muted small">{historyRule(item)}</p>
        <ul className="history-list">
          {item.history.map((h) => (
            <li key={h.dueDate ?? `t${h.transactionId}`}>
              <span className="nowrap">{shortDate(h.dueDate ?? h.paidDate!)}</span>
              <span className="grow muted small">{h.status === 'skipped' ? 'Skipped' : h.description ?? 'Marked as paid'}{h.dueDate != null && h.paidDate && h.paidDate !== h.dueDate ? ` · paid ${shortDate(h.paidDate)}` : ''}</span>
              {(() => { const x = item.extras.find((e) => e.date === (h.paidDate ?? h.dueDate)); return x ? <Badge tone="good">+{money(x.extra)} above usual</Badge> : null; })()}
              {h.status === 'paid' ? <><Badge tone="good">{item.type === 'income' ? 'Received' : 'Paid'}</Badge><span className="money strong-sm">{h.amount != null ? money(h.amount) : '—'}</span></> : <Badge>Skipped</Badge>}
            </li>
          ))}
        </ul></>
      )}
    </div>
  );
}

/** Which payments an item's history lists: the ones bill matching would take as its own, at any date. */
function historyRule(item: Recurring): string {
  if (item.isDebt) return `Every repayment to ${item.transferAccountName}, as Accounts lists it.`;
  if (item.type === 'saving' && !item.matchPattern) return `Every transfer from ${item.accountName} to ${item.transferAccountName}.`;
  if (item.variable) return 'Only payments linked to it show here: its amount varies, so its name alone could match other charges.';
  const also = item.names.length ? `, or "${item.names.map((n) => n.pattern).join('", "')}" on ${[...new Set(item.names.map((n) => n.accountName))].join(' or ')}` : '';
  return `Every payment ${item.type === 'income' ? 'into' : 'from'} ${item.accountName} that matches "${item.matchPattern || item.name}"${also}${item.type === 'income' ? ' and is at least half its usual amount' : ' at about its usual amount'}, including ones from before you added it.`;
}

/** Who paid you back, per due date. */
export function ShareGrid({ item }: { item: Recurring }) {
  const cycles = item.shareCycles;
  return (
    <div className="share-grid-wrap">
      <table className="share-grid">
        <thead><tr><th>Paid you back</th>{cycles.map((c) => <th key={c.dueDate} className="num">{shortDate(c.dueDate)}</th>)}</tr></thead>
        <tbody>
          {item.shares.map((s) => (
            <tr key={s.id}>
              <td>{s.name} <span className="muted small">{money(s.amount)}</span></td>
              {cycles.map((c) => {
                const p = c.people.find((x) => x.shareId === s.id);
                const title = p?.paidDate ? `${money(p.paid)} on ${shortDate(p.paidDate)}` : !c.matched ? 'Not paid yet. Nothing was owed for this date' : p?.forgotten ? 'Forgotten' : 'Not yet';
                return <td key={c.dueDate} className="num" title={title}>
                  {p && p.paid > 0 ? <span className={p.paid < p.expected ? 'tone-warn' : 'tone-good'}>{p.paid === p.expected ? '✓' : money(p.paid)}</span>
                    : p?.forgotten ? <span className="muted small">Forgot</span> : <span className="muted">{c.matched ? '–' : '·'}</span>}
                </td>;
              })}
            </tr>
          ))}
          <tr className="share-total"><td>Received</td>{cycles.map((c) => <td key={c.dueDate} className="num">{money(c.received)}</td>)}</tr>
        </tbody>
      </table>
    </div>
  );
}
