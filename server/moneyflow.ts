/**
 * Where the money went, as flows for Reports' Spending chart: money in by income category, into what came
 * in, out to fixed costs, flexible spending and savings, and from those to each spending category.
 *
 * The totals are figures() (ADR 0001), so this agrees with every other screen. What isn't spent or saved
 * is "Left in your accounts". When more went out than came in, the difference comes from your balances
 * (or from savings, when savings went down) and flows straight to what it paid for.
 */
import { type DB } from './db.ts';
import { figures, spanWhere, spendingRows, TOP_JOIN, type Span } from './monthfigures.ts';

export type FlowKind = 'source' | 'in' | 'fixed' | 'flexible' | 'saved' | 'left' | 'shortfall' | 'fromSavings' | 'category' | 'more';

export interface FlowNode {
  id: string;
  label: string;
  amount: number;
  /** 0: where money came from · 1: money in · 2: what it was for · 3: spending categories. */
  column: 0 | 1 | 2 | 3;
  kind: FlowKind;
  /** A colour token (var(--…)) for the plan's series, or a category's own colour. */
  colour: string;
  /** A spending category to look inside. */
  categoryId?: number;
}
export interface FlowLink { from: string; to: string; amount: number }
export interface MoneyFlow { income: number; spending: number; saved: number; nodes: FlowNode[]; links: FlowLink[] }

/** Categories shown by name in each group; the rest join a "N more" node. */
const SHOWN = { fixed: 4, flexible: 6 };
const SOURCES_SHOWN = 4;

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

export function moneyFlow(db: DB, span: Span): MoneyFlow {
  const f = figures(db, span);
  const w = spanWhere(span);

  // Money in, by top-level income category.
  const incomeRows = db.prepare(
    `SELECT top.id AS id, IFNULL(top.name, 'Other income') AS name, IFNULL(SUM(p.amount), 0) AS amount
     FROM postings p JOIN transactions t ON t.id = p.transaction_id ${TOP_JOIN}
     WHERE t.kind = 'income' AND ${w.sql} GROUP BY top.id ORDER BY amount DESC`,
  ).all(...w.params) as { id: number | null; name: string; amount: number }[];
  let sources = incomeRows.filter((r) => r.amount > 0);
  if (sources.length > SOURCES_SHOWN + 1) {
    const rest = sources.slice(SOURCES_SHOWN);
    sources = [...sources.slice(0, SOURCES_SHOWN), { id: null, name: `${rest.length} more`, amount: sum(rest.map((r) => r.amount)) }];
  }
  const income = sum(sources.map((s) => s.amount));

  // Money out, by top-level spending category, split into fixed costs and flexible spending.
  const byCat = new Map<string, { id: number | null; name: string; colour: string; fixed: boolean; amount: number }>();
  for (const r of spendingRows(db, span)) {
    const key = String(r.topId ?? 0);
    const c = byCat.get(key) ?? { id: r.topId, name: r.topName, colour: r.topColour, fixed: !!r.fixed, amount: 0 };
    c.amount += r.amount;
    byCat.set(key, c);
  }
  const cats = [...byCat.values()].filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount);
  const fixedCats = cats.filter((c) => c.fixed);
  const flexCats = cats.filter((c) => !c.fixed);
  const fixed = sum(fixedCats.map((c) => c.amount));
  const flexible = sum(flexCats.map((c) => c.amount));

  // Savings that went down are money in from savings, not negative saving.
  const saved = Math.max(0, f.saved);
  const fromSavings = Math.max(0, -f.saved);
  const balance = income + fromSavings - fixed - flexible - saved;
  const left = Math.max(0, balance);
  const shortfall = Math.max(0, -balance);

  const nodes: FlowNode[] = [];
  const links: FlowLink[] = [];
  const link = (from: string, to: string, amount: number) => { if (amount > 0) links.push({ from, to, amount }); };

  sources.forEach((s, i) => {
    nodes.push({ id: `src${i}`, label: s.name, amount: s.amount, column: 0, kind: 'source', colour: 'var(--income)' });
    link(`src${i}`, 'in', s.amount);
  });
  if (fromSavings > 0) nodes.push({ id: 'fromSavings', label: 'From savings', amount: fromSavings, column: 0, kind: 'fromSavings', colour: 'var(--saved)' });
  if (shortfall > 0) nodes.push({ id: 'shortfall', label: 'From your balances', amount: shortfall, column: 0, kind: 'shortfall', colour: 'var(--bad)' });
  if (income > 0) nodes.push({ id: 'in', label: 'Money in', amount: income, column: 1, kind: 'in', colour: 'var(--income)' });

  const groups: { id: string; label: string; amount: number; kind: FlowKind; colour: string }[] = [
    { id: 'fixed', label: 'Fixed costs', amount: fixed, kind: 'fixed', colour: 'var(--bills)' },
    { id: 'saved', label: 'Saved and invested', amount: saved, kind: 'saved', colour: 'var(--saved)' },
    { id: 'flexible', label: 'Flexible spending', amount: flexible, kind: 'flexible', colour: 'var(--spend)' },
    { id: 'left', label: 'Left in your accounts', amount: left, kind: 'left', colour: 'var(--text-3)' },
  ];
  // Income pays for fixed costs first, then saving, then flexible spending; what's left stays put.
  // Money from savings and from your balances covers whatever income didn't, flexible spending first.
  let fromIncome = income;
  const covered = new Map<string, number>();
  for (const g of groups) {
    const x = Math.min(g.amount, fromIncome);
    fromIncome -= x;
    covered.set(g.id, x);
    link('in', g.id, x);
  }
  const extras = [{ id: 'fromSavings', amount: fromSavings }, { id: 'shortfall', amount: shortfall }];
  for (const g of [...groups].reverse()) {
    let need = g.amount - (covered.get(g.id) ?? 0);
    for (const e of extras) {
      const x = Math.min(need, e.amount);
      if (x <= 0) continue;
      link(e.id, g.id, x);
      e.amount -= x; need -= x;
    }
  }
  for (const g of groups) if (g.amount > 0) nodes.push({ id: g.id, label: g.label, amount: g.amount, column: 2, kind: g.kind, colour: g.colour });

  // Each group's categories, the biggest by name.
  const catNodes = (group: 'fixed' | 'flexible', list: typeof cats) => {
    const shown = list.length > SHOWN[group] + 1 ? list.slice(0, SHOWN[group]) : list;
    shown.forEach((c) => {
      const id = `cat${c.id ?? 0}`;
      nodes.push({ id, label: c.name, amount: c.amount, column: 3, kind: 'category', colour: c.colour, categoryId: c.id ?? undefined });
      link(group, id, c.amount);
    });
    const rest = list.slice(shown.length);
    if (rest.length) {
      const id = `more-${group}`;
      nodes.push({ id, label: `${rest.length} more`, amount: sum(rest.map((c) => c.amount)), column: 3, kind: 'more', colour: 'var(--text-3)' });
      link(group, id, sum(rest.map((c) => c.amount)));
    }
  };
  catNodes('fixed', fixedCats);
  catNodes('flexible', flexCats);

  return { income, spending: fixed + flexible, saved, nodes, links };
}
