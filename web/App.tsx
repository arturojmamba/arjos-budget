import { UpdateBanner } from './components/Updates.tsx';
import { InboxButton } from './components/Inbox.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Account, type Appearance, type Category, type Meta, type Profile, APP_NAME } from './api.ts';
import { AppContext, Modal, useCurrentPageAdd, useGlassLight, type ToastAction } from './components/ui.tsx';
import { Icon } from './components/Icon.tsx';
import { TransactionForm } from './components/TransactionForm.tsx';
import { useRoute, navigate, setParams, goBack } from './router.ts';
import { BrandMark } from './components/BrandMark.tsx';
import { addMonths, monthLabel, setAmountsHidden, setShowPence } from './format.ts';
import { Budgets } from './pages/Budgets.tsx';
import { Debts } from './pages/Debts.tsx';
import { Overview } from './pages/Overview.tsx';
import { Transactions } from './pages/Transactions.tsx';
import { Accounts } from './pages/Accounts.tsx';
import { CategoriesPage } from './pages/Categories.tsx';
import { Import } from './pages/Import.tsx';
import { Settings } from './pages/Settings.tsx';
import { Investing } from './pages/Investing.tsx';
import { Payday } from './pages/Payday.tsx';
import { Unallocated } from './pages/Unallocated.tsx';
import { DemoBanner, LeaveDemoButton } from './components/Demo.tsx';
import { Bills } from './pages/Bills.tsx';
import { Goals } from './pages/Goals.tsx';
import { Reports } from './pages/Reports.tsx';
import { Afford } from './pages/Afford.tsx';

const TAB_PATHS = ['/', '/transactions', '/budgets', '/bills'];

/** The sidebar, in sections by what you're doing. Order within a section is how often you'd use them. */
const NAV_GROUPS: { label: string | null; items: { path: string; label: string; icon: string }[] }[] = [
  // Views across everything: where you are now, and looking back.
  { label: null, items: [
    { path: '/', label: 'Overview', icon: 'dashboard' },
    { path: '/reports', label: 'Reports', icon: 'trending-up' },
  ] },
  // What you check day to day (the same four as the narrow-window tab bar, after Overview).
  { label: 'Everyday', items: [
    { path: '/transactions', label: 'Transactions', icon: 'list' },
    { path: '/budgets', label: 'Budgets', icon: 'piggy-bank' },
    { path: '/bills', label: 'Bills and income', icon: 'calendar' },
  ] },
  // Deciding what your money does next.
  { label: 'Plan', items: [
    { path: '/payday', label: 'Payday', icon: 'cash' },
    { path: '/unallocated', label: 'Unallocated', icon: 'target' },
    { path: '/goals', label: 'Goals', icon: 'gift' },
    { path: '/afford', label: 'Can I afford it?', icon: 'scale' },
  ] },
  // What you have and what you owe.
  { label: 'Wealth', items: [
    { path: '/accounts', label: 'Accounts', icon: 'wallet' },
    { path: '/investing', label: 'Investing', icon: 'chart-pie' },
    { path: '/debts', label: 'Debts', icon: 'percentage' },
  ] },
  // Keeping the data in order: bringing it in, sorting it, and the app itself.
  { label: 'Manage', items: [
    { path: '/import', label: 'Import', icon: 'upload' },
    { path: '/categories', label: 'Categories', icon: 'tag' },
    { path: '/settings', label: 'Settings', icon: 'settings' },
  ] },
];
const NAV = NAV_GROUPS.flatMap((g) => g.items);

