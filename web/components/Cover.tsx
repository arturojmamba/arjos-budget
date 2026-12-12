/**
 * Cover overspending (docs/specs/covers.md): move budget money, for one month only, to a budget that went over.
 * One screen: where it can come from (with Coil's suggestion filled in), what it does before and after, then Cover.
 * Nothing moves between accounts; next month's limits stay as they are.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { api, qs } from '../api.ts';
import { money, monthLabel, parseAmount, penceToInput, timeAgo } from '../format.ts';
import { Bubble, Modal, Money, useApp, useConfirm, useData } from './ui.tsx';
import { Icon } from './Icon.tsx';

interface Source { budgetId: number | null; name: string; colour: string | null; icon: string | null; left: number; spare: number; billsDue: number; essential: boolean; suggested: number }
export interface CoverHistory { id: number; createdAt: string; undoneAt: string | null; undoReason: string | null; total: number; parts: { budgetId: number | null; name: string; amount: number }[] }
interface Options {
  month: string; current: boolean;
  budget: { id: number; name: string; colour: string; icon: string | null; limit: number; covered: number; available: number; spent: number; remaining: number };
  over: number; sources: Source[]; suggestedTotal: number; history: CoverHistory[];
}
interface Snap { budgets: { id: number; name: string; available: number; spent: number; remaining: number }[]; total: number; remaining: number; over: number; unallocated: number | null }
interface Preview { total: number; over: number; stillOver: number; before: Snap; after: Snap }

const key = (id: number | null) => (id == null ? 'u' : String(id));
const left = (r: number) => (r === 0 ? 'All used' : r < 0 ? `${money(-r)} over` : `${money(r)} left`);

function why(s: Source): string {
  if (s.budgetId == null) return `Spare cash this month · up to ${money(s.left)}`;
  const bits = [`${money(s.left)} left`];
  if (s.billsDue > 0) bits.push(`${money(s.billsDue)} of bills still to pay`);
  if (s.spare < s.left) bits.push(s.spare > 0 ? `likely to spare ${money(s.spare)}` : 'likely to need it');
  if (s.essential) bits.push('Essential');
  return bits.join(' · ');
}

export function CoverSheet({ budgetId, month, onClose, onDone }: { budgetId: number; month: string; onClose: () => void; onDone: () => void }) {
  const { toast, refresh } = useApp();
  const { data: o, error } = useData<Options>(() => api.get(`/api/budgets/${budgetId}/cover${qs({ month })}`), [budgetId, month]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Start from Coil's suggestion.
  useEffect(() => {
    if (!o) return;
    setAmounts(Object.fromEntries(o.sources.map((s) => [key(s.budgetId), s.suggested ? penceToInput(s.suggested) : ''])));
  }, [o]);

  const parts = useMemo(() => (o?.sources ?? []).map((s) => {
    const raw = amounts[key(s.budgetId)] ?? '';
    return { budgetId: s.budgetId, amount: raw.trim() === '' ? 0 : parseAmount(raw) ?? NaN };
  }), [o, amounts]);
  const total = parts.reduce((n, p) => n + (Number.isFinite(p.amount) ? p.amount : 0), 0);
  const typed = parts.filter((p) => p.amount !== 0);

  // The before and after, worked out by the server exactly as saving would, a moment after typing stops.
  useEffect(() => {
    if (!o || !typed.length) { setPreview(null); setProblem(null); return; }
    if (typed.some((p) => !Number.isFinite(p.amount) || p.amount < 0)) { setPreview(null); setProblem('Enter amounts like 12.50'); return; }
    let live = true;
    const t = setTimeout(() => {
      api.post<Preview>(`/api/budgets/${budgetId}/cover/preview`, { month, parts: typed })
        .then((p) => { if (live) { setPreview(p); setProblem(null); } })
        .catch((e) => { if (live) { setPreview(null); setProblem(e.message); } });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o, JSON.stringify(typed)]);

  async function cover(e?: React.FormEvent) {
    e?.preventDefault();
    if (!o || !preview || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ id: number; name: string; total: number; stillOver: number; from: { name: string; amount: number }[] }>(`/api/budgets/${budgetId}/cover`, { month, parts: typed });
      const from = r.from.map((p) => p.name).join(' and ');
      onDone();
      toast(`Covered ${money(r.total)} of ${r.name} from ${from}`, 'ok', {
        label: 'Undo',
        run: async () => {
          try { await api.post(`/api/budgets/covers/${r.id}/undo`, {}); toast('Cover undone'); refresh(); } catch (err: any) { toast(err.message, 'error'); }
        },
      });
      refresh();
    } catch (err: any) {
      setProblem(err.message);
    } finally { setBusy(false); }
  }

  const title = o ? `Cover ${o.budget.name}` : 'Cover overspending';
  if (error) return <Modal title={title} onClose={onClose}><p className="form-error">{error}</p></Modal>;
  if (!o) return <Modal title={title} onClose={onClose}><div className="loading" /></Modal>;

  const none = o.sources.length === 0;
  const still = o.over - total;
  const footer = none
    ? <><span className="spacer" /><button type="button" className="btn" onClick={onClose}>Close</button></>
    : <><span id="cover-tally" className="muted small cover-tally" aria-live="polite">{total > 0 ? (still > 0 ? `${money(total)} covered · ${money(still)} still over` : `All ${money(o.over)} covered`) : 'Choose an amount'}</span>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="cover-form" className="btn btn-primary" disabled={!preview || busy || !!problem}>{total > 0 ? `Cover ${money(total)}` : 'Cover'}</button></>;

  return (
    <Modal title={title} onClose={onClose} footer={footer}>
      <form id="cover-form" className="form cover" onSubmit={cover}>
        <p className="cover-lead">
          <strong>{o.budget.name}</strong> is <strong className="tone-bad">{money(o.over)} over</strong> in {monthLabel(o.month)}.
          {' '}Move money from {o.sources.some((s) => s.budgetId == null) ? 'Unallocated or another budget' : 'another budget'} for {o.current ? 'this month' : monthLabel(o.month)} only. No money moves between accounts, and next month’s limits stay as they are.
        </p>

        {none ? (
          <p className="muted">No other monthly budget has money left in {monthLabel(o.month)}{o.current ? ', and Unallocated has nothing spare' : ''}. It stays over; you could raise its limit instead.</p>
        ) : (
          <fieldset className="cover-sources">
            <legend className="field-label">Cover it from</legend>
            {o.sources.map((s) => {
              const k = key(s.budgetId);
              const id = `cover-${k}`;
              return (
                <div key={k} className="cover-source">
                  {s.budgetId == null
                    ? <span className="cover-unalloc" aria-hidden="true"><Icon name="cash" size={18} /></span>
                    : <Bubble colour={s.colour!} icon={s.icon} size={32} />}
                  <label htmlFor={id} className="grow">
                    <span className="cover-name">{s.name}</span>
                    <span className="muted small">{why(s)}</span>
                  </label>
                  <div className="amount-field compact"><span>£</span>
                    <input id={id} inputMode="decimal" placeholder="0.00" value={amounts[k] ?? ''} aria-describedby="cover-tally"
                      onChange={(e) => setAmounts({ ...amounts, [k]: e.target.value })} />
                  </div>
                </div>
              );
            })}
            {o.suggestedTotal < o.over && <p className="muted small">Coil’s suggestion covers {money(o.suggestedTotal)}: the rest would come from Essentials or money budgets look likely to need, so it’s left for you to choose.</p>}
          </fieldset>
        )}

        {problem && <p className="form-error" role="alert">{problem}</p>}

        {preview && (
          <div className="cover-impact" aria-live="polite">
            <span className="field-label">Before and after</span>
            <ul>
              {preview.before.budgets.map((b, i) => {
                const a = preview.after.budgets[i];
                return (
                  <li key={b.id} className="cover-row">
                    <span className="grow">{b.name}</span>
                    <span className={b.remaining < 0 ? 'tone-bad' : 'muted'}>{left(b.remaining)}</span>
                    <Icon name="chevron-right" size={14} className="muted" />
                    <span className={`cover-after ${a.remaining < 0 ? 'tone-bad' : ''}`}>{left(a.remaining)}</span>
                  </li>
                );
              })}
              {preview.before.unallocated != null && (
                <li className="cover-row">
                  <span className="grow">Unallocated</span>
                  <Money value={preview.before.unallocated} className="muted" />
                  <Icon name="chevron-right" size={14} className="muted" />
                  <Money value={preview.after.unallocated!} className="cover-after" />
                </li>
              )}
              <li className="cover-row cover-total">
                <span className="grow">{monthLabel(o.month)}’s budgets</span>
                <Money value={preview.before.total} className="muted" />
                <Icon name="chevron-right" size={14} className="muted" />
                <Money value={preview.after.total} className="cover-after" />
              </li>
            </ul>
            <p className="muted small">
              {preview.after.unallocated != null && preview.after.unallocated !== preview.before.unallocated
                ? 'Unallocated goes up because the budgets that give no longer hold that money back. '
                : preview.after.unallocated != null ? 'Unallocated stays the same: the overspend has already come out of your cash. ' : ''}
              Free to spend doesn’t change: it follows what you actually spend.
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** Covers a budget was part of this month, with Undo. Used in the budget's own sheet. */
export function CoverHistoryList({ budgetId, month, name }: { budgetId: number; month: string; name: string }) {
  const { toast, refresh } = useApp();
  const { data } = useData<CoverHistory[]>(() => api.get(`/api/budgets/${budgetId}/covers${qs({ month })}`), [budgetId, month]);
  const [confirm, confirmEl] = useConfirm();
  if (!data || !data.length) return null;
  async function undo(h: CoverHistory) {
    const gave = h.total < 0;
    const msg = gave
      ? `${h.parts.map((p) => p.name.replace(/^To /, '')).join(' and ')} gives back the ${money(-h.total)} ${name} lent it, and may be over again.`
      : `${name} gives back ${money(h.total)} (${h.parts.map((p) => `${money(p.amount)} to ${p.name}`).join(', ')}) and may be over again.`;
    if (!(await confirm(msg, { title: 'Undo this cover?', label: 'Undo cover' }))) return;
    try { await api.post(`/api/budgets/covers/${h.id}/undo`, {}); toast('Cover undone'); refresh(); } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <div className="cover-history">
      <span className="field-label">Covers in {monthLabel(month)}</span>
      <ul>
        {data.map((h) => (
          <li key={h.id} className={`cover-row ${h.undoneAt ? 'cover-undone' : ''}`}>
            <span className="grow">
              {h.total > 0 ? `From ${h.parts.map((p) => p.name).join(', ')}` : h.parts.map((p) => p.name).join(', ')}
              <span className="muted small"> · {timeAgo(h.createdAt)}{h.undoneAt ? (h.undoReason === 'period' ? ' · undone when its period changed' : ' · undone') : ''}</span>
            </span>
            <Money value={h.total} sign className={h.undoneAt ? 'muted' : ''} />
            {!h.undoneAt && <button type="button" className="btn btn-sm" onClick={() => undo(h)} aria-label={`Undo the cover of ${money(Math.abs(h.total))}`}>Undo</button>}
          </li>
        ))}
      </ul>
      {confirmEl}
    </div>
  );
}
