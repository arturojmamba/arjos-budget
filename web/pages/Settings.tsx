import React, { useEffect, useRef, useState } from 'react';
import { DemoCard } from '../components/Demo.tsx';
import { api, APP_NAME, type Appearance } from '../api.ts';
import { applyAppearance, Avatar } from '../App.tsx';
import { Badge, Card, Field, MoreOptions, Segmented, Toggle, useApp, useConfirm, useData, usePaged, usePageAdd } from '../components/ui.tsx';
import { navigate, setParams, useRoute } from '../router.ts';
import { Icon } from '../components/Icon.tsx';
import { T212Card } from '../components/T212.tsx';
import { CaptureSetup } from '../components/Captures.tsx';
import { AboutCard } from '../components/Updates.tsx';
import { Guide } from './Guide.tsx';
import { RELEASES } from '../changelog.ts';
import { SETTINGS_TABS, settingsPlace } from '../settingsTabs.ts';
import { BrandMark } from '../components/BrandMark.tsx';
import { money, shortDate } from '../format.ts';

/** Bring a card to the top, and keep it there while the cards above it load, until you scroll yourself. */
function holdCard(id: string): () => void {
  const el = document.getElementById(id);
  const body = el?.closest('.settings-body');
  if (!el || !body) return () => {};
  const seen = new ResizeObserver(() => el.scrollIntoView({ block: 'start' }));
  const stop = () => { seen.disconnect(); window.clearTimeout(timer); for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.removeEventListener(e, stop); };
  const timer = window.setTimeout(stop, 1500);
  for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.addEventListener(e, stop, { passive: true });
  seen.observe(body); // also runs once straight away
  return stop;
}

export function Settings() {
  usePageAdd(null);
  const { params } = useRoute();
  const { tab, card } = settingsPlace(params.get('tab'));
  const health = useData(() => api.get<unknown[]>('/api/health'), []);
  const issues = health.data?.length ?? 0;
  const current = SETTINGS_TABS.find((t) => t.key === tab)!;
  const nav = useRef<HTMLElement>(null);
  const first = useRef(true);

  // On a phone the sections are a row that scrolls sideways: keep the open one in view.
  useEffect(() => {
    const on = nav.current?.querySelector<HTMLElement>('.settings-tab.on');
    if (nav.current && on) nav.current.scrollLeft = on.offsetLeft - (nav.current.clientWidth - on.offsetWidth) / 2;
  }, [tab]);

  // A link to one card goes to it; another section starts at its top. Coming back keeps the place you left.
  useEffect(() => {
    const opening = first.current;
    first.current = false;
    if (opening && window.history.state?.scrollY) return;
    if (card) return holdCard(card);
    if (!opening) window.scrollTo(0, 0);
  }, [tab, card]);

  return (
    <div className="page settings-page">
      <nav ref={nav} className="settings-tabs" role="tablist" aria-label="Settings sections">
        {SETTINGS_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.key === tab} className={`settings-tab ${t.key === tab ? 'on' : ''}`}
            onClick={() => setParams('/settings', { tab: t.key === 'general' ? null : t.key })}>
            <Icon name={t.icon} size={16} />
            <span>{t.label}</span>
            {t.key === 'data' && issues > 0 && <span className="settings-dot" aria-label={`${issues} to look at`}>{issues}</span>}
          </button>
        ))}
        <p className="settings-credit"><BrandMark size={20} className="brand-mark-sm" /><span><strong>{APP_NAME}</strong> · Made by Arjo</span></p>
      </nav>
      <section className="settings-body" role="tabpanel" aria-label={current.label}>
        <header className="settings-head">
          <h2>{current.label}</h2>
          <p className="muted">{current.hint}</p>
        </header>
        {tab === 'general' && <><ProfileCard /><LookCards /><div id="budgeting"><BudgetingCard /></div></>}
        {tab === 'privacy' && <><PasscodeCard /><AmountsCard /></>}
        {tab === 'iphone' && <><DevicesCard /><div id="capture" className="settings-stack"><CaptureSetup /></div></>}
        {tab === 'notifications' && <NotificationsCard />}
        {tab === 'trading212' && <T212Card />}
        {tab === 'data' && <><HealthPanel /><DataCard /><DemoCard /></>}
        {tab === 'about' && <><AboutCard /><div id="whatsnew"><WhatsNew /></div></>}
        {tab === 'guide' && <Guide />}
      </section>
    </div>
  );
}