/** The name of the page a back link returns to. */
function backLabel(hash: string): string {
  const path = (hash.replace(/^#/, '') || '/').split('?')[0];
  return NAV.find((n) => n.path === path)?.label ?? 'Back';
}

/** "g" then a letter jumps to a page. */
const JUMP: Record<string, string> = { o: '/', f: '/afford', t: '/transactions', b: '/budgets', g: '/goals', i: '/bills', p: '/payday', u: '/unallocated', d: '/debts', r: '/reports', v: '/investing', a: '/accounts', c: '/categories', m: '/import', s: '/settings' };
const SHORTCUTS: [string, string][] = [
  ['N', 'Add a transaction'], ['H', 'Hide or show amounts'], ['/', 'Search transactions'], ['← →', 'Previous or next month (Overview, Budgets)'], ['?', 'Show these shortcuts'],
  ['G then O', 'Overview'], ['G then R', 'Reports'], ['G then T', 'Transactions'], ['G then B', 'Budgets'], ['G then I', 'Bills and income'], ['G then P', 'Payday'], ['G then U', 'Unallocated'], ['G then G', 'Goals'],
  ['G then F', 'Can I afford it?'], ['G then A', 'Accounts'], ['G then V', 'Investing'], ['G then D', 'Debts'], ['G then M', 'Import'], ['G then C', 'Categories'], ['G then S', 'Settings'],
];

export function App() {
  const { path, params, backTo } = useRoute();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [version, setVersion] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'ok' | 'error'; leaving?: boolean; action?: ToastAction }[]>([]);
  const [fatal, setFatal] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const pageAdd = useCurrentPageAdd();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem('finance.hidden') === '1'; } catch { return false; } });
  // Set before children render so every money() call this pass sees it.
  setAmountsHidden(hidden);
  // Private mode also drops the green/red colours that would give away whether things are up or down.
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('private', hidden);
  const toggleHidden = useCallback(() => setHidden((h) => {
    try { localStorage.setItem('finance.hidden', h ? '0' : '1'); } catch { /* ignore */ }
    return !h;
  }), []);

  const firstLoad = React.useRef(true);
  useEffect(() => {
    Promise.all([api.get<Meta>('/api/meta'), api.get<Account[]>('/api/accounts'), api.get<Category[]>('/api/categories')])
      .then(([m, a, c]) => {
        applyAppearance(m.appearance, m.profile);
        if (firstLoad.current) {
          firstLoad.current = false;
          if (m.appearance.startHidden) setHidden(true);
          // Open on your chosen start page when the app is opened fresh.
          if ((!window.location.hash || window.location.hash === '#/' || window.location.hash === '#') && m.appearance.startPage !== '/') navigate(m.appearance.startPage, { replace: true });
        }
        setMeta(m); setAccounts(a); setCategories(c); setFatal(null);
      })
      .catch((e) => setFatal(e.message));
  }, [version]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const toast = useCallback((msg: string, kind: 'ok' | 'error' = 'ok', action?: ToastAction) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind, action }]);
    // Slide out the way it came in, then go. One with an action (Undo) stays long enough to reach it.
    const stay = action ? 8000 : 3000;
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x))), stay);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), stay + 200);
  }, []);

  // The top bar turns into a material once the page scrolls under it.
  const topbarRef = useRef<HTMLElement>(null);
  useGlassLight();
  useEffect(() => {
    const onScroll = () => { const bar = topbarRef.current; if (!bar) return; if (window.scrollY > 4) bar.dataset.stuck = ''; else delete bar.dataset.stuck; };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [meta == null]);

  const [help, setHelp] = useState(false);
  const [more, setMore] = useState(false);
  // However you get to a page (a link, a shortcut, Back), the More sheet doesn't follow you there.
  useEffect(() => setMore(false), [path]);
  // Desktop app: a mouse's back and forward buttons (and the View menu's Back and Forward) move
  // through pages like a browser. A browser does this itself, so only the app listens.
  const desktop = !!meta?.desktop;
  useEffect(() => {
    if (!desktop) return;
    const step = (dir: 'back' | 'forward') => {
      // With a dialog open, Back closes it first.
      if (dir === 'back' && document.querySelector('.modal')) { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return; }
      if (dir === 'back') goBack(); else window.history.forward();
    };
    const side = (e: MouseEvent) => (e.button === 3 ? 'back' : e.button === 4 ? 'forward' : null);
    const down = (e: MouseEvent) => { if (side(e)) e.preventDefault(); };
    const up = (e: MouseEvent) => { const dir = side(e); if (dir) { e.preventDefault(); step(dir); } };
    const menu = (e: Event) => step((e as CustomEvent<'back' | 'forward'>).detail);
    window.addEventListener('mousedown', down);
    window.addEventListener('mouseup', up);
    window.addEventListener('coil:history', menu);
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('mouseup', up); window.removeEventListener('coil:history', menu); };
  }, [desktop]);
  // Keyboard shortcuts (press ? to see them).
  useEffect(() => {
    let pendingG = 0;
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || (e.target as HTMLElement).isContentEditable) return;
      if (document.querySelector('.modal')) return; // an open dialog handles its own keys
      if (e.key === 'Escape') setMore(false);
      const k = e.key.toLowerCase();
      if (pendingG && Date.now() - pendingG < 1200 && JUMP[k]) { e.preventDefault(); pendingG = 0; navigate(JUMP[k]); return; }
      pendingG = 0;
      if (k === 'g') { pendingG = Date.now(); return; }
      // Dialogs opened from the keyboard appear at once: shortcuts should feel instant.
      const instant = () => { document.documentElement.classList.add('kbd-open'); setTimeout(() => document.documentElement.classList.remove('kbd-open'), 300); };
      if (k === 'n') { e.preventDefault(); instant(); setAdding(true); }
      if (k === 'h') { e.preventDefault(); toggleHidden(); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const btn = document.querySelector<HTMLButtonElement>(`.topbar .month-nav button[aria-label="${e.key === 'ArrowLeft' ? 'Previous' : 'Next'} month"]`);
        if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
      }
      if (e.key === '?') { e.preventDefault(); instant(); setHelp(true); }
      if (e.key === '/') {
        e.preventDefault();
        if (!window.location.hash.startsWith('#/transactions')) navigate('/transactions');
        setTimeout(() => (document.querySelector('.search input') as HTMLInputElement | null)?.focus(), 80);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [toggleHidden]);

  const ctx = useMemo(() => (meta ? { meta, accounts, categories, version, refresh, toast, hidden } : null), [meta, accounts, categories, version, refresh, toast, hidden]);

  if (fatal) return <div className="fatal"><Icon name="alert" size={28} /><p>Can't reach the finance server.</p><p className="muted small">{fatal}. Is <code>npm start</code> running?</p></div>;
  if (!ctx || !meta) return <div className="loading full" />;

  const month = params.get('m') || meta.currentMonth;
  const page = NAV.find((n) => n.path === path) ?? NAV[0];
  const showMonth = path === '/' || path === '/budgets';

  return (
    <AppContext.Provider value={ctx}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand"><BrandMark /><span>{APP_NAME}</span></div>
          <nav>
            {NAV_GROUPS.map((g, gi) => (
              <div key={gi} className="nav-group" role="group" aria-label={g.label ?? 'Main'}>
                {g.label && <span className="nav-group-label">{g.label}</span>}
                {g.items.map((n) => (
                  <a key={n.path} href={`#${n.path}`} className={page.path === n.path ? 'active' : ''} aria-current={page.path === n.path ? 'page' : undefined}>
                    <Icon name={n.icon} size={18} /><span>{n.label}</span>
                  </a>
                ))}
              </div>
            ))}
          </nav>
          <button className="nav-help" onClick={() => setHelp(true)}><Icon name="info" size={16} /> Keyboard shortcuts <kbd>?</kbd></button>
          <div className="profile-row">
            <a className="profile-chip" href="#/settings" title="Profile and appearance">
              <Avatar profile={meta.profile} size={30} />
              <span className="grow">{meta.profile.name || 'Add your name'}<br /><span className="muted small">Profile and appearance</span></span>
            </a>
            {meta.lockEnabled && <button className="btn btn-icon lock-now" title="Lock" aria-label="Lock the app" onClick={() => window.dispatchEvent(new Event('ledger-lock-now'))}><Icon name="lock" size={16} /></button>}
          </div>
        </aside>

        <main className="main">
          <UpdateBanner />
          <DemoBanner />
          <header ref={topbarRef} className="topbar">
            <div className="topbar-title">
              {backTo && (
                <button type="button" className="back-link" onClick={goBack}>
                  <Icon name="chevron-left" size={14} /> {backLabel(backTo)}
                </button>
              )}
              <h1>{page.label}</h1>
            </div>
            {showMonth && (
              <div className="month-nav lit">
                <button className="icon-btn" aria-label="Previous month" onClick={() => setParams(page.path, { m: addMonths(month, -1) })}><Icon name="chevron-left" /></button>
                <span>{monthLabel(month)}</span>
                <button className="icon-btn" aria-label="Next month" onClick={() => setParams(page.path, { m: addMonths(month, 1) })} disabled={month >= meta.currentMonth}><Icon name="chevron-right" /></button>
              </div>
            )}
            <div className="topbar-actions">
              <LeaveDemoButton />
              <button className={`icon-btn privacy-btn lit ${hidden ? 'on' : ''}`} onClick={toggleHidden} aria-pressed={hidden}
                aria-label={hidden ? 'Show balances' : 'Hide balances'} title={`${hidden ? 'Show' : 'Hide'} balances (H)`}>
                <Icon name={hidden ? 'eye-off' : 'eye'} size={18} />
              </button>
              {page.path === '/' && <InboxButton />}
              {page.path === '/' && <a className="btn afford-btn lit" href="#/afford" title="Try a purchase before you buy it (G then F)"><Icon name="scale" size={16} /> <span>Can I afford it?</span></a>}
              {pageAdd?.label !== null && (
                <button className="btn btn-primary add-btn lit" onClick={() => (pageAdd ? pageAdd.run() : setAdding(true))} disabled={pageAdd?.disabled}
                  title={pageAdd ? pageAdd.label! : 'Add transaction (N)'} aria-label={pageAdd ? pageAdd.label! : 'Add transaction'}>
                  <Icon name={pageAdd?.icon ?? 'plus'} size={16} /> <span>{pageAdd ? pageAdd.label : 'Add transaction'}</span>
                </button>
              )}
            </div>
          </header>

          {page.path === '/' && <Overview month={month} />}
          {page.path === '/transactions' && <Transactions params={params} />}
          {page.path === '/bills' && <Bills />}
          {page.path === '/budgets' && <Budgets month={month} />}
          {page.path === '/debts' && <Debts />}
          {page.path === '/goals' && <Goals />}
          {page.path === '/reports' && <Reports params={params} />}
          {page.path === '/accounts' && <Accounts />}
          {page.path === '/categories' && <CategoriesPage />}
          {page.path === '/import' && <Import />}
          {page.path === '/settings' && <Settings />}
          {page.path === '/investing' && <Investing />}
          {page.path === '/payday' && <Payday params={params} />}
          {page.path === '/unallocated' && <Unallocated />}
          {page.path === '/afford' && <Afford params={params} />}
        </main>

        <nav className="tabbar">
          {NAV.filter((n) => TAB_PATHS.includes(n.path)).map((n) => (
            <a key={n.path} href={`#${n.path}`} className={page.path === n.path ? 'active' : ''} onClick={() => setMore(false)}><Icon name={n.icon} size={20} /><span>{n.path === '/bills' ? 'Bills' : n.label}</span></a>
          ))}
          <button className={!TAB_PATHS.includes(page.path) || more ? 'active' : ''} onClick={() => setMore(!more)} aria-expanded={more}><Icon name="dots" size={20} /><span>More</span></button>
        </nav>
        {more && (
          <div className="more-sheet" onClick={() => setMore(false)}>
            <nav className="more-panel" aria-label="More pages" onClick={(e) => e.stopPropagation()}>
              {NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => !TAB_PATHS.includes(n.path)) })).filter((g) => g.items.length).map((g, gi) => (
                <React.Fragment key={gi}>
                  {g.label && <span className="more-group-label">{g.label}</span>}
                  {g.items.map((n) => (
                    <a key={n.path} href={`#${n.path}`} className={page.path === n.path ? 'active' : ''} onClick={() => setMore(false)}><Icon name={n.icon} size={20} /><span>{n.label}</span></a>
                  ))}
                </React.Fragment>
              ))}
            </nav>
          </div>
        )}
      </div>
      {adding && <TransactionForm onClose={() => setAdding(false)} />}
      {help && (
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <table className="shortcuts"><tbody>{SHORTCUTS.map(([k, d]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>)}</tbody></table>
          <p className="muted small" style={{ marginTop: 16 }}>New to Coil, or got a question? <button className="link-btn" onClick={() => { setHelp(false); navigate('/settings?tab=guide'); }}>Open the guide</button></p>
        </Modal>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast toast-${t.kind} ${t.leaving ? 'leaving' : ''}`}>{t.kind === 'ok' ? <Icon name="check" size={16} /> : <Icon name="alert" size={16} />}{t.msg}
          {t.action && <button type="button" className="toast-action" onClick={() => { setToasts((all) => all.filter((x) => x.id !== t.id)); t.action!.run(); }}>{t.action.label}</button>}</div>)}
      </div>
    </AppContext.Provider>
  );
}

export { navigate };

/** Theme and accent are applied to <html>; also cached so the next load paints correctly at once. */
let appearanceShown = false;
export function applyAppearance(a: Appearance, p?: Profile) {
  const r = document.documentElement;
  const theme = r.getAttribute('data-theme') ?? 'system';
  const setTheme = () => { if (a.theme === 'system') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', a.theme); };
  // Changing between light and dark cross-fades rather than flashing the whole window at once.
  const fade = appearanceShown && theme !== a.theme && 'startViewTransition' in document && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (fade) (document as Document & { startViewTransition: (f: () => void) => unknown }).startViewTransition(setTheme); else setTheme();
  appearanceShown = true;
  r.style.setProperty('--accent', a.accent);
  // Text on the accent, and the accent as text, chosen so they stay readable whatever accent you pick.
  r.style.setProperty('--accent-ink', contrast(a.accent, '#0f1a2e') >= contrast(a.accent, '#ffffff') ? '#0f1a2e' : '#ffffff');
  r.style.setProperty('--accent-text-light', readableOn(a.accent, '#ffffff', '#000000'));
  r.style.setProperty('--accent-text-dark', readableOn(a.accent, '#232325', '#ffffff'));
  setShowPence(a.showPence);
  const title = `${APP_NAME} · Personal finance`;
  document.title = title;
  try { localStorage.setItem('finance.appearance', JSON.stringify(a)); localStorage.setItem('finance.title', title); } catch { /* ignore */ }
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
function luminance(h: string) {
  const [r, g, b] = rgb(h).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
/** The colour, mixed towards `toward` just enough to be readable as text on `bg` (4.5:1). */
function readableOn(colour: string, bg: string, toward: string) {
  const a = rgb(colour), t = rgb(toward);
  for (let k = 0; k <= 1; k += 0.05) {
    const c = hex(a.map((v, i) => v + (t[i] - v) * k));
    if (contrast(c, bg) >= 4.6) return c;
  }
  return toward;
}

export function Avatar({ profile, size = 32 }: { profile: Profile; size?: number }) {
  if (profile.avatar) return <img className="avatar" src={profile.avatar} alt="" style={{ width: size, height: size }} />;
  const initials = (profile.name || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return <span className="avatar-initials" style={{ width: size, height: size, fontSize: size * 0.4 }}>{initials}</span>;
}
