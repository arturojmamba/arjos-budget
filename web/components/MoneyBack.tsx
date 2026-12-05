import React, { useEffect, useState } from 'react';
import { api, qs, type MoneyBack, type OwedItem, type RefundCandidate, type RefundOf } from '../api.ts';
import { money, monthLabel, shortDate } from '../format.ts';
import { Field } from './ui.tsx';
import { Icon } from './Icon.tsx';

/**
 * Money back (GLOSSARY.md): money in filed against an earlier payment, in that payment's category and month.
 * Either someone paying back their share of it, or a refund for a purchase. One picker for both, and one
 * endpoint: POST /api/transactions/:id/money-back with the choice, DELETE to undo it.
 */
export type MoneyBackChoice = { owedId: number } | { purchaseIds: number[] };

/** What money in that's already money back is for, and how to undo it. The payment it's for opens from here. */
export function MoneyBackLinked({ back, onUnlink, onOpen }: { back: MoneyBack; onUnlink: () => void; onOpen: (id: number) => void }) {
  const when = shortDate(back.forDate);
  const forLink = <button type="button" className="link-btn" onClick={() => onOpen(back.forTransactionId)}>{back.forDescription}</button>;
  return (
    <p className="hint-box"><Icon name="info" size={16} />
      {back.name != null
        ? <span>{back.name} paying you back for {forLink} ({when}). It takes their share off that payment's category, in that payment's month. <button type="button" className="link-btn" onClick={onUnlink}>Not a pay-back</button></span>
        : back.split
          ? <span>A refund for {forLink} ({when}), part of a {money(back.split.total)} payment split across {back.split.parts} purchases so each counts in its own month. <button type="button" className="link-btn" onClick={onUnlink}>Not a refund for these purchases</button></span>
          : <span>A refund for {forLink} ({when}). It counts as money back on that purchase's category, in that purchase's month. <button type="button" className="link-btn" onClick={onUnlink}>Not a refund for a purchase</button></span>}
    </p>
  );
}

/** The other side: a purchase that refunds are linked to. Each refund opens from here, and is unlinked there. */
export function RefundsLinked({ refunds, onOpen }: { refunds: RefundOf[]; onOpen: (id: number) => void }) {
  const total = refunds.reduce((s, r) => s + r.amount, 0);
  const link = (r: RefundOf) => <button type="button" className="link-btn" onClick={() => onOpen(r.id)}>{r.description}</button>;
  return (
    <p className="hint-box"><Icon name="info" size={16} />
      {refunds.length === 1
        ? <span>Refunded {money(total)} by {link(refunds[0])} ({shortDate(refunds[0].date)}). It comes off this purchase's category, in this purchase's month. To undo it, open the refund.</span>
        : <span>Refunded {money(total)} in {refunds.length} payments: {refunds.map((r, i) => (
            <React.Fragment key={r.id}>{i > 0 && (i === refunds.length - 1 ? ' and ' : ', ')}{link(r)} ({money(r.amount)}, {shortDate(r.date)})</React.Fragment>
          ))}. They come off this purchase's category, in this purchase's month. To undo one, open it.</span>}
    </p>
  );
}

/**
 * Choosing what money in is money back for: someone's share they still owe, or a purchase from the year
 * before. Opens by itself when someone owes you enough to cover it.
 */