/**
 * Other devices: exact addresses Coil answers on besides this computer (server/devices.ts), so a
 * phone can open it through Tailscale. Coil still only listens on this computer.
 */
function DevicesCard() {
  const { meta, toast } = useApp();
  const { data, reload } = useData<{ hosts: string[] }>(() => api.get('/api/devices'), []);
  const [add, setAdd] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return <Card title="Open Coil on your phone"><p className="muted">Loading…</p></Card>;
  const hosts = data.hosts;
  const port = window.location.port || '45454';
  async function save(next: string[], said: string) {
    setBusy(true);
    try { await api.put('/api/devices', { hosts: next }); toast(said); setAdd(''); reload(); }
    catch (err: any) { toast(err.message, 'error'); }
    finally { setBusy(false); }
  }
  const steps = (
    <ol className="devices-steps small">
      <li>On this computer, run <code>tailscale serve --bg {port}</code>. It shows an address ending in <code>.ts.net</code>.</li>
      <li>Allow that address below.</li>
      <li>Open it on your phone, signed in to the same Tailscale account.</li>
    </ol>
  );
  const form = (
    <form className="row gap devices-add" onSubmit={(e) => { e.preventDefault(); if (add.trim()) save([...hosts, add], 'Address allowed'); }}>
      <Field label="Allow an address" hint="Only addresses on a network only your devices can reach, like Tailscale.">
        <input id="device-address" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="my-mac.tail1234.ts.net" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </Field>
      <button className="btn" disabled={busy || !add.trim()}>Allow</button>
    </form>
  );
  return (
    <Card title="Open Coil on your phone">
      <p className="muted">{hosts.length > 0
        ? 'These addresses can open Coil through Tailscale, on your phone or another device, while Coil is open on this computer.'
        : 'Normally only this computer can open Coil. To use it on your phone or another device, pass it through Tailscale and allow its address here. Coil has to be open on this computer for that to work.'}</p>
      {!meta.lockEnabled && (
        <p className="hint-box hint-warn"><Icon name="lock" size={16} />
          <span>Anyone on your Tailscale network can open an allowed address. <button type="button" className="link-btn" onClick={() => setParams('/settings', { tab: 'lock' })}>Turn on a passcode</button> so it asks first.</span></p>
      )}
      {hosts.length > 0 && (
        <ul className="devices-list">
          {hosts.map((h) => (
            <li key={h}><Icon name="phone" size={16} /><span className="grow">{h}</span>
              <button type="button" className="link-btn" disabled={busy} onClick={() => save(hosts.filter((x) => x !== h), `${h} can no longer open Coil`)}>Remove</button></li>
          ))}
        </ul>
      )}
      {hosts.length > 0 ? <MoreOptions label="Allow another address">{steps}{form}</MoreOptions> : <>{steps}{form}</>}
    </Card>
  );
}

const idleLabel = (m: number) => (m === 0 ? 'Never' : m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `1 hour ${m - 60}`);

