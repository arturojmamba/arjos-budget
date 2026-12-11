import React, { useEffect, useState } from 'react';
import { api, qs } from '../api.ts';
import { money, monthLabel, parseAmount, penceToInput, shortDate } from '../format.ts';
import { AccountSelect, Badge, Card, Empty, Field, Modal, Money, MoreOptions, Segmented, StepHeader, StepPane, useSteps, Stat, useApp, useConfirm, useData, usePageAdd, LoadError } from '../components/ui.tsx';
import { Icon, CatGlyph } from '../components/Icon.tsx';
import { navigate } from '../router.ts';
import { EmojiPicker } from './Categories.tsx';

type Status = 'done' | 'on_track' | 'behind' | 'no_target';
export interface Goal {
  id: number; name: string; icon: string | null; colour: string; mode: 'rest' | 'share'; archived: boolean; notes: string | null;
  account: { id: number; name: string; type: string; colour: string } | null;
  target: number | null; deadline: string | null; monthlyTarget: number | null; monthlyPercent: number | null; monthlyFixed: number | null;
  isEmergency: boolean; completedAt: string | null;
  saved: number; balance: number; progress: number | null; thisMonth: number; avg3: number;
  remaining: number | null; monthsLeft: number | null; neededPerMonth: number | null; eta: string | null; status: Status;
  contributed: number | null; growth: number | null; coverMonths: number | null;
  history: { month: string; saved: number; added: number }[];
}
interface GoalAccount { id: number; name: string; type: string; colour: string; balance: number; setAside: number; unassigned: number; overAssigned: number; hasRest: boolean }
export interface GoalList {
  goals: Goal[]; accounts: GoalAccount[];
  withoutGoals: { id: number; name: string; type: string; colour: string; balance: number }[];
  essentials: number; takeHome: number | null;
  totals: { saved: number; target: number; thisMonth: number; monthlyTarget: number; done: number; count: number };
}

