/**
 * Sprint 2: bank notification capture (docs/specs/notifications.md). The alerts here are written for the tests by
 * hand, from a made-up bank ("Northbank"): they are not any real bank's wording, and nothing here claims a real
 * bank's format is supported.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { receive, mapCard, captureView, completeCapture, dismissCapture, matchSighting, sightingMatches, matchOf, unmatch, setSource, tryNotice, listCaptures, reviewCount } from '../server/captures.ts';
import { readNotice, maskDigits, rememberLayout, listFailures, appLabel } from '../server/notifications.ts';
import { previewImport, commitImport, undoImport } from '../server/importers/import.ts';

function setup() {
  const db = testDb();
  db.exec("UPDATE accounts SET anchor_balance = 0, anchor_date = '2026-11-01'");
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const card = acc('Crest Card 1');
  const current = acc('Northbank Current');
  mapCard(db, 'Crest Gold', card); // Apple Pay's name for the card
  mapCard(db, 'Northbank ••1234', card); // the bank alert's name for the same card
  mapCard(db, 'Northbank', current); // alerts that name no card: the current account
  let n = 0;
  const at = (iso: string) => new Date(iso);
  const applePay = (merchant: string, amount: string, when = '2026-12-05T12:00:00Z') =>
    receive(db, { id: `ap-${++n}`, amount, merchant, card: 'Crest Gold', date: when }, null, at(when)).results[0];
  const alert = (body: string, when = '2026-12-05T12:00:20Z', app = 'Northbank') =>
    receive(db, { source: 'notification', id: `nb-${++n}`, app, body, date: when }, null, at(when)).results[0];
  /** You've checked this layout once: alerts like it count on their own. */
  const trust = (body: string, app = 'Northbank') => {
    const r = readNotice({ body });
    assert.ok(r.ok);
    rememberLayout(db, app, r.shape);
  };
  const importStatement = (rows: string[]) => {
    const csv = `Date,Description,Amount\n${rows.join('\n')}\n`;
    const p = previewImport(db, { accountId: card, csv, presetId: 'amex' });
    return commitImport(db, { accountId: card, filename: 'card.csv', presetId: 'amex', rows: p.rows.filter((x) => x.status !== 'error').map((x) => ({
      index: x.index, date: x.date!, description: x.description, bankDescription: x.bankDescription, amount: x.amount!, hash: x.hash!, action: x.action, kind: x.kind,
      categoryId: x.categoryId, transferAccountId: x.transferAccountId, matchTransactionId: x.match?.transactionId ?? null, matchPostingId: x.match?.postingId ?? null, status: x.status })) });
  };
  const postings = (accountId = card) => db.prepare(
    'SELECT t.id, t.kind, t.description, p.amount, p.import_hash FROM transactions t JOIN postings p ON p.transaction_id = t.id WHERE p.account_id = ? ORDER BY t.id',
  ).all(accountId) as any[];
  return { db, card, current, applePay, alert, trust, importStatement, postings };
}

const PRET = 'You spent £4.50 at Pret A Manger with your card ending 1234';

// ---------------------------------------------------------------------------
// Reading an alert

test('reading alerts: kinds of payment, amounts, names, cards and references', () => {
  const r = (body: string) => readNotice({ body });
  assert.deepEqual(
    (({ pence, currency, direction, kind, merchant, last4 }: any) => ({ pence, currency, direction, kind, merchant, last4 }))(r(PRET)),
    { pence: 450, currency: 'GBP', direction: 'out', kind: 'purchase', merchant: 'Pret A Manger', last4: '1234' });
  assert.equal((r("You've received £2,150.00 from ACME PAYROLL") as any).kind, 'income');
  assert.equal((r("You've received £2,150.00 from ACME PAYROLL") as any).pence, 215000);
  assert.equal((r('Sam Jones sent you £25.00') as any).merchant, 'Sam Jones');
  assert.equal((r('Refund of £12.99 from ASOS to your card ending 9876') as any).kind, 'refund');
  assert.equal((r('Refund of £12.99 from ASOS to your card ending 9876') as any).direction, 'in');
  assert.equal((r('Your Direct Debit to Thames Water for £45.00 has been paid') as any).kind, 'direct_debit');
  assert.equal((r('Your Direct Debit to Thames Water for £45.00 has been paid') as any).merchant, 'Thames Water');
  assert.equal((r('You spent €24.00 at Café de Flore') as any).currency, 'EUR');
  const netflix = r('Card payment of £8.99 at NETFLIX.COM ref 99887766') as any;
  assert.equal(netflix.merchant, 'NETFLIX.COM');
  assert.equal(netflix.reference, '99887766');
  assert.equal((r('You spent £4.50 at Pret. Your balance is £300.00') as any).pence, 450, 'a balance is not the payment');
  assert.equal(r('You spent £4.50 at Pret').ok && (r('You spent £4.50 at Pret') as any).shape, (r('You spent £9.99 at Boots') as any).shape, 'one layout, whatever the name and amount');
});

