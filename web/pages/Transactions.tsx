import React, { useEffect, useMemo, useState } from 'react';
import { api, qs, type Transaction } from '../api.ts';
import { amountsHidden, dayLabel, money, monthLabel, shortDate, niceName } from '../format.ts';
import { AccountSelect, Bubble, CategorySelect, Empty, LoadError, Money, amountClass, useApp, useConfirm, Badge, Progress, MenuButton } from '../components/ui.tsx';
import { TransactionForm } from '../components/TransactionForm.tsx';
import { Icon } from '../components/Icon.tsx';
import { setParams } from '../router.ts';

const PAGE_SIZES = [25, 50, 100, 0] as const; // 0 = all
const PAGE_SIZE_KEY = 'finance.pageSize';
type MonthTotals = { month: string; count: number; in: number; out: number; saved: number };
/** One page of the list, with the totals for everything the filters match. */
type TxList = {
  items: Transaction[]; total: number; totals: { in: number; out: number; moved: number };
  byCategory: { categoryId: number | null; name: string; colour: string; amount: number }[]; byMonth: MonthTotals[];
};
const NO_TRANSACTIONS: TxList = { items: [], total: 0, totals: { in: 0, out: 0, moved: 0 }, byCategory: [], byMonth: [] };

function readPageSize(): number {
  try { const raw = localStorage.getItem(PAGE_SIZE_KEY); const v = raw === null ? 50 : Number(raw); return (PAGE_SIZES as readonly number[]).includes(v) ? v : 50; } catch { return 50; }
}

