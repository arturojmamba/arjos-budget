import React, { useEffect, useMemo, useState } from 'react';
import { api, qs, type MatchInfo, type Transaction } from '../api.ts';
import { money, parseAmount, penceToInput, monthLabel, addMonths, looksLikeTransfer } from '../format.ts';
import { AccountSelect, CategorySelect, Field, Modal, MoreOptions, Segmented, useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { OutsideRepaymentForm } from './OutsideRepayment.tsx';
import { PicturesField, uploadPictures, type PendingPicture } from './Pictures.tsx';
import { MoneyBackLinked, MoneyBackPicker, RefundsLinked, type MoneyBackChoice } from './MoneyBack.tsx';
import { WhyCategory } from './RulePast.tsx';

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
  const { toast } = useApp();
  // A refund and its purchase link to each other: following a link opens the other in this dialog.
  const [shown, setShown] = useState<Transaction | null>(props.transaction ?? null);
  const open = (id: number) => api.get<Transaction>(`/api/transactions/${id}`).then(setShown, (err: Error) => toast(err.message));
  // A repayment made outside your accounts has only the debt's side: it has its own small form.
  if (shown?.paidOutside) return <OutsideRepaymentForm transaction={shown} onClose={props.onClose} />;
  return <TransactionFormInner key={shown?.id ?? 'new'} {...props} transaction={shown} onOpen={open} />;
}