export function MoneyBackPicker({ date, amount, excludeId, onChange }: {
  date: string; amount: number | null; excludeId?: number; onChange: (c: MoneyBackChoice | null) => void;
}) {
  const [owed, setOwed] = useState<OwedItem[]>([]);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [purchases, setPurchases] = useState<RefundCandidate[]>([]);
  const [value, setValue] = useState('');
  // A refund can be for several purchases: they're kept as they were chosen, even if the search changes.
  const [picked, setPicked] = useState<RefundCandidate[]>([]);

  useEffect(() => {
    api.get<{ items: OwedItem[] }>('/api/owed').then((r) => setOwed(r.items)).catch(() => { /* optional */ });
  }, []);
  const term = search.trim().toLowerCase();
  const owing = owed.filter((o) => o.date <= date && (!amount || o.remaining >= amount) && o.transactionId !== excludeId);
  const payable = owing.filter((o) => !term || `${o.name} ${o.description}`.toLowerCase().includes(term));
  const shown = open || owing.length > 0;

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => {
      api.get<{ items: RefundCandidate[] }>(`/api/refund-candidates${qs({ date, amount: amount ?? undefined, search: term || undefined, excludeId })}`)
        .then((r) => setPurchases(r.items)).catch(() => { /* optional */ });
    }, 250);
    return () => clearTimeout(t);
  }, [shown, date, amount, term]); // eslint-disable-line

  // A person that's no longer offered (the date or amount changed) is dropped.
  const person = value.startsWith('o') ? payable.find((o) => `o${o.id}` === value) : undefined;
  const chosen = picked.filter((p) => p.date <= date);
  const choice: MoneyBackChoice | null = person ? { owedId: person.id } : chosen.length ? { purchaseIds: chosen.map((p) => p.id) } : null;
  const key = choice ? JSON.stringify(choice) : '';
  useEffect(() => { onChange(choice); }, [key]); // eslint-disable-line

  function pick(v: string) {
    if (v.startsWith('p')) {
      const p = purchases.find((x) => `p${x.id}` === v);
      if (p) setPicked((xs) => [...xs, p]);
      setValue('');
    } else {
      setValue(v);
      if (v) setPicked([]);
    }
  }

  if (!shown) return <button type="button" className="link-btn split-link" onClick={() => setOpen(true)}>This is money back for something</button>;
  const parts = chosen.length > 1 && amount ? splitPreview(amount, chosen) : null;
  const hint = person
    ? `Counts as money back on ${person.categoryName ?? 'that payment'} in ${monthLabel(person.date.slice(0, 7))}, instead of the category above.`
    : parts === 'short'
      ? `${money(amount ?? 0)} doesn't cover all of these: choose fewer.`
      : parts
        ? `Split in ${parts.length}, so each counts in its own month: ${parts.map((x) => `${money(x.amount)} on ${x.p.categoryName ?? x.p.description} in ${monthLabel(x.p.period)}`).join(', ')}.`
        : chosen.length === 1
          ? `Counts as money back on ${chosen[0].categoryName ?? 'that purchase'} in ${monthLabel(chosen[0].period)}, instead of the category above. Add another purchase if it pays back more than one.`
          : 'Someone paying you back their share, or a refund for something you bought. It comes off what that cost, in the month it was paid.';
  const offered = purchases.filter((p) => !chosen.some((x) => x.id === p.id));
  return (
    <Field label="Money back for" hint={hint}>
      {chosen.length > 0 && (
        <div className="refund-picked">
          {chosen.map((p) => (
            <button type="button" key={p.id} className="cat-chip on" onClick={() => setPicked((xs) => xs.filter((x) => x.id !== p.id))} aria-label={`Remove ${p.description}`} title="Remove">
              {p.description}, {shortDate(p.date)} · {money(p.amount)}<Icon name="x" size={14} />
            </button>
          ))}
        </div>
      )}
      <div className="refund-pick">
        <input type="search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search people and purchases" />
        <select value={value} onChange={(e) => pick(e.target.value)} aria-label={chosen.length ? 'Add another purchase' : "What it's money back for"}>
          <option value="">{chosen.length ? 'Add another purchase…' : 'Nothing: plain money in'}</option>
          {!chosen.length && payable.length > 0 && <optgroup label="Someone paying you back">
            {payable.map((o) => <option key={o.id} value={`o${o.id}`}>{o.name}: {o.description}, {shortDate(o.date)} ({money(o.remaining)} owed)</option>)}
          </optgroup>}
          {offered.length > 0 && <optgroup label={chosen.length ? 'Another purchase' : 'A refund for a purchase'}>
            {offered.map((p) => <option key={p.id} value={`p${p.id}`}>{p.description}, {shortDate(p.date)} ({money(p.amount)})</option>)}
          </optgroup>}
        </select>
      </div>
    </Field>
  );
}

/** How the money splits between purchases, as the server does it (refunds.ts shares): oldest first, the rest on the last. */
function splitPreview(total: number, chosen: RefundCandidate[]): { p: RefundCandidate; amount: number }[] | 'short' {
  const ps = [...chosen].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  let left = total;
  const out = ps.map((p, i) => {
    const amount = i === ps.length - 1 ? left : Math.min(p.amount, left);
    left -= amount;
    return { p, amount };
  });
  return out.some((x) => x.amount <= 0) ? 'short' : out;
}