const TYPE_LABEL: Record<string, string> = { savings: 'Savings', pot: 'Pot', investment: 'Investing', current: 'Current account', cash: 'Cash' };
const pctText = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 1)}%`;

export function Goals() {
  const { meta } = useApp();
  const [showArchived, setShowArchived] = useState(false);
  const { data, error } = useData<GoalList>(() => api.get(`/api/goals${qs({ archived: showArchived ? 1 : undefined })}`), [showArchived]);
  const [editing, setEditing] = useState<Goal | { accountId?: number; name?: string; emergency?: boolean } | null>(null);
  usePageAdd('New goal', () => setEditing({}));
  const [moving, setMoving] = useState<Goal | null>(null);

  if (error) return <LoadError title="Couldn't load goals" error={error} />;
  if (!data) return <div className="loading" />;
  const live = data.goals.filter((g) => !g.archived);
  const archived = data.goals.filter((g) => g.archived);
  const t = data.totals;

  return (
    <div className="page">
      <div className="stats stats-lead">
        <Stat label="In your goals" value={<Money value={t.saved} />} sub={t.target ? `of ${money(t.target, { compact: true })} in targets` : `${t.count} goal${t.count === 1 ? '' : 's'}`} />
        <Stat label={`Added in ${monthLabel(meta.currentMonth, true)}`} value={<Money value={t.thisMonth} />} tone={t.thisMonth > 0 ? 'saved' : t.thisMonth < 0 ? 'bad' : undefined}
          sub={t.monthlyTarget ? `${money(t.monthlyTarget, { compact: true })} a month planned` : 'Set monthly amounts to plan ahead'} />
        <Stat label="Goals reached" value={<span>{t.done} <span className="muted small">of {live.filter((g) => g.target).length}</span></span>} sub="Goals with a target" />
      </div>

      {live.length === 0 && (
        <Card><Empty icon="piggy-bank" title="No goals yet">
          Give your savings a purpose: an emergency fund, a holiday, a house deposit. A goal follows the real balance of the account it's in, so progress updates on its own as you import.
        </Empty></Card>
      )}

      {data.accounts.map((a) => {
        const goals = live.filter((g) => g.account?.id === a.id);
        if (!goals.length) return null;
        return (
          <section key={a.id} className="stack" style={{ gap: 12 }}>
            <div className="goal-acct-head">
              <span className="acct-colour" style={{ background: a.colour }} />
              <h2>{a.name}</h2>
              <span className="muted small">{TYPE_LABEL[a.type] ?? a.type} · <Money value={a.balance} /></span>
              {goals.length > 1 || a.setAside > 0 ? <span className="muted small">· {money(a.setAside)} set aside</span> : null}
              {a.unassigned > 0 && <Badge tone="info">{money(a.unassigned)} not in a goal</Badge>}
              {a.overAssigned > 0 && <Badge tone="bad">{money(a.overAssigned)} more set aside than is in the account</Badge>}
              <span className="spacer" />
              <button className="btn btn-sm" onClick={() => setEditing({ accountId: a.id })}><Icon name="plus" size={14} /> Add a goal here</button>
            </div>
            <div className="goal-grid">
              {goals.map((g) => <GoalCard key={g.id} g={g} onEdit={() => setEditing(g)} onMove={() => setMoving(g)} />)}
            </div>
          </section>
        );
      })}

      {data.withoutGoals.length > 0 && (
        <Card title="Savings without a goal">
          <p className="muted small" style={{ marginBottom: 12 }}>Turn one into a goal to track it here.</p>
          <div className="row gap" style={{ flexWrap: 'wrap' }}>
            {data.withoutGoals.map((a) => (
              <button key={a.id} className="chip-btn" onClick={() => setEditing({ accountId: a.id, name: a.name, emergency: /emergency/i.test(a.name) })}>
                <span className="dot" style={{ background: a.colour }} />{a.name} · {money(a.balance)} <Icon name="plus" size={14} />
              </button>
            ))}
          </div>
        </Card>
      )}

      <div>
        <button className="link-btn small" onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Hide finished and archived goals' : 'Show finished and archived goals'}</button>
        {showArchived && (archived.length === 0 ? <p className="muted small">None yet.</p> : (
          <div className="goal-grid reveal" style={{ marginTop: 12 }}>
            {archived.map((g) => <GoalCard key={g.id} g={g} onEdit={() => setEditing(g)} onMove={() => setMoving(g)} />)}
          </div>
        ))}
      </div>

      {editing && <GoalForm goal={'id' in editing ? editing : null} preset={'id' in editing ? undefined : editing} list={data} onClose={() => setEditing(null)} />}
      {moving && <MoveModal g={moving} list={data} onClose={() => setMoving(null)} />}
    </div>
  );
}

function Ring({ value, colour, size = 64, children }: { value: number; colour: string; size?: number; children?: React.ReactNode }) {
  const r = 26, c = 2 * Math.PI * r;
  return (
    <span className="ring" style={{ width: size, height: size }}>
      <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="7" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={colour} strokeWidth="7" strokeLinecap="round"
          strokeDasharray={`${Math.max(0, Math.min(1, value)) * c} ${c}`} transform="rotate(-90 32 32)" />
      </svg>
      <span className="ring-inner">{children}</span>
    </span>
  );
}

function GoalCard({ g, onEdit, onMove }: { g: Goal; onEdit: () => void; onMove: () => void }) {
  const { meta, refresh, toast } = useApp();
  let pace: React.ReactNode = null;
  if (g.status === 'done') pace = <span className="tone-good"><Icon name="check" size={14} /> Reached{g.completedAt ? ` on ${shortDate(g.completedAt)}` : ''}</span>;
  else if (g.target && g.deadline && g.neededPerMonth != null) {
    pace = g.status === 'behind'
      ? <span className="tone-warn">Needs {money(g.neededPerMonth)} a month to get there by {shortDate(g.deadline)}{g.avg3 > 0 ? `. You've averaged ${money(g.avg3, { compact: true })}` : ''}</span>
      : <span>{money(g.neededPerMonth)} a month gets you there by {shortDate(g.deadline)}</span>;
  } else if (g.target && g.eta) pace = <span>At this pace, there by <strong>{monthLabel(g.eta)}</strong></span>;
  else if (g.target) pace = <span className="muted">Add money regularly to see when you'll get there</span>;
  else pace = g.avg3 > 0 ? <span>Averaging {money(g.avg3)} a month</span> : null;
  const done = g.status === 'done';
  const monthPct = g.monthlyTarget ? Math.max(0, Math.min(1, g.thisMonth / g.monthlyTarget)) : null;
  async function finish() {
    await api.put(`/api/goals/${g.id}`, { archived: true });
    toast(`${g.name} moved to finished goals`);
    refresh();
  }

  return (
    <div className={`card card-pad goal-card ${done ? 'goal-done' : ''} ${g.archived ? 'is-archived' : ''}`}>
      <div className="goal-top">
        <Ring value={g.progress ?? (g.saved > 0 ? 1 : 0)} colour={g.colour}><span className="goal-emoji"><CatGlyph icon={g.icon ?? '🎯'} size={20} /></span></Ring>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="budget-name">{g.name}
            {g.status === 'behind' && <Badge tone="warn">Behind</Badge>}
            {g.isEmergency && <Badge tone="info">Emergency fund</Badge>}
            {g.archived && <Badge>Archived</Badge>}
          </div>
          <div className="goal-figures">
            <Money value={g.saved} className="goal-saved" />
            {g.target ? <span className="muted small">of {money(g.target)} · {Math.round((g.progress ?? 0) * 100)}%</span> : null}
          </div>
        </div>
      </div>

      {!done && !g.archived && (g.monthlyTarget || g.thisMonth !== 0) ? (
        <div className="goal-month">
          <div className="row gap" style={{ justifyContent: 'space-between' }}>
            <span className="small">Added in {monthLabel(meta.currentMonth, true)}: <Money value={g.thisMonth} className={g.thisMonth > 0 ? 'amt-saved strong' : g.thisMonth < 0 ? 'tone-bad strong' : 'strong'} /></span>
            {g.monthlyTarget ? <span className="muted small">of {money(g.monthlyTarget)} planned{g.monthlyPercent ? ` (${pctText(g.monthlyPercent)} of pay)` : ''}</span> : null}
          </div>
          {monthPct != null && <div className="progress"><span className="progress-good" style={{ width: `${monthPct * 100}%`, background: g.colour }} /></div>}
        </div>
      ) : null}

      {pace && <p className="small goal-pace">{pace}</p>}
      {g.coverMonths != null && !done && (
        <p className="small muted goal-pace">Covers <strong className={g.coverMonths >= 3 ? 'tone-good' : 'tone-warn'}>{g.coverMonths.toFixed(1)} months</strong> of essentials. 3–6 months is the usual aim.</p>
      )}
      {g.growth != null && (
        <p className="small muted goal-pace">Money put in {money(g.contributed ?? 0)} · growth <span className={g.growth >= 0 ? 'tone-good' : 'tone-bad'}>{money(g.growth, { sign: true })}</span></p>
      )}

      <div className="budget-foot">
        <span className="row gap">
          {done && !g.archived ? <button className="btn btn-sm" onClick={finish}><Icon name="check" size={14} /> Mark as finished</button>
            : g.mode === 'share' && !g.archived ? <button className="btn btn-sm" onClick={onMove}><Icon name="plus" size={14} /> Add money</button>
            : !g.archived && <span className="muted small">Follows {g.account?.name ?? 'the account'}'s balance</span>}
        </span>
        <span className="row gap">
          {g.account && <button className="link-btn small" onClick={() => navigate(`/transactions${qs({ accountId: g.account!.id, month: 'all' })}`)}>Transactions</button>}
          <button className="link-btn small" onClick={onEdit}>Edit</button>
        </span>
      </div>
    </div>
  );
}