function PasscodeCard() {
  const { meta, refresh, toast } = useApp();
  const [mode, setMode] = useState<'idle' | 'set' | 'change' | 'off'>('idle');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = () => { setMode('idle'); setCurrent(''); setNext(''); setAgain(''); };
  async function setIdle(minutes: number) {
    try {
      await api.put('/api/lock/idle', { minutes });
      toast(minutes === 0 ? 'Only locks when the app starts or you lock it' : `Locks after ${idleLabel(minutes)} without use`);
      refresh();
      window.dispatchEvent(new Event('ledger-lock-config'));
    } catch (e: any) { toast(e.message, 'error'); }
  }
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 12);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (mode !== 'off' && next !== again) { toast("The two passcodes don't match", 'error'); return; }
    setBusy(true);
    try {
      if (mode === 'off') { await api.post('/api/lock/remove', { current }); toast('Passcode turned off'); }
      else { await api.post('/api/lock/passcode', { passcode: next, current: mode === 'change' ? current : undefined }); toast(mode === 'set' ? 'Passcode on. The app will ask for it when it opens.' : 'Passcode changed'); }
      reset(); refresh();
      window.dispatchEvent(new Event('ledger-lock-config'));
    } catch (err: any) { toast(err.message, 'error'); } finally { setBusy(false); }
  }
  const input = (label: string, value: string, set: (v: string) => void, auto = false) => (
    <Field label={label}><input type="password" inputMode="numeric" autoComplete="off" value={value} onChange={(e) => set(digits(e.target.value))} autoFocus={auto} /></Field>
  );
  return (
    <Card title="Passcode lock" action={meta.lockEnabled ? <Badge tone="good"><Icon name="lock" size={14} /> On</Badge> : <Badge>Off</Badge>}>
      <p className="muted">Coil opens on a lock screen and loads nothing until the passcode is entered. It asks each time the app starts, and again when you haven't used it for a while.</p>
      {mode === 'idle' ? (
        <div className="row gap wrap">
          {meta.lockEnabled ? (
            <>
              <button className="btn" onClick={() => window.dispatchEvent(new Event('ledger-lock-now'))}><Icon name="lock" size={16} /> Lock now</button>
              <button className="btn" onClick={() => setMode('change')}>Change passcode</button>
              <button className="link-btn tone-bad" onClick={() => setMode('off')}>Turn off passcode</button>
            </>
          ) : <button className="btn btn-primary" onClick={() => setMode('set')}><Icon name="lock" size={16} /> Set a passcode</button>}
        </div>
      ) : (
        <form className="passcode-form" onSubmit={save}>
          {mode !== 'set' && input('Current passcode', current, setCurrent, true)}
          {mode !== 'off' && input(mode === 'change' ? 'New passcode (4 to 12 digits)' : 'Passcode (4 to 12 digits)', next, setNext, mode === 'set')}
          {mode !== 'off' && input('Type it again', again, setAgain)}
          <div className="row gap">
            <button className={`btn ${mode === 'off' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || (mode !== 'set' && current.length < 4) || (mode !== 'off' && next.length < 4)}>
              {mode === 'off' ? 'Turn off passcode' : mode === 'change' ? 'Change passcode' : 'Turn on passcode'}
            </button>
            <button type="button" className="btn" onClick={reset}>Cancel</button>
          </div>
        </form>
      )}
      {meta.lockEnabled && (
        <div className="pref-row pref-first">
          <div><strong>Lock after no use for</strong><span className="muted small">Typing, clicking, scrolling or moving the mouse in the app counts as use.</span></div>
          <select value={meta.lockIdleMinutes ?? 15} onChange={(e) => setIdle(Number(e.target.value))} aria-label="Lock after no use for">
            {[15, 30, 45, 60, 75, 90, 0].map((m) => <option key={m} value={m}>{idleLabel(m)}{m === 15 ? ' (default)' : ''}</option>)}
          </select>
        </div>
      )}
      <p className="muted small settings-note">Forgotten it? Quit the app and delete <code>lock.json</code>, next to your data file. It holds only a scrambled form of the passcode and isn't in backups. The passcode keeps people out of the app; it doesn't encrypt the data file.</p>
    </Card>
  );
}

function BudgetingCard() {
  const { meta, refresh, toast } = useApp();
  const [days, setDays] = useState(String(meta.settings.rollforwardDays));
  async function saveDays() {
    try {
      await api.put('/api/settings', { rollforwardDays: Number(days) });
      toast('Saved. Applies to new and edited salary transactions');
      refresh();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title="Paydays and months">
      <p className="muted">Months follow the calendar. Because you're paid on the last working day, salary that lands in the last few days of a month counts towards the <em>next</em> month, so October's payday funds November. Your pay landing up to two weeks before that payday, as in December, counts the same way.</p>
      <div className="pref-row pref-first">
        <div><strong>Days before month end</strong><span className="muted small">0 turns this off. Applies to your pay, meaning your biggest monthly income in Bills and income, and to income whose category is marked "Counts next month if paid late".</span></div>
        <form className="row gap" onSubmit={(e) => { e.preventDefault(); saveDays(); }}>
          <input className="input-days" type="number" min={0} max={10} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Days before month end" />
          <button className="btn" disabled={days === String(meta.settings.rollforwardDays)}>Save</button>
        </form>
      </div>
    </Card>
  );
}

function DataCard() {
  const { toast } = useApp();
  const [backupFile, setBackupFile] = useState<string | null>(null);
  async function backup() {
    try {
      const r = await api.post<{ file: string; copy: CopyStatus | null }>('/api/backup', {});
      setBackupFile(r.file);
      if (r.copy && !r.copy.ok) toast(`Backup created, but the copy failed: ${r.copy.error}`, 'error');
      else toast(r.copy ? 'Backup created and copied' : 'Backup created');
    } catch (e: any) { toast(e.message, 'error'); }
  }
  const { meta } = useApp();
  const folderWord = meta.desktop?.platform === 'darwin' ? 'Finder' : meta.desktop?.platform === 'win32' ? 'Explorer' : 'your file manager';
  return (
    <Card title="Your data">
      {meta.desktop ? (
        <p className="muted">Coil keeps everything in one file on this computer, in <code>{meta.desktop.dataDir}</code>. It backs up each day and keeps the last 30 in its <code>backups</code> folder. <button className="link-btn" onClick={() => api.post('/api/desktop/open-data', {})}>Show in {folderWord}</button></p>
      ) : (
        <p className="muted">Coil keeps everything in one SQLite file on this computer, <code>data/finance.db</code>. It backs up each day and keeps the last 30 in <code>data/backups</code>.</p>
      )}
      <div className="row gap wrap">
        <button className="btn" onClick={backup}><Icon name="archive" size={16} /> Back up now</button>
        <a className="btn" href="/api/backup/download"><Icon name="download" size={16} /> Download a backup</a>
        <a className="btn" href="/api/export/transactions.csv"><Icon name="download" size={16} /> Export all transactions (CSV)</a>
      </div>
      {backupFile && <p className="muted small">Saved to <code>{backupFile}</code></p>}
      <BackupCopy />
      <Restore />
    </Card>
  );
}

type CopyStatus = { at: string; ok: boolean; file?: string; error?: string };
type CopyInfo = { folder: string | null; last: CopyStatus | null; icloud: string | null; canPick: boolean };

/** A second copy of each backup somewhere off this computer, usually iCloud Drive. */
function BackupCopy() {
  const { toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const { data, reload } = useData(() => api.get<CopyInfo>('/api/backup/copy'), []);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const inICloud = !!data.icloud && data.folder === data.icloud;
  async function run(fn: () => Promise<CopyInfo & { cancelled?: boolean }>, done: string) {
    setBusy(true);
    try { const r = await fn(); if (!r.cancelled) toast(done); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }
  const useICloud = () => run(() => api.put('/api/backup/copy', { folder: data.icloud }), 'Backups will be copied to iCloud Drive');
  const pick = () => run(() => api.post('/api/backup/copy/pick', {}), 'Backups will be copied to that folder');
  async function stop() {
    if (!(await confirm('Stop copying backups? Copies already in that folder stay there. New backups are only kept on this computer.', { label: 'Stop copying' }))) return;
    run(() => api.put('/api/backup/copy', { folder: null }), 'Backups are only kept on this computer');
  }
  const when = data.last ? new Date(data.last.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return (
    <div className="backup-copy">
      {confirmNode}
      <h3>Keep a copy off this computer</h3>
      {data.folder ? (
        <>
          <p className="muted">Each backup is also copied to {inICloud ? <><strong>iCloud Drive → Coil Backups</strong>, and iCloud uploads it from there</> : <code>{data.folder}</code>}. The last 30 are kept there too. Anyone who can open that folder can open the file, so keep it private.</p>
          {data.last && (data.last.ok
            ? <p className="small"><Badge tone="good">Copied</Badge> Last copy {when}</p>
            : <p className="small"><Badge tone="bad">Copy failed</Badge> {when}: {data.last.error}</p>)}
          <div className="row gap wrap">
            {data.canPick && <button className="btn" disabled={busy} onClick={pick}><Icon name="archive" size={16} /> Change folder</button>}
            <button className="btn" disabled={busy} onClick={stop}>Stop copying</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">Backups on this computer won't help if the computer is lost. Coil can put a copy of each one in {data.icloud ? 'iCloud Drive' : 'another folder'} as well{data.icloud ? ', which uploads it' : ', such as one your cloud storage app syncs'}.</p>
          <div className="row gap wrap">
            {data.icloud && <button className="btn btn-primary" disabled={busy} onClick={useICloud}><Icon name="archive" size={16} /> Copy to iCloud Drive</button>}
            {data.canPick && <button className="btn" disabled={busy} onClick={pick}>{data.icloud ? 'Choose another folder' : 'Choose a folder'}</button>}
          </div>
          {!data.icloud && !data.canPick && <p className="muted small">Choosing a folder works in the desktop app.</p>}
        </>
      )}
    </div>
  );
}

function HealthPanel() {
  const { data } = useData<HealthIssue[]>(() => api.get('/api/health'), []);
  if (!data) return null;
  return (
    <Card title="Data health" action={data.length ? <Badge tone="warn">{data.length} to look at</Badge> : <Badge tone="good"><Icon name="check" size={14} /> All good</Badge>}>
      {data.length === 0 ? <p className="muted">No duplicates, stale accounts or loose ends found.</p> : (
        <ul className="health-list">
          {data.map((h) => (
            <li key={h.id} className={`health-${h.level}`}>
              <Icon name={h.level === 'warn' ? 'alert' : 'info'} size={16} />
              <span className="grow"><strong>{h.title}</strong><span className="muted small">{h.detail}</span></span>
              <button className="btn btn-sm" onClick={() => navigate(h.link)}>{h.linkLabel}</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Restore() {
  const { toast, meta } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const { data: status, reload } = useData<{ pending: boolean }>(() => api.get('/api/backup/restore'), []);
  async function pick(file: File) {
    if (!(await confirm(`Restore from "${file.name}"? Your current data is kept as a backup first. The restore happens when you next restart the app.`, { label: 'Restore' }))) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    try {
      const r = await api.post<{ transactions: number; accounts: number }>('/api/backup/restore', { data: btoa(bin) });
      toast(`Backup checked: ${r.transactions.toLocaleString('en-GB')} transactions, ${r.accounts} accounts. Restart the app to finish.`);
      reload();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  async function cancel() {
    await api.del('/api/backup/restore');
    toast('Restore cancelled');
    reload();
  }
  return (
    <div className="backup-copy">
      <h3>Restore a backup</h3>
      {status?.pending ? (
        meta.desktop ? (
          <p className="hint-box"><Icon name="info" size={16} /><span>A backup is ready to restore. Your current data is saved to the <code>backups</code> folder first. <button className="btn btn-sm btn-primary" onClick={() => api.post('/api/desktop/relaunch', {})}>Restart now</button> <button className="link-btn" onClick={cancel}>Cancel</button></span></p>
        ) : (
          <p className="hint-box"><Icon name="info" size={16} /><span>A backup is ready to restore. <strong>Stop the app and run <code>npm start</code> again</strong> to finish. Your current data is saved to <code>data/backups</code> first. <button className="link-btn" onClick={cancel}>Cancel</button></span></p>
        )
      ) : (
        <p className="muted">Replaces what's in Coil with a backup file, from {meta.desktop ? 'the backups folder' : <code>data/backups</code>} or one you downloaded. What you have now is backed up first. <button className="link-btn" onClick={() => input.current?.click()}>Choose a backup…</button></p>
      )}
      <input ref={input} type="file" accept=".db,.sqlite,application/vnd.sqlite3" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) pick(f); e.target.value = ''; }} />
      {confirmNode}
    </div>
  );
}

const ACCENTS = ['#d9c08e', '#b39457', '#ff5b45', '#f97316', '#eab308', '#16a34a', '#0d9488', '#0ea5e9', '#2563eb', '#6366f1', '#8b5cf6', '#db2777', '#e11d48', '#475569'];
const START_PAGES: [string, string][] = [['/', 'Overview'], ['/transactions', 'Transactions'], ['/budgets', 'Budgets'], ['/goals', 'Goals'], ['/bills', 'Bills and income'], ['/debts', 'Debts'], ['/investing', 'Investing'], ['/reports', 'Reports'], ['/accounts', 'Accounts']];

interface NotifyState {
  supported: boolean; platform: string | null; openAtLogin: boolean | null;
  settings: { enabled: boolean; bills: boolean; billDays: 1 | 3; payday: boolean; weekly: boolean; budgets: boolean; imports: boolean; updates: boolean; showAmounts: boolean; quietFrom: number; quietTo: number };
}
const hourLabel = (h: number) => h === 0 ? 'Midnight' : h === 12 ? 'Midday' : h < 12 ? `${h}am` : `${h - 12}pm`;

function NotificationsCard() {
  const { meta, toast } = useApp();
  const st = useData(() => api.get<NotifyState>('/api/notifications'), []);
  const [local, setLocal] = useState<NotifyState | null>(null);
  const d = local ?? st.data;
  if (!meta.desktop) {
    return (
      <Card title="Reminders and alerts">
        <p className="muted">Notifications work in the desktop app, which can keep running in the background. In the browser version, nothing can reach you once the tab is closed.</p>
      </Card>
    );
  }
  if (!d) return <Card title="Reminders and alerts"><p className="muted">Loading…</p></Card>;
  const s = d.settings;
  const mac = d.platform === 'darwin';
  const appName = APP_NAME;
  async function save(body: Record<string, unknown>) {
    try { setLocal(await api.put<NotifyState>('/api/notifications', body)); } catch (e: any) { toast(e.message, 'error'); }
  }
  async function test() {
    try { await api.post('/api/notifications/test', {}); toast('Sent. If nothing appeared, see the note below.'); } catch (e: any) { toast(e.message, 'error'); }
  }
  const row = (key: keyof NotifyState['settings'], title: string, hint: React.ReactNode, extra?: React.ReactNode) => (
    <div className="pref-row">
      <div><strong>{title}</strong><span className="muted small">{hint}</span>{s[key] && extra}</div>
      <Toggle checked={!!s[key]} onChange={(v) => save({ [key]: v })} label={title} />
    </div>
  );
  return (
    <>
      <Card title="Reminders and alerts">
        <div className="pref-row">
          <div><strong>Send notifications</strong><span className="muted small">They arrive while {appName} is running, even with its window closed. If the computer was asleep, you get anything you missed when it wakes, once.</span></div>
          <Toggle checked={s.enabled} onChange={(v) => save({ enabled: v })} label="Send notifications" />
        </div>
        {s.enabled && (
          <>
            {row('bills', 'Bills due', 'Bills, subscriptions and debt payments coming up.',
              <div className="pref-sub"><Segmented<'1' | '3'> value={String(s.billDays) as '1' | '3'} onChange={(v) => save({ billDays: Number(v) })} options={[{ value: '1', label: 'The day before' }, { value: '3', label: '3 days before' }]} /></div>)}
            {row('payday', 'Payday', 'On payday, a nudge to go through the payday steps.')}
            {row('weekly', 'Weekly summary', "Monday morning: last week's spending against a usual week.")}
            {row('budgets', 'Budgets', 'When a budget is 80% used, and when it goes over. Once each.')}
            {row('imports', 'Import and balance reminders', "When an account you import into hasn't had a statement for a week, or a balance hasn't been checked for a month.")}
            {row('updates', 'Updates', 'When a new version is ready to install.')}
          </>
        )}
      </Card>
      {s.enabled && (
        <Card title="Privacy and timing">
          <div className="pref-row">
            <div><strong>Show amounts</strong><span className="muted small">Notifications can show on your lock screen, so amounts are left out unless you turn this on: "Gym is due tomorrow" rather than "Gym is due tomorrow, £30.00".</span></div>
            <Toggle checked={s.showAmounts} onChange={(v) => save({ showAmounts: v })} label="Show amounts" />
          </div>
          <div className="pref-row">
            <div><strong>Quiet hours</strong><span className="muted small">Nothing is sent in this time; anything due waits until it ends.</span></div>
            <div className="row gap">
              <select value={s.quietFrom} onChange={(e) => save({ quietFrom: Number(e.target.value) })} aria-label="Quiet from">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
              </select>
              <span className="muted">to</span>
              <select value={s.quietTo} onChange={(e) => save({ quietTo: Number(e.target.value) })} aria-label="Quiet until">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
              </select>
            </div>
          </div>
          {d.openAtLogin !== null && (
            <div className="pref-row">
              <div><strong>Open at login</strong><span className="muted small">Starts {appName} in the background when you log in, with no window, so notifications arrive without you opening it.{!mac && ' Its icon sits by the clock: right-click it to open or quit.'}</span></div>
              <Toggle checked={d.openAtLogin} onChange={(v) => save({ openAtLogin: v })} label="Open at login" />
            </div>
          )}
          <div className="pref-row">
            <div><strong>Try it</strong><span className="muted small">
              {mac ? <>Nothing appeared? Open System Settings → Notifications → {appName} and allow notifications. The first one asks for permission.</>
                : <>Nothing appeared? Open Settings → System → Notifications and make sure {appName} is on.</>}
            </span></div>
            <button className="btn" onClick={test}><Icon name="bell" size={16} /> Send a test</button>
          </div>
          {!mac && <p className="muted small">On Windows, closing the window keeps {appName} running by the clock while notifications are on. Quit it from that icon, or File → Quit.</p>}
        </Card>
      )}
    </>
  );
}

function ProfileCard() {
  const { meta, refresh, toast } = useApp();
  const [name, setName] = useState(meta.profile.name);
  const file = useRef<HTMLInputElement>(null);
  async function save() {
    try { await api.put('/api/profile', { name }); toast('Profile saved'); refresh(); } catch (e: any) { toast(e.message, 'error'); }
  }
  async function pick(f: File) {
    try {
      const dataUrl = await squareImage(f, 256);
      await api.put('/api/profile/avatar', { dataUrl });
      toast('Picture updated');
      refresh();
    } catch (e: any) { toast(e.message || "Couldn't read that picture", 'error'); }
  }
  async function removePicture() { await api.put('/api/profile/avatar', { dataUrl: null }); refresh(); }
  return (
    <Card title="Your details">
      <div className="profile-edit">
        <div className="stack" style={{ alignItems: 'center', gap: 8, flex: '0 0 auto', minWidth: 0 }}>
          <Avatar profile={{ ...meta.profile, name }} size={84} />
          <div className="row gap">
            <button className="link-btn small" onClick={() => file.current?.click()}>{meta.profile.avatar ? 'Change' : 'Add picture'}</button>
            {meta.profile.avatar && <button className="link-btn small" onClick={removePicture}>Remove</button>}
          </div>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/heic" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) pick(f); e.target.value = ''; }} />
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <Field label="Your name" hint="Used for the greeting on Overview."><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex" maxLength={40} /></Field>
          <div><button className="btn" onClick={save} disabled={name === meta.profile.name}>Save</button></div>
        </div>
      </div>
    </Card>
  );
}

/** Crop to a centred square and shrink, so the saved picture stays small. */
function squareImage(f: File, size: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d')!.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file isn't a picture this browser can read")); };
    img.src = url;
  });
}

/** Appearance settings with instant apply and save. Use it once per section: each use keeps its own copy. */
function useAppearance() {
  const { meta, refresh, toast } = useApp();
  const [a, setA] = useState<Appearance>(meta.appearance);
  async function set<K extends keyof Appearance>(k: K, v: Appearance[K]) {
    const next = { ...a, [k]: v };
    setA(next);
    applyAppearance(next, meta.profile); // see it straight away
    try { await api.put('/api/appearance', { [k]: v }); refresh(); } catch (e: any) { toast(e.message, 'error'); }
  }
  return { a, set };
}

/** A little sample so theme and accent changes are visible right here. */
function AppearancePreview() {
  return (
    <div className="appearance-preview" aria-hidden="true">
      <div className="ap-card">
        <div className="ap-row"><span className="ap-bubble"><Icon name="shopping-cart" size={16} /></span><span>Groceries</span><span className="spacer" /><strong>{money(-4235)}</strong></div>
        <div className="ap-bar"><span style={{ width: '62%' }} /></div>
        <div className="ap-row muted small"><span>{money(26000)} of {money(42000)} budget</span><span className="spacer" /><span className="tone-good">On track</span></div>
      </div>
      <div className="ap-actions"><span className="btn btn-primary btn-sm">Primary</span><span className="btn btn-sm">Secondary</span><span className="link-btn">A link</span></div>
    </div>
  );
}

function AmountsCard() {
  const { a, set } = useAppearance();
  return (
    <Card title="Amounts on screen">
      <div className="pref-row">
        <div><strong>Start with amounts hidden</strong><span className="muted small">Handy if people can see your screen. Press H, or the eye button, to show them.</span></div>
        <Toggle checked={a.startHidden} onChange={(v) => set('startHidden', v)} label="Start with amounts hidden" />
      </div>
    </Card>
  );
}

/** How Coil looks, then how it shows amounts and where it opens. */
function LookCards() {
  const { a, set } = useAppearance();
  return (
    <>
    <div id="appearance"><Card title="Theme and colour">
      <div className="pref-row">
        <div><strong>Theme</strong><span className="muted small">System follows your computer's light or dark setting.</span></div>
        <Segmented value={a.theme} onChange={(v) => set('theme', v)} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </div>
      <div className="pref-row" style={{ flexWrap: 'wrap' }}>
        <div><strong>Accent colour</strong><span className="muted small">Buttons, links and highlights.</span></div>
        <div className="swatches">
          {ACCENTS.map((c) => <button key={c} className={`swatch ${a.accent.toLowerCase() === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set('accent', c)} aria-label={`Accent ${c}`} />)}
          <label className={`swatch swatch-custom ${ACCENTS.includes(a.accent.toLowerCase()) ? '' : 'on'}`} title="Pick any colour">
            <input type="color" value={a.accent} onChange={(e) => set('accent', e.target.value)} aria-label="Custom accent colour" />
          </label>
        </div>
      </div>
      <AppearancePreview />
    </Card></div>
    <div id="display"><Card title="Pence and start page">
      <div className="pref-row">
        <div><strong>Show pence</strong><span className="muted small">Off shows whole pounds, e.g. £1,235 instead of £1,234.56. Amounts are still stored to the penny.</span></div>
        <Toggle checked={a.showPence} onChange={(v) => set('showPence', v)} label="Show pence" />
      </div>
      <div className="pref-row">
        <div><strong>Open on</strong><span className="muted small">The page you see when you open the app.</span></div>
        <select value={a.startPage} onChange={(e) => set('startPage', e.target.value)} aria-label="Start page">{START_PAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
    </Card></div>
    </>
  );
}

/** Every version, newest first, five at a time. */
function WhatsNew() {
  const { meta } = useApp();
  const { rows, pager } = usePaged(RELEASES, 5, 'releases');
  const installed = meta.desktop?.version ?? null;
  return (
    <Card title="What's new">
      <ol className="releases">
        {rows.map((r) => (
          <li key={r.version}>
            <header>
              <strong>Version {r.version}</strong>
              {installed === r.version && <Badge tone="good">Installed</Badge>}
              <span className="muted small">{shortDate(r.date)}</span>
            </header>
            <ul>{r.changes.map((c) => <li key={c}>{c}</li>)}</ul>
          </li>
        ))}
      </ol>
      {pager}
    </Card>
  );
}
