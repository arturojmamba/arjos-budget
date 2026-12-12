/**
 * Unallocated (docs/specs/unallocated.md): the money in your current accounts that nothing is waiting for
 * before your next pay, worked out line by line, and what moving some of it would do.
 */
import React, { useState } from 'react';
import { api } from '../api.ts';
import { money, parseAmount, penceToInput, shortDate } from '../format.ts';
import { Card, Field, Money, Segmented, Stat, useApp, useData, LoadError } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';

interface Line { name: string; amount: number; date?: string | null; note?: string }
export interface UnallocatedData {
  today: string; until: string; nextPay: string | null; hasPay: boolean;
  accounts: { id: number; name: string; balance: number; withAJob: number; available: number; dataTo: string | null; source: 'import' | 'manual' | 'none' }[];
  available: number;
  incoming: { items: Line[]; total: number };
  due: { items: Line[]; total: number };
  budgets: { items: (Line & { budgetId: number })[]; total: number; usual: boolean };
  saving: { items: Line[]; total: number };
  keepAtLeast: number;
  unallocated: number;
  notes: string[];
  targets: { goals: { id: number; name: string; accountId: number; accountName: string }[]; investments: { id: number; name: string }[]; budgets: { id: number; name: string; limit: number; percent: boolean }[] };
}

/** What a move would do, the same sum as server/unallocated.ts tryMove. */
export function tryMove(u: Pick<UnallocatedData, 'unallocated' | 'keepAtLeast'>, amount: number) {
  const after = u.unallocated - amount;
  const keepLeft = Math.max(0, Math.min(u.keepAtLeast, u.keepAtLeast + after));
  return { after, keepLeft, intoKeep: Math.max(0, u.keepAtLeast - keepLeft), short: Math.max(0, -(after + u.keepAtLeast)) };
}

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export function Unallocated() {
  const { data, error, reload, loading } = useData<UnallocatedData>(() => api.get('/api/unallocated'), []);
  if (error) return <div className="page"><LoadError title="Unallocated didn’t load" error={error} onRetry={reload} /></div>;
  if (!data) return <div className="page"><div className="loading" /></div>;
  const u = data;
  const left = u.unallocated;
  return (
    <div className={`page unalloc ${loading ? 'stale' : ''}`}>
      <div className="stats stats-lead">
        <Stat label="Unallocated" value={<Money value={left} />} tone={left < 0 ? 'bad' : undefined}
          sub={left >= 0 ? `Nothing is waiting for it before ${u.hasPay ? `your pay on ${day(u.nextPay!)}` : `the end of ${new Date(`${u.until}T00:00:00`).toLocaleDateString('en-GB', { month: 'long' })}`}` : `Short by ${money(-left)} before ${u.hasPay ? 'your pay' : 'the month ends'}`} />
        <Stat label="Available cash" value={<Money value={u.available} />} sub={`${u.accounts.length} current account${u.accounts.length === 1 ? '' : 's'}, less goal money`} />
        <Stat label="Keep at least" value={<Money value={u.keepAtLeast} />} sub="Your safety margin" />
      </div>

      <div className="unalloc-grid">
        <Breakdown u={u} onChanged={reload} />
        <TryMove u={u} onDone={reload} />
      </div>
    </div>
  );
}

