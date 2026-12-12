import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, iconFor } from './Icon.tsx';
import { money, initials } from '../format.ts';
import { api } from '../api.ts';
import type { Account, Category, Meta } from '../api.ts';

// ---------- App data context ----------

export interface AppData {
  meta: Meta;
  accounts: Account[];
  categories: Category[];
  /** Bumps after any change so pages reload their data. */
  version: number;
  refresh: () => void;
  toast: (msg: string, kind?: 'ok' | 'error', action?: ToastAction) => void;
  /** Balances hidden (privacy mode). */
  hidden: boolean;
}

/** A button on a toast (Undo): it runs once, and the toast goes. */
export interface ToastAction { label: string; run: () => void }

export const AppContext = createContext<AppData>(null as unknown as AppData);
export const useApp = () => useContext(AppContext);

/** Load data and reload whenever deps or the global version change. */
export function useData<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const { version } = useApp();
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    load()
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((e) => live && setState((s) => ({ data: s.data, error: e.message, loading: false })));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, tick]);
  return { ...state, reload: useCallback(() => setTick((t) => t + 1), []) };
}

// ---------- Primitives ----------

export function Money({ value, sign, className, abs, compact }: { value: number; sign?: boolean; className?: string; abs?: boolean; compact?: boolean }) {
  return <span className={`money ${className ?? ''}`}>{money(value, { sign, abs, compact })}</span>;
}

/** Built-in line icons are named like 'shopping-cart'; anything else (an emoji) is shown as text. */
export const isIconName = (s: string) => /^[a-z0-9-]+$/.test(s);