function TransactionFormInner({ transaction, onClose, defaults, onOpen }: {
  transaction?: Transaction | null; onClose: () => void; defaults?: { accountId?: number | null }; onOpen: (id: number) => void;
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
  const [pictures, setPictures] = useState(transaction?.pictures ?? []);
  const [pendingPictures, setPendingPictures] = useState<PendingPicture[]>([]);
  const [period, setPeriod] = useState<string>(transaction && transaction.period !== transaction.date.slice(0, 7) ? transaction.period : '');
  const showMore = !!period || !!transaction?.notes || !!transaction?.pictures?.length;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Split with people: who owes you part of it. Your spending only drops when they pay you back.
  const [people, setPeople] = useState<Person[] | null>(() =>
    transaction?.owed?.some((o) => !o.fromBill) ? transaction.owed.filter((o) => !o.fromBill).map((o) => ({ id: o.id, name: o.name, amount: penceToInput(o.amount), paid: o.paid })) : null);
  // Money in: what it's money back for (someone's share, or a purchase).
  const [back, setBack] = useState<MoneyBackChoice | null>(null);

  const isTransfer = mode === 'transfer' || mode === 'repayment';
  // Money back: its kind, category and month follow the payment it's for.
  const locked = !!transaction?.moneyBack;
  // Leaving it without a category for now saves straight away, like the pay-back links.
  const [skipped, setSkipped] = useState(!!transaction?.categorySkipped);
  async function toggleSkip() {
    if (!transaction) return;
    await api.post('/api/transactions/skip-category', { ids: [transaction.id], skip: !skipped });
    setSkipped(!skipped);
    toast(skipped ? 'Counts as needing a category again' : 'Skipped for now');
    refresh();
  }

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
  const pence = parseAmount(amount);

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
      if (r.blanks > 1) return setError('Enter an amount for each part. You can leave one blank for the rest');
      if (r.bad) return setError('Each part needs an amount greater than £0.00');
      if (r.left !== 0 && !r.blanks) return setError("The parts don't add up to the total yet");
      if (r.blanks && r.left <= 0) return setError('The parts already add up to the total. Remove the empty one');
      splits = parts.map((x) => ({ categoryId: x.categoryId, amount: parseAmount(x.amount) ?? r.left }));
    }
    let owed: { id?: number; name: string; amount: number }[] | null = null;
    if (people && canOwe) {
      const r = peopleTotals(people, pence);
      if (r.unnamed) return setError('Add a name for each person');
      if (r.bad) return setError('Enter how much each person owes');
      if (r.yours <= 0) return setError('Other people owe more than the whole payment. Leave your own share');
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
      if (incoming && back) await api.post(`/api/transactions/${id}/money-back`, back);
      if (!transaction && pendingPictures.length) await uploadPictures(id!, pendingPictures);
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
      await api.del(`/api/transactions/${transaction.id}/money-back`);
      toast(transaction.moneyBack?.name != null ? 'No longer counted as a pay-back' : transaction.moneyBack?.split ? 'No longer a refund: joined back into one payment' : 'No longer counted as a refund for a purchase');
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
              ? "Paying off a card or loan reduces what you owe. It doesn't count as spending, because the purchases already did."
              : "Moving money between your own accounts, including into savings, doesn't count as income or spending."}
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
            {/* Only for the category it was saved with: a new choice would be yours. */}
            {transaction && categoryId != null && categoryId === existing?.categoryId && mode === transaction.kind && (
              <WhyCategory transactionId={transaction.id} onClose={onClose} />
            )}
            <span className="split-links">
              <button type="button" className="link-btn split-link" onClick={() => { setParts([{ categoryId, amount: '' }, { categoryId: null, amount: '' }]); setPicked(true); setSuggested(null); }}>
                Split across categories
              </button>
              {canOwe && !people && <button type="button" className="link-btn split-link" onClick={() => setPeople([{ name: '', amount: '', paid: 0 }])}>Split with people</button>}
              {transaction && categoryId == null && (
                <button type="button" className="link-btn split-link" onClick={toggleSkip}
                  title={skipped ? 'Count it as needing a category again' : 'Leave it without a category for now. It stops counting as needing one'}>
                  {skipped ? 'Skipped for now · Undo' : 'Skip for now'}
                </button>
              )}
            </span>
          </div>
        )}
        {canOwe && parts && !people && (
          <button type="button" className="link-btn split-link" onClick={() => setPeople([{ name: '', amount: '', paid: 0 }])}>Split with people</button>
        )}
        {canOwe && people && (
          <PeopleParts people={people} setPeople={setPeople} total={pence} onRemove={() => { setPeople(null); setError(null); }} />
        )}
        {transaction?.moneyBack && <MoneyBackLinked back={transaction.moneyBack} onUnlink={unlink} onOpen={onOpen} />}
        {!!transaction?.refunds?.length && <RefundsLinked refunds={transaction.refunds} onOpen={onOpen} />}
        {incoming && <MoneyBackPicker date={date} amount={pence} excludeId={transaction?.id} onChange={setBack} />}
        {mode === 'expense' && !parts && categoryId != null && looksLikeTransfer(categories.find((c) => c.id === categoryId)?.name ?? '') && (
          <p className="hint-box hint-warn"><Icon name="alert" size={16} />
            <span>This would count as <strong>spending</strong>. If it's paying off a card or loan, use <button type="button" className="link-btn" onClick={() => { setMode('repayment'); setCategoryId(null); }}>Debt repayment</button>. If it's money to another of your own accounts, use <button type="button" className="link-btn" onClick={() => { setMode('transfer'); setCategoryId(null); }}>Transfer</button>. Paying a friend back? Add what you owe them under Debts, then record it as a debt repayment.</span></p>
        )}
        {!isTransfer && !locked && (
          <label className="check">
            <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} />
            <span>{mode === 'expense' ? 'This is a refund, money back that reduces spending' : 'This is a reversal, money taken back'}</span>
          </label>
        )}
        {(transaction?.capture?.state === 'awaiting' || transaction?.capture?.state === 'confirmed') && (
          <MatchNote transaction={transaction} awaiting={transaction.capture.state === 'awaiting'} onUnmatched={(said) => { toast(said); refresh(); onClose(); }} confirm={confirm} />
        )}
        <MoreOptions label={locked ? 'Notes and pictures' : 'Notes, pictures and month'} open={showMore}>
            <Field label="Notes"><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            {/* Not a Field: a <label> would send every click inside it to the first picture. */}
            <div className="field" role="group" aria-labelledby="txn-pictures">
              <span className="field-label" id="txn-pictures">Pictures</span>
              <PicturesField transactionId={transaction?.id ?? null} saved={pictures} onSavedChange={setPictures}
                pending={pendingPictures} onPendingChange={setPendingPictures} />
              <span className="field-hint">Receipts, or anything else worth keeping with it.</span>
            </div>
            {!locked && <Field label="Counts towards" hint="Your pay automatically counts towards the next month when it lands in the last few days of a month, or up to two weeks early for a payday in those days.">
              <select value={period} onChange={(e) => setPeriod(e.target.value)}>
                <option value="">Automatic</option>
                {[-1, 0, 1].map((n) => {
                  const m = addMonths(month, n);
                  return <option key={m} value={m}>{monthLabel(m)}</option>;
                })}
              </select>
            </Field>}
        </MoreOptions>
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