test('reading alerts: money moved between your own accounts is a transfer', () => {
  assert.equal((readNotice({ body: 'You moved £200.00 to your Holiday Space' }) as any).kind, 'transfer');
  assert.equal((readNotice({ body: "We've received your payment of £500.00. Thank you" }) as any).kind, 'transfer', 'a card repayment');
  assert.equal((readNotice({ body: 'Payment received: Jo Marlow sent you £6.00' }) as any).kind, 'income', 'a friend paying you is not a transfer');
  assert.equal((readNotice({ body: 'Payment received: Jo Marlow sent you £6.00' }) as any).merchant, 'Jo Marlow', 'a label before a colon isn’t the name');
});

test('reading alerts: codes, security, declined, pending, offers and balances are never payments', () => {
  const why = (body: string) => { const r = readNotice({ body }); return r.ok ? 'payment' : r.ignored; };
  assert.equal(why('Your one-time code is 482913. Never share it'), 'code');
  assert.equal(why('Use 482913 as your verification code'), 'code');
  assert.equal(why('New sign-in to your account from an iPhone'), 'security');
  assert.equal(why('Did you just try to spend £30.00 at Shell? Tap to approve'), 'security');
  assert.equal(why('Your payment of £30.00 at Shell was declined'), 'declined');
  assert.equal(why('Payment of £30.00 unsuccessful: insufficient funds'), 'declined');
  assert.equal(why('Pending: £15.00 at Uber'), 'pending');
  assert.equal(why('Your Direct Debit of £45 to Thames Water is due tomorrow'), 'pending');
  assert.equal(why('Earn 5% cashback at Tesco this weekend'), 'not_payment');
  assert.equal(why('Get £20 when you refer a friend'), 'not_payment');
  assert.equal(why('Your balance is £1,203.44'), 'not_payment');
  assert.equal(why('You sent £20 and received £20'), 'unreadable', 'both ways at once: Coil never guesses');
  assert.equal(why('You spent £4.50 and £6.00 at Pret'), 'unreadable', 'two different amounts');
  // A code's text is never kept, not even masked.
  assert.deepEqual(readNotice({ body: 'Your one-time code is 482913' }), { ok: false, ignored: 'code', masked: null });
});

test('masking keeps the amount and a card’s last four, and hides other numbers', () => {
  assert.equal(maskDigits('card ending 1234, ref 99887766, £1,234.56'), 'card ending 1234, ref ••••••••, £1,234.56');
  assert.equal(appLabel('LLOYDS BANK'), 'Lloyds');
  assert.equal(appLabel('American Express'), 'Amex');
  assert.equal(appLabel(''), 'Bank');
});

// ---------------------------------------------------------------------------
// Receiving alerts

test('a new layout waits for you once; after that, alerts like it count on their own', () => {
  const { db, alert, postings } = setup();
  const first = alert(PRET);
  assert.equal(first.state, 'review');
  assert.deepEqual(first.needs, ['confirm']);
  assert.equal(postings().length, 0, 'it doesn’t count until you say');
  assert.equal(first.notify, true, 'the Shortcut tells you');
  assert.ok(!/£|4\.50/.test(first.message), 'no amount in the reply');
  const v = captureView(db, first.captureId);
  assert.equal(v.source, 'notification');
  assert.equal(v.app, 'Northbank');
  assert.equal(v.card, 'Northbank ••1234');
  assert.ok(v.notice?.includes('Pret A Manger'), 'the message is there to check');

  const done = completeCapture(db, first.captureId, { confirm: true });
  assert.equal(done.state, 'awaiting');
  assert.equal(done.notice, null, 'the message isn’t kept once checked');
  assert.ok(!JSON.parse((db.prepare('SELECT raw FROM captures WHERE id = ?').get(first.captureId) as any).raw).masked);
  assert.equal(postings().length, 1);

  const next = alert('You spent £9.99 at Boots with your card ending 1234', '2026-12-06T09:00:00Z');
  assert.equal(next.state, 'awaiting', 'the same layout counts on its own');
  assert.equal(next.notify, false, 'quietly: no second notification on your phone');
  assert.equal(postings().length, 2);
  assert.equal(JSON.parse((db.prepare('SELECT raw FROM captures WHERE id = ?').get(next.captureId) as any).raw).masked, undefined, 'its text is never kept');
});

