import React, { useMemo, useState } from 'react';
import { api } from '../api.ts';
import { amountsHidden, money, parseAmount, penceToInput, pct, shortDate, timeAgo } from '../format.ts';
import { Card, Empty, Field, Modal, Money, Segmented, Stat, useApp, useConfirm, useData, usePaged, clickableRow } from '../components/ui.tsx';
import { ValueLine } from '../components/charts.tsx';
import { Icon } from '../components/Icon.tsx';
import { useT212 } from '../components/T212.tsx';
import { navigate, setParams, useRoute } from '../router.ts';

interface Holding {
  ticker: string; symbol: string; name: string; type: string; currency: string | null; quantity: number;
  averagePrice: number | null; currentPrice: number | null; value: number | null; cost: number | null;
  pl: number | null; plPct: number | null; fxImpact: number | null; weight: number | null;
  pies: { id: string; name: string }[]; inPie: boolean; openedAt: string | null; free: boolean;
}
interface Slice { label: string; value: number; share: number; name?: string }
interface Pie {
  id: string; name: string; value: number | null; invested: number | null; result: number | null; resultPct: number | null;
  cash: number | null; goal: number | null; goalPct: number | null; dividends: number | null;
  holdings: { ticker: string; symbol: string; name: string; target: number | null; current: number | null; value: number | null; result: number | null; drift: number | null }[];
}
interface Activity { date: string; kind: string; title: string; detail: string | null; amount: number | null; count?: number }
interface Portfolio {
  account: { id: number; name: string; synced: boolean; lastSyncedAt: string | null } | null;
  asOf: string | null;
  summary: {
    value: number; invested: number; holdingsValue: number; unrealised: number; unrealisedPct: number | null; realised: number | null;
    cash: { total: number | null; free: number | null; inPies: number | null; reserved: number | null };
    netDeposited: number; contributionSource: 'trading212' | 'bank'; deposited: number; withdrawn: number; firstDeposit: string | null; gainOnDeposits: number;
  };
  holdings: Holding[];
  pies: Pie[];
  allocation: { byHolding: Slice[]; byType: Slice[]; byPie: Slice[] | null; byCurrency: Slice[] };
  pending: any[];
  activity: Activity[];
  history: { date: string; value: number; contributed: number | null }[];
}