function Breakdown({ u, onChanged }: { u: UnallocatedData; onChanged: () => void }) {
  const { toast } = useApp();
  const [editKeep, setEditKeep] = useState(false);
  const [keep, setKeep] = useState(penceToInput(u.keepAtLeast));
  async function saveKeep() {
    const p = parseAmount(keep);
    if (p == null) { toast('Enter an amount, like 200', 'error'); return; }
    try { await api.put('/api/unallocated/keep', { amount: p }); setEditKeep(false); onChanged(); } catch (e: any) { toast(e.message, 'error'); }
  }
  const group = (sign: '−' | '+', title: string, total: number, items: Line[], empty: string, hint?: string) => (
    <li className="ua-group">
      <div className="ua-row ua-head"><span className="ua-sign" aria-hidden="true">{sign}</span><span className="grow">{title}</span><Money value={total} /></div>
      {items.length ? (
        <ul className="ua-items">
          {items.map((i, k) => (
            <li key={k} className="ua-row ua-item">
              <span className="grow"><span className="ua-name">{i.name}</span>{(i.date || i.note) && <span className="muted small">{[i.date ? (i.date === u.today ? 'Today' : day(i.date)) : null, i.note].filter(Boolean).join(' · ')}</span>}</span>
              <Money value={i.amount} />
            </li>
          ))}
        </ul>
      ) : <p className="muted small ua-empty">{empty}</p>}
      {hint && <p className="muted small ua-empty">{hint}</p>}
    </li>
  );
  return (
    <Card title="How it’s worked out" className="ua-breakdown"
      action={<span className="muted small">Today to {day(u.until)}</span>}>
      <ul className="ua-list">
        <li className="ua-group">
          <div className="ua-row ua-head"><span className="ua-sign" aria-hidden="true" /><span className="grow">Available cash</span><Money value={u.available} /></div>
          <ul className="ua-items">
            {u.accounts.map((a) => (
              <li key={a.id} className="ua-row ua-item">
                <span className="grow"><span className="ua-name">{a.name}</span>
                  <span className="muted small">{a.dataTo ? `${a.source === 'import' ? 'Statement' : 'Entries'} to ${day(a.dataTo)}` : 'No transactions yet'}{a.withAJob > 0 ? ` · ${money(a.withAJob)} of it is goal money` : ''}</span></span>
                <Money value={a.available} />
              </li>
            ))}
          </ul>
        </li>
        {u.incoming.items.length > 0 && group('+', 'Coming in before then', u.incoming.total, u.incoming.items, '')}
        {group('−', 'Due before payday', u.due.total, u.due.items, 'Nothing is due before your pay.')}
        {group('−', u.budgets.usual ? 'Usual everyday spending' : 'Left in your budgets', u.budgets.total, u.budgets.items, 'Your budgets are used up for this month.')}
        {group('−', 'Planned saving', u.saving.total, u.saving.items, 'No saving is planned before your pay.')}
        <li className="ua-group">
          <div className="ua-row ua-head"><span className="ua-sign" aria-hidden="true">−</span><span className="grow">Keep at least</span>
            {!editKeep && <button className="link-btn" onClick={() => { setKeep(penceToInput(u.keepAtLeast)); setEditKeep(true); }}>Change</button>}
            <Money value={u.keepAtLeast} /></div>
          {editKeep && (
            <form className="ua-keep reveal" onSubmit={(e) => { e.preventDefault(); saveKeep(); }}>
              <div className="amount-field"><span>£</span><input autoFocus inputMode="decimal" value={keep} onChange={(e) => setKeep(e.target.value)} aria-label="Keep at least" /></div>
              <button className="btn btn-sm btn-primary" type="submit">Save</button>
              <button className="btn btn-sm" type="button" onClick={() => setEditKeep(false)}>Cancel</button>
            </form>
          )}
        </li>
        <li className={`ua-total ${u.unallocated < 0 ? 'tone-bad' : ''}`}>
          <span className="ua-sign" aria-hidden="true">=</span><strong className="grow">Unallocated</strong><strong><Money value={u.unallocated} /></strong>
        </li>
      </ul>
      {u.notes.length > 0 && <ul className="ua-notes">{u.notes.map((n, i) => <li key={i} className="muted small"><Icon name="info" size={14} /> {n}</li>)}</ul>}
    </Card>
  );
}

type Into = 'goal' | 'investment' | 'budget';

