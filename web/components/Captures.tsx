/**
 * Payments your iPhone sends as they happen (server/captures.ts, server/notifications.ts): Apple Pay and banking
 * apps' alerts. Setting up the Shortcut for each, mapping cards to accounts, trying an alert, and checking the
 * captures and statement rows Coil couldn't settle on its own.
 */
import React, { useEffect, useRef, useState } from 'react';
import { api, type Capture, type CaptureSource, type PaymentKind, type StatementToCheck } from '../api.ts';
import { AccountSelect, Badge, Card, Field, MoreOptions, Segmented, Toggle, useApp, useConfirm, useData, usePaged } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { money, parseAmount, shortDate, dayShort } from '../format.ts';
import { navigate } from '../router.ts';

interface Setup {
  keys: { id: number; label: string; createdAt: string; lastUsedAt: string | null; revoked: boolean }[];
  cards: { card: string; accountId: number | null; accountName: string | null; captures: number }[];
  hosts: string[];
  lastTest: string | null;
  sources: { source: CaptureSource; label: string; on: boolean; captures: number; lastAt: string | null }[];
  banks: { id: string; label: string; tested: boolean }[];
  layouts: { id: number; app: string; shape: string; createdAt: string }[];
}

const SOURCE_NAME: Record<CaptureSource, string> = { apple_pay: 'Apple Pay', notification: 'Bank notifications' };
const KIND_WORDS: Record<PaymentKind, string> = { purchase: 'A payment out', refund: 'A refund', direct_debit: 'A direct debit or standing order', income: 'Money in', transfer: 'A move between your own accounts' };
/** "From Apple Pay", "From your Lloyds app". */
const fromWords = (c: { source: CaptureSource; app: string | null }) => (c.source === 'notification' ? `From your ${c.app ?? 'bank'} app` : 'From Apple Pay');