function GoalForm({ goal, preset, list, onClose }: { goal: Goal | null; preset?: { accountId?: number; name?: string; emergency?: boolean }; list: GoalList; onClose: () => void }) {
  const { accounts, refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const [name, setName] = useState(goal?.name ?? preset?.name ?? '');
  const [icon, setIcon] = useState<string | null>(goal?.icon ?? (preset?.emergency ? '🛡️' : '🎯'));
  const [accountId, setAccountId] = useState<number | null>(goal?.account?.id ?? preset?.accountId ?? null);
  const acctInfo = list.accounts.find((a) => a.id === accountId);
  const others = list.goals.filter((g) => !g.archived && g.account?.id === accountId && g.id !== goal?.id);
  const restGoal = others.find((g) => g.mode === 'rest');
  const restTaken = !!restGoal;
  const [mode, setMode] = useState<'rest' | 'share'>(goal?.mode ?? 'rest');
  useEffect(() => { if (!goal) setMode(restTaken ? 'share' : 'rest'); }, [accountId]); // eslint-disable-line
  const [target, setTarget] = useState(goal?.target ? penceToInput(goal.target) : '');
  const [deadline, setDeadline] = useState(goal?.deadline ?? '');
  const [monthlyMode, setMonthlyMode] = useState<'none' | 'amount' | 'percent'>(goal?.monthlyPercent ? 'percent' : goal?.monthlyFixed ? 'amount' : 'none');
  const [monthly, setMonthly] = useState(goal?.monthlyFixed ? penceToInput(goal.monthlyFixed) : '');
  const [percent, setPercent] = useState(goal?.monthlyPercent ? String(goal.monthlyPercent / 100) : '');
  const [emergency, setEmergency] = useState(goal?.isEmergency ?? preset?.emergency ?? false);
  const [startWith, setStartWith] = useState('');
  const [notes, setNotes] = useState(goal?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  // A new goal goes in steps: what it is, the target, then optional extras. Editing is one screen, with the
  // extras under More options (open when the goal uses them).
  const stepped = !goal;
  const { step, dir, go } = useSteps(setError);
  const hasEmergency = list.goals.some((g) => !g.archived && g.isEmergency && g.id !== goal?.id);
  const balance = acctInfo?.balance ?? accounts.find((a) => a.id === accountId)?.balance ?? 0;

  const saved = goal?.saved ?? 0;
  const tgt = parseAmount(target);
  const monthsTo = deadline ? Math.max(1, monthsBetweenClient(new Date().toISOString().slice(0, 7), deadline.slice(0, 7)) + 1) : null;
  const neededHint = tgt && monthsTo ? `${money(Math.ceil(Math.max(0, tgt - saved) / monthsTo))} a month gets you there` : null;
  const freeNow = acctInfo ? (acctInfo.hasRest ? (list.goals.find((g) => g.account?.id === accountId && g.mode === 'rest')?.saved ?? 0) : acctInfo.unassigned)
    : accounts.find((a) => a.id === accountId)?.balance ?? 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (stepped && step === 0) {
      if (!name.trim()) return setError('Give the goal a name');
      if (!accountId) return setError('Choose the account the money is in');
      return go(1);
    }
    return save();
  }

  async function save() {
    setError(null);
    const body = {
      name, icon, accountId, mode, target: target ? parseAmount(target) : null, deadline: deadline || null,
      monthlyTarget: monthlyMode === 'amount' ? parseAmount(monthly) : null,
      monthlyPercent: monthlyMode === 'percent' ? Math.round(Number(percent) * 100) : null,
      isEmergency: emergency, notes, startWith: !goal && mode === 'share' ? parseAmount(startWith || '0') || null : null,
    };
    if (target && !body.target) return setError('Enter the target, e.g. 5000');
    if (monthlyMode === 'amount' && !body.monthlyTarget) return setError('Enter the monthly amount');
    if (monthlyMode === 'percent' && !(body.monthlyPercent! > 0)) return setError('Enter a percentage, e.g. 10');
    try {
      if (goal) await api.put(`/api/goals/${goal.id}`, body);
      else await api.post('/api/goals', body);
      toast(goal ? 'Goal updated' : 'Goal added');
      refresh();
      onClose();
    } catch (err: any) { setError(err.message); }
  }
  async function archive() {
    if (!goal) return;
    await api.put(`/api/goals/${goal.id}`, { archived: !goal.archived });
    toast(goal.archived ? 'Goal restored' : 'Goal archived');
    refresh();
    onClose();
  }
  async function remove() {
    if (!goal) return;
    if (!(await confirm(`Delete ${goal.name}? No real money moves${goal.mode === 'share' ? '. What you set aside goes back to the rest of the account' : ''}.`))) return;
    await api.del(`/api/goals/${goal.id}`);
    toast('Goal deleted');
    refresh();
    onClose();
  }

  const whatFields = <>
        <div className="grid-2">
          <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Japan trip" /></Field>
          <Field label="Where the money is"><AccountSelect value={accountId} onChange={setAccountId} filter={(a) => !a.isLiability} /></Field>
        </div>
        {accountId && (others.length === 0 ? (
          <p className="muted small goal-how">
            {mode === 'rest' ? <>It follows the whole of {acctInfo?.name ?? 'this account'} ({money(balance)}). </> : <>You set money aside for it from {acctInfo?.name ?? 'this account'}. </>}
            <button type="button" className="link-btn small" onClick={() => setMode(mode === 'rest' ? 'share' : 'rest')}>{mode === 'rest' ? 'Only part of it?' : 'Use the whole account instead'}</button>
          </p>
        ) : restTaken ? (
          <p className="muted small goal-how">{others.map((o) => o.name).join(', ')} {others.length === 1 ? 'is' : 'are'} in this account too, so you set money aside for this one.</p>
        ) : (
          <Field label="How it's counted" hint={`Also in this account: ${others.map((o) => o.name).join(', ')}`}>
            <Segmented value={mode} onChange={setMode} options={[
              { value: 'rest', label: "What's left in the account" },
              { value: 'share', label: 'An amount I set aside' },
            ]} />
          </Field>
        ))}
        {!goal && mode === 'share' && accountId && (
          <Field label="Set aside now" hint={`${restGoal ? `Comes out of ${restGoal.name}, which has` : 'This account has'} ${money(Math.max(0, freeNow))} not set aside. You can add more later.`}>
            <div className="amount-field" style={{ maxWidth: 220 }}><span>£</span><input inputMode="decimal" value={startWith} onChange={(e) => setStartWith(e.target.value)} placeholder="0.00" /></div>
          </Field>
        )}
  </>;
  const targetFields = <>
        <div className="grid-2">
          <Field label="Target (optional)">
            <div className="amount-field"><span>£</span><input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="5000.00" /></div>
          </Field>
          <Field label="By (optional)" hint={neededHint ?? undefined}><input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
        </div>
        {(!hasEmergency || emergency) && (
          <label className="check"><input type="checkbox" checked={emergency} onChange={(e) => setEmergency(e.target.checked)} />
            <span><strong>This is my emergency fund</strong><br /><span className="muted small">Shows how many months of essentials it would cover.</span></span></label>
        )}
        {emergency && list.essentials > 0 && (
          <div className="hint-box" style={{ display: 'block' }}>
            <span className="small">Your essentials are about <strong>{money(list.essentials)}</strong> a month. Common targets:</span>
            <div className="row gap" style={{ marginTop: 8 }}>
              {[3, 6].map((n) => <button type="button" key={n} className="btn btn-sm" onClick={() => setTarget(penceToInput(list.essentials * n))}>{n} months · {money(list.essentials * n)}</button>)}
            </div>
          </div>
        )}
  </>;
  const extraFields = <>
          <Field label="Plan to add each month" hint="Shown against what you add.">
            <Segmented value={monthlyMode} onChange={setMonthlyMode} options={[{ value: 'none', label: 'No plan' }, { value: 'amount', label: 'A set amount' }, { value: 'percent', label: '% of take-home pay' }]} />
            {monthlyMode === 'amount' && <div className="amount-field" style={{ maxWidth: 220, marginTop: 8 }}><span>£</span><input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="500.00" /></div>}
            {monthlyMode === 'percent' && (
              <div className="row gap" style={{ marginTop: 8 }}>
                <div className="amount-field" style={{ maxWidth: 160 }}><input inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} placeholder="10" /><span>%</span></div>
                {list.takeHome && Number(percent) > 0 && <span className="muted small">{money(Math.round((list.takeHome * Number(percent)) / 100))} a month from {money(list.takeHome)} take-home</span>}
              </div>
            )}
          </Field>
          <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Flights booked in March" /></Field>
  </>;
  const iconField = <Field label="Icon"><EmojiPicker value={icon} onChange={setIcon} colour={goal?.colour ?? accounts.find((a) => a.id === accountId)?.colour ?? '#0ea5e9'} /></Field>;

  return (
    <Modal title={goal ? `Edit ${goal.name}` : 'New goal'} onClose={onClose}
      footer={<>
        {goal && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>}
        {goal && <button type="button" className="btn btn-ghost" onClick={archive}>{goal.archived ? 'Restore' : 'Archive'}</button>}
        {stepped && step > 0 && <button type="button" className="btn" onClick={() => go(step - 1)}>Back</button>}
        <span className="spacer" />
        {(!stepped || step === 0) && <button type="button" className="btn" onClick={onClose}>Cancel</button>}
        {stepped && step === 1 && <button type="button" className="btn" onClick={() => go(2)}>Add extras</button>}
        <button type="submit" form="goal-form" className="btn btn-primary">{stepped && step === 0 ? 'Next' : 'Save'}</button>
      </>}>
      <form id="goal-form" className="form" onSubmit={submit}>
        {stepped ? <>
          <StepHeader step={step} titles={['The goal', 'Target', 'Extras (optional)']} />
          <StepPane key={step} dir={dir}>{[whatFields, targetFields, <>{extraFields}{iconField}</>][step]}</StepPane>
        </> : <>
          {whatFields}
          {targetFields}
          <MoreOptions label="Monthly plan and notes" open={!!(goal.monthlyFixed || goal.monthlyPercent || goal.notes)}>{extraFields}</MoreOptions>
          <MoreOptions label="Icon">{iconField}</MoreOptions>
        </>}
        {error && <p className="form-error">{error}</p>}
      </form>
      {confirmNode}
    </Modal>
  );
}