function TryMove({ u, onDone }: { u: UnallocatedData; onDone: () => void }) {
  const { toast, refresh } = useApp();
  const t = u.targets;
  const kinds = ([['goal', 'A goal', t.goals.length], ['investment', 'An investment', t.investments.length], ['budget', 'A budget', t.budgets.length]] as const).filter((k) => k[2] > 0);
  const [into, setInto] = useState<Into>(kinds[0]?.[0] ?? 'goal');
  const [target, setTarget] = useState<number | null>(null);
  const [amount, setAmount] = useState('100');
  const [from, setFrom] = useState<number | null>(u.accounts[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const options = into === 'goal' ? t.goals.map((g) => ({ id: g.id, name: g.name, sub: g.accountName }))
    : into === 'investment' ? t.investments.map((i) => ({ id: i.id, name: i.name, sub: null }))
    : t.budgets.map((b) => ({ id: b.id, name: b.name, sub: `${money(b.limit)} a month`, disabled: b.percent }));
  const chosen = options.find((o) => o.id === target) ?? options.find((o: any) => !o.disabled) ?? null;
  const pence = parseAmount(amount);
  const r = pence != null && pence > 0 ? tryMove(u, pence) : null;

  if (!kinds.length) {
    return <Card title="Try moving money"><p className="muted">Add a goal, an investment account or a budget to try moving money into it.</p></Card>;
  }

  async function act() {
    if (!chosen || pence == null || pence <= 0) return;
    setBusy(true);
    try {
      if (into === 'budget') {
        const res = await api.post<any>('/api/unallocated/assign', { budgetId: chosen.id, amount: pence });
        toast(`${res.name} is now ${money(res.after)} a month. Unallocated: ${money(res.now.unallocated)}. No money moved.`);
      } else {
        const res = await api.post<any>('/api/unallocated/move', { [into === 'goal' ? 'goalId' : 'accountId']: chosen.id, fromAccountId: from, amount: pence });
        toast(`${res.transferred ? `Transfer of ${money(pence)} to ${res.to} recorded` : `${money(pence)} set aside for ${res.to}`}. Unallocated: ${money(res.now.unallocated)}.`);
      }
      onDone(); refresh();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  }

  const sameAccount = into === 'goal' && chosen && t.goals.find((g) => g.id === chosen.id)?.accountId === from;
  return (
    <Card title="Try moving money" className="ua-try">
      <Segmented value={into} onChange={(v) => { setInto(v); setTarget(null); }} options={kinds.map(([v, label]) => ({ value: v, label }))} />
      <div className="ua-try-fields">
        <Field label={into === 'goal' ? 'Goal' : into === 'investment' ? 'Account' : 'Budget'} hint={chosen?.sub ? (into === 'goal' ? `In ${chosen.sub}` : chosen.sub) : undefined}>
          <select value={chosen?.id ?? ''} onChange={(e) => setTarget(Number(e.target.value))}>
            {options.map((o: any) => <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}{o.disabled ? ' (a % of pay)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Amount">
          <div className="amount-field"><span>£</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to try" /></div>
        </Field>
      </div>

      {r ? (
        <div className={`ua-effect ${r.short ? 'is-short' : r.intoKeep ? 'is-keep' : ''}`} aria-live="polite">
          <div className="ua-effect-row"><span className="muted">Unallocated</span><span className="ua-from-to"><Money value={u.unallocated} /> <Icon name="chevron-right" size={14} /> <strong className={r.after < 0 ? 'tone-bad' : ''}><Money value={r.after} /></strong></span></div>
          <div className="ua-effect-row"><span className="muted">Keep at least</span><span className="ua-from-to"><Money value={u.keepAtLeast} /> <Icon name="chevron-right" size={14} /> <strong className={r.intoKeep ? 'tone-warn' : ''}><Money value={r.keepLeft} /></strong></span></div>
          <p className="ua-say">
            {r.short ? <><Icon name="alert" size={14} /> You’d be {money(r.short)} short before {u.hasPay ? 'your pay' : 'the month ends'}, even using all you keep.</>
              : r.intoKeep ? <><Icon name="alert" size={14} /> {money(r.intoKeep)} of it would come out of what you keep as a safety margin.</>
              : <><Icon name="check" size={14} /> It fits in what’s unallocated. Your safety margin stays whole.</>}
          </p>
        </div>
      ) : <p className="muted small">Enter an amount to see what it would do.</p>}

      <div className="ua-commit">
        {into === 'budget' ? (
          <>
            <p className="muted small">Assigning raises the {chosen?.name ?? ''} limit from this month. It changes your plan; no money moves.</p>
            <button className="btn btn-primary" disabled={!r || !chosen || busy} onClick={act}>Assign {pence ? money(pence) : ''} to {chosen?.name ?? 'budget'}</button>
          </>
        ) : (
          <>
            <p className="muted small">Trying changes nothing. When you’ve made the transfer at your bank, record it here so your balances match.</p>
            <div className="ua-commit-row">
              <Field label="From">
                <select value={from ?? ''} onChange={(e) => setFrom(Number(e.target.value))}>
                  {u.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </Field>
              <button className="btn btn-primary" disabled={!r || !chosen || !from || busy} onClick={act}>{sameAccount ? 'Set it aside' : 'Record the transfer'}</button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
