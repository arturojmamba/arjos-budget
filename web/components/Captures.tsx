/**
 * Apple Pay captures from your iPhone (server/captures.ts): setting up the Shortcut, mapping cards to
 * accounts, and checking the captures and statement rows Coil couldn't settle on its own.
 */
import React, { useEffect, useRef, useState } from 'react';
import { api, type Capture, type StatementToCheck } from '../api.ts';
import { AccountSelect, Badge, Card, Field, useApp, useConfirm, useData } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { money, parseAmount, shortDate, dayShort } from '../format.ts';
import { navigate, setParams } from '../router.ts';

interface Setup {
  keys: { id: number; label: string; createdAt: string; lastUsedAt: string | null; revoked: boolean }[];
  cards: { card: string; accountId: number | null; accountName: string | null; captures: number }[];
  hosts: string[];
  lastTest: string | null;
}

const NEED_LABEL: Record<string, string> = { amount: 'amount', pounds: 'amount in pounds', card: 'account', merchant: 'merchant' };
/** SQLite's UTC "2026-12-11 14:02:00" as a local time. */
const localTime = (sql: string) => new Date(sql.replace(' ', 'T') + 'Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Settings › iPhone purchases: four steps, each saying what it's waiting for. */
export function ApplePaySetup() {
  const { toast } = useApp();
  const { data, reload } = useData<Setup>(() => api.get('/api/captures/setup'), []);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmUi] = useConfirm();
  const openedAt = useRef(new Date().toISOString().replace('T', ' ').slice(0, 19));

  // While this is open, listen for the test from the phone.
  useEffect(() => {
    const t = window.setInterval(reload, 3000);
    return () => window.clearInterval(t);
  }, []);
  if (!data) return <Card title="Send Apple Pay purchases from your iPhone"><p className="muted">Loading…</p></Card>;

  const address = host ?? data.hosts[0] ?? null;
  const url = address ? `https://${address}/api/capture` : null;
  const live = data.keys.filter((k) => !k.revoked);
  const tested = !!data.lastTest && data.lastTest >= openedAt.current;

  async function makeKey() {
    if (live.length && !(await confirm('The Shortcut on your phone keeps working with its key until you revoke it. Make another key, for a new Shortcut?', { label: 'Make a key' }))) return;
    setBusy(true);
    try { const k = await api.post<{ key: string }>('/api/captures/keys', { label: 'iPhone' }); setFreshKey(k.key); reload(); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  }
  async function revoke(id: number, label: string) {
    if (!(await confirm(`The Shortcut using “${label}” will be refused from now on. Purchases it can't send wait on your phone until you give it a new key.`, { label: 'Revoke', danger: true }))) return;
    await api.del(`/api/captures/keys/${id}`);
    toast('Key revoked');
    reload();
  }

  return (
    <>
      <Card title="Send Apple Pay purchases from your iPhone">
        <p className="muted">Each time you pay with Apple Pay, a Shortcut on your iPhone sends the merchant, amount and card to Coil on this Mac, through your own Tailscale network. It counts in your budgets straight away, marked <strong>Awaiting statement</strong> until you import the card's statement.</p>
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
              <p className="small">Your phone needs to reach Coil first. <button type="button" className="link-btn" onClick={() => setParams('/settings', { tab: 'devices' })}>Allow your Tailscale address in Other devices</button>, then come back.</p>
            )}
          </li>
          <li className={freshKey || live.length ? 'done' : address ? 'now' : ''}>
            <h3>{freshKey || live.length ? <Icon name="check" size={16} /> : <span className="setup-num">2</span>} A key that can only send purchases</h3>
            <p className="small muted">It can add captures and nothing else: it can't read your money, and it works even while Coil is locked. Revoke it here at any time.</p>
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
            <h3><span className="setup-num">3</span> Make the Shortcut</h3>
            <ShortcutSteps url={url ?? 'https://<your-mac>.ts.net/api/capture'} keyText={freshKey ?? '<your key>'} />
          </li>
          <li className={tested ? 'done' : ''}>
            <h3>{tested ? <Icon name="check" size={16} /> : <span className="setup-num">4</span>} Test it</h3>
            <p className="small">In Shortcuts on your iPhone, tap <strong>Send to Coil</strong> once. Nothing is waiting, so it sends a test.</p>
            <p className="test-status" role="status" aria-live="polite">
              {tested
                ? <><Badge tone="good"><Icon name="check" size={14} /> Test received at {localTime(data.lastTest!)}</Badge> Your iPhone reaches Coil. Pay with Apple Pay and it appears in Transactions.</>
                : <><span className="pulse-dot" aria-hidden="true" /> Waiting for the test from your iPhone…{data.lastTest ? <span className="muted"> (the last one came {shortDate(data.lastTest.slice(0, 10))} at {localTime(data.lastTest)})</span> : null}</>}
            </p>
          </li>
        </ol>
      </Card>
      <CardsCard cards={data.cards} onChange={reload} />
      <CaptureReview />
      <RecentCaptures />
      {confirmUi}
    </>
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

/** The Shortcut, step by step, with this Mac's address and the key filled in. Also in docs/specs/captures.md. */
export function ShortcutSteps({ url, keyText }: { url: string; keyText: string }) {
  return (
    <div className="shortcut-steps small">
      <p><strong>A. The shortcut “Send to Coil”</strong> (Shortcuts › + › name it Send to Coil):</p>
      <ol>
        <li><strong>Get File</strong> from Shortcuts folder, path <code>Coil/waiting.txt</code>. Turn <em>Error If Not Found</em> off.</li>
        <li><strong>Get Contents of URL</strong>: <code>{url}</code>. Method <em>POST</em>. Header <code>Authorization</code> = <code>Bearer {keyText}</code>. Request Body <em>JSON</em>, one Text field <code>batch</code> = <em>File</em> from step 1.</li>
        <li><strong>Get Dictionary Value</strong> <code>sent</code> from <em>Contents of URL</em>.</li>
        <li><strong>If</strong> <em>Dictionary Value</em> is <code>yes</code>: <strong>Text</strong> (leave it empty), then <strong>Save File</strong> to <code>Coil/waiting.txt</code> with <em>Ask Where to Save</em> off and <em>Overwrite If File Exists</em> on. <strong>Otherwise</strong>: nothing (what's waiting stays for next time).</li>
        <li><strong>Get Dictionary Value</strong> <code>message</code> from <em>Contents of URL</em>, then <strong>Show Notification</strong> with it.</li>
      </ol>
      <p><strong>B. The automation</strong> (Automation › + › <em>Transaction</em>; choose your cards; <em>Run Immediately</em>):</p>
      <ol>
        <li><strong>Format Date</strong> <em>Current Date</em>, Custom <code>yyyyMMddHHmmssSSS</code>; then <strong>Random Number</strong> 1000 to 9999.</li>
        <li><strong>Dictionary</strong>: <code>id</code> = <em>Formatted Date</em>-<em>Random Number</em>; <code>amount</code> = <em>Shortcut Input › Amount</em>; <code>merchant</code> = <em>Shortcut Input › Merchant</em>; <code>card</code> = <em>Shortcut Input › Card or Pass</em>; <code>date</code> = <em>Current Date</em> (ISO 8601, with time).</li>
        <li><strong>Text</strong> with the <em>Dictionary</em> in it, then <strong>Append to Text File</strong> <code>Coil/waiting.txt</code> in the Shortcuts folder, <em>Make New Line</em> on.</li>
        <li><strong>Run Shortcut</strong> <em>Send to Coil</em>.</li>
      </ol>
      <p className="muted">The purchase is written to your phone before it's sent, so if your Mac is asleep or away it waits there; the next purchase, or tapping Send to Coil, sends it. Sending the same one twice is harmless: Coil knows it by its id.</p>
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
    <Card title="Cards">
      <p className="muted small">Which of your accounts each Wallet card pays from. A card Coil hasn't seen before shows here after its first purchase, which waits until you choose.</p>
      {cards.length > 0 && (
        <ul className="cards-map">
          {cards.map((c) => (
            <li key={c.card}>
              <span className="grow"><strong>{c.card}</strong>{c.captures ? <span className="muted small"> · {c.captures} purchase{c.captures === 1 ? '' : 's'}</span> : null}</span>
              <span className={`cards-pick ${c.accountId ? '' : 'needs-soft'}`}><AccountSelect value={c.accountId} onChange={(v) => save(c.card, v)} /></span>
            </li>
          ))}
        </ul>
      )}
      <form className="row gap wrap cards-add" onSubmit={(e) => { e.preventDefault(); save(name.trim(), account); }}>
        <Field label="Card name, as Wallet shows it"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Amex Gold" autoCapitalize="words" /></Field>
        <Field label="Pays from"><AccountSelect value={account} onChange={setAccount} /></Field>
        <button className="btn" disabled={!name.trim() || !account}>Add card</button>
      </form>
    </Card>
  );
}

/**
 * What Coil couldn't settle on its own: captures missing a detail (it asks only for that), and statement
 * rows that might be a capture (a tip, or more than one capture could be it). Shown on Import and here.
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
  return (
    <Card title="Apple Pay to check" action={<span className="needs-count" aria-label={`${n} to check`}>{n}</span>} className={`capture-review ${compact ? 'compact' : ''}`}>
      <ul className="review-list">
        {data.captures.map((c) => <CaptureFix key={`c${c.id}`} c={c} leaving={leaving === `c${c.id}`} onDone={(said) => done(`c${c.id}`, said)} />)}
        {data.statement.map((s) => <StatementCheck key={`s${s.skippedId}`} s={s} leaving={leaving === `s${s.skippedId}`} onDone={(said) => done(`s${s.skippedId}`, said)} />)}
      </ul>
    </Card>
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
      onDone(`${v.merchant} added to ${v.accountName}. Awaiting statement`);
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
        <p className="review-what"><strong>{c.merchant ?? 'A purchase'}</strong>{c.amount != null && !needs.has('pounds') ? <>, <span className="num">{money(c.amount)}</span></> : c.originalAmount ? <>, <span className="num">{c.originalAmount}</span></> : null}
          <span className="muted"> · {c.card ?? 'card not named'} · {c.date ? dayShort(c.date) : ''}</span></p>
        <p className="review-why">Needs the {c.needs.map((x) => NEED_LABEL[x]).join(' and ')} before it counts.</p>
        <div className="review-fields">
          {(needs.has('amount') || needs.has('pounds')) && (
            <label className={`mini-field ${parseAmount(amount) == null ? 'needs' : ''}`}><span>{needs.has('pounds') ? 'In pounds' : 'Amount'}</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="£0.00" aria-label={needs.has('pounds') ? `What ${c.originalAmount ?? 'it'} cost in pounds` : 'Amount'} /></label>
          )}
          {needs.has('card') && (
            <label className={`mini-field ${account ? '' : 'needs'}`}><span>{c.card ? `${c.card} pays from` : 'Pays from'}</span><AccountSelect value={account} onChange={setAccount} /></label>
          )}
          {needs.has('merchant') && (
            <label className={`mini-field ${merchant.trim() ? '' : 'needs'}`}><span>Where</span><input value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="Shop or place" /></label>
          )}
        </div>
        <div className="review-acts">
          <button className="btn btn-sm btn-primary" disabled={!ready || busy}>{busy ? 'Adding…' : 'Add purchase'}</button>
          <button type="button" className="link-btn" onClick={dismiss}>Not a purchase</button>
        </div>
      </form>
    </li>
  );
}

function StatementCheck({ s, leaving, onDone }: { s: StatementToCheck; leaving: boolean; onDone: (said: string) => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState<number | 'new' | null>(null);
  async function settle(captureId: number | null) {
    setBusy(captureId ?? 'new');
    try {
      await api.post(`/api/captures/statement/${s.skippedId}`, { captureId });
      onDone(captureId ? 'Linked: statement confirmed, your notes and pictures kept' : 'Added as its own purchase');
    } catch (err: any) { toast(err.message, 'error'); setBusy(null); }
  }
  const why = s.reason === 'tip' ? 'The card charged more than Apple Pay showed. A tip?' : s.reason === 'several' ? 'More than one capture could be this.' : 'This might be a capture.';
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-info" aria-hidden="true"><Icon name="link" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>{s.description}</strong>, <span className="num">{money(Math.abs(s.amount))}</span><span className="muted"> · {s.accountName} statement · {dayShort(s.date)}</span></p>
        <p className="review-why">{why}</p>
        <ul className="review-choices">
          {s.candidates.map((c) => (
            <li key={c.captureId}>
              <span className="grow">{c.description}, <span className="num">{money(Math.abs(c.amount))}</span> on {dayShort(c.date)}{c.tip > 0 && <span className="muted"> · <span className="num">{money(c.tip)}</span> more on the statement</span>}</span>
              <button className="btn btn-sm" disabled={busy !== null} onClick={() => settle(c.captureId)}>{busy === c.captureId ? 'Linking…' : 'Same purchase'}</button>
            </li>
          ))}
        </ul>
        <div className="review-acts"><button type="button" className="link-btn" disabled={busy !== null} onClick={() => settle(null)}>{busy === 'new' ? 'Adding…' : 'A different purchase: add it'}</button></div>
      </div>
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
              <span className="grow"><strong>{c.description ?? c.merchant ?? 'Purchase'}</strong><span className="muted small"> · {c.accountName ?? c.card} · {c.date ? dayShort(c.date) : ''}{c.sentCount > 1 ? ` · sent ${c.sentCount} times, kept once` : ''}</span></span>
              {c.amount != null && <span className="num">{money(c.postedAmount ?? c.amount)}</span>}
              {STATE_BADGE[c.state]}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