const NEED_LABEL: Record<string, string> = { amount: 'amount', pounds: 'amount in pounds', card: 'account', merchant: 'name of who it was with' };
/** SQLite's UTC "2026-12-11 14:02:00" as a local time. */
const localTime = (sql: string) => new Date(sql.replace(' ', 'T') + 'Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Settings › iPhone, payments from it: which sources send, setting up the Shortcut for each, and testing it. */
export function CaptureSetup() {
  const { toast } = useApp();
  const { data, reload } = useData<Setup>(() => api.get('/api/captures/setup'), []);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [which, setWhich] = useState<CaptureSource>('apple_pay');
  const [confirm, confirmUi] = useConfirm();
  const openedAt = useRef(new Date().toISOString().replace('T', ' ').slice(0, 19));

  // While this is open, listen for the test from the phone.
  useEffect(() => {
    const t = window.setInterval(reload, 3000);
    return () => window.clearInterval(t);
  }, []);
  if (!data) return <Card title="Send payments from your iPhone"><p className="muted">Loading…</p></Card>;

  const address = host ?? data.hosts[0] ?? null;
  const url = address ? `https://${address}/api/capture` : null;
  const live = data.keys.filter((k) => !k.revoked);
  const tested = !!data.lastTest && data.lastTest >= openedAt.current;

  // Set up once the phone has used a key: from then on the steps are only for a new key or a new Shortcut.
  const working = live.some((k) => k.lastUsedAt);
  function toAddress() {
    const field = document.getElementById('device-address');
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
  }

  async function makeKey() {
    if (live.length && !(await confirm('The Shortcut on your phone keeps working with its key until you revoke it. Make another key, for a new Shortcut?', { label: 'Make a key' }))) return;
    setBusy(true);
    try { const k = await api.post<{ key: string }>('/api/captures/keys', { label: 'iPhone' }); setFreshKey(k.key); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }
  async function revoke(id: number, label: string) {
    if (!(await confirm(`The Shortcut using “${label}” will be refused from now on. Payments it can't send wait on your phone until you give it a new key.`, { label: 'Revoke', danger: true }))) return;
    await api.del(`/api/captures/keys/${id}`);
    toast('Key revoked');
    reload();
  }

  return (
    <>
      <SourcesCard sources={data.sources} onChange={reload} />
      <CaptureReview />
      <RecentCaptures />
      <CardsCard cards={data.cards} onChange={reload} />
      <Card title="Set up sending from your iPhone">
        <p className="muted">A Shortcut on your iPhone sends each payment to Coil on this Mac as it happens, through your own Tailscale network. It counts in your budgets straight away, marked <strong>Awaiting statement</strong> until you import the statement. Apple Pay and a bank's alert for the same payment count once.</p>
        <MoreOptions open={!working} label="Setup steps, key and test">
        <ol className="setup-flow">
          <li className={address ? 'done' : 'now'}>
            <h3>{address ? <Icon name="check" size={16} /> : <span className="setup-num">1</span>} Your Mac's private address</h3>
            {address ? (
              <>
                {data.hosts.length > 1 && (
                  <select value={address} onChange={(e) => setHost(e.target.value)} aria-label="Address">{data.hosts.map((h) => <option key={h}>{h}</option>)}</select>
                )}
                <p className="small">Your Shortcut sends to <code className="copyable">{url}</code></p>
              </>
            ) : (
              <p className="small">Your phone needs to reach Coil first. <button type="button" className="link-btn" onClick={toAddress}>Allow your Tailscale address</button> at the top of this page.</p>
            )}
          </li>
          <li className={freshKey || live.length ? 'done' : address ? 'now' : ''}>
            <h3>{freshKey || live.length ? <Icon name="check" size={16} /> : <span className="setup-num">2</span>} A key that can only send payments</h3>
            <p className="small muted">It can add captures and nothing else: it can't read your money, and it works even while Coil is locked. One key serves Apple Pay and your banks' alerts. Revoke it here at any time.</p>
            {freshKey && (
              <div className="capture-key" role="group" aria-label="Your new key">
                <code>{freshKey}</code>
                <CopyButton text={freshKey} />
                <p className="small">Copy it into the Shortcut now: Coil keeps only a fingerprint of it and can't show it again.</p>
              </div>
            )}
            {live.map((k) => (
              <p key={k.id} className="key-row small"><Icon name="lock" size={14} /><span className="grow">“{k.label}” key, made {shortDate(k.createdAt.slice(0, 10))}{k.lastUsedAt ? `, last used ${shortDate(k.lastUsedAt.slice(0, 10))} at ${localTime(k.lastUsedAt)}` : ', not used yet'}</span>
                <button type="button" className="link-btn" onClick={() => revoke(k.id, k.label)}>Revoke</button></p>
            ))}
            <button className={`btn ${live.length ? '' : 'btn-primary'}`} onClick={makeKey} disabled={busy || !address}>{busy ? 'Making…' : live.length ? 'Make a new key' : 'Make a key'}</button>
          </li>
          <li className={tested ? 'done' : freshKey || live.length ? 'now' : ''}>
            <h3><span className="setup-num">3</span> The shortcut that sends to Coil</h3>
            <SendSteps url={url ?? 'https://<your-mac>.ts.net/api/capture'} keyText={freshKey ?? '<your key>'} />
          </li>
          <li className={tested ? 'done' : freshKey || live.length ? 'now' : ''}>
            <h3><span className="setup-num">4</span> When it sends</h3>
            <p className="small">One automation for each source you want. Each writes the payment to your phone, then runs Send to Coil.</p>
            <Segmented value={which} onChange={setWhich} options={[{ value: 'apple_pay', label: 'Apple Pay' }, { value: 'notification', label: 'Bank alerts' }]} />
            {which === 'apple_pay' ? <ApplePaySteps /> : <BankAlertSteps banks={data.banks} />}
          </li>
          <li className={tested ? 'done' : ''}>
            <h3>{tested ? <Icon name="check" size={16} /> : <span className="setup-num">5</span>} Test it</h3>
            <p className="small">In Shortcuts on your iPhone, tap <strong>Send to Coil</strong> once. Nothing is waiting, so it sends a test.</p>
            <p className="test-status" role="status" aria-live="polite">
              {tested
                ? <><Badge tone="good"><Icon name="check" size={14} /> Test received at {localTime(data.lastTest!)}</Badge> Your iPhone reaches Coil. Pay, and it appears in Transactions.</>
                : <><span className="pulse-dot" aria-hidden="true" /> Waiting for the test from your iPhone…{data.lastTest ? <span className="muted"> (the last one came {shortDate(data.lastTest.slice(0, 10))} at {localTime(data.lastTest)})</span> : null}</>}
            </p>
            <p className="small muted">That tests the connection. To test a bank alert for real, make a small card payment and check Recent captures above. <strong>Try a bank alert</strong> shows how Coil reads one without your phone.</p>
          </li>
        </ol>
        </MoreOptions>
      </Card>
      <TryNotice />
      <FailuresCard />
      <LayoutsCard layouts={data.layouts} onChange={reload} />
      {confirmUi}
    </>
  );
}

/** Apple Pay and bank alerts, each on or off on its own, with when each last sent something. */
function SourcesCard({ sources, onChange }: { sources: Setup['sources']; onChange: () => void }) {
  const { toast } = useApp();
  async function set(source: CaptureSource, on: boolean) {
    try {
      await api.put('/api/captures/sources', { source, on });
      toast(on ? `${SOURCE_NAME[source]} switched on` : `${SOURCE_NAME[source]} switched off: Coil saves nothing it sends`);
      onChange();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title="What your iPhone sends">
      <ul className="cards-map source-list">
        {sources.map((s) => (
          <li key={s.source}>
            <span className={`needs-icon tone-${s.on ? 'info' : 'neutral'}`} aria-hidden="true"><Icon name={s.source === 'apple_pay' ? 'wallet' : 'bell'} size={16} /></span>
            <span className="grow">
              <strong>{SOURCE_NAME[s.source]}</strong>
              <span className="muted small source-status">{s.source === 'apple_pay' ? 'Every Apple Pay payment, from Wallet (iOS 17 or later).' : 'Payments your banking apps tell you about, with or without Apple Pay (iOS 27).'}
                {' '}{!s.on ? 'Off: anything it sends is turned away.' : s.lastAt ? `${s.captures} so far, the last ${shortDate(s.lastAt.slice(0, 10))} at ${localTime(s.lastAt)}.` : 'Nothing yet.'}</span>
            </span>
            <Toggle checked={s.on} onChange={(v) => set(s.source, v)} label={`${SOURCE_NAME[s.source]} ${s.on ? 'on' : 'off'}`} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-sm" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone(true); window.setTimeout(() => setDone(false), 1600); } catch { /* the text is selectable */ }
    }}>{done ? <><Icon name="check" size={14} /> Copied</> : 'Copy'}</button>
  );
}

/** The shortcut both automations run, with this Mac's address and the key filled in. Also in docs/specs/captures.md. */
export function SendSteps({ url, keyText }: { url: string; keyText: string }) {
  return (
    <div className="shortcut-steps small">
      <p><strong>“Send to Coil”</strong> (Shortcuts › + › name it Send to Coil). If you made it for Apple Pay before, only step 5 is new.</p>
      <ol>
        <li><strong>Get File</strong> from Shortcuts folder, path <code>Coil/waiting.txt</code>. Turn <em>Error If Not Found</em> off.</li>
        <li><strong>Get Contents of URL</strong>: <code>{url}</code>. Method <em>POST</em>. Header <code>Authorization</code> = <code>Bearer {keyText}</code>. Request Body <em>JSON</em>, one Text field <code>batch</code> = <em>File</em> from step 1.</li>
        <li><strong>Get Dictionary Value</strong> <code>sent</code> from <em>Contents of URL</em>.</li>
        <li><strong>If</strong> <em>Dictionary Value</em> is <code>yes</code>: <strong>Text</strong> (leave it empty), then <strong>Save File</strong> to <code>Coil/waiting.txt</code> with <em>Ask Where to Save</em> off and <em>Overwrite If File Exists</em> on. <strong>Otherwise</strong>: nothing (what's waiting stays for next time).</li>
        <li><strong>Get Dictionary Value</strong> <code>notify</code> from <em>Contents of URL</em>. <strong>If</strong> it is <code>yes</code>: <strong>Get Dictionary Value</strong> <code>message</code> from <em>Contents of URL</em>, then <strong>Show Notification</strong> with it. So a bank alert Coil used quietly doesn't bring a second notification; one that needs you does, and Apple Pay always does.</li>
      </ol>
      <p className="muted">Each payment is written to your phone before it's sent, so if your Mac is asleep or away it waits there; the next payment, or tapping Send to Coil, sends it. Sending the same one twice is harmless: Coil knows it by its id. Replies never include an amount.</p>
    </div>
  );
}

function ApplePaySteps() {
  return (
    <div className="shortcut-steps small">
      <p><strong>Automation › + › <em>Transaction</em></strong>; choose your cards; <em>Run Immediately</em>:</p>
      <ol>
        <li><strong>Format Date</strong> <em>Current Date</em>, Custom <code>yyyyMMddHHmmssSSS</code>; then <strong>Random Number</strong> 1000 to 9999.</li>
        <li><strong>Dictionary</strong>: <code>id</code> = <em>Formatted Date</em>-<em>Random Number</em>; <code>amount</code> = <em>Shortcut Input › Amount</em>; <code>merchant</code> = <em>Shortcut Input › Merchant</em>; <code>card</code> = <em>Shortcut Input › Card or Pass</em>; <code>date</code> = <em>Current Date</em> (ISO 8601, with time).</li>
        <li><strong>Text</strong> with the <em>Dictionary</em> in it, then <strong>Append to Text File</strong> <code>Coil/waiting.txt</code> in the Shortcuts folder, <em>Make New Line</em> on.</li>
        <li><strong>Run Shortcut</strong> <em>Send to Coil</em>.</li>
      </ol>
    </div>
  );
}

/** The bank-alert automation (iOS 27's notification trigger), one per banking app. */
function BankAlertSteps({ banks }: { banks: Setup['banks'] }) {
  return (
    <div className="shortcut-steps small">
      <p><strong>Automation › + › <em>Notification</em></strong> (iOS 27 or later). <em>App</em>: one banking app, say Lloyds. <em>Run Immediately</em> on, <em>Notify When Run</em> off. Make one for each banking app: duplicate it, then change the app and the name in step 4.</p>
      <ol>
        <li><strong>If</strong> <em>Any</em> of these are true: <em>Shortcut Input › Body</em> contains <code>code</code>, contains <code>declined</code>, contains <code>verify</code>, contains <code>password</code>. Inside it: <strong>Stop This Shortcut</strong>. So codes and security alerts never leave your phone.</li>
        <li><strong>Match Text</strong> <code>{'[£€$]\\s?\\d|\\d\\s?(GBP|EUR|USD)'}</code> in <em>Shortcut Input › Body</em>. <strong>If</strong> <em>Matches</em> does not have any value: <strong>Stop This Shortcut</strong>. So alerts with no amount stay on your phone too.</li>
        <li><strong>Format Date</strong> <em>Current Date</em>, Custom <code>yyyyMMddHHmmssSSS</code>; then <strong>Random Number</strong> 1000 to 9999.</li>
        <li><strong>Dictionary</strong>: <code>source</code> = <code>notification</code>; <code>app</code> = the bank's name, typed (<code>Lloyds</code>); <code>id</code> = <em>Formatted Date</em>-<em>Random Number</em>; <code>title</code> = <em>Shortcut Input › Title</em>; <code>body</code> = <em>Shortcut Input › Body</em>; <code>date</code> = <em>Current Date</em> (ISO 8601, with time).</li>
        <li><strong>Text</strong> with the <em>Dictionary</em> in it, then <strong>Append to Text File</strong> <code>Coil/waiting.txt</code> in the Shortcuts folder, <em>Make New Line</em> on.</li>
        <li><strong>Run Shortcut</strong> <em>Send to Coil</em>.</li>
      </ol>
      <p className="muted">Coil reads the alert on this Mac, with rules, not AI, and keeps only what it read: never the whole message. Codes, declined and pending payments, and offers are turned away. The first alert in each layout from a bank waits for you to check it was read right; after that, alerts like it count on their own.
        {' '}{banks.some((b) => b.tested) ? `Checked against real alerts: ${banks.filter((b) => b.tested).map((b) => b.label).join(', ')}.` : 'No bank’s alerts have been checked against real examples yet, so every bank starts this way.'}</p>
    </div>
  );
}

function CardsCard({ cards, onChange }: { cards: Setup['cards']; onChange: () => void }) {
  const { toast } = useApp();
  const [name, setName] = useState('');
  const [account, setAccount] = useState<number | null>(null);
  async function save(card: string, accountId: number | null) {
    if (!accountId) return;
    try { await api.put('/api/captures/cards', { card, accountId }); toast(`${card} is set`); setName(''); setAccount(null); onChange(); }
    catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Card title="Cards and accounts">
      <p className="muted small">Which of your accounts each Wallet card, or each card and account a bank's alert names (“Lloyds ••1234”), pays from. One Coil hasn't seen before shows here after its first payment, which waits until you choose.</p>
      {cards.length > 0 && (
        <ul className="cards-map">
          {cards.map((c) => (
            <li key={c.card}>
              <span className="grow"><strong>{c.card}</strong>{c.captures ? <span className="muted small"> · {c.captures} payment{c.captures === 1 ? '' : 's'}</span> : null}</span>
              <span className={`cards-pick ${c.accountId ? '' : 'needs-soft'}`}><AccountSelect value={c.accountId} onChange={(v) => save(c.card, v)} /></span>
            </li>
          ))}
        </ul>
      )}
      <form className="row gap wrap cards-add" onSubmit={(e) => { e.preventDefault(); save(name.trim(), account); }}>
        <Field label="Card, as Wallet or the alert names it"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Amex Gold, or Lloyds ••1234" autoCapitalize="words" /></Field>
        <Field label="Pays from"><AccountSelect value={account} onChange={setAccount} /></Field>
        <button className="btn" disabled={!name.trim() || !account}>Add card</button>
      </form>
    </Card>
  );
}

interface TryResult {
  app: string; ok: boolean; why: string; ignored?: string;
  amount?: number; currency?: string; direction?: 'in' | 'out'; kind?: PaymentKind; merchant?: string | null; card?: string; accountName?: string | null; reference?: string | null;
  outcome?: 'count' | 'confirm' | 'transfer' | 'card' | 'merchant' | 'pounds';
}

/** Paste an alert's text and see how Coil reads it. Saves nothing: the simulated test. */
function TryNotice() {
  const { toast } = useApp();
  const [app, setApp] = useState('');
  const [body, setBody] = useState('');
  const [result, setResult] = useState<TryResult | null>(null);
  const [busy, setBusy] = useState(false);
  async function read(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { setResult(await api.post<TryResult>('/api/captures/try', { app, body })); }
    catch (err: any) { toast(err.message, 'error'); }
    finally { setBusy(false); }
  }
  return (
    <Card title="Try a bank alert">
      <p className="muted small">Paste an alert's text to see how Coil reads it and what it would do. Nothing is saved, so this is a simulation: the real test is a small payment with your card.</p>
      <form className="try-notice" onSubmit={read}>
        <div className="row gap wrap">
          <Field label="App"><input value={app} onChange={(e) => setApp(e.target.value)} placeholder="Lloyds" list="bank-apps" autoCapitalize="words" /></Field>
          <datalist id="bank-apps">{['Amex', 'Lloyds', 'Starling', 'Revolut', 'Chase', 'Capital One', 'Santander', 'Monzo'].map((b) => <option key={b} value={b} />)}</datalist>
        </div>
        <Field label="What the alert says"><textarea rows={3} value={body} onChange={(e) => { setBody(e.target.value); setResult(null); }} placeholder="You spent £4.50 at Pret A Manger with your card ending 1234" /></Field>
        <div><button className="btn" disabled={!body.trim() || busy}>{busy ? 'Reading…' : 'Read it'}</button></div>
      </form>
      {result && (
        <div className="try-result" role="status" aria-live="polite">
          {result.ok ? (
            <>
              <p className="try-head"><Badge tone={result.outcome === 'count' ? 'good' : 'warn'}>{result.outcome === 'count' ? 'Would count' : 'Would wait for you'}</Badge></p>
              <dl className="try-fields">
                <dt>Amount</dt><dd className="num">{result.direction === 'in' ? '+' : ''}{result.currency === 'GBP' ? money(result.amount!) : `${result.currency} ${(result.amount! / 100).toFixed(2)}`}</dd>
                <dt>What</dt><dd>{KIND_WORDS[result.kind!]}</dd>
                <dt>{result.direction === 'in' ? 'From' : 'Where'}</dt><dd>{result.merchant ?? <span className="muted">not named</span>}</dd>
                <dt>Card or account</dt><dd>{result.card}{result.accountName ? ` → ${result.accountName}` : <span className="muted"> (not set yet)</span>}</dd>
                {result.reference && <><dt>Reference</dt><dd>{result.reference}</dd></>}
              </dl>
              <p className="review-why">{result.why}</p>
            </>
          ) : (
            <>
              <p className="try-head"><Badge>Ignored</Badge></p>
              <p className="review-why">{result.why}.</p>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** Bank alerts Coil couldn't use in the last 30 days, and why. Only unreadable ones keep their text, digits masked. */
function FailuresCard() {
  const { data, reload } = useData<{ items: { id: number; receivedAt: string; app: string | null; reason: string; why: string; text: string | null }[] }>(() => api.get('/api/captures/failures'), []);
  const [confirm, confirmUi] = useConfirm();
  const items = data?.items ?? [];
  const { rows: page, pager } = usePaged(items, 6, String(items.length));
  if (!items.length) return null;
  async function remove(id: number | 'all') {
    if (id === 'all' && !(await confirm('Delete every alert listed here? Nothing else changes.', { label: 'Delete all', danger: true }))) return;
    await api.del(`/api/captures/failures/${id}`);
    reload();
  }
  return (
    <Card title="Couldn’t use" action={<button type="button" className="link-btn" onClick={() => remove('all')}>Delete all</button>}>
      <p className="muted small">Bank alerts from the last 30 days that weren't a payment Coil could count. A code's text is never kept; only an alert Coil couldn't read keeps its message, with the numbers masked.</p>
      <ul className="plain-list">
        {page.map((f) => (
          <li key={f.id}>
            <span className="grow"><strong>{f.app ?? 'Bank'}</strong><span className="muted small"> · {shortDate(f.receivedAt.slice(0, 10))} at {localTime(f.receivedAt)}</span>
              <span className="small failure-why">{f.why}</span>
              {f.text && <span className="small muted failure-text">“{f.text}”</span>}</span>
            <button type="button" className="link-btn" onClick={() => remove(f.id)} aria-label={`Delete this ${f.app ?? 'bank'} alert`}>Delete</button>
          </li>
        ))}
      </ul>
      {pager}
      {confirmUi}
    </Card>
  );
}

/** Layouts of bank alerts you've confirmed: alerts like these count on their own. */
function LayoutsCard({ layouts, onChange }: { layouts: Setup['layouts']; onChange: () => void }) {
  const { toast } = useApp();
  if (!layouts.length) return null;
  async function forget(id: number) {
    await api.del(`/api/captures/layouts/${id}`);
    toast('Forgotten: the next alert like it waits for you');
    onChange();
  }
  return (
    <Card title="Bank alert layouts you’ve checked">
      <p className="muted small">An alert in one of these layouts counts on its own. Forget one and the next alert like it waits for you again.</p>
      <ul className="plain-list">
        {layouts.map((l) => (
          <li key={l.id}>
            <span className="grow"><strong>{l.app}</strong><span className="small muted failure-text">{l.shape.replace('{amount}', '£…').replace('{name}', '…')}</span></span>
            <button type="button" className="link-btn" onClick={() => forget(l.id)}>Forget</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * What Coil couldn't settle on its own: captures missing a detail (it asks only for that), statement rows
 * that might be a capture (a name it doesn't know, a tip, more than one capture), captures that arrived
 * after a statement row that might be them, and captures that look sent twice. Each match is shown side
 * by side with why. Shown on Import and in Settings; Needs you links here.
 */
export function CaptureReview({ compact = false }: { compact?: boolean }) {
  const { refresh, toast } = useApp();
  const { data, reload } = useData<{ captures: Capture[]; statement: StatementToCheck[] }>(() => api.get('/api/captures/review'), []);
  const [leaving, setLeaving] = useState<string | null>(null);
  if (!data || (!data.captures.length && !data.statement.length)) return null;
  const n = data.captures.length + data.statement.length;
  const done = (key: string, said: string) => {
    setLeaving(key);
    toast(said);
    window.setTimeout(() => { setLeaving(null); reload(); refresh(); }, 220);
  };
  const later = async (url: string) => {
    try { await api.post(url, {}); toast('Kept here for later. It leaves Needs you for a week'); reload(); refresh(); }
    catch (err: any) { toast(err.message, 'error'); }
  };
  // What's put off goes last.
  const caps = [...data.captures].sort((x, y) => Number(x.later) - Number(y.later));
  const rows = [...data.statement].sort((x, y) => Number(x.later) - Number(y.later));
  return (
    <Card title="Payments to check" action={<span className="needs-count" aria-label={`${n} to check`}>{n}</span>} className={`capture-review ${compact ? 'compact' : ''}`}>
      <ul className="review-list">
        {caps.map((c) => {
          const key = `c${c.id}`, props = { leaving: leaving === key, onDone: (said: string) => done(key, said), onLater: () => later(`/api/captures/${c.id}/later`) };
          if (c.needs.includes('match')) return <LateCaptureCheck key={key} c={c} {...props} />;
          if (c.needs.includes('seen')) return <SightingCheck key={key} c={c} {...props} />;
          if (c.needs.includes('duplicate')) return <DuplicateCheck key={key} c={c} {...props} />;
          if (c.needs.includes('transfer') || c.needs.includes('confirm')) return <NoticeCheck key={key} c={c} {...props} />;
          return <CaptureFix key={key} c={c} leaving={props.leaving} onDone={props.onDone} />;
        })}
        {rows.map((s) => <StatementCheck key={`s${s.skippedId}`} s={s} leaving={leaving === `s${s.skippedId}`}
          onDone={(said) => done(`s${s.skippedId}`, said)} onLater={() => later(`/api/captures/statement/${s.skippedId}/later`)} />)}
      </ul>
    </Card>
  );
}

/** One side of a comparison: where it came from, the name it gives, the amount, the day and the account. */
interface Side { from: string; name: string; amount: number; date: string; detail?: string }

/** The two sightings side by side, and why Coil is asking, in one sentence. */
function Compare({ left, right, why }: { left: Side; right: Side; why: string }) {
  const side = (x: Side) => (
    <div className="compare-side">
      <span className="compare-from">{x.from}</span>
      <strong className="compare-name" title={x.name}>{x.name}</strong>
      <span className="num compare-amount">{money(Math.abs(x.amount))}</span>
      <span className="muted small">{dayShort(x.date)}{x.detail ? ` · ${x.detail}` : ''}</span>
    </div>
  );
  return (
    <div className="compare">
      <div className="compare-pair">{side(left)}{side(right)}</div>
      <p className="review-why">{why}</p>
    </div>
  );
}

function Later({ when }: { when: boolean }) {
  return when ? <Badge>Later</Badge> : null;
}

/** The actions every match question ends with: different purchases, or put it off. */
function Acts({ busy, onDifferent, onLater, later, differentLabel = 'Different purchases' }:
  { busy: boolean; onDifferent: () => void; onLater: () => void; later: boolean; differentLabel?: string }) {
  return (
    <div className="review-acts">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={onDifferent}>{differentLabel}</button>
      {!later && <button type="button" className="link-btn" disabled={busy} onClick={onLater}>Review later</button>}
    </div>
  );
}

/** A statement row that might be a purchase from your iPhone: each capture it could be, beside it. */
function StatementCheck({ s, leaving, onDone, onLater }: { s: StatementToCheck; leaving: boolean; onDone: (said: string) => void; onLater: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  async function settle(captureId: number | null) {
    setBusy(true);
    try {
      await api.post(`/api/captures/statement/${s.skippedId}`, { captureId });
      onDone(captureId ? 'Same purchase: statement confirmed, your notes and pictures kept. Undo it from the purchase' : 'Added as its own purchase');
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  const many = s.candidates.length > 1;
  const row: Side = { from: `${s.accountName} statement`, name: s.bankDescription || s.description, amount: s.amount, date: s.date };
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-info" aria-hidden="true"><Icon name="link" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>Is this the same purchase?</strong> <Later when={s.later} />
          {many && <span className="muted"> {s.candidates.length} payments from your iPhone could be this row.</span>}</p>
        {s.candidates.map((c) => (
          <div key={c.captureId} className="compare-choice">
            <Compare left={{ from: `From ${c.from}`, name: c.merchant ?? c.description, amount: c.amount, date: c.date, detail: c.merchant && c.merchant !== c.description ? `filed as ${c.description}` : undefined }}
              right={row} why={c.why} />
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => settle(c.captureId)}
              aria-label={`Same purchase: ${c.merchant ?? c.description} and ${row.name}`}>Same purchase{c.tip > 0 ? ', with the tip' : ''}</button>
          </div>
        ))}
        <Acts busy={busy} later={s.later} onLater={onLater} onDifferent={() => settle(null)} differentLabel={many ? 'None of these' : 'Different purchases'} />
      </div>
    </li>
  );
}

/** A purchase from your iPhone that arrived after a statement row that might be it. */
function LateCaptureCheck({ c, leaving, onDone, onLater }: { c: Capture; leaving: boolean; onDone: (said: string) => void; onLater: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  async function match(transactionId: number | null) {
    setBusy(true);
    try {
      await api.post(`/api/captures/${c.id}/match`, { transactionId });
      onDone(transactionId ? 'Same purchase: it was already on your statement. Undo it from the purchase' : `${c.merchant} added to ${c.accountName}. Awaiting statement`);
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  const mine: Side = { from: fromWords(c), name: c.merchant ?? 'A purchase', amount: c.amount ?? 0, date: c.date ?? '', detail: c.card ?? undefined };
  const many = (c.matches?.length ?? 0) > 1;
  // Apple Pay keeps its words; a bank alert can be money in, so it's a payment.
  const what = c.source === 'notification' ? 'payment' : 'purchase';
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="phone" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>Is this the same {what}?</strong> <Later when={c.later} />
          <span className="muted"> It doesn't count until you say.</span></p>
        {(c.matches ?? []).map((m) => (
          <div key={m.transactionId} className="compare-choice">
            <Compare left={mine} right={{ from: `${c.accountName} statement`, name: m.bankDescription ?? m.description, amount: m.amount, date: m.date }} why={m.why} />
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => match(m.transactionId)}
              aria-label={`Same ${what}: ${mine.name} and ${m.bankDescription ?? m.description}`}>Same {what}</button>
          </div>
        ))}
        <Acts busy={busy} later={c.later} onLater={onLater} onDifferent={() => match(null)} differentLabel={many ? 'None of these' : `Different ${what}s`} />
      </div>
    </li>
  );
}

/** A capture that looks like one already sent (a new id, the same purchase, within two minutes). */
function DuplicateCheck({ c, leaving, onDone, onLater }: { c: Capture; leaving: boolean; onDone: (said: string) => void; onLater: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  async function settle(same: boolean) {
    setBusy(true);
    try {
      await api.post(`/api/captures/${c.id}/duplicate`, { same });
      onDone(same ? 'Kept once: the copy adds nothing' : `${c.merchant} added to ${c.accountName}. Awaiting statement`);
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  const side = (from: string, at: string | null | undefined): Side => ({ from, name: c.merchant ?? 'A purchase', amount: c.amount ?? 0, date: c.date ?? '', detail: at ? `paid ${localTime(at)}` : undefined });
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="phone" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>Sent twice?</strong> <Later when={c.later} /><span className="muted"> The second doesn't count until you say.</span></p>
        <div className="compare-choice">
          <Compare left={side('Already in Coil', c.duplicateOf?.capturedAt)} right={side('Sent again', c.capturedAt)}
            why={`The same card, place and amount within two minutes, but sent as a different purchase.`} />
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => settle(true)}>Same purchase</button>
        </div>
        <Acts busy={busy} later={c.later} onLater={onLater} onDifferent={() => settle(false)} />
      </div>
    </li>
  );
}

/** A payment one source sent that another may already count (Apple Pay and a bank alert): side by side. */
function SightingCheck({ c, leaving, onDone, onLater }: { c: Capture; leaving: boolean; onDone: (said: string) => void; onLater: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  async function settle(captureId: number | null) {
    setBusy(true);
    try {
      await api.post(`/api/captures/${c.id}/sighting`, { captureId });
      onDone(captureId ? 'Same payment: it counts once. Undo it from the purchase' : `${c.merchant ?? 'Payment'} added on its own`);
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  const mine: Side = { from: fromWords(c), name: c.merchant ?? 'A payment', amount: c.amount ?? 0, date: c.date ?? '', detail: c.capturedAt ? `paid ${localTime(c.capturedAt)}` : c.card ?? undefined };
  const many = (c.sightings?.length ?? 0) > 1;
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="phone" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>Is this the same payment?</strong> <Later when={c.later} />
          <span className="muted"> It doesn't count until you say.</span></p>
        {(c.sightings ?? []).map((o) => (
          <div key={o.captureId} className="compare-choice">
            <Compare left={{ from: `From ${o.from}`, name: o.merchant ?? 'A payment', amount: o.amount, date: o.date, detail: o.capturedAt ? `paid ${localTime(o.capturedAt)}` : undefined }} right={mine} why={o.why} />
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => settle(o.captureId)}
              aria-label={`Same payment: ${o.merchant ?? 'a payment'} and ${mine.name}`}>Same payment</button>
          </div>
        ))}
        <Acts busy={busy} later={c.later} onLater={onLater} onDifferent={() => settle(null)} differentLabel={many ? 'None of these' : 'Different payments'} />
      </div>
    </li>
  );
}

/**
 * A bank alert that can't count yet: in a layout Coil hasn't seen from that app (was it read right?), or money
 * moved between your own accounts (which only the statement can settle). The message, digits masked, then what
 * Coil read from it.
 */
function NoticeCheck({ c, leaving, onDone, onLater }: { c: Capture; leaving: boolean; onDone: (said: string) => void; onLater: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const transfer = c.needs.includes('transfer');
  async function count(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const v = await api.post<Capture>(`/api/captures/${c.id}/complete`, body);
      onDone(v.state === 'review' ? 'Saved. One more question about it' : `${v.merchant ?? 'Payment'} added to ${v.accountName}. Awaiting statement${body.confirm ? '. Alerts like it now count on their own' : ''}`);
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  async function dismiss() {
    setBusy(true);
    try { await api.post(`/api/captures/${c.id}/dismiss`, {}); onDone(transfer ? 'Left to your statement' : 'Not a payment: it adds nothing'); }
    catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  const amount = c.amount != null ? <span className="num">{c.refund ? '+' : ''}{c.currency && c.currency !== 'GBP' ? c.originalAmount : money(c.amount)}</span> : null;
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="bell" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>{transfer ? 'Money moved between your accounts?' : 'Read right?'}</strong> <Later when={c.later} />
          <span className="muted"> {transfer ? 'Only your statement can say which two accounts.' : `A new layout from ${c.app ?? 'your bank'}.`} It doesn't count until you say.</span></p>
        {c.notice && <blockquote className="notice-text"><span className="compare-from">Your {c.app ?? 'bank'} alert</span>{c.notice}</blockquote>}
        <p className="review-why">Coil read: {c.kind ? KIND_WORDS[c.kind] : 'A payment'}{c.merchant ? <>, {c.refund ? 'from' : 'at'} <strong>{c.merchant}</strong></> : null}{amount ? <>, {amount}</> : null}, {c.card} on {c.date ? dayShort(c.date) : 'the day it came'}.</p>
        <div className="review-acts">
          {transfer ? (
            <>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={dismiss}>Yes, leave it to the statement</button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => count({ notTransfer: true, confirm: true })}>No, it's {c.refund ? 'from' : 'to'} someone else</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => count({ confirm: true })}>Yes, count it</button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={dismiss}>Not a payment</button>
            </>
          )}
          {!c.later && <button type="button" className="link-btn" disabled={busy} onClick={onLater}>Review later</button>}
        </div>
      </div>
    </li>
  );
}

function CaptureFix({ c, leaving, onDone }: { c: Capture; leaving: boolean; onDone: (said: string) => void }) {
  const { toast } = useApp();
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState<number | null>(null);
  const [merchant, setMerchant] = useState('');
  const [busy, setBusy] = useState(false);
  const needs = new Set(c.needs);
  const ready = (!needs.has('amount') && !needs.has('pounds') || parseAmount(amount) != null) && (!needs.has('card') || !!account) && (!needs.has('merchant') || !!merchant.trim());
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = {};
      if (needs.has('amount') || needs.has('pounds')) body.amount = Math.abs(parseAmount(amount)!);
      if (needs.has('card')) body.accountId = account;
      if (needs.has('merchant')) body.merchant = merchant.trim();
      const v = await api.post<Capture>(`/api/captures/${c.id}/complete`, body);
      onDone(v.state === 'review' ? 'Saved. One more question about it' : `${v.merchant} added to ${v.accountName}. Awaiting statement`);
    } catch (err: any) { toast(err.message, 'error'); setBusy(false); }
  }
  async function dismiss() {
    await api.post(`/api/captures/${c.id}/dismiss`, {});
    onDone('Capture dismissed: it adds nothing');
  }
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="phone" size={16} /></span>
      <form className="review-body" onSubmit={save}>
        <p className="review-what"><strong>{c.merchant ?? (c.kind ? KIND_WORDS[c.kind] : 'A purchase')}</strong>{c.amount != null && !needs.has('pounds') ? <>, <span className="num">{money(c.amount)}</span></> : c.originalAmount ? <>, <span className="num">{c.originalAmount}</span></> : null}
          <span className="muted"> · {c.card ?? 'card not named'} · {c.date ? dayShort(c.date) : ''}</span></p>
        <p className="review-why">{c.source === 'notification' ? `From your ${c.app ?? 'bank'} app. ` : ''}Needs the {c.needs.map((x) => NEED_LABEL[x]).join(' and ')} before it counts.</p>
        <div className="review-fields">
          {(needs.has('amount') || needs.has('pounds')) && (
            <label className={`mini-field ${parseAmount(amount) == null ? 'needs' : ''}`}><span>{needs.has('pounds') ? 'In pounds' : 'Amount'}</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="£0.00" aria-label={needs.has('pounds') ? `What ${c.originalAmount ?? 'it'} cost in pounds` : 'Amount'} /></label>
          )}
          {needs.has('card') && (
            <label className={`mini-field ${account ? '' : 'needs'}`}><span>{c.card ? `${c.card} pays from` : 'Pays from'}</span><AccountSelect value={account} onChange={setAccount} /></label>
          )}
          {needs.has('merchant') && (
            <label className={`mini-field ${merchant.trim() ? '' : 'needs'}`}><span>{c.refund ? 'From' : 'Where'}</span><input value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder={c.refund ? 'Who paid you' : 'Shop or place'} /></label>
          )}
        </div>
        <div className="review-acts">
          <button className="btn btn-sm btn-primary" disabled={!ready || busy}>{busy ? 'Saving…' : c.source === 'notification' ? 'Save' : 'Add purchase'}</button>
          <button type="button" className="link-btn" onClick={dismiss}>{c.source === 'notification' ? 'Not a payment' : 'Not a purchase'}</button>
        </div>
      </form>
    </li>
  );
}

const STATE_BADGE: Record<string, React.ReactNode> = {
  awaiting: <Badge tone="info">Awaiting statement</Badge>,
  confirmed: <Badge tone="good"><Icon name="check" size={14} /> Statement confirmed</Badge>,
  review: <Badge tone="warn">Needs you</Badge>,
  test: <Badge>Test</Badge>,
  deleted: <Badge>Deleted</Badge>,
};

function RecentCaptures() {
  const { data } = useData<{ items: Capture[] }>(() => api.get('/api/captures'), []);
  const items = (data?.items ?? []).filter((c) => c.state !== 'test').slice(0, 8);
  if (!items.length) return null;
  return (
    <Card title="Recent captures">
      <ul className="capture-list">
        {items.map((c) => (
          <li key={c.id}>
            <button className="capture-row" disabled={!c.transactionId} onClick={() => c.transactionId && navigate(`/transactions?open=${c.transactionId}`)}>
              <span className="grow"><strong>{c.description ?? c.merchant ?? 'Payment'}</strong><span className="muted small"> · {c.source === 'notification' ? `${c.app ?? 'Bank'} alert` : 'Apple Pay'} · {c.accountName ?? c.card} · {c.date ? dayShort(c.date) : ''}{c.sameAs ? ` · also seen by ${c.sameAs.from}, counted once` : ''}{c.sentCount > 1 ? ` · sent ${c.sentCount} times, kept once` : ''}</span></span>
              {c.amount != null && <span className="num">{c.refund ? '+' : ''}{money(c.postedAmount ?? c.amount)}</span>}
              {STATE_BADGE[c.state]}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
