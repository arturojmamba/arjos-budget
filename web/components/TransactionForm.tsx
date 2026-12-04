import React, { useEffect, useMemo, useState } from 'react';
import { api, qs, type Transaction, type OwedItem, type RefundCandidate } from '../api.ts';
import { money, parseAmount, penceToInput, monthLabel, addMonths, looksLikeTransfer, shortDate } from '../format.ts';
import { AccountSelect, CategorySelect, Field, Modal, Segmented, useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { OutsideRepaymentForm } from './OutsideRepayment.tsx';

type Mode = 'expense' | 'income' | 'transfer' | 'repayment';

const LAST_ACCOUNT_KEY = 'finance.lastAccount';

function fromTransaction(t: Transaction | null, accounts: { id: number; isLiability: boolean }[]) {
  if (!t) return null;
  if (t.kind === 'transfer') {
    const out = t.postings.find((p) => p.amount < 0)!;
    const inn = t.postings.find((p) => p.amount > 0)!;
    const toLiab = accounts.find((a) => a.id === inn.accountId)?.isLiability;
    return { mode: (toLiab ? 'repayment' : 'transfer') as Mode, accountId: out.accountId, toAccountId: inn.accountId, amount: inn.amount, refund: false, categoryId: null };
  }
  const p = t.postings[0];
  const total = t.postings.reduce((s, x) => s + x.amount, 0);
  const refund = t.kind === 'expense' ? total > 0 : total < 0;
  return { mode: t.kind as Mode, accountId: p.accountId, toAccountId: null, amount: Math.abs(total), refund, categoryId: p.categoryId };
}

export function TransactionForm(props: {
  transaction?: Transaction | null; onClose: () => void; defaults?: { accountId?: number | null };
}) {
  // A repayment made outside your accounts has only the debt's side: it has its own small form.
  if (props.transaction?.paidOutside) return <OutsideRepaymentForm transaction={props.transaction} onClose={props.onClose} />;
  return <TransactionFormInner {...props} />;
}

function TransactionFormInner({ transaction, onClose, defaults }: {
  transaction?: Transaction | null; onClose: () => void; defaults?: { accountId?: number | null };
}) {
  const { accounts, categories, meta, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const existing = useMemo(() => fromTransaction(transaction ?? null, accounts), [transaction, accounts]);

  const lastAccount = Number(localStorageGet(LAST_ACCOUNT_KEY)) || null;
  const [mode, setMode] = useState<Mode>(existing?.mode ?? 'expense');
  const [amount, setAmount] = useState(existing ? penceToInput(existing.amount) : '');
  const [description, setDescription] = useState(transaction?.description ?? '');
  const [date, setDate] = useState(transaction?.date ?? meta.today);
  const [accountId, setAccountId] = useState<number | null>(existing?.accountId ?? defaults?.accountId ?? (accounts.some((a) => a.id === lastAccount) ? lastAccount : accounts[0]?.id ?? null));
  const [toAccountId, setToAccountId] = useState<number | null>(existing?.toAccountId ?? null);
  const [categoryId, setCategoryId] = useState<number | null>(existing?.categoryId ?? null);
  const [refund, setRefund] = useState(existing?.refund ?? false);
  // Split across categories: one part may be left blank to take whatever's left.
  const [parts, setParts] = useState<Part[] | null>(() =>
    transaction && transaction.kind !== 'transfer' && transaction.postings.length > 1
      ? transaction.postings.map((p) => ({ categoryId: p.categoryId, amount: penceToInput(Math.abs(p.amount)) }))
      : null);
  // A category suggested from the description (rules, last time, or well-known merchants) until you pick one yourself.
  const [suggested, setSuggested] = useState<{ categoryId: number; source: string } | null>(null);
  const [picked, setPicked] = useState(!!existing?.categoryId);
  const [notes, setNotes] = useState(transaction?.notes ?? '');
  const [period, setPeriod] = useState<string>(transaction && transaction.period !== transaction.date.slice(0, 7) ? transaction.period : '');
  const [showMore, setShowMore] = useState(!!period || !!transaction?.notes);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Split with people: who owes you part of it. Your spending only drops when they pay you back.
  const [people, setPeople] = useState<Person[] | null>(() =>
    transaction?.owed?.some((o) => !o.fromBill) ? transaction.owed.filter((o) => !o.fromBill).map((o) => ({ id: o.id, name: o.name, amount: penceToInput(o.amount), paid: o.paid })) : null);
  // Money in: whose share of a payment it pays back.
  const [owedList, setOwedList] = useState<OwedItem[]>([]);
  const [payFor, setPayFor] = useState<number | null>(null);
  // Money in: the purchase it refunds (it then counts against that purchase, in its month).
  const [refundSearch, setRefundSearch] = useState<string | null>(null);
  const [refundOptions, setRefundOptions] = useState<RefundCandidate[]>([]);
  const [refundOf, setRefundOf] = useState<number | null>(null);

  const isTransfer = mode === 'transfer' || mode === 'repayment';
  // Someone's pay-back: its kind, category and month follow the payment it pays back.
  // A refund for a purchase: the same, following the purchase.
  const locked = !!transaction?.paysBack || !!transaction?.refundFor;

  useEffect(() => {
    if (transaction || picked || isTransfer || parts) return;
    const d = description.trim();
    if (d.length < 2) { if (suggested) { setSuggested(null); setCategoryId(null); } return; }
    const signed = mode === 'income' ? 1 : refund ? 1 : -1;
    const t = setTimeout(async () => {
      try {
        const r = await api.get<{ categoryId: number | null; kind?: string; source: string }>(`/api/categorise/suggest${qs({ description: d, amount: signed, accountId: accountId ?? undefined })}`);
        if (r.categoryId && r.kind === mode) { setSuggested({ categoryId: r.categoryId, source: r.source }); setCategoryId(r.categoryId); }
        else if (suggested) { setSuggested(null); setCategoryId(null); }
      } catch { /* a suggestion is optional */ }
    }, 350);
    return () => clearTimeout(t);
  }, [description, mode, accountId, refund, picked]); // eslint-disable-line
  const month = date.slice(0, 7);

  const canOwe = mode === 'expense' && !refund;
  const incoming = !isTransfer && (mode === 'income' ? !refund : refund) && !locked
    && !(transaction && transaction.postings.length > 1) && !parts;
  useEffect(() => {
    if (!incoming || owedList.length) return;
    api.get<{ items: OwedItem[] }>('/api/owed').then((r) => setOwedList(r.items)).catch(() => { /* optional */ });
  }, [incoming]); // eslint-disable-line
  const pence = parseAmount(amount);
  const payable = owedList.filter((o) => o.date <= date && (!pence || o.remaining >= pence) && o.transactionId !== transaction?.id);
  const refunding = incoming && refundSearch != null && !payFor;
  useEffect(() => {
    if (!refunding) return;
    const t = setTimeout(() => {
      api.get<{ items: RefundCandidate[] }>(`/api/refund-candidates${qs({ date, amount: pence ?? undefined, search: refundSearch || undefined, excludeId: transaction?.id })}`)
        .then((r) => setRefundOptions(r.items)).catch(() => { /* optional */ });
    }, 250);
    return () => clearTimeout(t);
  }, [refunding, date, pence, refundSearch]); // eslint-disable-line
  const refundPick = refunding ? refundOptions.find((o) => o.id === refundOf) ?? null : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const pence = parseAmount(amount);
    if (!pence) return setError('Enter an amount greater than £0.00');
    if (!description.trim()) return setError('Add a description');
    if (!accountId) return setError('Choose an account');
    if (isTransfer && !toAccountId) return setError(mode === 'repayment' ? 'Choose the card or loan you paid' : 'Choose where the money went');
    let splits: { categoryId: number | null; amount: number }[] | null = null;
    if (parts && !isTransfer) {
      const r = splitTotals(parts, pence);
      if (r.blanks > 1) return setError('Enter an amount for each part (one can be left blank for the rest)');
      if (r.bad) return setError('Each part needs an amount greater than £0.00');
      if (r.left !== 0 && !r.blanks) return setError("The parts don't add up to the total yet");
      if (r.blanks && r.left <= 0) return setError('The parts already add up to the total: remove the empty one');
      splits = parts.map((x) => ({ categoryId: x.categoryId, amount: parseAmount(x.amount) ?? r.left }));
    }
    let owed: { id?: number; name: string; amount: number }[] | null = null;
    if (people && canOwe) {
      const r = peopleTotals(people, pence);
      if (r.unnamed) return setError('Add a name for each person');
      if (r.bad) return setError('Enter how much each person owes');
      if (r.yours <= 0) return setError('Other people owe more than the whole payment: leave your own share');
      owed = people.map((x) => ({ id: x.id, name: x.name.trim(), amount: parseAmount(x.amount)! }));
    }
    const hadOwed = !!transaction?.owed?.some((o) => !o.fromBill);
    const body = {
      kind: isTransfer ? 'transfer' : mode,
      date, description: description.trim(), accountId, amount: pence,
      toAccountId: isTransfer ? toAccountId : null,
      categoryId: isTransfer || splits ? null : categoryId,
      splits,
      refund: isTransfer ? false : refund,
      notes: notes.trim() || null,
      period: period || null,
    };
    setSaving(true);
    try {
      let id = transaction?.id;
      if (transaction) await api.put(`/api/transactions/${transaction.id}`, body);
      else id = (await api.post<{ id: number }>('/api/transactions', body)).id;
      if (owed || hadOwed) await api.put(`/api/transactions/${id}/owed`, { people: owed ?? [] });
      if (payFor && incoming && payable.some((o) => o.id === payFor)) await api.post(`/api/owed/${payFor}/link`, { transactionId: id });
      else if (refundPick) await api.post(`/api/transactions/${id}/refund`, { purchaseId: refundPick.id });
      localStorageSet(LAST_ACCOUNT_KEY, String(accountId));
      toast(transaction ? 'Transaction updated' : 'Transaction added');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function unlink() {
    if (!transaction) return;
    try {
      await api.del(`/api/transactions/${transaction.id}/payback`);
      toast('No longer counted as a pay-back');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function notARefund() {
    if (!transaction) return;
    try {
      await api.del(`/api/transactions/${transaction.id}/refund`);
      toast('No longer counted as a refund for a purchase');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function remove() {
    if (!transaction) return;
    if (!(await confirm('This transaction will be deleted and balances recalculated.'))) return;
    try {
      await api.del(`/api/transactions/${transaction.id}`);
      toast('Transaction deleted');
      refresh();
      onClose();
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <Modal
      title={transaction ? 'Edit transaction' : 'Add transaction'}
      onClose={onClose}
      footer={
        <>
          {transaction && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="txn-form" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <form id="txn-form" onSubmit={save} className="form">
        {!locked && <Segmented<Mode>
          value={mode}
          onChange={(m) => { setMode(m); setCategoryId(null); setPicked(false); setSuggested(null); setParts(null); if (m === 'repayment') setToAccountId(null); }}
          options={[
            { value: 'expense', label: 'Expense' },
            { value: 'income', label: 'Income' },
            { value: 'transfer', label: 'Transfer' },
            { value: 'repayment', label: 'Debt repayment' },
          ]}
        />}
        {isTransfer && (
          <p className="hint-box"><Icon name="info" size={16} />
            {mode === 'repayment'
              ? 'Paying off a card or loan reduces what you owe. It is not counted as spending; the purchases already were.'
              : 'Moving money between your own accounts (including into savings) is not counted as income or spending.'}
          </p>
        )}
        <div className="amount-input">
          <span>£</span>
          <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" autoFocus />
        </div>
        <Field label="Description">
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={mode === 'income' ? 'ACME Ltd salary' : mode === 'repayment' ? 'Credit card payment' : isTransfer ? 'Monthly savings' : 'Supermarket'} />
        </Field>
        <div className="grid-2">
          <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label={isTransfer ? 'From' : mode === 'income' ? 'Paid into' : 'Paid with'}>
            <AccountSelect value={accountId} onChange={setAccountId} filter={isTransfer ? (a) => !a.isLiability || mode === 'transfer' : undefined} />
          </Field>
        </div>
        {isTransfer ? (
          <Field label={mode === 'repayment' ? 'Card or loan paid' : 'To'}>
            <AccountSelect value={toAccountId} onChange={setToAccountId} exclude={accountId} filter={mode === 'repayment' ? (a) => a.isLiability : (a) => !a.isLiability} />
          </Field>
        ) : locked ? null : parts ? (
          <SplitParts kind={mode as 'expense' | 'income'} parts={parts} setParts={setParts} total={parseAmount(amount)}
            onUnsplit={() => { setCategoryId(parts[0]?.categoryId ?? null); setPicked(parts[0]?.categoryId != null); setParts(null); setError(null); }} />
        ) : (
          <div className="field">
          <Field label="Category">
            <CategorySelect kind={mode as 'expense' | 'income'} value={categoryId} onChange={(v) => { setCategoryId(v); setPicked(true); setSuggested(null); }} />
            {suggested && suggested.categoryId === categoryId && (
              <span className="muted tiny">{suggested.source === 'rule' ? 'From your rules' : suggested.source === 'history' ? 'Like last time' : 'Suggested from the name'}. Change it if it's wrong.</span>
            )}
          </Field>
            <span className="split-links">
              <button type="button" className="link-btn split-link" onClick={() => { setParts([{ categoryId, amount: '' }, { categoryId: null, amount: '' }]); setPicked(true); setSuggested(null); }}>
                Split across categories
              </button>
              {canOwe && !people && <button type="button" className="link-btn split-link" onClick={() => setPeople([{ name: '', amount: '', paid: 0 }])}>Split with people</button>}
            </span>
          </div>
        )}
        {canOwe && parts && !people && (
          <button type="button" className="link-btn split-link" onClick={() => setPeople([{ name: '', amount: '', paid: 0 }])}>Split with people</button>
        )}
        {canOwe && people && (
          <PeopleParts people={people} setPeople={setPeople} total={pence} onRemove={() => { setPeople(null); setError(null); }} />
        )}
        {transaction?.paysBack && (
          <p className="hint-box"><Icon name="info" size={16} />
            <span>{transaction.paysBack.name} paying you back for {transaction.paysBack.forDescription} ({shortDate(transaction.paysBack.forDate)}). It takes their share off that payment's category, in that payment's month. <button type="button" className="link-btn" onClick={unlink}>Not a pay-back</button></span>
          </p>
        )}
        {transaction?.refundFor && (
          <p className="hint-box"><Icon name="info" size={16} />
            <span>A refund for {transaction.refundFor.forDescription} ({shortDate(transaction.refundFor.forDate)}). It counts as money back on that purchase's category, in that purchase's month. <button type="button" className="link-btn" onClick={notARefund}>Not a refund for a purchase</button></span>
          </p>
        )}
        {incoming && !payFor && refundSearch == null && (
          <button type="button" className="link-btn split-link" onClick={() => setRefundSearch('')}>This refunds a purchase</button>
        )}
        {refunding && (
          <Field label="Refund for" hint={refundPick
            ? `Counts as money back on ${refundPick.categoryName ?? 'that purchase'} in ${monthLabel(refundPick.period)}, instead of the category above.`
            : 'Money back for something you bought: it comes off what that cost, in the month you bought it.'}>
            <div className="refund-pick">
              <input type="search" placeholder="Search your purchases" value={refundSearch ?? ''} onChange={(e) => setRefundSearch(e.target.value)} aria-label="Search your purchases" />
              <select value={refundOf ?? ''} onChange={(e) => setRefundOf(e.target.value ? Number(e.target.value) : null)} aria-label="The purchase it refunds">
                <option value="">Choose the purchase</option>
                {refundOptions.map((o) => <option key={o.id} value={o.id}>{o.description}, {shortDate(o.date)} ({money(o.amount)})</option>)}
              </select>
              <button type="button" className="link-btn" onClick={() => { setRefundSearch(null); setRefundOf(null); }}>Not a refund</button>
            </div>
          </Field>
        )}
        {incoming && payable.length > 0 && (
          <Field label="Paid back for" hint={(() => {
            const o = payable.find((x) => x.id === payFor);
            return o ? `Counts as money back on ${o.categoryName ?? 'that payment'} in ${monthLabel(o.date.slice(0, 7))}, instead of the category above.` : 'Someone paying you back their share: it comes off what you spent on it, in that month.';
          })()}>
            <select value={payFor ?? ''} onChange={(e) => setPayFor(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Nothing: plain money in</option>
              {payable.map((o) => (
                <option key={o.id} value={o.id}>{o.name}: {o.description}, {shortDate(o.date)} ({money(o.remaining)} owed)</option>
              ))}
            </select>
          </Field>
        )}
        {mode === 'expense' && !parts && categoryId != null && looksLikeTransfer(categories.find((c) => c.id === categoryId)?.name ?? '') && (
          <p className="hint-box hint-warn"><Icon name="alert" size={16} />
            <span>This would count as <strong>spending</strong>. If it's paying off a card or loan, use <button type="button" className="link-btn" onClick={() => { setMode('repayment'); setCategoryId(null); }}>Debt repayment</button>. If it's money to another of your own accounts, use <button type="button" className="link-btn" onClick={() => { setMode('transfer'); setCategoryId(null); }}>Transfer</button>. Paying a friend back? Add what you owe them under Debts, then record it as a debt repayment.</span></p>
        )}
        {!isTransfer && !locked && (
          <label className="check">
            <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} />
            <span>{mode === 'expense' ? 'This is a refund (money back, reduces spending)' : 'This is a reversal (money taken back)'}</span>
          </label>
        )}
        {!showMore ? (
          <button type="button" className="link-btn" onClick={() => setShowMore(true)}>{locked ? 'Add notes' : 'Add notes or change the month it counts towards'}</button>
        ) : (
          <>
            <Field label="Notes"><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            {!locked && <Field label="Counts towards" hint="Salary paid in the last few days of a month automatically counts towards the next month.">
              <select value={period} onChange={(e) => setPeriod(e.target.value)}>
                <option value="">Automatic</option>
                {[-1, 0, 1].map((n) => {
                  const m = addMonths(month, n);
                  return <option key={m} value={m}>{monthLabel(m)}</option>;
                })}
              </select>
            </Field>}
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </form>
      {confirmNode}
    </Modal>
  );
}

interface Part { categoryId: number | null; amount: string }
interface Person { id?: number; name: string; amount: string; paid: number }

function peopleTotals(people: Person[], total: number | null) {
  let owed = 0, bad = false, unnamed = false;
  for (const x of people) {
    if (!x.name.trim()) unnamed = true;
    const p = parseAmount(x.amount);
    if (!p || p <= 0) bad = true; else owed += p;
  }
  return { owed, yours: (total ?? 0) - owed, bad, unnamed };
}

function PeopleParts({ people, setPeople, total, onRemove }: {
  people: Person[]; setPeople: (p: Person[]) => void; total: number | null; onRemove: () => void;
}) {
  const r = peopleTotals(people, total);
  const set = (i: number, x: Partial<Person>) => setPeople(people.map((p, j) => (j === i ? { ...p, ...x } : p)));
  const anyPaid = people.some((p) => p.paid > 0);
  return (
    <div className="field">
      <span className="field-label">Split with people</span>
      <ul className="split-parts">
        {people.map((x, i) => (
          <li key={x.id ?? `new${i}`}>
            <input value={x.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="Name" aria-label={`Person ${i + 1} name`} autoFocus={!x.name && i === people.length - 1} />
            <span className="amount-field compact"><span>£</span>
              <input inputMode="decimal" value={x.amount} onChange={(e) => set(i, { amount: e.target.value })} aria-label={`What ${x.name || `person ${i + 1}`} owes`} placeholder="0.00" />
            </span>
            <button type="button" className="icon-btn" onClick={() => setPeople(people.filter((_, j) => j !== i))} disabled={x.paid > 0 || people.length <= 1}
              aria-label={`Remove ${x.name || `person ${i + 1}`}`} title={x.paid > 0 ? 'They have paid you back already' : undefined}>
              <Icon name="x" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <div className="split-foot">
        <button type="button" className="link-btn" onClick={() => setPeople([...people, { name: '', amount: '', paid: 0 }])}><Icon name="plus" size={14} /> Add a person</button>
        <span className="spacer" />
        <span className={`small ${total && r.owed && r.yours <= 0 ? 'tone-warn' : 'muted'}`}>
          {!total ? 'Enter the total first'
            : !r.owed ? 'Enter what each person owes'
            : r.yours <= 0 ? 'Leave a share for yourself'
            : `Your share: ${money(r.yours)}`}
        </span>
      </div>
      <p className="muted tiny">Your spending drops when they pay you back, not before.</p>
      {!anyPaid && <button type="button" className="link-btn split-link" onClick={onRemove}>Don't split with people</button>}
    </div>
  );
}

/** What's still to split, how many parts are blank (one may be, to take the rest), and whether any amount is invalid. */
function splitTotals(parts: Part[], total: number | null) {
  let sum = 0, blanks = 0, bad = false;
  for (const x of parts) {
    if (!x.amount.trim()) { blanks++; continue; }
    const p = parseAmount(x.amount);
    if (!p || p <= 0) bad = true; else sum += p;
  }
  return { left: (total ?? 0) - sum, blanks, bad };
}

function SplitParts({ kind, parts, setParts, total, onUnsplit }: {
  kind: 'expense' | 'income'; parts: Part[]; setParts: (p: Part[]) => void; total: number | null; onUnsplit: () => void;
}) {
  const r = splitTotals(parts, total);
  const set = (i: number, x: Partial<Part>) => setParts(parts.map((p, j) => (j === i ? { ...p, ...x } : p)));
  const firstBlank = parts.findIndex((x) => !x.amount.trim());
  return (
    <div className="field">
      <span className="field-label">Split across categories</span>
      <ul className="split-parts">
        {parts.map((x, i) => (
          <li key={i}>
            <CategorySelect kind={kind} value={x.categoryId} onChange={(v) => set(i, { categoryId: v })} />
            <span className="amount-field compact"><span>£</span>
              <input inputMode="decimal" value={x.amount} onChange={(e) => set(i, { amount: e.target.value })} aria-label={`Part ${i + 1} amount`}
                placeholder={i === firstBlank && total && r.left > 0 ? penceToInput(r.left) : '0.00'} />
            </span>
            <button type="button" className="icon-btn" onClick={() => setParts(parts.filter((_, j) => j !== i))} disabled={parts.length <= 2} aria-label={`Remove part ${i + 1}`}>
              <Icon name="x" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <div className="split-foot">
        <button type="button" className="link-btn" onClick={() => setParts([...parts, { categoryId: null, amount: '' }])}><Icon name="plus" size={14} /> Add a part</button>
        <span className="spacer" />
        <span className={`small ${!total || r.blanks > 1 || r.left === 0 || (r.blanks === 1 && r.left > 0) ? 'muted' : 'tone-warn'}`}>
          {!total ? 'Enter the total first'
            : r.blanks > 1 ? 'Leave one part empty and it gets the rest'
            : r.blanks === 1 && r.left > 0 ? `The empty part gets the rest: ${money(r.left)}`
            : r.left === 0 && !r.blanks ? 'Adds up to the total'
            : r.left > 0 ? `${money(r.left)} still to split`
            : `${money(-r.left)} more than the total`}
        </span>
      </div>
      <button type="button" className="link-btn split-link" onClick={onUnsplit}>Don't split</button>
    </div>
  );
}

function localStorageGet(k: string): string | null {
  try { return localStorage.getItem(k); } catch { return null; }
}
function localStorageSet(k: string, v: string) {
  try { localStorage.setItem(k, v); } catch { /* ignore */ }
}