test('money in from a known layout is income; a transfer always waits and never counts on its own', () => {
  const { db, alert, trust, postings, current } = setup();
  trust("You've received £100.00 from Sam Jones");
  const pay = alert("You've received £2,150.00 from ACME PAYROLL");
  assert.equal(pay.state, 'awaiting');
  const txn = postings(current)[0];
  assert.equal(txn.kind, 'income');
  assert.equal(txn.amount, 215000);
  assert.equal(captureView(db, pay.captureId).kind, 'income');

  trust('You moved £50.00 to your Holiday Space');
  const moved = alert('You moved £200.00 to your Holiday Space');
  assert.equal(moved.state, 'review');
  assert.deepEqual(moved.needs, ['transfer'], 'even in a layout you’ve checked');
  assert.equal(postings(current).length, 1, 'nothing counted');
  dismissCapture(db, moved.captureId);
  assert.equal(postings(current).length, 1);

  // Said to be a payment to someone else after all: it needs a name, then counts.
  const other = alert('You moved £30.00 to your Holiday Space', '2026-12-06T10:00:00Z');
  const v = completeCapture(db, other.captureId, { notTransfer: true });
  assert.deepEqual(v.needs, ['merchant']);
  assert.equal(completeCapture(db, other.captureId, { merchant: 'Holiday Co' }).state, 'awaiting');
  assert.equal(postings(current).length, 2);
});