export function Bubble({ colour, icon, label, size = 36 }: { colour: string; icon?: string | null; label?: string; size?: number }) {
  return (
    <span className="bubble" style={{ width: size, height: size, background: `color-mix(in srgb, ${colour} 12%, transparent)`, color: `color-mix(in srgb, ${colour} 80%, var(--text))` }}>
      {iconFor(icon) ? <Icon name={iconFor(icon)!} size={Math.round(size * 0.5)} />
        : icon ? <span className="bubble-emoji" style={{ fontSize: Math.round(size * 0.52) }}>{icon}</span>
        : <span style={{ fontSize: size * 0.36 }}>{initials(label ?? '?')}</span>}
    </span>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'info'; children: React.ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/**
 * A bar. Against a limit (no tone or colour), it says how it's going: green, amber from 85%, red when
 * over. `colour` is for a share of something (a category's part of the spending), which is neither
 * good nor bad. `info` is for money being saved or moved (in the savings teal).
 */
export function Progress({ value, max, tone, colour }: { value: number; max: number; tone?: 'good' | 'warn' | 'bad' | 'info'; colour?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  // Red only past the limit; exactly at it is all used, which is fine.
  const t = tone ?? (value > max ? 'bad' : value === max && max > 0 ? 'good' : pct >= 85 ? 'warn' : 'good');
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      {colour ? <span className="progress-cat" style={{ width: `${pct}%`, background: colour }} /> : <span className={`progress-${t}`} style={{ width: `${pct}%` }} />}
    </div>
  );
}

export function Card({ title, action, children, className, pad = true }: { title?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`card ${pad ? 'card-pad' : ''} ${className ?? ''}`}>
      {(title || action) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Empty({ icon = 'info', title, children }: { icon?: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={20} /></span>
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

/** The page's data didn't load: what went wrong, and a way to try again when there is one. */
export function LoadError({ title, error, onRetry }: { title: string; error: React.ReactNode; onRetry?: () => void }) {
  return (
    <Empty icon="alert" title={title}>
      {error}{onRetry && <> <button className="link-btn" onClick={onRetry}>Try again</button></>}
    </Empty>
  );
}

/** Keeps a sliding thumb under the selected option of a .segmented row. Returns the row's ref. */
export function useSegmentThumb<E extends HTMLElement>(key: unknown) {
  const ref = useRef<E>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const place = () => {
      const on = box.querySelector<HTMLElement>(':scope > button.on, :scope > button[aria-selected="true"]');
      if (!on) { delete box.dataset.thumb; return; }
      // The glass thumb lifts while it travels to a new option, then settles.
      if (box.dataset.ready !== undefined && box.style.getPropertyValue('--x') !== `${on.offsetLeft}px`) {
        box.dataset.moving = '';
        clearTimeout(Number(box.dataset.movingTimer));
        box.dataset.movingTimer = String(window.setTimeout(() => { delete box.dataset.moving; }, 220));
      }
      box.style.setProperty('--x', `${on.offsetLeft}px`); box.style.setProperty('--y', `${on.offsetTop}px`);
      box.style.setProperty('--w', `${on.offsetWidth}px`); box.style.setProperty('--h', `${on.offsetHeight}px`);
      box.dataset.thumb = '';
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    box.querySelectorAll(':scope > button').forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [key]);
  // Only slide once it has been placed, so it doesn't fly in from the corner on first show.
  useEffect(() => { const id = requestAnimationFrame(() => { if (ref.current) ref.current.dataset.ready = ''; }); return () => cancelAnimationFrame(id); }, []);
  return ref;
}

/** An on/off switch, labelled for screen readers. */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <label className="switch" aria-label={label}><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span /></label>;
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: React.ReactNode }[]; onChange: (v: T) => void }) {
  const ref = useSegmentThumb<HTMLDivElement>(`${value}|${options.map((o) => o.value).join()}`);
  return (
    <div className="segmented" role="tablist" ref={ref}>
      <span className="segmented-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string | null; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Tab and Shift+Tab wrap around inside the box instead of leaving it. */
function keepTabInside(box: HTMLElement, e: KeyboardEvent) {
  const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (!items.length) { e.preventDefault(); box.focus(); return; }
  const first = items[0], last = items[items.length - 1], at = document.activeElement;
  if (!box.contains(at)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
}

/**
 * When something that animated in goes away, a copy of it stays for a moment and plays the same motion backwards,
 * so it leaves the way it came. The copy can't be clicked or focused, so nothing waits on it.
 */
export function useLeaveTrail<E extends HTMLElement>(ref: React.RefObject<E | null>, shown = true) {
  useLayoutEffect(() => {
    if (!shown) return;
    const el = ref.current;
    return () => {
      const parent = el?.parentNode;
      if (!el || !parent || !el.isConnected) return;
      const trail = el.cloneNode(true) as HTMLElement;
      trail.classList.add('leaving');
      trail.setAttribute('aria-hidden', 'true');
      trail.inert = true;
      parent.insertBefore(trail, el);
      trail.scrollTop = el.scrollTop;
      let gone = false;
      const remove = () => { if (!gone) { gone = true; trail.remove(); } };
      trail.addEventListener('animationend', (e) => { if (e.target === trail) remove(); });
      window.setTimeout(remove, 400);
    };
  }, [shown]);
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useLeaveTrail(overlayRef);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Read while rendering, before any autoFocus inside the dialog takes focus away from what opened it.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));
  // Runs once per opening: focus moves in, Tab stays inside, and focus goes back to what opened it on close.
  useEffect(() => {
    // Only the dialog on top answers keys, so a dialog opened from another one closes on its own.
    const onTop = () => { const all = document.querySelectorAll('.modal'); return all[all.length - 1] === ref.current; };
    const onKey = (e: KeyboardEvent) => {
      const box = ref.current;
      if (!box || !onTop()) return;
      if (e.key === 'Escape') closeRef.current();
      else if (e.key === 'Tab') keepTabInside(box, e);
    };
    window.addEventListener('keydown', onKey);
    const first = ref.current?.querySelector<HTMLElement>('input:not([type=checkbox]), select, textarea');
    (first ?? ref.current)?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <div className="overlay" ref={overlayRef} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

/**
 * The less-used fields of a form, behind one disclosure. Starts open when any of them already has something in it,
 * so nothing set is ever hidden.
 */
export function MoreOptions({ open: initial = false, label = 'More options', children }: { open?: boolean; label?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(initial);
  return (
    <>
      <button type="button" className="more-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron-right" size={14} />{label}
      </button>
      {open && <div className="form reveal">{children}</div>}
    </>
  );
}

/** Step state for a dialog that adds something in steps. `go` moves to a step and clears the error; `dir` says which way the pane slides. */
export function useSteps(clearError?: (e: null) => void) {
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const go = (to: number) => { clearError?.(null); setDir(to > step ? 1 : -1); setStep(to); };
  return { step, dir, go };
}

/** Where you are in a stepped dialog: "Step 2 of 3 · When", with a dot per step. */
export function StepHeader({ step, titles }: { step: number; titles: string[] }) {
  return (
    <div className="step-head">
      <span className="step-dots" aria-hidden="true">{titles.map((t, i) => <i key={t} className={i === step ? 'on' : i < step ? 'done' : ''} />)}</span>
      <span>Step {step + 1} of {titles.length} · <strong>{titles[step]}</strong></span>
    </div>
  );
}

/**
 * One screen of a stepped dialog. It slides in from the side you're heading towards (from the right going on,
 * from the left going back) and moves focus to its first field.
 */
export function StepPane({ dir, children }: { dir: 1 | -1; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>('input:not([type=checkbox]), select, textarea')?.focus(); }, []);
  return <div ref={ref} className={`form step-pane ${dir > 0 ? 'from-right' : 'from-left'}`}>{children}</div>;
}

/** Category <select> grouped by kind with subcategories indented. */
export function CategorySelect({ value, onChange, kind, allowNone = true, noneLabel = 'Uncategorised', id, onCreate }: {
  value: number | null; onChange: (id: number | null) => void; kind?: 'expense' | 'income'; allowNone?: boolean; noneLabel?: string; id?: string;
  /** Offer "+ New category…" at the end, for adding one without leaving the page. */
  onCreate?: () => void;
}) {
  const { categories } = useApp();
  const groups: ('expense' | 'income')[] = kind ? [kind] : ['expense', 'income'];
  return (
    <select id={id} aria-label={id ? undefined : 'Category'} value={value ?? ''} onChange={(e) => {
      if (e.target.value === '__new') { onCreate?.(); return; }
      onChange(e.target.value ? Number(e.target.value) : null);
    }}>
      {allowNone && <option value="">{noneLabel}</option>}
      {groups.map((k) => (
        <optgroup key={k} label={k === 'expense' ? 'Spending' : 'Income'}>
          {categories
            .filter((c) => c.kind === k && c.parentId === null && (!c.archived || c.id === value))
            .flatMap((parent) => [
              <option key={parent.id} value={parent.id}>{parent.name}</option>,
              ...categories
                .filter((c) => c.parentId === parent.id && (!c.archived || c.id === value))
                .map((c) => <option key={c.id} value={c.id}>{'   '}{c.name}</option>),
            ])}
        </optgroup>
      ))}
      {onCreate && <option value="__new">+ New category…</option>}
    </select>
  );
}

/** Add a category without leaving the page you're on (for example mid-import). Calls back with the new id. */
export function NewCategoryModal({ kind: initialKind, onClose, onCreated }: {
  kind?: 'expense' | 'income'; onClose: () => void; onCreated: (id: number, kind: 'expense' | 'income') => void;
}) {
  const { categories, refresh } = useApp();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'expense' | 'income'>(initialKind ?? 'expense');
  const [parentId, setParentId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parents = categories.filter((c) => c.kind === kind && c.parentId === null && !c.archived);
  async function save() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ id: number }>('/api/categories', { name: name.trim(), kind, parentId });
      refresh();
      onCreated(r.id, kind);
      onClose();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="New category" onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !name.trim()} onClick={save}>Add category</button></>}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
        <Field label="Name"><input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
        {!initialKind && (
          <Field label="Type">
            <Segmented<'expense' | 'income'> value={kind} onChange={(k) => { setKind(k); setParentId(null); }} options={[{ value: 'expense', label: 'Spending' }, { value: 'income', label: 'Income' }]} />
          </Field>
        )}
        <Field label="Inside" hint="Optional. Pick a category to make this a subcategory of it.">
          <select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Nothing (a main category)</option>
            {parents.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  );
}

export function AccountSelect({ value, onChange, exclude, allowAll, allLabel = 'All accounts', id, filter }: {
  value: number | null; onChange: (id: number | null) => void; exclude?: number | null; allowAll?: boolean; allLabel?: string; id?: string;
  filter?: (a: Account) => boolean;
}) {
  const { accounts } = useApp();
  const list = accounts.filter((a) => a.id !== exclude && (!filter || filter(a)));
  return (
    <select id={id} aria-label={id ? undefined : 'Account'} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {allowAll ? <option value="">{allLabel}</option> : value == null && <option value="">Choose an account…</option>}
      <optgroup label="Money">
        {list.filter((a) => !a.isLiability).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </optgroup>
      <optgroup label="Cards and loans">
        {list.filter((a) => a.isLiability).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </optgroup>
    </select>
  );
}

export function useConfirm(): [(msg: React.ReactNode, opts?: { label?: string; danger?: boolean; title?: string }) => Promise<boolean>, React.ReactNode] {
  const [state, setState] = useState<{ msg: React.ReactNode; label: string; danger: boolean; title: string; resolve: (v: boolean) => void } | null>(null);
  const ask = useCallback((msg: React.ReactNode, opts?: { label?: string; danger?: boolean; title?: string }) =>
    new Promise<boolean>((resolve) => setState({ msg, label: opts?.label ?? 'Delete', danger: opts?.danger ?? !opts?.label, title: opts?.title ?? 'Are you sure?', resolve })), []);
  const close = (v: boolean) => { state?.resolve(v); setState(null); };
  const node = state ? (
    <Modal title={state.title} onClose={() => close(false)}
      footer={<><button className="btn" onClick={() => close(false)}>Cancel</button><button className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => close(true)}>{state.label}</button></>}>
      {typeof state.msg === 'string' ? <p className="muted">{state.msg}</p> : <div className="confirm-body">{state.msg}</div>}
    </Modal>
  ) : null;
  return [ask, node];
}

export function amountClass(p: number, kind?: string): string {
  if (kind === 'transfer') return 'amt-transfer';
  return p > 0 ? 'amt-in' : 'amt-out';
}

export function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'good' | 'bad' | 'info' | 'saved' }) {
  return (
    <div className="stat">
      <p className="stat-label">{label}</p>
      <p className={`stat-value ${tone ? `tone-${tone}` : ''}`}>{value}</p>
      {sub && <p className="stat-sub">{sub}</p>}
    </div>
  );
}

export { money };

/**
 * Props for a table row or list item that opens something: it is clicked like any row,
 * reached with Tab, and opened with Enter or Space like a button. Spread it on the element.
 */
export function clickableRow(open: () => void, label?: string) {
  return {
    onClick: () => open(),
    tabIndex: 0,
    'aria-label': label,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
    },
  };
}

/** Paging for a list inside a card: "11–20 of 23" with previous / next arrows. Hidden when it all fits. */
export function usePaged<T>(list: T[], size: number, resetKey: string) {
  const [page, setPage] = React.useState(0);
  React.useEffect(() => setPage(0), [resetKey]);
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = Math.min(page, pages - 1);
  const rows = list.slice(at * size, (at + 1) * size);
  const pager = pages > 1 ? (
    <nav className="card-pager" aria-label="Pages">
      <span className="muted small">{at * size + 1}–{at * size + rows.length} of {list.length}</span>
      <span className="row">
        <button className="icon-btn" onClick={() => setPage(at - 1)} disabled={at === 0} aria-label={`Previous ${size}`}><Icon name="chevron-left" size={16} /></button>
        <button className="icon-btn" onClick={() => setPage(at + 1)} disabled={at >= pages - 1} aria-label={`Next ${size}`}><Icon name="chevron-right" size={16} /></button>
      </span>
    </nav>
  ) : null;
  return { rows, pager };
}

/**
 * How many rows fit in a .fit-row card (one that takes its height from the card beside it), so a
 * list fills the space and pages instead of scrolling. Put the ref on the .fit-fill element holding
 * the list; mark a header with data-fit-head and each row with data-fit-row. When the card isn't
 * height-bound (one column, on narrow windows) it uses `fallback`.
 */
export function useFitRows(total: number, fallback: number, { pagerHeight = 52, min = 3 } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const card = el.parentElement;
      if (!card || !getComputedStyle(card).contain.includes('size')) { setSize(fallback); return; }
      const head = el.querySelector<HTMLElement>('[data-fit-head]');
      // The tallest row on show, so rows that wrap to more lines still fit.
      const rowH = Math.max(0, ...[...el.querySelectorAll<HTMLElement>('[data-fit-row]')].map((r) => r.getBoundingClientRect().height)) || 52;
      const room = el.clientHeight - (head?.getBoundingClientRect().height ?? 0) - 8;
      // Everything fits: no pager. Otherwise leave room for the pager under the rows.
      const next = total * rowH <= room ? Math.max(total, 1) : Math.max(min, Math.floor((room - pagerHeight) / rowH));
      setSize((cur) => (cur === next ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [total, fallback, pagerHeight, min]);
  return { ref, size };
}


/**
 * The top-right main button follows the page: the page's own next step (Bills adds a bill, Import
 * chooses a statement, Investing syncs). A page registers it with usePageAdd, or passes null to
 * leave the space clear; anywhere else the button adds a transaction.
 */
type PageAdd = { label: string | null; run: () => void; icon: string; disabled: boolean };
let pageAdd: PageAdd | null = null;
const pageAddListeners = new Set<() => void>();
const announcePageAdd = () => pageAddListeners.forEach((f) => f());
export function usePageAdd(label: string | null, run: () => void = () => {}, opts: { icon?: string; disabled?: boolean } = {}) {
  const latest = useRef(run);
  latest.current = run;
  const icon = opts.icon ?? 'plus';
  const disabled = !!opts.disabled;
  useEffect(() => {
    const me: PageAdd = { label, run: () => latest.current(), icon, disabled };
    pageAdd = me;
    announcePageAdd();
    return () => { if (pageAdd === me) { pageAdd = null; announcePageAdd(); } };
  }, [label, icon, disabled]);
}
export function useCurrentPageAdd(): PageAdd | null {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    pageAddListeners.add(f);
    return () => { pageAddListeners.delete(f); };
  }, []);
  return pageAdd;
}

/** A small "more" menu: a button that opens a list of secondary actions. Closes on a pick, a click outside or Escape. */
export function MenuButton({ label, icon = 'dots', children, className = '' }: {
  label: string; icon?: string; className?: string; children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLeaveTrail(menuRef, open);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); (ref.current?.querySelector('button') as HTMLButtonElement | null)?.focus(); } };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div className={`menu-wrap ${className}`} ref={ref}>
      <button type="button" className={`icon-btn menu-trigger ${open ? 'on' : ''}`} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={icon} size={18} />
      </button>
      {open && <div className="menu" role="menu" ref={menuRef}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** The pointer's light on glass: a highlight that follows the pointer across any `.lit` control. One listener for the app. */
export function useGlassLight() {
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>('.lit');
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`); el.style.setProperty('--my', `${e.clientY - r.top}px`);
    };
    document.addEventListener('pointermove', move, { passive: true });
    return () => document.removeEventListener('pointermove', move);
  }, []);
}

/** True while the window is phone-width (760px or narrower, where styles.css's phone section applies). */
export function useNarrow(query = '(max-width: 760px)'): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return narrow;
}
