/**
 * Can I afford it? Simulate a purchase against your real figures before you commit
 * (see docs/specs/can-i-afford-it.md). Nothing here changes your data until you confirm a purchase.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.ts';
import { AccountSelect, Badge, Card, CategorySelect, Empty, Field, Modal, Segmented, useApp, useConfirm, useData, usePageAdd, usePaged, clickableRow, LoadError } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { LineChart } from '../components/viz.tsx';
import { money, parseAmount, penceToInput, shortDate, monthLabel } from '../format.ts';
import { navigate, setParams } from '../router.ts';

// ---------------------------------------------------------------------------
// Types (as the server sends them)

type Kind = 'outright' | 'bnpl' | 'instalments' | 'finance' | 'card' | 'save';
type Level = 'yes' | 'with_savings' | 'no';
type Freq = 'weekly' | 'fortnightly' | 'monthly';

interface Option {
  id: string; kind: Kind; label?: string; preset?: 'pay_in_3' | 'pay_in_4' | 'pay_in_30';
  deposit?: number; payments?: number; frequency?: Freq; firstPayment?: string; apr?: number; upfrontFee?: number; paymentFee?: number; balloon?: number;
  cardId?: number; cardPlan?: 'full' | 'fixed' | 'minimum' | 'promo'; cardMonthly?: number; purchaseApr?: number | null; purchasePromoEnd?: string | null;
  saveMonthly?: number; saveStart?: string;
}
interface Purchase { name: string; price: number | null; date: string; categoryId: number | null; description: string; priority: 'essential' | 'important' | 'non_essential' }
interface Overrides { pay?: number | null; everyday?: number | null; saving?: number | null; buffer?: number | null }

interface Ctx {
  today: string; firstPayday: string | null;
  accounts: { id: number; name: string; type: string; colour: string; balance: number; emergency: number; goals: number; defaultIncluded: boolean; defaultAmount: number }[];
  cards: { accountId: number; name: string; owed: number; apr: number | null; promoApr: number | null; promoEnd: string | null; creditLimit: number | null; paysInFull: boolean; hasDetails: boolean }[];
  goals: { id: number; name: string; monthlyTarget: number; isEmergency: boolean; account: string | null }[];
  pay: { amount: number; name: string | null }; everyday: { monthly: number; average: number; budgeted: number; months: number }; savingPerMonth: number;
  missing: { what: string; fix: string }[];
}
interface Row { n: number; date: string; label: string; payment: number; interest: number; fees: number; principal: number; remaining: number }
interface Forecast { start: number; days: { date: string; balance: number }[]; lowest: { balance: number; date: string } }
type Point = { balance: number; date: string };
interface Result {
  id: string; kind: Kind; label: string; classification: string; classificationLabel: string; schedule: Row[];
  upfront: number; regularPayment: number | null; frequency: Freq | null; payments: number; totalInterest: number; totalFees: number; totalPayable: number;
  firstDate: string | null; lastDate: string | null; warnings: string[]; blockers: string[];
  card?: { name: string; owedBefore: number; limit: number | null; available: number | null; rate: number; promoEnd: string | null };
  save?: { monthly: number; months: number; reached: string; alternatives: { monthly: number; months: number; reached: string }[] };
  assessment: {
    level: Level; title: string; reasons: string[]; adjustments: string[];
    move: { amount: number; by: string; from: { name: string; amount: number }[] } | null;
    lowest: Point; without: Point;
  };
  forecast: Forecast;
}
interface Sim {
  baseline: Forecast; options: Result[]; best: { id: string; why: string } | null; earliest: string | null; buffer: number;
  anyway: { amount: number; balance: number; date: string; from: { name: string; amount: number }[]; covered: boolean } | null;
  assumptions: { label: string; value: string; changed: boolean }[]; missing: { what: string; fix: string }[];
}
interface Saved {
  id: number; name: string; price: number; purchaseDate: string; status: 'planned' | 'bought' | 'dropped'; chosen: string | null; boughtAt: string | null; goalId: number | null; debtAccountId: number | null;
  inputs: { purchase: any; options: Option[]; overrides?: Overrides; chosen?: string | null };
  summary: { option: string; classification: string; level: Level; title: string; upfront: number; regularPayment: number | null; frequency: Freq | null; totalPayable: number; lowest: Point } | null;
}

const LEVEL: Record<Level, { tone: 'good' | 'info' | 'bad'; icon: string; short: string }> = {
  yes: { tone: 'good', icon: 'check', short: 'Yes' },
  with_savings: { tone: 'info', icon: 'piggy-bank', short: 'With savings' },
  no: { tone: 'bad', icon: 'x', short: 'Not yet' },
};
const FREQ_WORD: Record<Freq, string> = { weekly: 'a week', fortnightly: 'a fortnight', monthly: 'a month' };

const newId = () => Math.random().toString(36).slice(2, 8);
const roundTo5 = (p: number) => Math.max(500, Math.ceil(p / 500) * 500);

export function newOption(kind: Kind, price: number | null, ctx: Ctx | null, preset?: Option['preset']): Option {
  const id = newId();
  if (kind === 'bnpl') return { id, kind, preset: preset ?? 'pay_in_3' };
  if (kind === 'instalments') return { id, kind, payments: 12, apr: 0, frequency: 'monthly' };
  if (kind === 'finance') return { id, kind, payments: 24, apr: 1990, frequency: 'monthly', deposit: 0 };
  if (kind === 'card') {
    const c = ctx?.cards.find((x) => x.hasDetails) ?? ctx?.cards[0];
    return { id, kind, cardId: c?.accountId, cardPlan: 'full' };
  }
  if (kind === 'save') return { id, kind, saveMonthly: price ? roundTo5(price / 6) : 10000 };
  return { id, kind };
}

const KIND_MENU: { kind: Kind; preset?: Option['preset']; label: string }[] = [
  { kind: 'outright', label: 'Pay outright' },
  { kind: 'bnpl', preset: 'pay_in_3', label: 'Pay in 3 (Klarna-style)' },
  { kind: 'bnpl', preset: 'pay_in_4', label: 'Pay in 4 (Clearpay-style)' },
  { kind: 'bnpl', preset: 'pay_in_30', label: 'Pay in 30 days' },
  { kind: 'instalments', label: 'Instalments' },
  { kind: 'finance', label: 'Finance agreement' },
  { kind: 'card', label: 'Credit card' },
  { kind: 'save', label: 'Save first' },
];

// ---------------------------------------------------------------------------
// Small inputs: pounds and percentages, typed freely and kept as pence / basis points.

function PoundsInput({ value, onChange, placeholder, id, ariaLabel }: { value: number | null | undefined; onChange: (p: number | null) => void; placeholder?: string; id?: string; ariaLabel?: string }) {
  const [text, setText] = useState(value != null ? penceToInput(value) : '');
  const last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; setText(value != null ? penceToInput(value) : ''); } }, [value]);
  return (
    <div className="amount-field"><span>£</span>
      <input id={id} aria-label={ariaLabel} inputMode="decimal" value={text} placeholder={placeholder}
        onChange={(e) => { setText(e.target.value); const p = e.target.value.trim() === '' ? null : parseAmount(e.target.value); if (p !== null || e.target.value.trim() === '') { last.current = p; onChange(p); } }} />
    </div>
  );
}

function PercentInput({ value, onChange, id, ariaLabel }: { value: number | null | undefined; onChange: (bp: number | null) => void; id?: string; ariaLabel?: string }) {
  const [text, setText] = useState(value != null ? String(value / 100) : '');
  const last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; setText(value != null ? String(value / 100) : ''); } }, [value]);
  return (
    <div className="amount-field">
      <input id={id} aria-label={ariaLabel} inputMode="decimal" value={text}
        onChange={(e) => {
          setText(e.target.value);
          const s = e.target.value.trim();
          if (s === '') { last.current = null; onChange(null); return; }
          if (/^\d{1,3}(\.\d{0,2})?$/.test(s)) { const bp = Math.round(parseFloat(s) * 100); last.current = bp; onChange(bp); }
        }} />
      <span>%</span>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function Afford({ params }: { params: URLSearchParams }) {
  const view = params.get('view') === 'saved' ? 'saved' : 'new';
  const planId = params.get('plan') ? Number(params.get('plan')) : null;
  const ctx = useData(() => api.get<Ctx>('/api/afford/context'), []);
  usePageAdd('New simulation', () => setParams('/afford', { fresh: Date.now() }));
  const saved = useData(() => api.get<Saved[]>('/api/afford/plans'), [view]);
  const planned = saved.data?.filter((s) => s.status === 'planned').length ?? 0;
  return (
    <div className="page afford">
      <div className="row gap between">
        <Segmented value={view} onChange={(v) => setParams('/afford', { view: v === 'saved' ? 'saved' : null })}
          options={[{ value: 'new', label: planId ? 'Simulation' : 'New simulation' }, { value: 'saved', label: `Saved${saved.data ? ` (${saved.data.length})` : ''}` }]} />
        {view === 'new' && planned > 0 && !planId && <span className="muted small">{planned} saved purchase{planned === 1 ? '' : 's'} planned</span>}
      </div>
      {ctx.error && !ctx.data ? <Card><LoadError title="Couldn't read your figures" error={ctx.error} onRetry={ctx.reload} /></Card>
        : !ctx.data ? <Card><p className="muted">Reading your figures…</p></Card>
        : view === 'saved' ? <SavedList list={saved.data ?? []} reload={saved.reload} />
        : <Simulator key={`${planId ?? 'new'}:${params.get('fresh') ?? ''}`} ctx={ctx.data} planId={planId} onSaved={saved.reload} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The simulator: what you want to buy, the answer, then the ways to pay behind it.

function Simulator({ ctx, planId, onSaved }: { ctx: Ctx; planId: number | null; onSaved: () => void }) {
  const { toast } = useApp();
  const [purchase, setPurchase] = useState<Purchase>({ name: '', price: null, date: ctx.today, categoryId: null, description: '', priority: 'important' });
  const [options, setOptions] = useState<Option[]>(() => [
    newOption('outright', null, ctx), newOption('bnpl', null, ctx, 'pay_in_3'), newOption('instalments', null, ctx), newOption('save', null, ctx),
  ]);
  const [overrides, setOverrides] = useState<Overrides>({});
  const [selected, setSelected] = useState<string>(options[0].id);
  const [chosen, setChosen] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<number | null>(planId);
  const [status, setStatus] = useState<Saved['status']>('planned');
  const [loaded, setLoaded] = useState(!planId);
  const [sim, setSim] = useState<Sim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Result | null>(null);

  // Open a saved simulation.
  useEffect(() => {
    if (!planId) return;
    api.get<Saved>(`/api/afford/plans/${planId}`).then((p) => {
      const i = p.inputs;
      setPurchase({ name: i.purchase.name, price: i.purchase.price, date: i.purchase.date, categoryId: i.purchase.categoryId ?? null, description: i.purchase.description ?? '', priority: i.purchase.priority ?? 'important' });
      setOptions(i.options);
      setOverrides(i.overrides ?? {});
      setChosen(p.chosen);
      setSelected(p.chosen ?? i.options[0].id);
      setStatus(p.status);
      setLoaded(true);
    }).catch((e) => { toast(e.message, 'error'); navigate('#/afford'); });
  }, [planId]); // eslint-disable-line

  // Save first's default amount follows the price until you change it.
  const touchedSave = useRef(false);
  useEffect(() => {
    if (touchedSave.current || !purchase.price) return;
    setOptions((os) => os.map((o) => (o.kind === 'save' ? { ...o, saveMonthly: roundTo5(purchase.price! / 6) } : o)));
  }, [purchase.price]);

  // Re-run the forecast as you type.
  const input = useMemo(() => ({
    purchase: { ...purchase, name: purchase.name.trim() || 'This purchase', price: purchase.price ?? 0, description: purchase.description || null },
    options, overrides, chosen,
  }), [purchase, options, overrides, chosen]);
  useEffect(() => {
    if (!loaded || !purchase.price || purchase.price <= 0) { setSim(null); return; }
    const t = setTimeout(() => {
      api.post<Sim>('/api/afford/simulate', input).then((r) => { setSim(r); setError(null); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(input), loaded]); // eslint-disable-line

  const result = sim?.options.find((o) => o.id === selected) ?? sim?.options[0] ?? null;
  const update = (id: string, patch: Partial<Option>) => setOptions((os) => os.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  const bought = status === 'bought';

  async function save(): Promise<number | null> {
    if (!purchase.name.trim()) { toast('Give the purchase a name first', 'error'); return null; }
    try {
      const body = { ...input, purchase: { ...input.purchase, name: purchase.name.trim() } };
      if (savedId) { await api.put(`/api/afford/plans/${savedId}`, body); toast('Simulation saved'); onSaved(); return savedId; }
      const r = await api.post<{ id: number }>('/api/afford/plans', body);
      setSavedId(r.id);
      // Show the saved simulation's address without reloading it (you're still working on it).
      window.history.replaceState(null, '', `#/afford?plan=${r.id}`);
      toast('Simulation saved');
      onSaved();
      return r.id;
    } catch (e: any) { toast(e.message, 'error'); return null; }
  }

  return (
    <>
      {ctx.missing.length > 0 && (
        <div className="hint-box hint-warn" role="note">
          <Icon name="alert" size={16} />
          <span><strong>Some of your figures are missing, so parts of this are rough:</strong>
            <ul className="afford-missing">{ctx.missing.map((m) => <li key={m.what}>{m.what}. {m.fix}</li>)}</ul>
          </span>
        </div>
      )}
      {bought && <div className="hint-box" role="note"><Icon name="check" size={16} /><span>You've bought this. The simulation is kept as it was so you can look back at it; it can't be changed.</span></div>}

      <Card title="What you want to buy" className="afford-purchase">
        <fieldset className="afford-form" disabled={bought}>
          <div className="afford-form-row">
            <Field label="Name"><input value={purchase.name} onChange={(e) => setPurchase({ ...purchase, name: e.target.value })} placeholder="e.g. New laptop" maxLength={120} /></Field>
            <Field label="Price"><PoundsInput value={purchase.price} onChange={(p) => setPurchase({ ...purchase, price: p })} placeholder="0.00" ariaLabel="Price" /></Field>
            <Field label="When you'd buy it"><input type="date" value={purchase.date} min={ctx.today} onChange={(e) => e.target.value && setPurchase({ ...purchase, date: e.target.value })} /></Field>
            <Field label="Category"><CategorySelect kind="expense" value={purchase.categoryId} onChange={(id) => setPurchase({ ...purchase, categoryId: id })} noneLabel="Choose a category" /></Field>
            {!bought && <button type="button" className="btn" onClick={save}><Icon name="archive" size={16} /> {savedId ? 'Save changes' : 'Save'}</button>}
          </div>
          <p className="muted small afford-form-foot">Nothing here changes your money until you confirm a purchase.{savedId ? <> Saved simulations are in <a href="#/afford?view=saved">Saved</a>.</> : null}</p>
        </fieldset>
      </Card>

      {!purchase.price ? (
        <Card><Empty icon="target" title="Enter a price to see whether you can afford it">
          Coil plays it out day by day against your current account: your pay, bills, debts, saving and usual spending.
        </Empty></Card>
      ) : error ? <Card><LoadError title="Couldn't work it out" error={error} /></Card>
        : !sim || !result ? <Card><p className="muted">Working it out…</p></Card>
        : (
        <>
          {sim.anyway && <Anyway anyway={sim.anyway} buffer={sim.buffer} />}
          <Answer result={result} chosen={chosen} bought={bought}
            onChoose={(id) => setChosen(id)}
            onConfirm={async (r) => { const id = savedId ?? (await save()); if (id) { setSavedId(id); setConfirming(r); } }} />

          <Card title="Ways to pay" className="afford-options" action={!bought && options.length < 8 ? <AddOption onAdd={(k, preset) => { const o = newOption(k, purchase.price, ctx, preset); setOptions([...options, o]); setSelected(o.id); }} /> : undefined}>
            <OptionsTable options={options} results={sim.options} selected={selected} chosen={chosen} best={sim.best} onSelect={setSelected}
              onRemove={bought ? undefined : (id) => { const rest = options.filter((o) => o.id !== id); setOptions(rest); if (selected === id) setSelected(rest[0].id); if (chosen === id) setChosen(null); }} />
          </Card>

          {result.kind !== 'outright' && (
            <Card title={`Set up: ${result.label}`} className="afford-editor">
              <fieldset disabled={bought}>
                <OptionEditor option={options.find((o) => o.id === result.id)!} result={result} ctx={ctx} purchaseDate={purchase.date}
                  onChange={(patch) => { if ('saveMonthly' in patch) touchedSave.current = true; update(result.id, patch); }} />
              </fieldset>
              <Schedule result={result} />
            </Card>
          )}

          <BalanceChart sim={sim} result={result} />
          <WorkedOut ctx={ctx} sim={sim} overrides={overrides} onChange={setOverrides} disabled={bought} />
        </>
      )}

      {confirming && savedId && (
        <ConfirmPurchase planId={savedId} result={confirming} purchase={purchase} ctx={ctx} onClose={() => setConfirming(null)}
          onDone={() => { setConfirming(null); setStatus('bought'); onSaved(); }} />
      )}
    </>
  );
}

function AddOption({ onAdd }: { onAdd: (k: Kind, preset?: Option['preset']) => void }) {
  return (
    <select className="btn btn-sm add-option" aria-label="Add a way to pay" value="" onChange={(e) => { const m = KIND_MENU[Number(e.target.value)]; if (m) onAdd(m.kind, m.preset); }}>
      <option value="">Add a way to pay</option>
      {KIND_MENU.map((m, i) => <option key={i} value={i}>{m.label}</option>)}
    </select>
  );
}

/** "£625 from Harbour Savings and £100 from …" */
const fromText = (from: { name: string; amount: number }[]) => from.map((f) => `${money(f.amount, { whole: true })} from ${f.name}`).join(' and ');