test('codes, declined and unreadable alerts make nothing; only an unreadable one keeps its text, masked', () => {
  const { db, alert, postings } = setup();
  assert.equal(alert('Your one-time code is 482913. Never share it').state, 'ignored');
  assert.equal(alert('Your payment of £30.00 at Shell was declined').state, 'ignored');
  const odd = alert('You sent £20 and received £20 ref 99887766');
  assert.equal(odd.state, 'ignored');
  assert.equal(odd.notify, false);
  assert.equal(postings().length, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM captures').get() as any).n, 0, 'no capture for any of them');
  const failures = listFailures(db);
  assert.deepEqual(failures.map((f) => f.reason), ['unreadable', 'declined', 'code']);
  assert.equal(failures.find((f) => f.reason === 'code')!.text, null);
  assert.equal(failures.find((f) => f.reason === 'declined')!.text, null);
  assert.ok(failures[0].text!.includes('••••••••') && !failures[0].text!.includes('99887766'));
  assert.ok(!JSON.stringify(failures).includes('482913'), 'the code is nowhere');
});

test('each source can be switched off: nothing it sends is kept, and the Shortcut is told', () => {
  const { db, alert, applePay, postings } = setup();
  setSource(db, 'notification', false);
  const off = alert(PRET);
  assert.equal(off.state, 'off');
  assert.equal(postings().length, 0);
  setSource(db, 'apple_pay', false);
  const ap = applePay('Pret A Manger', '£4.50');
  assert.equal(ap.state, 'off');
  assert.equal(postings().length, 0);
  assert.equal(receive(db, { batch: '' }, null).results[0].state, 'test', 'the connection test still works');
  setSource(db, 'apple_pay', true);
  assert.equal(applePay('Pret A Manger', '£4.50').state, 'awaiting');
  assert.throws(() => setSource(db, 'email', true));
});

test('an Apple Pay capture is received exactly as before, and the reply asks the Shortcut to notify', () => {
  const { db, postings } = setup();
  const r = receive(db, { id: 'x1', amount: '£24.00', merchant: "Nando's", card: 'Crest Gold', date: '2026-12-05T19:30:00Z' }, null, new Date('2026-12-05T19:30:00Z'));
  assert.equal(r.sent, 'yes');
  assert.equal(r.notify, 'yes');
  assert.equal(r.results[0].state, 'awaiting');
  assert.equal(r.message, "Nando's added to Crest Card 1. Awaiting statement");
  assert.equal(captureView(db, r.results[0].captureId).source, 'apple_pay');
  assert.equal(postings().length, 1);
});

// ---------------------------------------------------------------------------
// One payment, three sightings: Apple Pay, the bank's alert and the statement, in every order

const ROW = '06/12/2026,PRET A MANGER LONDON,4.50';
type Step = 'apple' | 'alert' | 'statement';
const ORDERS: Step[][] = [
  ['apple', 'alert', 'statement'], ['alert', 'apple', 'statement'], ['apple', 'statement', 'alert'],
  ['alert', 'statement', 'apple'], ['statement', 'apple', 'alert'], ['statement', 'alert', 'apple'],
];

for (const order of ORDERS) {
  test(`one payment seen by Apple Pay, the bank's alert and the statement counts once: ${order.join(' → ')}`, () => {
    const { db, applePay, alert, trust, importStatement, postings } = setup();
    trust(PRET);
    const ids: Record<string, number> = {};
    for (const step of order) {
      if (step === 'apple') ids.apple = applePay('Pret A Manger', '£4.50').captureId;
      if (step === 'alert') ids.alert = alert(PRET).captureId;
      if (step === 'statement') importStatement([ROW]);
    }
    const rows = postings();
    assert.equal(rows.length, 1, 'one purchase');
    assert.equal(rows[0].amount, -450);
    assert.ok(rows[0].import_hash, 'confirmed by the statement');
    const a = captureView(db, ids.apple), n = captureView(db, ids.alert);
    assert.equal(a.transactionId, rows[0].id);
    assert.equal(n.transactionId, rows[0].id);
    assert.equal(a.state, 'confirmed');
    assert.equal(n.state, 'confirmed');
    assert.equal(!!a.sameAs !== !!n.sameAs, true, 'exactly one is the second sighting');
    assert.equal(reviewCount(db), 0, 'nothing to ask');
    const m = matchOf(db, rows[0].id)!;
    assert.ok(m.seenBy.includes('Apple Pay') && m.seenBy.includes('your Northbank app'));

    // Not the same payment, split back: the latest match first, then the next, each adding one.
    unmatch(db, rows[0].id);
    assert.equal(postings().length, 2);
  });
}

test('the alert in a new layout still joins an Apple Pay payment without asking: attaching counts nothing new', () => {
  const { db, applePay, alert, postings } = setup();
  applePay('Pret A Manger', '£4.50');
  const n = alert(PRET);
  assert.equal(n.state, 'awaiting');
  assert.equal(captureView(db, n.captureId).sameAs?.from, 'Apple Pay');
  assert.equal(postings().length, 1);
  assert.equal(n.message, 'Pret A Manger is already in Coil from Apple Pay');
});

test('a different amount, or a known different place, is a different payment', () => {
  const { applePay, alert, trust, postings } = setup();
  trust(PRET);
  applePay('Pret A Manger', '£4.50');
  alert('You spent £6.00 at Pret A Manger with your card ending 1234');
  assert.equal(postings().length, 2);
  applePay('Tesco', '£12.00', '2026-12-05T15:00:00Z');
  alert('You spent £12.00 at Sainsburys with your card ending 1234', '2026-12-05T15:00:10Z');
  assert.equal(postings().length, 4, 'two known brands: never one payment');
});

test('two coffees at one place: each alert joins its own Apple Pay payment, never both the same one', () => {
  const { db, applePay, alert, trust, postings } = setup();
  trust(PRET);
  const a1 = applePay('Pret A Manger', '£4.50', '2026-12-05T08:00:00Z').captureId;
  const a2 = applePay('Pret A Manger', '£4.50', '2026-12-05T16:00:00Z').captureId;
  const n1 = alert(PRET, '2026-12-05T08:00:15Z').captureId;
  const n2 = alert(PRET, '2026-12-05T16:00:20Z').captureId;
  assert.equal(postings().length, 2);
  assert.equal(captureView(db, n1).sameAs?.id, a1, 'nearest in time');
  assert.equal(captureView(db, n2).sameAs?.id, a2);
});

test('names Coil doesn’t know: it asks, side by side, and learns the answer', () => {
  const { db, applePay, alert, trust, postings } = setup();
  trust('You spent £4.50 at Pret A Manger with your card ending 1234');
  const a = applePay('Five Guys', '£14.20').captureId;
  const n = alert('You spent £14.20 at FGJV LTD with your card ending 1234');
  assert.deepEqual(n.needs, ['seen']);
  assert.equal(postings().length, 1, 'the alert doesn’t count while it waits');
  const side = sightingMatches(db, n.captureId);
  assert.equal(side.length, 1);
  assert.equal(side[0].captureId, a);
  assert.equal(side[0].from, 'Apple Pay');
  assert.match(side[0].why, /names differ/);
  matchSighting(db, n.captureId, a);
  assert.equal(captureView(db, n.captureId).sameAs?.id, a);
  assert.equal(matchOf(db, captureView(db, a).transactionId!)!.decidedBy, 'you');
  // Next time, the names are known to be one place.
  applePay('Five Guys', '£9.10', '2026-12-07T12:00:00Z');
  assert.equal(alert('You spent £9.10 at FGJV LTD with your card ending 1234', '2026-12-07T12:00:30Z').state, 'awaiting');
  assert.equal(postings().length, 2);
});

test('different payments after all: the alert counts on its own and the names are remembered as two places', () => {
  const { db, applePay, alert, trust, postings } = setup();
  trust(PRET);
  applePay('Five Guys', '£14.20');
  const n = alert('You spent £14.20 at FGJV LTD with your card ending 1234');
  matchSighting(db, n.captureId, null);
  assert.equal(captureView(db, n.captureId).state, 'awaiting');
  assert.equal(postings().length, 2);
  assert.equal(listCaptures(db).review, 0);
});

test('undoing a statement both sightings joined gives the payment back once', () => {
  const { db, applePay, alert, trust, importStatement, postings } = setup();
  trust(PRET);
  const batch = importStatement([ROW]).batchId;
  const a = applePay('Pret A Manger', '£4.50').captureId;
  const n = alert(PRET).captureId;
  assert.equal(postings().length, 1);
  undoImport(db, batch);
  const rows = postings();
  assert.equal(rows.length, 1, 'the statement row went; one purchase from the captures came back');
  assert.equal(captureView(db, a).transactionId, rows[0].id);
  assert.equal(captureView(db, n).transactionId, rows[0].id);
});

test('trying an alert reads it and says what would happen, without saving anything', () => {
  const { db } = setup();
  const t = tryNotice(db, { app: 'Northbank', body: PRET });
  assert.equal(t.ok, true);
  assert.equal((t as any).outcome, 'confirm');
  assert.equal((t as any).accountName, 'Crest Card 1');
  const unknown = tryNotice(db, { app: 'Lark', body: PRET });
  assert.equal((unknown as any).outcome, 'card');
  assert.equal(tryNotice(db, { app: 'Northbank', body: 'Your one-time code is 482913' }).ok, false);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM captures').get() as any).n, 0);
  assert.equal(listFailures(db).length, 0);
});

test('an alert in another currency waits for the pounds; the same alert sent twice is kept once', () => {
  const { db, trust, postings } = setup();
  trust('You spent £4.50 at Pret A Manger with your card ending 1234');
  const send = (id: string) => receive(db, { source: 'notification', id, app: 'Northbank', body: 'You spent €24.00 at Café de Flore with your card ending 1234', date: '2026-12-05T12:00:00Z' }, null, new Date('2026-12-05T12:00:00Z')).results[0];
  const first = send('same-id');
  assert.deepEqual(first.needs, ['pounds']);
  assert.equal(captureView(db, first.captureId).originalAmount, '€24.00');
  const again = send('same-id');
  assert.equal(again.repeat, true);
  assert.equal(again.captureId, first.captureId);
  assert.equal(postings().length, 0, 'nothing counts without the pounds');
  assert.equal(completeCapture(db, first.captureId, { amount: 2063 }).state, 'awaiting', 'the same layout as one you checked');
  assert.equal(postings()[0].amount, -2063);
});