/**
 * A purchase from your iPhone that a statement row confirmed: who matched them and why, and
 * "Not the same purchase", which splits them back into two (docs/specs/matching.md).
 */
/** Where a purchase from your iPhone came from ("Apple Pay and your Lloyds app"), its statement, and how it was matched. */
function MatchNote({ transaction, awaiting, onUnmatched, confirm }: {
  transaction: Transaction; awaiting: boolean; onUnmatched: (said: string) => void;
  confirm: (msg: React.ReactNode, opts?: { label?: string; danger?: boolean; title?: string }) => Promise<boolean>;
}) {
  const { toast } = useApp();
  const [info, setInfo] = useState<MatchInfo | null>(null);
  const [seenBy, setSeenBy] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<{ match: MatchInfo | null; seenBy: string[] }>(`/api/transactions/${transaction.id}/match`)
      .then((r) => { setInfo(r.match); setSeenBy(r.seenBy ?? []); }).catch(() => setInfo(null));
  }, [transaction.id]);
  const bank = transaction.postings.find((p) => p.bankDescription)?.bankDescription;
  const sources = seenBy.length ? seenBy.join(' and ') : 'Your iPhone';
  const from = sources.charAt(0).toUpperCase() + sources.slice(1);
  const between = info?.between === 'captures';
  async function split() {
    const ok = await confirm(between
      ? `The second sighting (${seenBy[seenBy.length - 1] ?? 'the bank’s alert'}) becomes a payment of its own. Both then count, until their statement rows confirm them.`
      : 'Your purchase from the iPhone keeps its category, notes and pictures and waits for its own statement row. The statement row becomes a purchase of its own. Both then count, until a statement confirms yours.',
    { title: between ? 'Not the same payment?' : 'Not the same purchase?', label: 'Split into two' });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post(`/api/transactions/${transaction.id}/unmatch`, {});
      onUnmatched(between ? 'Split into two payments. Each counts on its own' : 'Split into two purchases. Yours is awaiting its statement again');
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  return (
    <div className="hint-box capture-note"><Icon name={awaiting ? 'phone' : 'check'} size={16} />
      <div className="txn-match">
        {awaiting
          ? <span><strong>{from} · awaiting statement.</strong> It counts now. When you import this account's statement, Coil attaches the bank's line to it and keeps your category, notes and pictures.</span>
          : <span><strong>{from} · statement confirmed</strong>{bank ? <> as “{bank}”</> : null}.</span>}
        {info && <span>{info.decidedBy === 'you' ? `You said they’re the same ${between ? 'payment' : 'purchase'}.` : 'Coil matched them.'}</span>}
        {info && info.reasons.length > 0 && <ul>{info.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        {info && <span><button type="button" className="link-btn" disabled={busy} onClick={split}>{busy ? 'Splitting…' : between ? 'Not the same payment' : 'Not the same purchase'}</button></span>}
      </div>
    </div>
  );
}
