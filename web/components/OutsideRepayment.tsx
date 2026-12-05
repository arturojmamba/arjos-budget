/**
 * A repayment that didn't go through any of your accounts: cash, or paying for something instead of
 * sending money. It takes the amount off what you owe and counts as a debt repayment, not spending
 * (the cash or the thing you bought was already counted when it left your account).
 */
import React, { useState } from 'react';
import { api, type Transaction } from '../api.ts';
import { money, parseAmount, penceToInput, shortDate } from '../format.ts';
import { Field, Modal, Segmented, useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';

type Method = 'cash' | 'in_kind' | 'other';
const METHODS: { value: Method; label: string }[] = [
  { value: 'cash', label: 'Cash' }, { value: 'in_kind', label: 'Paid for something' }, { value: 'other', label: 'Another way' },
];
const PREFIX: Record<Method, string> = { cash: 'Paid in cash', in_kind: 'Paid in kind', other: 'Paid another way' };

export function OutsideRepaymentForm({ debt, transaction, due, onClose }: {
  /** New repayment: the debt it's for, and repayments due that it could tick off. */
  debt?: { accountId: number; name: string; owed: number };
  due?: { dueDate: string; amount: number }[];
  /** Or an existing one to change. */
  transaction?: Transaction;
  onClose: () => void;
}) {
  const { meta, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const existingNote = transaction ? transaction.description.replace(/^Paid (in cash|in kind|another way):?\s*/, '') : '';
  const [method, setMethod] = useState<Method>((transaction?.paidOutside as Method) ?? 'cash');
  const firstDue = due?.[0];
  const [amount, setAmount] = useState(transaction ? penceToInput(transaction.postings[0].amount) : firstDue ? penceToInput(firstDue.amount) : '');
  const [date, setDate] = useState(transaction?.date ?? meta.today);
  const [note, setNote] = useState(existingNote);
  const [dueDate, setDueDate] = useState<string>(firstDue?.dueDate ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = debt?.name ?? transaction?.postings[0].accountName ?? 'this debt';

  async function save() {
    const pence = parseAmount(amount);
    if (!pence || pence <= 0) return setError('Enter how much you paid');
    setBusy(true); setError(null);
    try {
      const body = { amount: pence, date, method, note: note.trim() || null };
      if (transaction) await api.put(`/api/outside-repayments/${transaction.id}`, body);
      else await api.post(`/api/debts/${debt!.accountId}/outside`, { ...body, dueDate: dueDate || null });
      toast(`${money(pence)} taken off ${name}`);
      refresh(); onClose();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!transaction || !(await confirm(`Delete this ${money(transaction.postings[0].amount)} repayment? It goes back on what you owe ${name}.`, { label: 'Delete' }))) return;
    try { await api.del(`/api/transactions/${transaction.id}`); toast('Repayment deleted'); refresh(); onClose(); } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Modal title={transaction ? 'Repayment made outside your accounts' : `Record a payment to ${name}`} onClose={onClose}
      footer={<>
        {transaction && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{transaction ? 'Save' : 'Record it'}</button>
      </>}>
      {confirmNode}
      <div className="form">
        <div className="hint-box" role="note"><span>For payments that didn't go through your accounts. It comes off what you owe and counts as a repayment, not spending, because the cash or what you bought was already counted when it left your account.</span></div>
        <Field label="How you paid"><Segmented value={method} onChange={setMethod} options={METHODS} /></Field>
        <div className="grid-2">
          <Field label="Amount"><div className="amount-field"><span>£</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoFocus /></div></Field>
          <Field label="Date"><input type="date" value={date} max={meta.today} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
        </div>
        <Field label={method === 'in_kind' ? 'What you paid for (optional)' : 'Note (optional)'}>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={150} placeholder={method === 'in_kind' ? 'e.g. Dinner at Dishoom' : method === 'cash' ? 'e.g. Handed over at the weekend' : ''} />
        </Field>
        {!transaction && due && due.length > 0 && (
          <Field label="Tick off in Bills and income" hint="So it isn't still shown as due">
            <select value={dueDate} onChange={(e) => setDueDate(e.target.value)}>
              {due.map((d) => <option key={d.dueDate} value={d.dueDate}>The {money(d.amount)} repayment due {shortDate(d.dueDate)}</option>)}
              <option value="">None, it's an extra payment</option>
            </select>
          </Field>
        )}
        {debt && <p className="muted small">{money(debt.owed)} owed now{parseAmount(amount) ? `, ${money(Math.max(0, debt.owed - (parseAmount(amount) ?? 0)))} after this` : ''}.</p>}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}

export const outsidePrefix = PREFIX;