/** A share price in the instrument's own currency. GBX is pence. */
function price(n: number | null, currency: string | null) {
  if (n == null) return '–';
  if (amountsHidden()) return '•••';
  if (currency === 'GBX') return `${n.toLocaleString('en-GB', { maximumFractionDigits: n >= 100 ? 0 : 2 })}p`;
  const sym = currency === 'GBP' ? '£' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '';
  return `${sym}${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })}${sym ? '' : ` ${currency ?? ''}`}`;
}
function shares(q: number) {
  if (amountsHidden()) return '•••';
  return q.toLocaleString('en-GB', { maximumFractionDigits: q >= 100 ? 0 : q >= 1 ? 3 : 4 });
}
const tone = (n: number | null | undefined) => (n == null || n === 0 ? '' : n > 0 ? 'tone-good' : 'tone-bad');
const signedPct = (n: number | null, digits = 1) => (n == null ? '–' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${pct(Math.abs(n), digits)}`);


interface InvAccount {
  id: number; name: string; institution: string | null; colour: string; wrapper: string | null; synced: boolean;
  value: number; valueDate: string | null; putIn: number; growth: number; openingChoice: { amount: number; date: string } | null;
}
interface InvAccounts { accounts: InvAccount[]; total: { value: number; putIn: number; growth: number } }

/** Every investment account: a summary when there's more than one, then the chosen account. */
export function Investing() {
  const { data: inv, reload } = useData(() => api.get<InvAccounts>('/api/investing/accounts'), []);
  const { params } = useRoute();
  if (!inv) return <div className="page"><div className="skeleton" style={{ height: 120 }} /></div>;
  if (!inv.accounts.length) {
    return <div className="page"><Card><Empty icon="trending-up" title="No investment account yet">Add your ISA or other investments under Accounts. Tick “Get the value from Trading 212” for a Trading 212 account; for any other provider, record its value and the money you put in here.</Empty></Card></div>;
  }
  const want = Number(params.get('account'));
  const a = inv.accounts.find((x) => x.id === want) ?? inv.accounts.find((x) => x.synced) ?? inv.accounts[0];
  return (
    <div className="page investing">
      {inv.accounts.length > 1 && <AllInvestments inv={inv} selected={a.id} />}
      {a.synced ? <TradingAccount key={a.id} accountId={a.id} onSynced={reload} /> : <ManualAccount key={a.id} a={a} onChange={reload} />}
    </div>
  );
}

function AllInvestments({ inv, selected }: { inv: InvAccounts; selected: number }) {
  const { params } = useRoute();
  return (
    <Card title="All your investments" pad={false}>
      <div className="stats inv-total">
        <Stat label="Value" value={<Money value={inv.total.value} />} />
        <Stat label="Money put in" value={<Money value={inv.total.putIn} />} />
        <Stat label="Up or down" value={<Money value={inv.total.growth} sign />} tone={inv.total.growth >= 0 ? 'good' : 'bad'} sub="value vs money put in" />
      </div>
      <table className="report-table inv-accounts">
        <thead><tr><th>Account</th><th className="num">Value</th><th className="num hide-sm">Money put in</th><th className="num">Up or down</th></tr></thead>
        <tbody>
          {inv.accounts.map((x) => (
            <tr key={x.id} className={`clickable ${x.id === selected ? 'is-selected' : ''}`} aria-selected={x.id === selected}
              onClick={() => setParams('/investing', { account: x.id, view: params.get('view') })}>
              <td><span className="row gap nowrap"><i className="dot" style={{ background: x.colour }} /><strong>{x.name}</strong>{x.wrapper === 'isa' && <span className="tag">ISA</span>}</span>
                <span className="muted small">{x.synced ? 'From Trading 212' : x.valueDate ? `Value from ${shortDate(x.valueDate)}` : 'Value not set yet'}</span></td>
              <td className="num"><Money value={x.value} /></td>
              <td className="num hide-sm"><Money value={x.putIn} /></td>
              <td className={`num ${tone(x.growth)}`}><Money value={x.growth} sign /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function TradingAccount({ accountId, onSynced }: { accountId: number; onSynced: () => void }) {
  const { meta } = useApp();
  const { data, reload: reloadOwn } = useData(() => api.get<Portfolio>(`/api/investing?account=${accountId}`), [accountId]);
  const reload = () => { reloadOwn(); onSynced(); };
  const t212 = useT212(reload);
  const [open, setOpen] = useState<string | null>(null);
  const { params } = useRoute();
  const raw = params.get('view');
  const tab: 'holdings' | 'returns' | 'isa' = raw === 'isa' ? 'isa' : raw === 'returns' || raw === 'performance' ? 'returns' : 'holdings';

  if (!data) return <div className="skeleton" style={{ height: 120 }} />;
  if (!data.account) return null;
  const s = data.summary;
  const syncing = !!t212.status?.running;
  const upPct = s.netDeposited > 0 ? s.gainOnDeposits / s.netDeposited : null;
  const notes: string[] = [];
  if (s.cash.free != null && s.cash.free >= 2500) notes.push(`${money(s.cash.free)} is waiting to be invested.`);
  if (data.pending.length) notes.push(`${data.pending.length} order${data.pending.length === 1 ? ' is' : 's are'} waiting to fill.`);

  return (
    <>
      <div className="inv-head">
        <div>
          <h2 className="inv-title">{data.account.name}</h2>
          <span className="muted small">
            {syncing ? `Syncing ${t212.status?.step?.toLowerCase() ?? ''}…` : data.account.lastSyncedAt ? `Updated ${timeAgo(data.account.lastSyncedAt)}` : 'Not synced yet'}
            {s.firstDeposit && ` · investing since ${shortDate(s.firstDeposit)}`}
          </span>
        </div>
        {data.account.synced && (
          <button className="btn" onClick={() => t212.sync()} disabled={syncing || !meta.trading212.configured}>
            <Icon name="refresh" size={16} /> {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        )}
      </div>

      <div className="stats">
        <Stat label="Value" value={<Money value={s.value} />} sub={s.cash.total ? `including ${money(s.cash.total)} cash` : 'all invested'} />
        <Stat label="Money put in" value={<Money value={s.netDeposited} />}
          sub={s.withdrawn ? `${money(s.deposited)} in, ${money(s.withdrawn)} taken out` : `from ${s.contributionSource === 'trading212' ? 'Trading 212' : 'your bank transfers'}`} />
        <Stat label="Up or down" value={<Money value={s.gainOnDeposits} sign />} tone={s.gainOnDeposits >= 0 ? 'good' : 'bad'}
          sub={upPct != null ? `${signedPct(upPct)} on what you put in` : 'value against money put in'} />
      </div>
      {notes.length > 0 && <p className="inv-note"><Icon name="info" size={14} /> {notes.join(' ')}</p>}

      <div className="row gap">
        <Segmented value={tab} onChange={(v) => setParams('/investing', { account: params.get('account'), view: v === 'holdings' ? null : v })}
          options={[{ value: 'holdings', label: 'Holdings' }, { value: 'returns', label: 'Returns' }, { value: 'isa', label: 'ISA allowance' }]} />
      </div>
      {tab === 'returns' && <Returns onOpen={setOpen} />}
      {tab === 'isa' && <IsaAllowance />}
      {tab === 'holdings' && (data.holdings.length === 0 ? (
        <Card><Empty icon="trending-up" title="No holdings yet">{data.account.synced ? 'Sync with Trading 212 to pull in your holdings.' : 'This account isn’t synced with Trading 212. Turn syncing on under Accounts to see holdings.'}</Empty></Card>
      ) : (
        <>
          <Card title="Value over time">
            {data.history.length >= 2 ? (
              <>
                <span className="legend"><i className="lg-income" />Value {data.history.some((h) => h.contributed != null) && <><i className="lg-contrib" />Money put in</>}</span>
                <ValueLine points={data.history.map((h) => ({ ...h, contributed: h.contributed ?? h.value }))} height={190} />
              </>
            ) : <p className="muted">Coil saves the value once a day when it syncs, so this chart fills in over the coming days.</p>}
          </Card>
          <HoldingsTable holdings={data.holdings} onOpen={setOpen} />
          {data.pies.length > 0 && <PiesCard pies={data.pies} onOpen={setOpen} />}
          <Card title="Recent activity" pad={false}>
            <PagedActivity items={data.activity} render={(a, i) => (
              <li key={i}>
                <span className={`act-icon act-${a.kind}`}><Icon name={ACT_ICON[a.kind] ?? 'transfer'} size={15} /></span>
                <div className="grow"><span>{a.title}</span><span className="muted small">{shortDate(a.date)}{a.detail ? ` · ${a.detail}` : ''}</span></div>
                {a.amount != null && <span className={a.kind === 'deposit' || a.kind === 'dividend' || a.kind === 'interest' ? 'tone-good' : ''}>{money(Math.abs(a.amount))}</span>}
              </li>
            )} />
          </Card>
        </>
      ))}
      {open && <HoldingModal ticker={open} onClose={() => setOpen(null)} />}
    </>
  );
}

const ACT_ICON: Record<string, string> = { buy: 'plus', autoinvest: 'repeat', sell: 'cash', deposit: 'download', withdrawal: 'upload', interest: 'percentage', dividend: 'gift', fee: 'alert', transfer: 'transfer' };

/** Biggest first: what it is, what it's worth, how it's done, and its share. Click for shares, prices and orders. */
function HoldingsTable({ holdings, onOpen }: { holdings: Holding[]; onOpen: (t: string) => void }) {
  const sorted = useMemo(() => [...holdings].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)), [holdings]);
  const { rows, pager } = usePaged(sorted, 10, String(sorted.length));
  return (
    <Card title="Holdings" pad={false} action={<span className="muted small">Click one for its shares, prices and orders</span>}>
      <div className="table-wrap">
        <table className="hold-table">
          <thead><tr><th>Holding</th><th className="num">Value</th><th className="num">Return</th><th className="hide-sm">Share</th></tr></thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.ticker} {...clickableRow(() => onOpen(h.ticker), `Open ${h.name}`)}>
                <td>
                  <div className="hold-name">
                    <span className="ticker-badge">{h.symbol.slice(0, 5)}</span>
                    <div className="stack" style={{ gap: 1, minWidth: 0 }}>
                      <strong className="ellipsis" title={h.name}>{h.name}</strong>
                      <span className="muted small">{h.pies.length ? h.pies.map((p) => p.name).join(', ') : h.type}{h.free && ' · free shares'}</span>
                    </div>
                  </div>
                </td>
                <td className="num"><strong>{h.value != null ? money(h.value) : '–'}</strong></td>
                <td className={`num ${tone(h.pl)}`}>{h.pl != null ? money(h.pl, { sign: true }) : '–'}<div className="small">{h.free ? 'free' : signedPct(h.plPct)}</div></td>
                <td className="hide-sm"><span className="share-line inv-share"><span style={{ width: `${Math.max(1, Math.round((h.weight ?? 0) * 100))}%`, background: 'var(--nw-investments)' }} /></span><span className="muted small">{pct(h.weight ?? 0, (h.weight ?? 0) < 0.1 ? 1 : 0)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
      <p className="muted small hold-foot">Returns are in pounds and include currency moves.</p>
    </Card>
  );
}

/** One row per pie; open one to see each holding against its target. */
function PiesCard({ pies, onOpen }: { pies: Pie[]; onOpen: (t: string) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <Card title="Pies" pad={false}>
      <div className="table-wrap">
        <table className="report-table pie-rows">
          <thead><tr><th>Pie</th><th className="num">Value</th><th className="num">Return</th><th className="hide-sm">Goal</th></tr></thead>
          <tbody>
            {pies.map((p) => {
              const off = p.holdings.filter((h) => h.drift != null && Math.abs(h.drift) >= 0.02).length;
              const isOpen = shown === p.id;
              return (
                <React.Fragment key={p.id}>
                  <tr className="clickable" aria-expanded={isOpen} {...clickableRow(() => setShown(isOpen ? null : p.id), `${isOpen ? 'Close' : 'Open'} ${p.name}`)}>
                    <td><span className="row gap nowrap"><Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} /><strong>{p.name}</strong></span>
                      <span className="muted small">{p.holdings.length} holding{p.holdings.length === 1 ? '' : 's'}{off ? ` · ${off} off target` : ''}{p.cash && p.cash >= 100 ? ` · ${money(p.cash)} cash waiting` : ''}</span></td>
                    <td className="num"><strong>{money(p.value ?? 0)}</strong></td>
                    <td className={`num ${tone(p.result)}`}>{money(p.result ?? 0, { sign: true })}<div className="small">{signedPct(p.resultPct)}</div></td>
                    <td className="hide-sm">{p.goal ? <><span className="share-line inv-share"><span style={{ width: `${Math.min(100, Math.round((p.goalPct ?? 0) * 100))}%`, background: 'var(--accent)' }} /></span><span className="muted small">{pct(p.goalPct ?? 0)} of {money(p.goal, { whole: true })}</span></> : <span className="muted small">No goal</span>}</td>
                  </tr>
                  {isOpen && (
                    <tr className="pie-detail"><td colSpan={4}>
                      {p.holdings.length === 0 ? <p className="muted small">Sync again to see what's in this pie.</p> : (
                        <table className="pie-table">
                          <thead><tr><th>Holding</th><th className="num">Target</th><th className="num">Now</th></tr></thead>
                          <tbody>
                            {p.holdings.map((h) => (
                              <tr key={h.ticker} {...clickableRow(() => onOpen(h.ticker), `Open ${h.name}`)}>
                                <td title={h.name}><span className="ticker-badge sm">{h.symbol.slice(0, 5)}</span> <span className="ellipsis">{h.name}</span></td>
                                <td className="num muted">{h.target != null ? pct(h.target) : '–'}</td>
                                <td className="num">{h.current != null ? pct(h.current) : '–'}{h.drift != null && Math.abs(h.drift) >= 0.02 && <span className="tone-warn small"> {h.drift > 0 ? 'over' : 'under'}</span>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {off > 0 && <p className="muted small">Over or under means more than 2 points from its target. Trading 212 rebalances when you invest or tap Rebalance.</p>}
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

interface HoldingDetail {
  holding: Holding | null; name: string;
  orders: { id: string; side: string; type: string; status: string; quantity: number | null; price: number | null; currency: string | null; amount: number | null; taxes: number | null; realised: number | null; via: string | null; date: string }[];
  dividends: { date: string; amount: number; quantity: number | null; perShare: number | null }[];
  totals: { bought: number; sold: number; fees: number; realised: number; buys: number; autoinvest: number };
}

function HoldingModal({ ticker, onClose }: { ticker: string; onClose: () => void }) {
  const { data, error } = useData(() => api.get<HoldingDetail>(`/api/investing/holding/${encodeURIComponent(ticker)}`), [ticker]);
  const h = data?.holding;
  const [show, setShow] = useState(15);
  return (
    <Modal title={data?.name ?? 'Holding'} onClose={onClose} wide>
      {error && <p className="form-error">{error}</p>}
      {!data ? <div className="skeleton" style={{ height: 160 }} /> : (
        <div className="form">
          {h && (
            <div className="stats stats-3">
              <Stat label="Value" value={<Money value={h.value ?? 0} />} sub={`${shares(h.quantity)} shares at ${price(h.currentPrice, h.currency)}`} />
              <Stat label="Return" value={<Money value={h.pl ?? 0} sign />} tone={(h.pl ?? 0) >= 0 ? 'good' : 'bad'} sub={h.free ? 'received free' : `${signedPct(h.plPct)} · average ${price(h.averagePrice, h.currency)}`} />
              <Stat label="Of your holdings" value={pct(h.weight ?? 0, 1)} sub={h.pies.length ? `in ${h.pies.map((p) => p.name).join(', ')}` : h.type} />
            </div>
          )}
          {h?.fxImpact ? <p className="muted small">Currency moves account for {money(h.fxImpact, { sign: true })} of the return, because this is priced in {h.currency === 'USD' ? 'US dollars' : h.currency}.</p> : null}
          <div className="cash-split small">
            <div><span className="muted">Bought</span><strong>{money(data.totals.bought)}</strong></div>
            <div><span className="muted">Sold</span><strong>{money(data.totals.sold)}</strong></div>
            {data.totals.realised !== 0 && <div><span className="muted">Realised on sales</span><strong className={tone(data.totals.realised)}>{money(data.totals.realised, { sign: true })}</strong></div>}
            {data.totals.fees > 0 && <div><span className="muted">Fees and stamp duty</span><strong>{money(data.totals.fees)}</strong></div>}
            {data.dividends.length > 0 && <div><span className="muted">Dividends</span><strong className="tone-good">{money(data.dividends.reduce((n, d) => n + d.amount, 0))}</strong></div>}
          </div>
          <div>
            <h4 className="sub-head">Orders <span className="muted small">{data.orders.length}{data.totals.autoinvest ? `, ${data.totals.autoinvest} from auto-invest` : ''}</span></h4>
            <table className="stmt-table">
              <thead><tr><th>Date</th><th>Order</th><th className="num">Shares</th><th className="num">Price</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {data.orders.slice(0, show).map((o) => (
                  <tr key={o.id}>
                    <td>{shortDate(o.date)}</td>
                    <td>{o.side === 'SELL' ? 'Sell' : 'Buy'}{o.status !== 'FILLED' ? <span className="tag">{o.status.toLowerCase()}</span> : o.via === 'AUTOINVEST' ? <span className="muted small"> · auto</span> : ''}</td>
                    <td className="num">{o.quantity != null ? shares(o.quantity) : '–'}</td>
                    <td className="num">{price(o.price, o.currency)}</td>
                    <td className="num">{o.amount != null ? money(Math.abs(o.amount)) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.orders.length > show && <button className="link-btn" onClick={() => setShow(show + 50)}>Show more</button>}
          </div>
          {data.dividends.length > 0 && (
            <div>
              <h4 className="sub-head">Dividends</h4>
              <table className="stmt-table">
                <thead><tr><th>Paid</th><th className="num">Shares</th><th className="num">Amount</th></tr></thead>
                <tbody>{data.dividends.map((d, i) => <tr key={i}><td>{shortDate(d.date)}</td><td className="num">{d.quantity != null ? shares(d.quantity) : '–'}</td><td className="num tone-good">{money(d.amount)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <button className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => { onClose(); navigate('/accounts'); }}>Open the account</button>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Returns: one sentence, where the money came from, and which pies made it.

interface Perf {
  available: boolean; reason?: string;
  account: string; asOf: string; since: string; days: number;
  value: number; deposited: number; withdrawn: number; netIn: number; gain: number;
  annual: number | null; annualReliable: boolean; periodReturn: number | null; simpleReturn: number | null;
  breakdown: { parts: { key: string; label: string; value: number }[]; fees: number; other: number; total: number };
  costs: { fees: number; orderFees: number; cashFees: number; bought: number; pctOfBought: number | null; fxOnHoldings: number };
  holdings: { ticker: string; symbol: string; name: string; open: boolean; value: number; unrealised: number; realised: number; dividends: number; fees: number; fx: number; bought: number; pie: string | null; total: number; totalPct: number | null }[];
  pies: { name: string; total: number; value: number; bought: number; count: number; pct: number | null }[];
}

function Returns({ onOpen }: { onOpen: (t: string) => void }) {
  const { data } = useData<Perf>(() => api.get('/api/investing/performance'), []);
  const [shown, setShown] = useState<string | null>(null);
  if (!data) return <div className="loading" />;
  if (!data.available) return <Card><Empty icon="trending-up" title="Not available yet">{data.reason}</Empty></Card>;
  const months = Math.max(1, Math.round(data.days / 30.4));
  const parts = [...data.breakdown.parts.filter((p) => p.value !== 0 || p.key === 'unrealised'), ...(Math.abs(data.breakdown.other) >= 50 ? [{ key: 'other', label: 'Currency on cash and rounding', value: data.breakdown.other }] : [])];
  const maxAbs = Math.max(1, ...parts.map((p) => Math.abs(p.value)));
  const maxPie = Math.max(1, ...data.pies.map((p) => Math.abs(p.total)));
  const groupOf = (h: Perf['holdings'][number]) => h.pie ?? (h.open ? 'Not in a pie' : 'Sold');
  // Biggest contribution first.
  const pies = [...data.pies].sort((a, b) => b.total - a.total);
  return (
    <div className="stack">
      <p className="report-lede">
        {data.periodReturn != null ? <>Your investments are <strong className={data.periodReturn >= 0 ? 'tone-good' : 'tone-bad'}>{data.periodReturn >= 0 ? 'up' : 'down'} {pct(Math.abs(data.periodReturn), 1)}</strong> since {shortDate(data.since)} ({months} month{months === 1 ? '' : 's'})</> : <>Since {shortDate(data.since)}</>}
        {data.annual != null && <>, about <strong>{signedPct(data.annual)} a year</strong>{data.annualReliable ? '' : ' (rough, as it’s under a year)'}</>}.
        {' '}This counts how long each pound has been invested, so money added recently doesn't skew it.
        {data.costs.fees > 0 && <> Fees and stamp duty came to {money(data.costs.fees)}{data.costs.pctOfBought != null ? `, ${pct(data.costs.pctOfBought, 2)} of what you bought` : ''}.</>}
      </p>
      <Card title="Where it came from">
        <ul className="perf-parts">
          {parts.map((p) => (
            <li key={p.key}>
              <span className="grow">{p.label}</span>
              <span className="perf-bar"><span className={p.value >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(p.value) / maxAbs) * 100}%` }} /></span>
              <strong className={tone(p.value)}>{money(p.value, { sign: true })}</strong>
            </li>
          ))}
        </ul>
        {data.costs.fxOnHoldings !== 0 && <p className="muted small">Currency moves are {money(data.costs.fxOnHoldings, { sign: true })} of your overseas shares' return.</p>}
      </Card>
      <Card title="What made the return" pad={false} action={<span className="muted small">Open a pie to see its holdings</span>}>
        <div className="table-wrap">
          <table className="report-table pie-rows">
            <thead><tr><th>Pie</th><th className="hide-sm">Return</th><th className="num">£</th><th className="num">%</th></tr></thead>
            <tbody>
              {pies.map((p) => {
                const isOpen = shown === p.name;
                const hs = data.holdings.filter((h) => groupOf(h) === p.name).sort((a, b) => b.total - a.total);
                return (
                  <React.Fragment key={p.name}>
                    <tr className="clickable" aria-expanded={isOpen} {...clickableRow(() => setShown(isOpen ? null : p.name), `${isOpen ? 'Close' : 'Open'} ${p.name}`)}>
                      <td><span className="row gap nowrap"><Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} /><strong>{p.name}</strong></span><span className="muted small">{p.count} holding{p.count === 1 ? '' : 's'} · {money(p.bought)} bought</span></td>
                      <td className="hide-sm"><span className="perf-bar"><span className={p.total >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(p.total) / maxPie) * 100}%` }} /></span></td>
                      <td className={`num ${tone(p.total)}`}>{money(p.total, { sign: true })}</td>
                      <td className={`num ${tone(p.total)}`}>{p.pct != null ? signedPct(p.pct) : '–'}</td>
                    </tr>
                    {isOpen && hs.map((h) => (
                      <tr key={h.ticker} className="clickable sub-row" {...clickableRow(() => onOpen(h.ticker), `Open ${h.name}`)}>
                        <td><span className="row gap nowrap"><span className="ticker-badge sm">{h.symbol.slice(0, 5)}</span><span className="ellipsis" title={h.name}>{h.name}</span></span>
                          {(() => { const bits = [h.open && h.unrealised ? `${money(h.unrealised, { sign: true })} on what you own` : null, h.realised ? `${money(h.realised, { sign: true })} on sales` : null, h.dividends ? `${money(h.dividends)} dividends` : null].filter(Boolean); return bits.length > 1 ? <span className="muted small">{bits.join(' · ')}</span> : null; })()}</td>
                        <td className="hide-sm" />
                        <td className={`num ${tone(h.total)}`}>{money(h.total, { sign: true })}</td>
                        <td className={`num ${tone(h.total)}`}>{h.totalPct != null ? signedPct(h.totalPct) : 'free'}</td>
                      </tr>
                    ))}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted small hold-foot">Return is what each has made or lost: on what you still own, on sales, and dividends. % is against what you paid.</p>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ISA allowance (7.4)

interface Isa {
  taxYear: string; start: string; end: string; allowance: number; used: number; remaining: number; over: number;
  paidIn: number; withdrawn: number; replaced: number; replaceable: number; daysLeft: number; monthsLeft: number; perMonthToFill: number;
  source: 'trading212' | 'bank'; notThisYear: number;
  accounts: { id: number; name: string; institution: string | null; source: 'trading212' | 'bank'; flexible: boolean; paidIn: number; withdrawn: number; used: number; replaceable: number; notThisYear: number }[];
  matching: null | {
    matched: { date: string; bankDate: string; amount: number; type: string; from: string | null; fromSavings: boolean; lagDays: number }[];
    t212Only: { date: string; amount: number; type: string; note: string; reference: string; earlierYear: boolean }[];
    bankOnly: { date: string; amount: number; from: string | null; description: string; note: string }[];
    fromSavings: number; fromPay: number; bySource: { account: string; amount: number; savings: boolean }[];
  };
}

function IsaAllowance() {
  const { data, reload } = useData<Isa>(() => api.get('/api/isa/details'), []);
  const [how, setHow] = useState(false);
  const setEarlier = async (reference: string, on: boolean) => { await api.post('/api/isa/earlier-year', { reference, on }); reload(); };
  const setFlexible = async (accountId: number, on: boolean) => { await api.put('/api/isa/flexible', { accountId, on }); reload(); };
  if (!data) return <div className="loading" />;
  const m = data.matching;
  const share = Math.min(1, data.used / data.allowance);
  return (
    <div className="stack">
      <Card title={`Tax year ${data.taxYear}`} action={<span className="muted small">{shortDate(data.start)} – {shortDate(data.end)} · {data.daysLeft} days left</span>}>
        <div className="isa-head">
          <div><span className="muted small">Allowance used</span><strong>{money(data.used)}</strong></div>
          <div className="right"><span className="muted small">Left to use</span><strong className={data.over ? 'tone-bad' : 'tone-good'}>{money(data.remaining)}</strong></div>
        </div>
        <div className="progress isa-progress"><span style={{ width: `${share * 100}%`, background: data.over ? 'var(--bad)' : 'var(--accent)' }} /></div>
        <div className="row small muted"><span>£0</span><span className="spacer" /><span>{money(data.allowance, { compact: true })}</span></div>
        {data.over > 0 && <p className="tone-bad small">You've paid in {money(data.over)} more than the allowance. Contact your ISA provider about the excess.</p>}
        <ul className="isa-facts">
          {data.remaining > 0 && <li><span className="grow">To use it all, a month from now on</span><strong>{money(data.perMonthToFill)}</strong></li>}
          {data.notThisYear > 0 && <li><span className="grow">Transferred in from other ISAs (doesn't use allowance)</span><strong>{money(data.notThisYear)}</strong></li>}
          {data.withdrawn > 0 && <li><span className="grow">Taken out, then {money(data.replaced)} put back</span><strong>{money(data.withdrawn)}</strong></li>}
          {data.replaceable > 0 && <li className="tone-good"><span className="grow">Can still put back without using allowance</span><strong>{money(data.replaceable)}</strong></li>}
          {data.accounts.map((x) => (
            <li key={x.id}>
              <span className="grow">{x.name}
                <label className="check isa-flex" title="In a flexible ISA, money taken out can go back in before 5 April without using allowance. Ask your provider if you're not sure.">
                  <input type="checkbox" checked={x.flexible} onChange={(e) => setFlexible(x.id, e.target.checked)} /> Flexible ISA
                </label>
              </span>
              {data.accounts.length > 1 && <strong>{money(x.used)}</strong>}
            </li>
          ))}
        </ul>
        <button className="link-btn small" aria-expanded={how} onClick={() => setHow(!how)}>{how ? 'Hide how the allowance works' : 'How the allowance works'}</button>
        {how && <>
          <p className="muted small">The allowance is shared by all your ISAs. In a flexible ISA, money you take out can go back in before 5 April without using allowance, and deposits after a withdrawal count as putting it back first. In one that isn't flexible, every deposit uses allowance. Growth and dividends never do. Using one entry you update as you pay in? Start a new one from 6 April, so next year's money counts in next year.</p>
          <p className="muted small">From 6 April 2027 the overall allowance stays £20,000, but under-65s can put at most £12,000 of it into Cash ISAs. Stocks & Shares ISAs aren't affected.</p>
        </>}
      </Card>
      {m && <Deposits m={m} setEarlier={setEarlier} />}
    </div>
  );
}

/** Where this year's deposits came from, and each one matched to its bank transfer. */
function Deposits({ m, setEarlier }: { m: NonNullable<Isa['matching']>; setEarlier: (reference: string, on: boolean) => void }) {
  const { rows, pager } = usePaged(m.matched, 8, String(m.matched.length));
  const unmatched = m.t212Only.length + m.bankOnly.length;
  return (
    <Card title="Deposits this tax year" pad={false} action={<span className="muted small">{m.matched.length} matched to your bank</span>}>
      <div className="pad isa-sources">
        <p className="small">
          From {m.bySource.map((s, i) => <React.Fragment key={s.account}>{i > 0 && (i === m.bySource.length - 1 ? ' and ' : ', ')}<strong>{s.account}</strong> {money(s.amount)}{s.savings && ' (moved from savings, not newly saved)'}</React.Fragment>)}.
        </p>
        {unmatched === 0 ? <p className="small tone-good"><Icon name="check" size={14} /> Every deposit matches a bank transfer.</p> : (
          <div className="sub-list">
            <span className="muted small">Only on one side</span>
            {m.t212Only.map((x, i) => (
              <div key={`t${i}`} className="row small gap wrap"><span className="nowrap">{shortDate(x.date)}</span><span className="grow muted">Trading 212 only: {x.note}</span><strong>{money(x.amount, { sign: true })}</strong>
                {x.type === 'TRANSFER' && x.amount > 0 && (
                  <label className="check earlier-year" title="Money paid into another ISA in earlier tax years doesn't use this year's allowance. It still counts as money put in.">
                    <input type="checkbox" checked={x.earlierYear} onChange={(e) => setEarlier(x.reference, e.target.checked)} /> From earlier years
                  </label>
                )}
              </div>
            ))}
            {m.bankOnly.map((x, i) => <div key={`b${i}`} className="row small gap"><span className="nowrap">{shortDate(x.date)}</span><span className="grow muted">Bank only ({x.from ?? '?'}): {x.note}</span><strong>{money(x.amount, { sign: true })}</strong></div>)}
          </div>
        )}
      </div>
      {m.matched.length > 0 && <>
        <div className="table-wrap">
          <table className="report-table">
            <thead><tr><th>Date</th><th>From</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={i}>
                  <td className="nowrap">{shortDate(x.date)}{x.amount < 0 && <span className="tag">withdrawal</span>}{x.lagDays !== 0 && <span className="muted small"> · bank {Math.abs(x.lagDays)} day{Math.abs(x.lagDays) === 1 ? '' : 's'} {x.lagDays < 0 ? 'later' : 'earlier'}</span>}</td>
                  <td><span className="ellipsis" title={x.from ?? undefined}>{x.from ?? '–'}</span>{x.fromSavings && <span className="tag">from savings</span>}</td>
                  <td className="num">{money(x.amount, { sign: x.amount < 0 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pager}
      </>}
    </Card>
  );
}

/** Recent activity, eight at a time. */
function PagedActivity({ items, render }: { items: any[]; render: (a: any, i: number) => React.ReactNode }) {
  const { rows, pager } = usePaged(items, 8, String(items.length));
  if (items.length === 0) return <ul className="activity"><li className="muted">Nothing yet.</li></ul>;
  return <><ul className="activity">{rows.map((a, i) => render(a, i))}</ul>{pager}</>;
}

// ---------------------------------------------------------------------------
// Accounts Coil can't read (Moneybox, say): you keep their value and the money you put in.

interface PutInEntry { id: number; date: string; amount: number; outside: boolean; from: string | null; note: string | null; notThisYear: boolean }

function ManualAccount({ a, onChange }: { a: InvAccount; onChange: () => void }) {
  const { params } = useRoute();
  const { toast, refresh } = useApp();
  const { data, reload } = useData(() => api.get<{ entries: PutInEntry[]; openingChoice: InvAccount['openingChoice'] }>(`/api/accounts/${a.id}/put-in`), [a.id]);
  const [valuing, setValuing] = useState(false);
  const [editing, setEditing] = useState<PutInEntry | 'new' | null>(null);
  const tab = params.get('view') === 'isa' && a.wrapper === 'isa' ? 'isa' : 'putin';
  const changed = () => { reload(); onChange(); refresh(); };
  async function openingIs(value: boolean) {
    try {
      await api.post(`/api/accounts/${a.id}/${value ? 'opening-is-value' : 'opening-is-put-in'}`, {});
      toast(value ? `${money(choice!.amount)} kept as its value` : `${money(choice!.amount)} recorded as money put in`);
      changed();
    } catch (e: any) { toast(e.message, 'error'); }
  }
  const choice = data?.openingChoice ?? a.openingChoice;
  return (
    <>
      <div className="inv-head">
        <div>
          <h2 className="inv-title">{a.name}</h2>
          <span className="muted small">{a.institution ? `${a.institution} · ` : ''}{a.valueDate ? `Value from ${shortDate(a.valueDate)}` : 'Value not set yet'} · you keep this one up to date</span>
        </div>
        <button className="btn" onClick={() => setValuing(true)}><Icon name="refresh" size={16} /> Update value</button>
      </div>

      {choice && (
        <div className="hint-box" role="note">
          <Icon name="info" size={16} />
          <span>
            <strong>Is {money(choice.amount)} what it's worth, or the money you've put in?</strong> You entered it as the balance on {shortDate(choice.date)}. If it's the value (including any growth), Coil keeps it as the value and you record what you put in below.
            <span className="row gap" style={{ marginTop: 8 }}>
              <button className="btn btn-sm btn-primary" onClick={() => openingIs(true)}>It's the value</button>
              <button className="btn btn-sm" onClick={() => openingIs(false)}>It's money I put in</button>
            </span>
          </span>
        </div>
      )}

      <div className="stats">
        <Stat label="Value" value={<Money value={a.value} />} sub={a.valueDate ? `on ${shortDate(a.valueDate)}` : 'Update it when you check the app'} />
        <Stat label="Money put in" value={<Money value={a.putIn} />} sub={data ? `${data.entries.length} payment${data.entries.length === 1 ? '' : 's'} recorded` : undefined} />
        <Stat label="Up or down" value={<Money value={a.growth} sign />} tone={a.growth >= 0 ? 'good' : 'bad'} sub="value vs money put in" />
      </div>

      {a.wrapper === 'isa' && (
        <div className="row gap">
          <Segmented value={tab} onChange={(v) => setParams('/investing', { account: a.id, view: v === 'isa' ? 'isa' : null })}
            options={[{ value: 'putin', label: 'Money put in' }, { value: 'isa', label: 'ISA allowance' }]} />
        </div>
      )}
      {tab === 'isa' ? <IsaAllowance /> : (
        <Card title="Money put in" action={!choice ? <button className="btn btn-sm btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={15} /> Add money put in</button> : undefined} pad={false}>
          {!data ? <div className="loading" /> : data.entries.length === 0 ? (
            <div className="pad"><Empty icon="trending-up" title="Nothing recorded yet">Add what you've paid in, with the date. One entry you update as you pay in more is fine within a tax year; start a new one from 6 April.</Empty></div>
          ) : <PutInList entries={data.entries} isa={a.wrapper === 'isa'} onEdit={setEditing} />}
        </Card>
      )}

      {valuing && <ValueForm a={a} onClose={() => setValuing(false)} onDone={changed} />}
      {editing && <PutInForm a={a} entry={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={changed} />}
    </>
  );
}

/** 6 April to 5 April: 2026-05-10 → "2026/27". */
const taxYearOf = (d: string) => { const y = Number(d.slice(0, 4)); const s = d >= `${y}-04-06` ? y : y - 1; return `${s}/${String(s + 1).slice(2)}`; };

function PutInList({ entries, isa, onEdit }: { entries: PutInEntry[]; isa: boolean; onEdit: (e: PutInEntry) => void }) {
  const { rows, pager } = usePaged(entries, 10, String(entries.length));
  return (
    <>
      <table className="report-table">
        <thead><tr><th>Date</th><th>From</th>{isa && <th className="hide-sm">Allowance</th>}<th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id} className="clickable" {...clickableRow(() => onEdit(e), `Edit ${shortDate(e.date)} ${money(Math.abs(e.amount))}`)}>
              <td className="nowrap">{shortDate(e.date)}</td>
              <td>{e.outside ? 'Outside Coil' : e.from ?? '–'}{e.note && <span className="muted small"> · {e.note}</span>}</td>
              {isa && <td className="hide-sm small">{e.amount < 0 ? <span className="muted">Taken out</span> : e.notThisYear ? <span className="muted">Not this year's (transferred in)</span> : <span>{taxYearOf(e.date)} allowance</span>}</td>}
              <td className={`num ${e.amount < 0 ? 'tone-bad' : ''}`}><Money value={e.amount} sign={e.amount < 0} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager}
    </>
  );
}

function PutInForm({ a, entry, onClose, onDone }: { a: InvAccount; entry: PutInEntry | null; onClose: () => void; onDone: () => void }) {
  const { meta, accounts, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const [amount, setAmount] = useState(entry ? penceToInput(Math.abs(entry.amount)) : '');
  const [date, setDate] = useState(entry?.date ?? meta.today);
  const [from, setFrom] = useState<number | null>(null);
  const [note, setNote] = useState(entry?.note ?? '');
  const [notThisYear, setNotThisYear] = useState(entry?.notThisYear ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fixedTransfer = !!entry && !entry.outside;
  const sources = accounts.filter((x: any) => !x.archived && x.id !== a.id && ['current', 'savings', 'pot', 'cash', 'investment'].includes(x.type));
  async function save() {
    const pence = fixedTransfer ? Math.abs(entry!.amount) : parseAmount(amount);
    if (!pence || pence <= 0) return setError('Enter how much you put in');
    setBusy(true); setError(null);
    try {
      const body = { date: fixedTransfer ? entry!.date : date, amount: pence, fromAccountId: from, note: note.trim() || null, notThisYear };
      if (entry) await api.put(`/api/accounts/${a.id}/put-in/${entry.id}`, body);
      else await api.post(`/api/accounts/${a.id}/put-in`, body);
      toast(entry ? 'Saved' : `${money(pence)} recorded`);
      onDone(); onClose();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!entry || !(await confirm(`Delete this ${money(entry.amount)} payment? Money put in goes down by that much.`, { label: 'Delete' }))) return;
    try { await api.del(`/api/accounts/${a.id}/put-in/${entry.id}`); toast('Deleted'); onDone(); onClose(); } catch (e: any) { toast(e.message, 'error'); }
  }
  return (
    <Modal title={entry ? 'Money put in' : `Add money put in: ${a.name}`} onClose={onClose}
      footer={<>
        {entry?.outside && <button type="button" className="btn btn-ghost-danger" onClick={remove}><Icon name="trash" size={16} /> Delete</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{entry ? 'Save' : 'Add it'}</button>
      </>}>
      {confirmNode}
      <div className="form">
        {fixedTransfer ? (
          <p className="muted">{money(entry!.amount)} from {entry!.from} on {shortDate(entry!.date)}. It's a transfer on your statement: change it on Transactions.</p>
        ) : (
          <>
            <div className="grid-2">
              <Field label="Amount" hint={entry ? 'Paying in more? Update the total here, within the same tax year.' : undefined}>
                <div className="amount-field"><span>£</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoFocus /></div>
              </Field>
              <Field label="Date"><input type="date" value={date} max={meta.today} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
            </div>
            {!entry && (
              <Field label="Where it came from" hint="Choose one of your accounts if the transfer is on its statement; otherwise outside Coil.">
                <select value={from ?? ''} onChange={(e) => setFrom(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">Outside Coil (not from an account here)</option>
                  {sources.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. Monthly saves, 2026/27" /></Field>
          </>
        )}
        {a.wrapper === 'isa' && (
          <label className="check">
            <input type="checkbox" checked={notThisYear} onChange={(e) => setNotThisYear(e.target.checked)} />
            <span>Doesn't use this year's allowance<br /><span className="muted small">Money transferred in from another ISA. Money paid in during an earlier tax year doesn't need this: its date already puts it in that year.</span></span>
          </label>
        )}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}

function ValueForm({ a, onClose, onDone }: { a: InvAccount; onClose: () => void; onDone: () => void }) {
  const { meta, toast } = useApp();
  const [value, setValue] = useState(penceToInput(a.value));
  const [date, setDate] = useState(meta.today);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const pence = parseAmount(value);
    if (pence == null || pence < 0) return setError('Enter what it’s worth');
    try { await api.post(`/api/accounts/${a.id}/valuations`, { date, value: pence }); toast('Value updated'); onDone(); onClose(); }
    catch (e: any) { setError(e.message); }
  }
  return (
    <Modal title={`What's ${a.name} worth?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Save value</button></>}>
      <div className="form">
        <p className="muted">The total in the {a.institution ?? 'provider\'s'} app, including any growth. Each value you save is kept, so you can see how it's doing over time.</p>
        <div className="grid-2">
          <Field label="Value"><div className="amount-field"><span>£</span><input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus /></div></Field>
          <Field label="As of"><input type="date" value={date} max={meta.today} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
        </div>
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}