// ---------------------------------------------------------------------------
// A shortfall that's there whatever you buy: said once, before the answer.

function Anyway({ anyway, buffer }: { anyway: NonNullable<Sim['anyway']>; buffer: number }) {
  return (
    <div className="hint-box hint-warn" role="note">
      <Icon name="alert" size={16} />
      <span>
        <strong>Even without buying anything, your current account would go down to {money(anyway.balance, { whole: true })} on {shortDate(anyway.date)}{buffer ? `, below the ${money(buffer, { whole: true })} you want to keep` : ''}.</strong>{' '}
        {anyway.covered
          ? <>Move {fromText(anyway.from)} before then. The answer below is on top of that.</>
          : <>Your spare savings don't cover it, so look at your bills and spending first. The answer below is on top of that.</>}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The answer for the selected way to pay

function Answer({ result, chosen, bought, onChoose, onConfirm }: {
  result: Result; chosen: string | null; bought: boolean; onChoose: (id: string) => void; onConfirm: (r: Result) => void;
}) {
  const a = result.assessment;
  const l = LEVEL[a.level];
  return (
    <Card className={`afford-verdict verdict-${l.tone}`}>
      <div className="verdict-head">
        <span className={`verdict-icon tone-${l.tone}`}><Icon name={l.icon} size={20} /></span>
        <div>
          <h2 className="verdict-title">{a.title}</h2>
          <div className="muted small">{result.label}</div>
        </div>
      </div>
      {a.move && (
        <p className="verdict-move"><Icon name="transfer" size={16} /><span>Move {fromText(a.move.from)} into your current account before {shortDate(a.move.by)}.</span></p>
      )}
      <ul className="verdict-reasons">{a.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
      {a.adjustments.length > 0 && (
        <div className="verdict-adjust"><div className="field-label">{a.level === 'no' ? 'What would make it work' : 'Another way'}</div><ul>{a.adjustments.map((r, i) => <li key={i}>{r}</li>)}</ul></div>
      )}
      {result.warnings.length > 0 && <div className="verdict-warn">{result.warnings.map((w, i) => <p key={i} className="small"><Icon name="info" size={14} /> {w}</p>)}</div>}
      {!bought && (
        <div className="row gap verdict-actions">
          {chosen === result.id
            ? <Badge tone="info">Your choice</Badge>
            : <button className="btn btn-sm" onClick={() => onChoose(result.id)}>Choose this way to pay</button>}
          {result.blockers.length === 0 && (
            <button className="btn btn-sm btn-primary" onClick={() => onConfirm(result)}>
              {result.kind === 'save' ? 'Save for this' : "I've bought it"}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Side by side: what each way costs and its answer. The selected one's details are in the answer above.

function OptionsTable({ options, results, selected, chosen, best, onSelect, onRemove }: {
  options: Option[]; results: Result[]; selected: string; chosen: string | null; best: Sim['best']; onSelect: (id: string) => void; onRemove?: (id: string) => void;
}) {
  const byId = new Map(results.map((r) => [r.id, r]));
  return (
    <div className="table-wrap">
      <table className="rec-table keep-table afford-table">
        <thead><tr>
          <th>Way to pay</th><th className="num">Up front</th><th className="num">Then</th><th className="num">Extra cost</th><th>Answer</th>{onRemove && <th aria-label="Remove" />}
        </tr></thead>
        <tbody>
          {options.map((o) => {
            const r = byId.get(o.id);
            const l = r ? LEVEL[r.assessment.level] : null;
            const extra = r ? r.totalInterest + r.totalFees : 0;
            return (
              <tr key={o.id} className={selected === o.id ? 'is-selected' : ''} onClick={() => onSelect(o.id)} aria-selected={selected === o.id}>
                <td>
                  <div className="opt-name">
                    <input type="radio" name="afford-opt" checked={selected === o.id} onChange={() => onSelect(o.id)} aria-label={r?.label ?? o.kind} />
                    <span>
                      <span className="opt-label">{r?.label ?? '…'}</span>
                      <span className="opt-tags">
                        {best?.id === o.id && <span title={`Best: ${best.why}`}><Badge tone="good">Best</Badge></span>}
                        {chosen === o.id && <Badge tone="info">Your choice</Badge>}
                      </span>
                    </span>
                  </div>
                </td>
                <td className="num">{r ? money(r.upfront) : ''}</td>
                <td className="num">{r?.regularPayment != null && r.payments > 1 ? <>{money(r.regularPayment)} <span className="muted small">{FREQ_WORD[r.frequency ?? 'monthly']} × {r.schedule.filter((x) => x.n > 0 && !x.label.startsWith('Final')).length}</span></> : <span className="muted">—</span>}</td>
                <td className="num">{r ? (extra > 0 ? money(extra) : <span className="muted">None</span>) : ''}</td>
                <td>{r && l ? <Badge tone={l.tone}>{l.short}</Badge> : ''}</td>
                {onRemove && <td className="num">{options.length > 1 && <button className="icon-btn" aria-label="Remove this way to pay" onClick={(e) => { e.stopPropagation(); onRemove(o.id); }}><Icon name="x" size={14} /></button>}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Setting up one way to pay: the fields that change the answer first, the rest under More details.

const PAYMENT_COUNTS = [3, 4, 6, 12, 18, 24, 36, 48];

function OptionEditor({ option: o, result, ctx, purchaseDate, onChange }: {
  option: Option; result: Result; ctx: Ctx; purchaseDate: string; onChange: (patch: Partial<Option>) => void;
}) {
  const card = ctx.cards.find((c) => c.accountId === o.cardId);
  const [more, setMore] = useState(false);
  const spread = o.kind === 'bnpl' || o.kind === 'instalments' || o.kind === 'finance';
  return (
    <div className="afford-editor-body">
      {result.blockers.length > 0 && <div className="hint-box hint-warn"><Icon name="alert" size={16} /><span>{result.blockers.join(' ')}</span></div>}

      {spread && (
        <>
          <div className="grid-4">
            {o.kind === 'bnpl' ? (
              <Field label="Plan">
                <select value={o.preset ?? 'pay_in_3'} onChange={(e) => onChange({ preset: e.target.value as Option['preset'], payments: undefined, frequency: undefined, firstPayment: undefined })}>
                  <option value="pay_in_3">Pay in 3, monthly</option><option value="pay_in_4">Pay in 4, every 2 weeks</option><option value="pay_in_30">Pay in 30 days</option>
                </select>
              </Field>
            ) : (
              <Field label="Number of payments">
                <select value={PAYMENT_COUNTS.includes(o.payments ?? 12) ? String(o.payments ?? 12) : 'custom'}
                  onChange={(e) => onChange({ payments: e.target.value === 'custom' ? (o.payments ?? 12) + 1 : Number(e.target.value) })}>
                  {PAYMENT_COUNTS.map((n) => <option key={n} value={n}>{n}</option>)}<option value="custom">Custom</option>
                </select>
              </Field>
            )}
            {o.kind !== 'bnpl' && !PAYMENT_COUNTS.includes(o.payments ?? 12) && (
              <Field label="Custom number"><input type="number" min={1} max={120} value={o.payments ?? ''} onChange={(e) => onChange({ payments: Math.max(1, Math.min(120, Number(e.target.value) || 1)) })} /></Field>
            )}
            <Field label="How often">
              <select value={o.frequency ?? result.frequency ?? 'monthly'} onChange={(e) => onChange({ frequency: e.target.value as Freq })}>
                <option value="monthly">Monthly</option><option value="fortnightly">Every 2 weeks</option><option value="weekly">Weekly</option>
              </select>
            </Field>
            <Field label="APR" hint={o.kind === 'bnpl' ? 'Usually 0%' : '0% for interest-free'}><PercentInput value={o.apr ?? 0} onChange={(v) => onChange({ apr: v ?? 0 })} ariaLabel="APR" /></Field>
          </div>
          <button type="button" className="link-btn small afford-more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer details' : 'More details: first payment, deposit, fees'}</button>
          {more && (
            <div className="grid-4 reveal">
              <Field label="First payment"><input type="date" value={o.firstPayment ?? result.schedule.find((r) => r.n === 1)?.date ?? ''} min={purchaseDate} onChange={(e) => onChange({ firstPayment: e.target.value || undefined })} /></Field>
              {o.kind !== 'bnpl' && <Field label="Deposit"><PoundsInput value={o.deposit ?? 0} onChange={(v) => onChange({ deposit: v ?? 0 })} ariaLabel="Deposit" /></Field>}
              <Field label="Arrangement fee"><PoundsInput value={o.upfrontFee ?? 0} onChange={(v) => onChange({ upfrontFee: v ?? 0 })} ariaLabel="Arrangement fee" /></Field>
              <Field label="Fee per payment"><PoundsInput value={o.paymentFee ?? 0} onChange={(v) => onChange({ paymentFee: v ?? 0 })} ariaLabel="Fee per payment" /></Field>
              {o.kind === 'finance' && <Field label="Final (balloon) payment" hint="PCP-style, optional"><PoundsInput value={o.balloon ?? 0} onChange={(v) => onChange({ balloon: v ?? 0 })} ariaLabel="Final payment" /></Field>}
              <Field label="Name (optional)"><input value={o.label ?? ''} onChange={(e) => onChange({ label: e.target.value || undefined })} placeholder={result.label} maxLength={60} /></Field>
            </div>
          )}
        </>
      )}

      {o.kind === 'card' && (
        <>
          {ctx.cards.length === 0 ? <p className="muted">You have no credit cards in Coil. Add one on <a href="#/accounts">Accounts</a> first.</p> : (
            <div className="grid-4">
              <Field label="Card">
                <select value={o.cardId ?? ''} onChange={(e) => onChange({ cardId: Number(e.target.value) })}>
                  {ctx.cards.map((c) => <option key={c.accountId} value={c.accountId}>{c.name}</option>)}
                </select>
              </Field>
              <Field label="How you'll pay it off">
                <select value={o.cardPlan ?? 'full'} onChange={(e) => onChange({ cardPlan: e.target.value as Option['cardPlan'] })}>
                  <option value="full">In full at the next statement</option>
                  <option value="fixed">A fixed amount each month</option>
                  <option value="promo">Before the 0% offer ends</option>
                  <option value="minimum">Minimum payments only</option>
                </select>
              </Field>
              {o.cardPlan === 'fixed' && <Field label="Each month"><PoundsInput value={o.cardMonthly ?? null} onChange={(v) => onChange({ cardMonthly: v ?? 0 })} ariaLabel="Each month" /></Field>}
              <Field label="Rate on this purchase" hint={card?.apr != null ? `Card APR ${(card.apr / 100).toFixed(1)}%` : 'No APR saved for this card'}>
                <PercentInput value={o.purchaseApr ?? card?.apr ?? 0} onChange={(v) => onChange({ purchaseApr: v })} ariaLabel="Rate on this purchase" />
              </Field>
              <Field label="0% offer on purchases until" hint={card?.promoEnd ? `Card offer ends ${shortDate(card.promoEnd)}` : 'Leave empty if none'}>
                <input type="date" value={o.purchasePromoEnd ?? ''} onChange={(e) => onChange({ purchasePromoEnd: e.target.value || null })} />
              </Field>
            </div>
          )}
          {card && (
            <p className="muted small">
              {card.name}: you owe {money(card.owed)}{card.creditLimit != null ? `, limit ${money(card.creditLimit)}, so ${money(Math.max(0, card.creditLimit - card.owed))} of credit left before this` : '. No credit limit saved: add it on the Debts page to check this fits'}
              {card.paysInFull ? '. You pay it in full each month.' : '.'}
            </p>
          )}
        </>
      )}

      {o.kind === 'save' && (
        <>
          <div className="grid-4">
            <Field label="Save each month"><PoundsInput value={o.saveMonthly ?? null} onChange={(v) => onChange({ saveMonthly: v ?? 0 })} ariaLabel="Save each month" /></Field>
            <Field label="Starting" hint={ctx.firstPayday ? 'Default: the day after payday' : undefined}><input type="date" value={o.saveStart ?? result.firstDate ?? ''} min={ctx.today} onChange={(e) => onChange({ saveStart: e.target.value || undefined })} /></Field>
          </div>
          {result.save && (
            <div className="save-alts" role="group" aria-label="Other monthly amounts">
              {result.save.alternatives.map((a) => (
                <button key={a.monthly} type="button" className={`btn btn-sm ${a.monthly === o.saveMonthly ? 'is-on' : ''}`} onClick={() => onChange({ saveMonthly: a.monthly })}>
                  {money(a.monthly)}/month · {a.months} months · {monthLabel(a.reached.slice(0, 7), true)}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Schedule({ result }: { result: Result }) {
  const { rows, pager } = usePaged(result.schedule, 6, result.id + result.schedule.length);
  return (
    <section className="afford-schedule" aria-label={result.kind === 'save' ? 'Saving plan' : 'Payment schedule'}>
      <div className="field-label sched-head">{result.kind === 'save' ? 'Saving plan' : 'Payment schedule'}</div>
      {result.schedule.length === 0 ? <p className="muted">No payments set up yet.</p> : (
        <>
          <div className="table-wrap">
            <table className="rec-table keep-table sched-table">
              <thead><tr><th>Date</th><th>Payment</th><th className="num">Amount</th><th className="num">Interest and fees</th><th className="num">{result.kind === 'save' ? 'Still to save' : 'Left to pay'}</th></tr></thead>
              <tbody>{rows.map((r, i) => (
                <tr key={i}><td>{shortDate(r.date)}</td><td>{r.label}</td><td className="num">{money(r.payment)}</td><td className="num">{r.interest + r.fees ? money(r.interest + r.fees) : <span className="muted">—</span>}</td><td className="num">{money(r.remaining)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          {pager}
          <p className="sched-total small">Total {money(result.totalPayable)}{result.totalInterest ? `, of which ${money(result.totalInterest)} interest` : ''}{result.totalFees ? ` and ${money(result.totalFees)} fees` : ''}.</p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The one chart: your current account day by day, with and without the purchase.

const shortDay = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Keep a long daily series readable: the lowest day in each step, so dips still show. */
function thin(days: { date: string; balance: number }[], max = 160) {
  if (days.length <= max) return days.map((_, i) => i);
  const step = Math.ceil(days.length / max);
  const out: number[] = [];
  for (let i = 0; i < days.length; i += step) {
    let lo = i;
    for (let k = i; k < Math.min(days.length, i + step); k++) if (days[k].balance < days[lo].balance) lo = k;
    out.push(lo);
  }
  return out;
}

function BalanceChart({ sim, result }: { sim: Sim; result: Result }) {
  const all = result.forecast.days;
  // From today to two months after the last payment (at least three months), where the difference shows.
  const last = [result.lastDate, result.assessment.lowest.date, sim.anyway?.date].filter((d): d is string => !!d).sort().pop() ?? all[0].date;
  const until = [addMonthsIso(last, 2), addMonthsIso(all[0].date, 3)].sort().pop()!;
  const days = all.filter((d) => d.date <= until);
  const idx = thin(days);
  return (
    <Card title="Your current account, day by day" className="afford-balance">
      <p className="muted small chart-note">Pay arrives on its real dates, so the line dips before each payday.{sim.buffer ? ` The line across is the ${money(sim.buffer, { whole: true })} you want to keep.` : ''}</p>
      <LineChart labels={idx.map((i) => shortDay(days[i].date))} titles={idx.map((i) => new Date(days[i].date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }))}
        series={[
          { key: 'with', label: `With ${result.label.toLowerCase()}`, colour: 'var(--purchase)', values: idx.map((i) => days[i].balance) },
          { key: 'without', label: 'Without the purchase', colour: 'var(--spend)', values: idx.map((i) => sim.baseline.days[i]?.balance ?? null), dashed: true },
        ]}
        reference={{ value: sim.buffer, label: sim.buffer ? 'keep at least' : '£0' }} height={240} />
    </Card>
  );
}

/** The same day a number of months later (clamped to the month's end), as yyyy-mm-dd. */
function addMonthsIso(d: string, n: number) {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const end = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(day, end)).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// How this is worked out: the figures behind the answer, any of which you can change for this simulation.

function WorkedOut({ ctx, sim, overrides, onChange, disabled }: { ctx: Ctx; sim: Sim; overrides: Overrides; onChange: (o: Overrides) => void; disabled: boolean }) {
  const changed = sim.assumptions.some((a) => a.changed);
  const [open, setOpen] = useState(changed);
  const [editing, setEditing] = useState(changed);
  return (
    <Card title="How this is worked out" action={<button className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>}>
      {!open ? <p className="muted small worked-out-note">{changed ? 'Some figures are changed for this simulation.' : 'Your pay, bills, saving and usual spending, from your own records.'}</p> : (
        <>
          <ul className="assumptions reveal">
            {sim.assumptions.map((a) => <li key={a.label}><span className="field-label">{a.label}</span><span>{a.value} {a.changed && <Badge tone="info">Changed</Badge>}</span></li>)}
          </ul>
          {!disabled && !editing && <button className="btn btn-sm worked-out-edit" onClick={() => setEditing(true)}>Change figures</button>}
          {editing && (
            <fieldset className="overrides" disabled={disabled}>
              <p className="muted small">Changes here only apply to this simulation.</p>
              <div className="grid-2">
                <Field label="Your pay each payday" hint={`Usually ${money(ctx.pay.amount)}`}><PoundsInput value={overrides.pay ?? null} placeholder={penceToInput(ctx.pay.amount)} onChange={(v) => onChange({ ...overrides, pay: v })} ariaLabel="Pay" /></Field>
                <Field label="Day-to-day spending a month" hint={ctx.everyday.budgeted ? `Your budgets and averages: ${money(ctx.everyday.monthly)}` : `Your average: ${money(ctx.everyday.monthly)}`}><PoundsInput value={overrides.everyday ?? null} placeholder={penceToInput(ctx.everyday.monthly)} onChange={(v) => onChange({ ...overrides, everyday: v })} ariaLabel="Day-to-day spending" /></Field>
                <Field label="Saving and investing a month" hint={`Usually ${money(ctx.savingPerMonth)}`}><PoundsInput value={overrides.saving ?? null} placeholder={penceToInput(ctx.savingPerMonth)} onChange={(v) => onChange({ ...overrides, saving: v })} ariaLabel="Saving" /></Field>
                <Field label="Keep at least this in your current account" hint="Room for the unexpected. Left empty, it’s the amount saved on Unallocated (£0 unless you’ve set one)."><PoundsInput value={overrides.buffer ?? null} placeholder="0.00" onChange={(v) => onChange({ ...overrides, buffer: v })} ariaLabel="Keep at least" /></Field>
              </div>
              <button className="btn btn-sm" onClick={() => onChange({})}>Use my usual figures</button>
            </fieldset>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Saved simulations

function SavedList({ list, reload }: { list: Saved[]; reload: () => void }) {
  const { toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const { rows, pager } = usePaged(list, 10, String(list.length));
  if (!list.length) return <Card><Empty icon="target" title="No saved simulations yet">Try a purchase in New simulation and press Save to keep it here.</Empty></Card>;
  async function setStatus(s: Saved, status: 'planned' | 'dropped') {
    try { await api.put(`/api/afford/plans/${s.id}/status`, { status }); reload(); } catch (e: any) { toast(e.message, 'error'); }
  }
  async function remove(s: Saved) {
    const extra = s.status === 'bought' ? ' What it added (a debt, goal or bills) stays.' : '';
    if (!(await confirm(`Delete the "${s.name}" simulation?${extra}`, { label: 'Delete' }))) return;
    try { await api.del(`/api/afford/plans/${s.id}`); toast('Simulation deleted'); reload(); } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title="Saved purchases" pad={false}>
      {confirmNode}
      <p className="muted small saved-note">Each planned purchase is worked out again against today's figures, so you can compare them as things change.</p>
      <div className="table-wrap">
        <table className="rec-table keep-table saved-table">
          <thead><tr><th>Purchase</th><th>When</th><th>Way to pay</th><th className="num">Then</th><th className="num">Extra cost</th><th className="num">Lowest balance</th><th>Answer</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {rows.map((s) => {
              const sm = s.summary;
              return (
                <tr key={s.id} className={s.status !== 'planned' ? 'is-inactive' : ''} {...clickableRow(() => navigate(`#/afford?plan=${s.id}`), `Open ${s.name}`)}>
                  <td><strong>{s.name}</strong><br /><span className="muted small">{money(s.price)}</span></td>
                  <td>{shortDate(s.purchaseDate)}</td>
                  <td>{s.status === 'bought' ? <Badge tone="good">Bought{s.boughtAt ? ` ${shortDate(s.boughtAt)}` : ''}</Badge> : s.status === 'dropped' ? <Badge>Dropped</Badge> : sm ? sm.option : <span className="muted">Open to update</span>}</td>
                  <td className="num">{sm?.regularPayment != null ? `${money(sm.regularPayment)} ${FREQ_WORD[sm.frequency ?? 'monthly']}` : sm ? <span className="muted">Nothing</span> : ''}</td>
                  <td className="num">{sm ? (sm.totalPayable > s.price ? money(sm.totalPayable - s.price) : <span className="muted">None</span>) : ''}</td>
                  <td className="num">{sm ? <span className={sm.lowest.balance < 0 ? 'bad-text' : ''}>{money(sm.lowest.balance)}</span> : ''}</td>
                  <td>{sm ? <Badge tone={LEVEL[sm.level].tone}>{LEVEL[sm.level].short}</Badge> : ''}</td>
                  <td className="num" onClick={(e) => e.stopPropagation()}>
                    <span className="row gap end-row">
                      {s.status === 'planned' && <button className="btn btn-sm" onClick={() => setStatus(s, 'dropped')}>Drop</button>}
                      {s.status === 'dropped' && <button className="btn btn-sm" onClick={() => setStatus(s, 'planned')}>Plan again</button>}
                      <button className="icon-btn" aria-label={`Delete ${s.name}`} onClick={() => remove(s)}><Icon name="trash" size={16} /></button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pager}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Confirming a purchase: the only step that changes your records.

function ConfirmPurchase({ planId, result, purchase, ctx, onClose, onDone }: {
  planId: number; result: Result; purchase: Purchase; ctx: Ctx; onClose: () => void; onDone: () => void;
}) {
  const { toast, accounts, refresh } = useApp() as any;
  const everyday = accounts.filter((a: any) => ['current', 'cash'].includes(a.type) && !a.archived);
  const [from, setFrom] = useState<number | null>(everyday[0]?.id ?? null);
  const [savingsAccount, setSavingsAccount] = useState<number | null>(accounts.find((a: any) => ['savings', 'pot'].includes(a.type) && !a.archived)?.id ?? null);
  const [provider, setProvider] = useState(result.kind === 'bnpl' ? (result.label.includes('Clearpay') ? 'Clearpay' : 'Klarna') : '');
  const financed = ['bnpl', 'instalments', 'finance'].includes(result.kind);
  const [boughtOn, setBoughtOn] = useState(financed && purchase.date > ctx.today ? ctx.today : purchase.date);
  const [shop, setShop] = useState(purchase.name);
  const [busy, setBusy] = useState(false);
  const what: string[] = [];
  if (result.kind === 'outright') what.push(`A one-off payment of ${money(purchase.price!)} on ${shortDate(boughtOn)} in Bills and income. It's ticked off when the transaction comes in with your next import, so it's only counted once.`);
  if (result.kind === 'bnpl' || result.kind === 'instalments' || result.kind === 'finance') {
    const deposit = result.schedule.find((r) => r.label === 'Deposit');
    what.push(`A debt for ${purchase.name || 'this purchase'} on the Debts page, with its ${result.payments} payments and any interest.`);
    what.push(`The purchase, recorded once on ${shortDate(boughtOn)} as spending in its category.`);
    what.push(`The repayments in Bills and income, stopping after the last one. When each is matched, its interest and fees are split out as spending.`);
    if (deposit) what.push(`A one-off deposit payment of ${money(deposit.payment)} on ${shortDate(deposit.date)}.`);
    const balloon = result.schedule.find((r) => r.label.startsWith('Final'));
    if (balloon) what.push(`A one-off final payment of ${money(balloon.payment)} on ${shortDate(balloon.date)}.`);
  }
  if (result.kind === 'card') {
    const card = ctx.cards.find((c) => c.name === result.card?.name);
    what.push(`A one-off payment of ${money(purchase.price!)} on ${result.card?.name ?? 'the card'} on ${shortDate(boughtOn)} in Bills and income, ticked off when your card statement comes in.`);
    if (card?.paysInFull && result.payments <= 1) what.push('Nothing extra to pay. It goes with your usual full payment of the card.');
    else what.push(`${result.payments === 1 ? 'An extra card payment' : `Extra card payments of about ${money(result.regularPayment ?? 0)} a month`} in Bills and income, ending when it's paid off.`);
  }
  if (result.kind === 'save') what.push(`A goal, "${purchase.name}", for ${money(purchase.price!)}, saving ${money(result.save?.monthly ?? 0)} a month, reached by ${shortDate(result.save?.reached ?? ctx.today)}.`);

  async function go() {
    setBusy(true);
    try {
      await api.post(`/api/afford/plans/${planId}/confirm`, { optionId: result.id, fromAccountId: from, savingsAccountId: savingsAccount, provider: provider || null, boughtOn, shop: shop || null });
      toast(result.kind === 'save' ? 'Goal added' : 'Purchase recorded');
      refresh?.();
      onDone();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  }
  return (
    <Modal title={result.kind === 'save' ? 'Save for this' : 'Confirm the purchase'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || (result.kind === 'save' ? !savingsAccount : !from)} onClick={go}>{result.kind === 'save' ? 'Add the goal' : 'Record it'}</button></>}>
      <div className="form">
      <p>{result.label}. This will add:</p>
      <ul className="confirm-list">{what.map((w, i) => <li key={i}>{w}</li>)}</ul>
      {result.kind !== 'save' && (
        <div className="grid-2">
          <Field label={financed ? 'Bought on' : 'Date'}><input type="date" value={boughtOn} max={financed ? ctx.today : undefined} onChange={(e) => e.target.value && setBoughtOn(e.target.value)} /></Field>
          <Field label="Shop name on your statement" hint="So the payment is matched when it comes in"><input value={shop} onChange={(e) => setShop(e.target.value)} maxLength={60} /></Field>
        </div>
      )}
      {result.kind === 'save'
        ? <Field label="Save into"><AccountSelect value={savingsAccount} onChange={setSavingsAccount} filter={(a: any) => ['savings', 'pot', 'current'].includes(a.type) && !a.archived} /></Field>
        : <Field label={result.kind === 'card' ? 'Pay the card from' : 'Pay from'}><AccountSelect value={from} onChange={setFrom} filter={(a: any) => ['current', 'cash', 'savings'].includes(a.type) && !a.archived} /></Field>}
      {(result.kind === 'bnpl' || result.kind === 'instalments' || result.kind === 'finance') && (
        <Field label="Who it's with (optional)" hint="Also how its payments show on your statement"><input value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="e.g. Klarna, the shop, the lender" maxLength={40} /></Field>
      )}
      <p className="muted small">The simulation is kept, marked as bought, so you can look back at it.</p>
      </div>
    </Modal>
  );
}
