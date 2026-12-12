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
    <Card title="Apple Pay to check" action={<span className="needs-count" aria-label={`${n} to check`}>{n}</span>} className={`capture-review ${compact ? 'compact' : ''}`}>
      <ul className="review-list">
        {caps.map((c) => {
          const key = `c${c.id}`, props = { leaving: leaving === key, onDone: (said: string) => done(key, said), onLater: () => later(`/api/captures/${c.id}/later`) };
          if (c.needs.includes('match')) return <LateCaptureCheck key={key} c={c} {...props} />;
          if (c.needs.includes('duplicate')) return <DuplicateCheck key={key} c={c} {...props} />;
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
          {many && <span className="muted"> {s.candidates.length} purchases from your iPhone could be this row.</span>}</p>
        {s.candidates.map((c) => (
          <div key={c.captureId} className="compare-choice">
            <Compare left={{ from: 'From your iPhone', name: c.merchant ?? c.description, amount: c.amount, date: c.date, detail: c.merchant && c.merchant !== c.description ? `filed as ${c.description}` : undefined }}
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
  const mine: Side = { from: 'From your iPhone', name: c.merchant ?? 'A purchase', amount: c.amount ?? 0, date: c.date ?? '', detail: c.card ?? undefined };
  const many = (c.matches?.length ?? 0) > 1;
  return (
    <li className={`review-item ${leaving ? 'leaving' : ''}`}>
      <span className="needs-icon tone-warn" aria-hidden="true"><Icon name="phone" size={16} /></span>
      <div className="review-body">
        <p className="review-what"><strong>Is this the same purchase?</strong> <Later when={c.later} />
          <span className="muted"> It doesn't count until you say.</span></p>
        {(c.matches ?? []).map((m) => (
          <div key={m.transactionId} className="compare-choice">
            <Compare left={mine} right={{ from: `${c.accountName} statement`, name: m.bankDescription ?? m.description, amount: m.amount, date: m.date }} why={m.why} />
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => match(m.transactionId)}
              aria-label={`Same purchase: ${mine.name} and ${m.bankDescription ?? m.description}`}>Same purchase</button>
          </div>
        ))}
        <Acts busy={busy} later={c.later} onLater={onLater} onDifferent={() => match(null)} differentLabel={many ? 'None of these' : 'Different purchases'} />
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