function monthsBetweenClient(a: string, b: string): number {
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

function MoveModal({ g, list, onClose }: { g: Goal; list: GoalList; onClose: () => void }) {
  const { refresh, toast, meta } = useApp();
  const [dir, setDir] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState('');
  const [fromGoal, setFromGoal] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(meta.today);
  const [error, setError] = useState<string | null>(null);
  const { data: moves } = useData<{ id: number; date: string; amount: number; note: string | null }[]>(() => api.get(`/api/goals/${g.id}/moves`), []);
  const acct = list.accounts.find((a) => a.id === g.account?.id);
  const rest = list.goals.find((o) => !o.archived && o.account?.id === g.account?.id && o.mode === 'rest');
  const shares = list.goals.filter((o) => !o.archived && o.account?.id === g.account?.id && o.mode === 'share' && o.id !== g.id && o.saved > 0);
  const free = Math.max(0, rest ? rest.saved : acct?.unassigned ?? 0);
  const available = dir === 'out' ? g.saved : fromGoal ? shares.find((x) => x.id === fromGoal)?.saved ?? 0 : free;
  const toGo = g.target ? Math.max(0, g.target - g.saved) : null;
  // One-tap amounts: this month's plan, what's left to the target, or everything that's free.
  const quick: { label: string; value: number }[] = [];
  if (dir === 'in') {
    if (g.monthlyTarget && g.monthlyTarget <= available) quick.push({ label: `${money(g.monthlyTarget, { whole: true })} monthly plan`, value: g.monthlyTarget });
    if (toGo && toGo <= available && toGo !== g.monthlyTarget) quick.push({ label: `${money(toGo, { whole: true })} to reach the target`, value: toGo });
    if (available > 0 && !quick.some((q) => q.value === available)) quick.push({ label: `All ${money(available)} free`, value: available });
  } else if (g.saved > 0) quick.push({ label: `All ${money(g.saved)} set aside`, value: g.saved });

  async function save() {
    const p = parseAmount(amount);
    if (!p) return setError('Enter an amount');
    try {
      await api.post(`/api/goals/${g.id}/move`, { amount: dir === 'in' ? p : -p, date, note, fromGoalId: dir === 'in' && fromGoal ? fromGoal : null });
      toast(dir === 'in' ? `Added ${money(p)} to ${g.name}` : `Took ${money(p)} out of ${g.name}`);
      refresh();
      onClose();
    } catch (e: any) { setError(e.message); }
  }
  return (
    <Modal title={dir === 'in' ? `Add money to ${g.name}` : `Take money out of ${g.name}`} onClose={onClose}
      footer={<>
        <button type="button" className="link-btn small" onClick={() => { setDir(dir === 'in' ? 'out' : 'in'); setAmount(''); setError(null); }}>{dir === 'in' ? 'Take money out instead' : 'Add money instead'}</button>
        <span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{dir === 'in' ? 'Add' : 'Take out'}</button>
      </>}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Amount" hint={dir === 'in'
          ? `${quick.some((q) => q.value === available) ? '' : `${money(available)} free. `}Nothing moves between banks. This earmarks money already in ${g.account?.name ?? 'the account'}.`
          : `It goes back to ${rest ? rest.name : 'the free part of the account'}.`}>
          <div className="amount-field"><span>£</span><input inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="100.00" /></div>
        </Field>
        {quick.length > 0 && (
          <div className="row gap wrap">
            {quick.map((q) => <button type="button" key={q.label} className={`chip-btn ${parseAmount(amount) === q.value ? 'on' : ''}`} onClick={() => setAmount(penceToInput(q.value))}>{q.label}</button>)}
          </div>
        )}
        {dir === 'in' && shares.length > 0 && (
          <Field label="From">
            <select value={fromGoal} onChange={(e) => setFromGoal(e.target.value ? Number(e.target.value) : '')}>
              <option value="">{rest ? rest.name : 'Money not in a goal'}</option>
              {shares.map((x) => <option key={x.id} value={x.id}>{x.name} · {money(x.saved)}</option>)}
            </select>
          </Field>
        )}
        <MoreOptions label={date === meta.today ? 'Date and note' : `Date and note · ${shortDate(date)}`}>
          <div className="grid-2">
            <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="November payday" /></Field>
          </div>
        </MoreOptions>
        {error && <p className="form-error">{error}</p>}
        {moves && moves.length > 0 && (
          <div>
            <p className="field-label" style={{ marginBottom: 8 }}>Recently</p>
            <ul className="moves-list">
              {moves.slice(0, 4).map((m) => (
                <li key={m.id}><span className="muted small">{shortDate(m.date)}</span><span className="grow small">{m.note ?? (m.amount > 0 ? 'Added' : 'Taken out')}</span>
                  <Money value={m.amount} className={m.amount > 0 ? 'amt-saved' : ''} /></li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** Overview's goals: rows with a ring each (`list`) beside the score, or tiles across the page. */
export function GoalStrip({ list = false }: { list?: boolean }) {
  const { data } = useData<GoalList>(() => api.get('/api/goals'), []);
  if (!data) return null;
  const goals = data.goals.filter((g) => !g.archived).slice(0, list ? 3 : 4);
  if (!goals.length) return null;
  const note = (g: Goal) => g.thisMonth ? `${money(g.thisMonth, { sign: true, compact: true })} this month` : g.status === 'done' ? 'Reached' : 'Nothing added this month';
  return (
    <Card title="Goals" action={<button className="link-btn" onClick={() => navigate('/goals')}>All goals</button>}>
      {list ? (
        <ul className="goal-rows">
          {goals.map((g) => (
            <li key={g.id}>
              <button onClick={() => navigate('/goals')}>
                <Ring value={g.progress ?? (g.saved > 0 ? 1 : 0)} colour={g.colour} size={40}><span className="goal-emoji sm"><CatGlyph icon={g.icon ?? '🎯'} size={15} /></span></Ring>
                <span className="goal-tile-text">
                  <span className="strong ellipsis" title={g.name}>{g.name}</span>
                  <span className="small muted"><Money value={g.saved} />{g.target ? ` of ${money(g.target, { compact: true })}` : null}</span>
                </span>
                {g.status === 'done' ? <Badge tone="good">Reached</Badge> : <span className={`small nowrap ${g.thisMonth > 0 ? 'amt-saved' : 'muted'}`}>{note(g)}</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="goal-strip">
          {goals.map((g) => (
            <button key={g.id} className="goal-tile" onClick={() => navigate('/goals')}>
              <Ring value={g.progress ?? (g.saved > 0 ? 1 : 0)} colour={g.colour} size={52}><span className="goal-emoji sm"><CatGlyph icon={g.icon ?? '🎯'} size={18} /></span></Ring>
              <span className="goal-tile-text">
                <span className="strong ellipsis">{g.name}</span>
                <span className="small"><Money value={g.saved} />{g.target ? <span className="muted"> of {money(g.target, { compact: true })}</span> : null}</span>
                <span className={`small ${g.thisMonth > 0 ? 'amt-saved' : 'muted'}`}>{note(g)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