export function Transactions({ params }: { params: URLSearchParams }) {
  const { meta, version, toast, refresh, categories } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const f = {
    // Opens on the current month; 'all' shows every month. A date range (from budgets) replaces the month.
    month: params.get('month') ?? (params.get('from') || params.get('to') ? 'all' : meta.currentMonth),
    accountId: params.get('accountId') ? Number(params.get('accountId')) : null,
    categoryId: params.get('categoryId') ? Number(params.get('categoryId')) : null,
    kind: params.get('kind') ?? '',
    search: params.get('search') ?? '',
    merchant: params.get('merchant') ?? '',
    uncategorised: params.get('uncategorised') === '1',
    budgetId: params.get('budgetId') ? Number(params.get('budgetId')) : null,
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    // From Overview's This month: the month a transaction counts towards, and which bill links to include.
    period: params.get('period') ?? '',
    linked: params.get('linked') ?? '',
  };
  const page = Math.max(1, Number(params.get('page')) || 1);
  // Changing any filter goes back to the first page.
  const update = (patch: Partial<typeof f>) => setParams('/transactions', { ...f, ...patch });
  const goTo = (n: number) => { setParams('/transactions', { ...f, page: n > 1 ? n : undefined }); window.scrollTo({ top: 0 }); };
  const [pageSize, setPageSizeState] = useState(readPageSize);
  const setPageSize = (n: number) => {
    setPageSizeState(n);
    try { localStorage.setItem(PAGE_SIZE_KEY, String(n)); } catch { /* ignore */ }
    goTo(1);
  };

  const [searchText, setSearchText] = useState(f.search);
  useEffect(() => setSearchText(f.search), [f.search]);
  useEffect(() => {
    const t = setTimeout(() => searchText !== f.search && update({ search: searchText }), 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText]);

  const [list, setList] = useState(NO_TRANSACTIONS);
  const { items, total, totals, byCategory: byCat, byMonth } = list;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  // ?open=<id>: opened from elsewhere (a capture in Settings) straight onto one transaction.
  const openId = params.get('open');
  useEffect(() => {
    if (!openId) return;
    api.get<Transaction>(`/api/transactions/${Number(openId)}`).then(setEditing).catch(() => {});
  }, [openId]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkCat, setBulkCat] = useState<number | null>(null);
  // Where the side summary doesn't fit (narrow windows, phones), the breakdown waits behind a toggle.
  const [showCats, setShowCats] = useState(false);

  const monthQ = f.month === 'all' ? undefined : f.month;
  const query = qs({ ...f, month: monthQ, limit: pageSize || 'all', offset: pageSize ? (page - 1) * pageSize : undefined });
  useEffect(() => {
    let live = true;
    setLoading(true);
    setLoadError(null);
    api.get<TxList>(`/api/transactions${query}`).then((r) => {
      if (!live) return;
      setList(r);
      setLoading(false);
      setSelected(new Set());
    }).catch((e: Error) => {
      if (!live) return;
      // Don't leave the last view's numbers next to the error.
      setList(NO_TRANSACTIONS);
      setLoadError(e.message);
      setLoading(false);
    });
    return () => { live = false; };
  }, [query, version]);

  const pages = pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  // A page past the end (e.g. after deleting) falls back to the last page.
  useEffect(() => { if (!loading && page > pages) goTo(pages); }, [loading, page, pages]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Months, each containing its days. */
  const months = useMemo(() => {
    const out: { month: string; days: { date: string; items: Transaction[] }[]; shown: number }[] = [];
    for (const t of items) {
      const m = t.period; // grouped by the month it counts towards, as the server totals them
      if (!out.length || out[out.length - 1].month !== m) out.push({ month: m, days: [], shown: 0 });
      const cur = out[out.length - 1];
      cur.shown++;
      const last = cur.days[cur.days.length - 1];
      if (last && last.date === t.date) last.items.push(t);
      else cur.days.push({ date: t.date, items: [t] });
    }
    return out;
  }, [items]);
  const firstOnPage = pageSize ? (page - 1) * pageSize + 1 : 1;
  const lastOnPage = Math.min(total, firstOnPage + items.length - 1);
  const allOnPageSelected = items.length > 0 && items.every((t) => selected.has(t.id));

  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  async function bulkCategorise() {
    await api.post('/api/transactions/bulk-categorise', { ids: [...selected], categoryId: bulkCat });
    toast(`Updated ${selected.size} transactions`);
    refresh();
  }
  // Selected transactions without a category that aren't skipped yet.
  const skippable = items.filter((t) => selected.has(t.id) && t.kind !== 'transfer' && !t.categorySkipped && t.postings.some((p) => p.categoryId == null));
  async function bulkSkip() {
    await api.post('/api/transactions/skip-category', { ids: skippable.map((t) => t.id), skip: true });
    toast(`Skipped ${skippable.length} for now. They're still in Needs category.`);
    refresh();
  }
  async function bulkDelete() {
    if (!(await confirm(`Delete ${selected.size} transactions? Balances will be recalculated.`))) return;
    await api.post('/api/transactions/bulk-delete', { ids: [...selected] });
    toast(`Deleted ${selected.size} transactions`);
    refresh();
  }

  // Account, category, type and Needs category sit behind Filters; the count shows how many are on.
  const activeFilters = [f.accountId, f.categoryId, f.kind, f.uncategorised].filter(Boolean).length;
  const [showFilters, setShowFilters] = useState(activeFilters > 0);
  const filtered = !!(f.month !== meta.currentMonth || f.accountId || f.categoryId || f.kind || f.search || f.merchant || f.uncategorised || f.budgetId || f.from || f.period || f.linked);
  const catName = categories.find((c) => c.id === f.categoryId)?.name;
  const budgetName = useBudgetName(f.budgetId);

  const summaryTitle = monthQ ? monthLabel(monthQ) : filtered ? 'In this view' : 'All time';
  const pickCategory = (c: CategoryTotal) => (c.categoryId ? update({ categoryId: c.categoryId, uncategorised: false }) : update({ uncategorised: true, categoryId: null }));

  return (
    <div className="page txn-page">
      <div className="txn-dock">
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={16} />
          <input placeholder="Search transactions" title="Searches descriptions, notes and amounts" value={searchText} onChange={(e) => setSearchText(e.target.value)} aria-label="Search transactions" />
          {searchText && <button className="icon-btn sm" onClick={() => setSearchText('')} aria-label="Clear search"><Icon name="x" size={14} /></button>}
        </div>
        <select value={f.month} onChange={(e) => update({ month: e.target.value })} aria-label="Month">
          <option value="all">All months</option>
          {meta.months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <button type="button" className={`btn filters-btn ${showFilters ? 'on' : ''}`} aria-expanded={showFilters} aria-controls="txn-filters" onClick={() => setShowFilters((v) => !v)}>
          <Icon name="filter" size={16} /> Filters{activeFilters > 0 && <span className="count-pill">{activeFilters}</span>}
        </button>
        <span className="spacer" />
        <MenuButton label="More options">
          {(close) => (
            <>
              <a className="menu-item" role="menuitem" href={`/api/export/transactions.csv${qs({ ...f, month: monthQ })}`} onClick={close}
                title="Download every transaction these filters show, across all pages">
                <Icon name="download" size={16} /> Export as CSV
              </a>
              <div className="menu-sep" />
              <div className="menu-label">Show per page</div>
              {PAGE_SIZES.map((n) => (
                <button key={n} type="button" className="menu-item" role="menuitemradio" aria-checked={pageSize === n} onClick={() => { setPageSize(n); close(); }}>
                  <span className="menu-check">{pageSize === n && <Icon name="check" size={14} />}</span>{n === 0 ? 'All' : n}
                </button>
              ))}
            </>
          )}
        </MenuButton>
      </div>
      {/* Totals in a line, where the side summary isn't beside the list. */}
      <div className="txn-mini" aria-label={`Totals for ${summaryTitle}`}>
        <div><span>Out</span><Money value={totals.out} /></div>
        <div><span>In</span><Money value={totals.in} className="amt-in" /></div>
        <div><span>Net</span><Money value={totals.in - totals.out} sign /></div>
      </div>
      </div>
      {showFilters && (
        <div className="filters-panel reveal" id="txn-filters">
          <AccountSelect allowAll value={f.accountId} onChange={(v) => update({ accountId: v })} />
          <CategorySelect value={f.categoryId} onChange={(v) => update({ categoryId: v, uncategorised: false })} noneLabel="All categories" />
          <select value={f.kind} onChange={(e) => update({ kind: e.target.value })} aria-label="Type">
            <option value="">All types</option>
            <option value="expense">Spending</option>
            <option value="income">Income</option>
            <option value="saving">Savings</option>
            <option value="transfer">Transfers</option>
          </select>
          <label className="chip-toggle">
            <input type="checkbox" checked={f.uncategorised} onChange={(e) => update({ uncategorised: e.target.checked, categoryId: null })} />
            Needs category
          </label>
        </div>
      )}

      {byCat.length > 0 && (
        <button type="button" className="txn-cat-toggle" aria-expanded={showCats} aria-controls="txn-cats" onClick={() => setShowCats((v) => !v)}>
          <strong>Spending by category</strong>
          <span className="muted">{byCat.length} · most on {byCat[0].name}</span>
          <Icon name="chevron-right" size={16} className="chev" />
        </button>
      )}
      {showCats && byCat.length > 0 && (
        <section className="card card-pad txn-cats reveal" id="txn-cats" aria-label="Spending by category">
          <CategoryBreakdown byCat={byCat} onPick={pickCategory} />
        </section>
      )}
      {(f.period || f.linked) && <PlanFilterNote f={f} onClear={() => setParams('/transactions', {})} />}
      <div className="list-summary">
        <label className="check select-page" title="Select everything on this page">
          <input type="checkbox" checked={allOnPageSelected} onChange={() => setSelected(allOnPageSelected ? new Set() : new Set(items.map((t) => t.id)))} disabled={items.length === 0} />
        </label>
        <span>{total.toLocaleString('en-GB')} transaction{total === 1 ? '' : 's'}{f.merchant ? ` at ${f.merchant}` : ''}{catName ? ` in ${catName}` : ''}{budgetName ? ` in your ${budgetName} budget` : ''}{f.from && f.to ? ` from ${shortDate(f.from)} to ${shortDate(f.to)}` : ''}</span>
        {f.search && monthQ && <button className="link-btn" onClick={() => update({ month: 'all' })}>Search all months</button>}
        {f.merchant && <button className="link-btn" onClick={() => update({ merchant: '' })}>All places</button>}
        {filtered && <button className="link-btn" onClick={() => setParams('/transactions', {})}>Clear filters</button>}
      </div>

      <div className="cols-main-side">
      <div className="stack">
      {selected.size > 0 && (
        <div className="bulk-bar reveal">
          <span><strong>{selected.size}</strong> selected</span>
          <CategorySelect value={bulkCat} onChange={setBulkCat} />
          <button className="btn" onClick={bulkCategorise}>Set category</button>
          {skippable.length > 0 && <button className="btn" onClick={bulkSkip} title="Leave these without a category for now: they stop counting as needing one">Skip for now</button>}
          <button className="btn btn-ghost-danger" onClick={bulkDelete}><Icon name="trash" size={16} /> Delete</button>
          <span className="spacer" />
          <button className="link-btn" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      <section className="card">
        {loadError ? (
          <LoadError title="Couldn't load transactions" error={loadError} onRetry={refresh} />
        ) : loading && items.length === 0 ? <div className="loading" /> : items.length === 0 ? (
          <Empty icon="list" title={filtered ? 'No transactions match these filters' : `Nothing in ${monthLabel(f.month)} yet`}>
            {monthQ
              ? <button className="link-btn" onClick={() => update({ month: 'all' })}>Look in all months</button>
              : !filtered && 'Add one manually or import a CSV from your bank.'}
          </Empty>
        ) : (
          months.map((m) => {
            const mt = byMonth.find((x) => x.month === m.month);
            const partial = mt && mt.count > m.shown;
            return (
              <div key={m.month} className="month-group">
                <h2 className={`month-head ${months.length === 1 && !partial ? 'only' : ''}`}>
                  <span>{monthLabel(m.month)}{partial && <span className="muted small"> · showing {m.shown} of {mt!.count}</span>}</span>
                  {mt && (
                    <span className={`month-head-totals ${months.length === 1 ? 'single' : ''}`}>
                      {mt.in > 0 && <span className="small">In <Money value={mt.in} className="amt-in" /></span>}
                      {(mt.out > 0 || (mt.in <= 0 && mt.saved === 0)) && <span className="small">Spent <Money value={mt.out} /></span>}
                      {mt.saved !== 0 && <span className="small">Saved <Money value={mt.saved} className="amt-saved" /></span>}
                    </span>
                  )}
                </h2>
                {m.days.map((g) => (
                  <div key={g.date} className="day-group">
                    <h3 className="day-head">
                      <span>{dayLabel(g.date, meta.today)}</span>
                      <span className="muted small">{dayTotal(g.items, f.accountId)}</span>
                    </h3>
                    <ul className="txn-list">
                      {g.items.map((t) => (
                        <TxnRow key={t.id} t={t} accountId={f.accountId} onClick={() => setEditing(t)} selectable selected={selected.has(t.id)} onSelect={() => toggle(t.id)} />
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            );
          })
        )}
        {total > 0 && (
          <Pager page={page} pages={pages} onPage={goTo} first={firstOnPage} last={lastOnPage} total={total} pageSize={pageSize} onPageSize={setPageSize} />
        )}
      </section>
      </div>
      <aside className="side-sticky">
        <section className="card card-pad">
          <header className="card-head"><h2>{summaryTitle}</h2></header>
          <div className="side-totals">
            <div><span className="muted small">In</span><Money value={totals.in} className="amt-in" /></div>
            <div><span className="muted small">Out</span><Money value={totals.out} /></div>
            <div><span className="muted small">Net</span><Money value={totals.in - totals.out} /></div>
            {f.linked === 'debts' && <div><span className="muted small">Paid towards debts</span><Money value={totals.moved} /></div>}
            {byMonth.some((m) => m.saved !== 0) && <div><span className="muted small">Saved</span><Money value={byMonth.reduce((t, m) => t + m.saved, 0)} className="amt-saved" /></div>}
          </div>
          {byCat.length === 0 ? <p className="muted small">No spending in this view.</p> : (
            <CategoryBreakdown byCat={byCat} onPick={pickCategory} />
          )}
        </section>
      </aside>
      </div>

      {editing && <TransactionForm transaction={editing === 'new' ? null : editing} defaults={{ accountId: f.accountId }} onClose={() => setEditing(null)} />}
      {confirmNode}
    </div>
  );
}

function dayTotal(items: Transaction[], accountId: number | null): string {
  const spent = items.filter((t) => t.kind === 'expense').reduce((s, t) => s - t.postings.reduce((a, p) => a + p.amount, 0), 0);
  void accountId;
  return spent > 0 ? `${money(spent)} spent` : '';
}

const SAVINGS_TYPES = ['savings', 'pot', 'investment'];
/** 'in' when money goes from an everyday account into savings or investments, 'out' when it comes back. */
export function savingDirection(t: Transaction): 'in' | 'out' | null {
  if (t.kind !== 'transfer') return null;
  const into = t.postings.find((p) => p.amount > 0);
  const from = t.postings.find((p) => p.amount < 0);
  if (!into || !from) return null;
  const sIn = SAVINGS_TYPES.includes(into.accountType), sOut = SAVINGS_TYPES.includes(from.accountType);
  if (sIn && !sOut) return 'in';
  if (sOut && !sIn && !into.accountIsLiability) return 'out';
  return null;
}

/** Who owes you part of a payment, or what a payment in is money back for. */
function owedLine(t: Transaction): React.ReactNode {
  const b = t.moneyBack;
  if (b) return b.name != null
    ? <span title={`For ${b.forDescription}, ${shortDate(b.forDate)}`}>Paid back by {b.name}</span>
    : <span title={`Counts in the purchase's category and month (${shortDate(b.forDate)})`}>Refund for {b.forDescription}</span>;
  const refunded = (t.refunds ?? []).reduce((s, r) => s + r.amount, 0);
  const refundLine = refunded > 0 && (
    <span title={(t.refunds ?? []).map((r) => `${r.description}, ${shortDate(r.date)}: ${money(r.amount)}`).join(' · ')}>Refunded {money(refunded)}</span>
  );
  const owed = (t.owed ?? []).filter((o) => o.paid > 0 || !o.forgiven);
  if (!owed.length) return refundLine || null;
  if (refundLine) return <>{refundLine} · {owedLineFor(owed)}</>;
  return owedLineFor(owed);
}

/** Who owes you part of a payment, in one line. */
function owedLineFor(owed: NonNullable<Transaction['owed']>): React.ReactNode {
  const say = (o: NonNullable<Transaction['owed']>[number]) =>
    o.remaining === 0 ? `${o.name} paid back ${money(o.paid)}`
      : o.paid > 0 ? `${o.name} paid back ${money(o.paid)}, owes ${money(o.remaining)}`
      : `${o.name} owes ${money(o.remaining)}`;
  const full = owed.map(say).join(' · ');
  if (owed.length <= 2) return <span title={full}>{full}</span>;
  const due = owed.reduce((s, o) => s + (o.forgiven ? 0 : o.remaining), 0);
  return <span title={full}>{due ? `${money(due)} expected back from ${owed.filter((o) => o.remaining && !o.forgiven).length} people` : `Paid back by all ${owed.length}`}</span>;
}

export function TxnRow({ t, accountId, onClick, selectable, selected, onSelect, showDate }: {
  t: Transaction; accountId?: number | null; onClick?: () => void; selectable?: boolean; selected?: boolean; onSelect?: () => void; showDate?: boolean;
}) {
  const { categories } = useApp();
  const p0 = t.postings[0];
  let amount: number;
  let subtitle: React.ReactNode;
  let bubble: React.ReactNode;
  if (t.kind === 'transfer') {
    const out = t.postings.find((p) => p.amount < 0) ?? p0;
    const inn = t.postings.find((p) => p.amount > 0) ?? p0;
    const mine = accountId ? t.postings.find((p) => p.accountId === accountId) : null;
    amount = mine ? mine.amount : inn.amount;
    subtitle = t.paidOutside
      ? <>{t.paidOutside === 'cash' ? 'Cash' : t.paidOutside === 'in_kind' ? 'In kind' : 'Outside your accounts'} <Icon name="chevron-right" size={14} /> {inn.accountName}</>
      : <>{out.accountName} <Icon name="chevron-right" size={14} /> {inn.accountName}</>;
    bubble = <Bubble colour={inn.accountIsLiability && !amountsHidden() ? 'var(--bad)' : 'var(--spend)'} icon={inn.accountIsLiability ? 'percentage' : 'transfer'} />;
  } else {
    amount = t.postings.reduce((s, p) => s + p.amount, 0);
    const cat = categories.find((c) => c.id === p0.categoryId);
    const parent = cat?.parentId ? categories.find((c) => c.id === cat.parentId) : null;
    const split = t.postings.length > 1;
    const partName = (id: number | null) => categories.find((c) => c.id === id)?.name ?? 'Uncategorised';
    const needsBadge = t.categorySkipped ? <Badge>Skipped for now</Badge> : <Badge tone="warn">Needs category</Badge>;
    subtitle = split ? (
      <>
        <span title={t.postings.map((p) => `${partName(p.categoryId)} ${money(Math.abs(p.amount))}`).join('\n')}>
          Split: {t.postings.slice(0, 3).map((p) => `${partName(p.categoryId)} ${money(Math.abs(p.amount))}`).join(', ')}{t.postings.length > 3 ? ` and ${t.postings.length - 3} more` : ''}
        </span>
        {t.postings.some((p) => p.categoryId == null) && needsBadge}
        <span className="sep">·</span>{p0.accountName}
      </>
    ) : (
      <>
        {cat ? (parent ? `${parent.name} › ${cat.name}` : cat.name) : needsBadge}
        <span className="sep">·</span>{p0.accountName}
      </>
    );
    bubble = <Bubble colour={cat?.colour ?? parent?.colour ?? '#94a3b8'} icon={cat?.icon ?? parent?.icon ?? null} label={t.description} />;
    const shared = owedLine(t);
    if (shared) subtitle = <>{subtitle}<span className="sep">·</span>{shared}</>;
  }
  const isRepayment = t.kind === 'transfer' && t.postings.some((p) => p.amount > 0 && p.accountIsLiability);
  const saving = savingDirection(t);
  if (saving) bubble = <Bubble colour="var(--saved)" icon={saving === 'in' ? 'piggy-bank' : 'undo'} />;
  return (
    <li className={`txn ${selected ? 'is-selected' : ''}`}>
      {selectable && (
        <input type="checkbox" className="txn-check" checked={!!selected} onChange={onSelect} aria-label={`Select ${t.description}`} />
      )}
      <button className="txn-main" onClick={onClick} disabled={!onClick}>
        {bubble}
        <span className="txn-text">
          <span className="txn-desc" title={t.description}>{niceName(t.description)}{t.notes && <Icon name="edit" size={14} className="muted" />}{!!t.pictures?.length && <span className="muted" title={`${t.pictures.length} ${t.pictures.length === 1 ? 'picture' : 'pictures'}`} aria-label={`${t.pictures.length} ${t.pictures.length === 1 ? 'picture' : 'pictures'}`}><Icon name="paperclip" size={14} /></span>}</span>
          <span className="txn-sub">
            {showDate && <>{shortDate(t.date)}<span className="sep">·</span></>}
            {isRepayment ? <>Debt repayment<span className="sep">·</span></>
              : saving === 'in' ? <><span className="amt-saved">Savings</span><span className="sep">·</span></>
              : saving === 'out' ? <>From savings<span className="sep">·</span></>
              : t.kind === 'transfer' ? <>Transfer<span className="sep">·</span></> : null}
            {subtitle}
            {t.period !== t.date.slice(0, 7) && <Badge tone="info">Counts in {monthLabel(t.period, true)}</Badge>}
            {t.capture?.state === 'awaiting' && <Badge tone="info">Awaiting statement</Badge>}
            {t.capture?.state === 'confirmed' && <span className="txn-confirmed"><Icon name="check" size={14} /> Statement confirmed</span>}
          </span>
        </span>
        <span className={`txn-amt ${saving === 'in' && !accountId ? 'amt-saved' : amountClass(amount, t.kind)}`}>
          {t.kind === 'transfer' && !accountId ? money(Math.abs(amount)) : amount < 0 ? money(-amount) : money(amount, { sign: true })}
        </span>
      </button>
    </li>
  );
}

function useBudgetName(id: number | null): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!id) { setName(null); return; }
    api.get<{ budgets: { id: number; name: string }[] }>('/api/budgets').then((r) => setName(r.budgets.find((b) => b.id === id)?.name ?? null)).catch(() => setName(null));
  }, [id]);
  return name;
}

function Pager({ page, pages, onPage, first, last, total, pageSize, onPageSize }: {
  page: number; pages: number; onPage: (n: number) => void; first: number; last: number; total: number; pageSize: number; onPageSize: (n: number) => void;
}) {
  // 1 … 4 5 [6] 7 8 … 20
  const nums: (number | '…')[] = [];
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) nums.push(n);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return (
    <nav className="pager" aria-label="Pages">
      <span className="muted small">Showing {first.toLocaleString('en-GB')}–{last.toLocaleString('en-GB')} of {total.toLocaleString('en-GB')}</span>
      {pages > 1 && (
        <span className="pager-pages">
          <button className="icon-btn" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page"><Icon name="chevron-left" size={16} /></button>
          {nums.map((n, i) => n === '…'
            ? <span key={`e${i}`} className="muted pager-gap">…</span>
            : <button key={n} className={`pager-num ${n === page ? 'on' : ''}`} onClick={() => onPage(n)} aria-current={n === page ? 'page' : undefined}>{n}</button>)}
          <button className="icon-btn" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page"><Icon name="chevron-right" size={16} /></button>
        </span>
      )}
    </nav>
  );
}

/** Shown when Overview's This month opened this view: says exactly which transactions make up the figure. */
function PlanFilterNote({ f, onClear }: { f: { period: string; linked: string; kind: string }; onClear: () => void }) {
  const what = f.linked === 'debts' ? 'Debt repayments paid'
    : f.linked === 'bills' ? 'Bills and subscriptions paid'
    : f.kind === 'expense' && f.linked === 'not-bills' ? 'Everyday spending: all spending except bills and subscriptions linked in Bills and income'
    : f.kind === 'saving' ? 'Savings: new money into savings and investments, less anything taken back out. Moves between them don\'t count'
    : f.kind === 'income' ? 'Income'
    : 'This month';
  return (
    <p className="hint-box plan-note"><Icon name="info" size={16} />
      <span><strong>{what}</strong>{f.period ? <>, counted towards {monthLabel(f.period)}</> : null}. These add up to the figure on Overview. <button className="link-btn" onClick={onClear}>Clear</button></span>
    </p>
  );
}

type CategoryTotal = { categoryId: number | null; name: string; colour: string; amount: number };

/** Spending by category, biggest first: the name wraps in its own column, the amount stays right-aligned. */
function CategoryBreakdown({ byCat, onPick }: { byCat: CategoryTotal[]; onPick: (c: CategoryTotal) => void }) {
  return (
    <ul className="side-cats">
      {byCat.slice(0, 10).map((c) => (
        <li key={c.categoryId ?? 'none'}>
          <button onClick={() => onPick(c)} title={`Show ${c.name}`}>
            <span className="dot" style={{ background: c.colour }} />
            <span className="grow">{c.name}</span>
            <Money value={c.amount} />
          </button>
          <Progress value={c.amount} max={byCat[0].amount} colour={c.colour} />
        </li>
      ))}
    </ul>
  );
}
