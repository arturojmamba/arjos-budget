/**
 * Set up Coil, on Overview for someone new (server/setup.ts): your main account, a statement for it,
 * then your pay and the month it pays for. One step and one main button at a time; "Later" leaves a
 * Resume card in its place, and the step is kept on the server so it resumes anywhere.
 */
import React, { useEffect, useRef, useState } from 'react';
import { startDemo } from './Demo.tsx';
import { api, qs, type SetupStatus } from '../api.ts';
import { dayShort, monthLabel, parseAmount, penceToInput } from '../format.ts';
import { Field, useApp } from './ui.tsx';
import { navigate } from '../router.ts';

const STEPS = ['Main account', 'A statement', 'Your pay'];

export function SetupGuide({ status }: { status: SetupStatus }) {
  const { refresh, toast, meta } = useApp();
  const st = status.state!;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headRef = useRef<HTMLHeadingElement>(null);
  // Each new step takes focus at its heading, so a keyboard or screen reader carries straight on.
  const firstRender = useRef(true);
  useEffect(() => { if (firstRender.current) { firstRender.current = false; return; } headRef.current?.focus(); }, [st.step, st.later]);

  async function act(body: object, done?: string) {
    setBusy(true); setError(null);
    try { await api.put('/api/setup', body); if (done) toast(done); refresh(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  if (st.later) return (
    <section className="card setup-resume" aria-labelledby="setup-h">
      <div className="grow">
        <h2 id="setup-h" ref={headRef} tabIndex={-1}>Set up Coil · {st.step - 1} of 3 done</h2>
        <p className="small muted">Next: {['', 'set up your main account', 'import a statement', 'confirm your pay'][st.step]}. It stays here until it's done.</p>
      </div>
      <button className="btn btn-primary" onClick={() => act({ action: 'resume' })}>Resume</button>
    </section>
  );

  return (
    <section className="card setup-card" aria-labelledby="setup-h">
      <p className="small muted setup-kicker">Set up Coil · step {st.step} of 3</p>
      <ol className="setup-steps" aria-label="Steps">
        {STEPS.map((t, i) => (
          <li key={t} className={i + 1 < st.step ? 'done' : i + 1 === st.step ? 'current' : ''} aria-current={i + 1 === st.step ? 'step' : undefined}>
            {i + 1 < st.step ? '✓ ' : ''}{t}<span className="sr-only">{i + 1 < st.step ? ', done' : ''}</span>
          </li>
        ))}
      </ol>
      {st.step === 1 && <AccountStep headRef={headRef} busy={busy} today={meta.today} onSave={(b) => act({ action: 'account', ...b })} onLater={() => act({ action: 'later' })} />}
      {st.step === 2 && status.account && (
        <>
          <h2 ref={headRef} tabIndex={-1}>Import a statement for {status.account.name}</h2>
          <p className="muted setup-say">Download a CSV, OFX or QIF from your bank. Coil spots duplicates and transfers between your accounts.</p>
          <div className="setup-acts">
            <button className="btn btn-primary" onClick={() => navigate(`/import${qs({ accountId: status.account!.id })}`)}>Choose a statement</button>
            <button className="btn" disabled={busy} onClick={() => act({ action: 'statement', how: 'manual' })}>I'll add transactions by hand</button>
            <button className="link-btn" onClick={() => act({ action: 'later' })}>Later</button>
          </div>
        </>
      )}
      {st.step === 3 && status.account && <PayStep headRef={headRef} status={status} busy={busy} onSave={(b, payday) => act({ action: 'pay', ...b }, payday ? `Pay confirmed. Your next payday is ${dayShort(payday)}.` : 'Pay confirmed.')}
        onIrregular={() => act({ action: 'irregular' }, 'Done. Free to spend counts what arrives each month.')} onLater={() => act({ action: 'later' })} />}
      {error && <p className="form-error" role="alert">{error}</p>}
      {st.step === 1 && <p className="small muted setup-demo">Just looking? <button className="link-btn" onClick={() => startDemo().catch((e) => toast(e.message, 'error'))}>Try with demo data</button> first. Your own stays empty and untouched.</p>}
    </section>
  );
}

function AccountStep({ headRef, busy, today, onSave, onLater }: {
  headRef: React.Ref<HTMLHeadingElement>; busy: boolean; today: string;
  onSave: (b: { name: string; balance: number; balanceDate: string }) => void; onLater: () => void;
}) {
  const [name, setName] = useState('');
  const [balance, setBalance] = useState('');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const pence = parseAmount(balance);
    if (!name.trim()) return setError('Give the account a name');
    if (pence == null) return setError('Enter the balance, for example 1,240.18');
    onSave({ name: name.trim(), balance: pence, balanceDate: date });
  };
  return (
    <form onSubmit={save}>
      <h2 ref={headRef} tabIndex={-1}>Set up your main account</h2>
      <p className="muted setup-say">The account your pay goes into. Coil works forward from a balance on a date you know. Add the others later.</p>
      <div className="setup-fields">
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Northbank Current" autoComplete="off" /></Field>
        <Field label="Balance"><input value={balance} onChange={(e) => setBalance(e.target.value)} inputMode="decimal" placeholder="0.00" /></Field>
        <Field label="On"><input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="setup-acts">
        <button className="btn btn-primary" type="submit" disabled={busy}>Save and continue</button>
        <button className="link-btn" type="button" onClick={onLater}>Later</button>
      </div>
    </form>
  );
}

function PayStep({ headRef, status, busy, onSave, onIrregular, onLater }: {
  headRef: React.Ref<HTMLHeadingElement>; status: SetupStatus; busy: boolean;
  onSave: (b: { amount: number; schedule: 'fixed' | 'last_working_day'; day: number }, payday?: string) => void; onIrregular: () => void; onLater: () => void;
}) {
  const s = status.suggestion;
  const [amount, setAmount] = useState(s ? penceToInput(s.amount) : '');
  const [schedule, setSchedule] = useState<'fixed' | 'last_working_day'>(s?.schedule ?? 'last_working_day');
  const [day, setDay] = useState(s?.day ?? 25);
  const [preview, setPreview] = useState<{ payday: string; funds: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.get<{ payday: string; funds: string }>(`/api/setup/payday${qs({ schedule, day })}`).then((p) => live && setPreview(p)).catch(() => live && setPreview(null));
    return () => { live = false; };
  }, [schedule, day]);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const pence = parseAmount(amount);
    if (pence == null || pence <= 0) return setError('Enter your take-home pay, for example 2,400.00');
    onSave({ amount: pence, schedule, day }, preview?.payday);
  };
  const late = preview && preview.funds !== preview.payday.slice(0, 7);
  return (
    <form onSubmit={save}>
      <h2 ref={headRef} tabIndex={-1}>Confirm your pay</h2>
      <p className="muted setup-say">{s ? `Coil found ${s.name} on ${dayShort(s.date)} in your statement.` : 'Tell Coil about your main income.'} It sets your payday and which month each payday pays for.</p>
      <div className="setup-fields">
        <Field label="Take-home pay"><input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" /></Field>
        <Field label="Paid on">
          <select value={schedule} onChange={(e) => setSchedule(e.target.value as any)}>
            <option value="last_working_day">The last working day</option>
            <option value="fixed">A fixed day</option>
          </select>
        </Field>
        {schedule === 'fixed'
          ? <Field label="Day of the month"><input type="number" min={1} max={31} value={day} onChange={(e) => setDay(Number(e.target.value))} /></Field>
          : <Field label="Into"><input value={status.account!.name} readOnly /></Field>}
      </div>
      {preview && (
        <p className="setup-funds" aria-live="polite">
          Your next payday is <strong>{dayShort(preview.payday)}</strong>.{' '}
          {late ? <>Pay in the last few days of a month pays for the next one, so it funds <strong>{monthLabel(preview.funds).split(' ')[0]}</strong>.</>
            : <>It pays for <strong>{monthLabel(preview.funds).split(' ')[0]}</strong>, the month it lands in.</>}
        </p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="setup-acts">
        <button className="btn btn-primary" type="submit" disabled={busy}>Confirm pay</button>
        <button className="btn" type="button" disabled={busy} onClick={onIrregular}>My income is irregular</button>
        <button className="link-btn" type="button" onClick={onLater}>Later</button>
      </div>
    </form>
  );
}
