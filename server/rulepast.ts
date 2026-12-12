/**
 * Rules applied to past transactions, and why each transaction has its category (docs/specs/rules.md).
 *
 * A rule you create or edit can also change transactions you already have: the preview sorts every transaction it
 * matches into would change, already right, kept as they are (and why), another rule wins (and why), or never
 * changed. Saving applies only what's ticked, in one run that remembers each transaction's category and source
 * before, so Undo puts the whole run back. Only categories change, through the ledger: no money moves.
 */
import { type DB, tx } from './db.ts';
import { ValidationError } from './money.ts';
import { isIsoDate, todayIso } from './dates.ts';
import { normaliseMerchant, recategorise, originOf, type CategoryOrigin, type CategorySource } from './ledger.ts';
import { loadRules, ruleMatches, ruleOrigin, type RuleRow } from './importers/categorise.ts';
import { cleanRule, createRule, updateRule, type RuleInput } from './admin.ts';
import { moneyBackFor } from './moneyback.ts';
import { listBudgets, type BudgetView } from './budgets.ts';

type Ranked = RuleRow & { priority: number };

export interface PastScope {
  /** First and last date to look at (inclusive); missing means no limit. */
  from?: string | null;
  to?: string | null;
  /** Transactions you unticked from "would change". */
  exclude?: number[];
  /** Transactions you ticked from "kept as they are". */
  include?: number[];
}

export type PastGroup = 'change' | 'right' | 'kept' | 'other' | 'never';
/** Why a transaction is kept as it is unless you tick it. */
export type KeptReason = 'you' | 'unrecorded' | 'split' | 'refund' | 'skipped' | 'bill';
/** Why a transaction can't be changed by a rule at all. */
export type NeverReason = 'transfer' | 'money_back' | 'outside' | 'kind';

export interface PastItem {
  transactionId: number;
  postingId: number;
  date: string;
  description: string;
  /** Signed pence on its account. */
  amount: number;
  accountName: string;
  categoryId: number | null;
  categoryName: string | null;
  group: PastGroup;
  reason?: KeptReason | NeverReason;
  /** 'other': the rule that handles it instead, and why that one is checked first. */
  otherRule?: { id: number; pattern: string; why: 'priority' | 'longer' | 'newer'; categoryName: string | null };
  /** 'change': another rule set its category, and this one takes it over. */
  takesOverFrom?: { ruleId: number | null; pattern: string };
  /** Pay-backs and refunds linked to it, which move with it. */
  paybacks: number;
  selected: boolean;
}

export interface PastPreview {
  /** False for a rule that doesn't set a category (a transfer or a new name): those only apply to new transactions. */
  allowed: boolean;
  counts: Record<PastGroup, number> & { matched: number; selected: number };
  /** Would change, kept and another rule wins, newest first. Already right and never are counts only. */
  items: PastItem[];
  /** Transactions this rule set before that it no longer matches: they stay as they are. */
  noLongerMatch: number;
  /** Rules whose transactions this one takes over, with how many. */
  takesOver: { pattern: string; count: number }[];
  /** Pay-backs that move with the selected transactions. */
  paybacks: number;
  /** Monthly budgets the selected changes push over, or bring back under, by month. */
  budgets: { month: string; budgetId: number; name: string; before: number; after: number; change: 'over' | 'under' }[];
}

const NEW_RULE = Number.MAX_SAFE_INTEGER;

/** The same order imports use: priority, then the longer pattern, then the newer rule. */
function rank(a: Ranked, b: Ranked) {
  return b.priority - a.priority || b.pattern.length - a.pattern.length || b.id - a.id;
}

function draftRule(db: DB, input: RuleInput, id: number | null): Ranked {
  const [pattern, matchType, accountId, categoryId, transferAccountId, renameTo, priority] = cleanRule(db, input);
  const cat = categoryId == null ? null : (db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId) as { kind: string } | undefined);
  return { id: id ?? NEW_RULE, pattern, match_type: matchType, account_id: accountId, category_id: categoryId, transfer_account_id: transferAccountId,
    rename_to: renameTo, cat_kind: cat?.kind ?? null, priority };
}

function cleanScope(scope: PastScope | null | undefined) {
  const from = scope?.from || null;
  const to = scope?.to || null;
  if (from && !isIsoDate(from)) throw new ValidationError('Choose a valid start date');
  if (to && !isIsoDate(to)) throw new ValidationError('Choose a valid end date');
  if (from && to && from > to) throw new ValidationError('The start date is after the end date');
  const ids = (x: unknown) => new Set(Array.isArray(x) ? x.map(Number).filter(Number.isSafeInteger) : []);
  return { from, to, exclude: ids(scope?.exclude), include: ids(scope?.include) };
}

interface TxnRow { id: number; date: string; description: string; kind: string; paid_outside: string | null; category_skipped: number }
interface PostingRow {
  id: number; transaction_id: number; account_id: number; amount: number; category_id: number | null; bank_description: string | null;
  account_name: string; category_name: string | null;
  category_source: string | null; category_rule_id: number | null; category_basis: string | null; category_run_id: number | null;
}

/** Sort every transaction the rule matches in the date range into its group. */
function classify(db: DB, draft: Ranked, others: Ranked[], scope: ReturnType<typeof cleanScope>) {
  const ordered = [...others.filter((r) => r.id !== draft.id), draft].sort(rank);
  const txns = db.prepare(
    `SELECT id, date, description, kind, paid_outside, category_skipped FROM transactions
     WHERE (? IS NULL OR date >= ?) AND (? IS NULL OR date <= ?) ORDER BY date DESC, id DESC`,
  ).all(scope.from, scope.from, scope.to, scope.to) as unknown as TxnRow[];
  const postings = db.prepare(
    `SELECT p.id, p.transaction_id, p.account_id, p.amount, p.category_id, p.bank_description, a.name AS account_name, c.name AS category_name,
            p.category_source, p.category_rule_id, p.category_basis, p.category_run_id
     FROM postings p JOIN transactions t ON t.id = p.transaction_id JOIN accounts a ON a.id = p.account_id LEFT JOIN categories c ON c.id = p.category_id
     WHERE (? IS NULL OR t.date >= ?) AND (? IS NULL OR t.date <= ?) ORDER BY p.id`,
  ).all(scope.from, scope.from, scope.to, scope.to) as unknown as PostingRow[];
  const byTxn = new Map<number, PostingRow[]>();
  for (const p of postings) byTxn.set(p.transaction_id, [...(byTxn.get(p.transaction_id) ?? []), p]);

  const matching: { t: TxnRow; ps: PostingRow[] }[] = [];
  const textsOf = (t: TxnRow, ps: PostingRow[]) => {
    const words = [t.description, ...ps.map((p) => (p.bank_description ?? '').split(' | ')[0]).filter(Boolean)];
    return [...new Set([...words, ...words.map(normaliseMerchant)])];
  };
  const hits = (r: Ranked, accounts: Set<number>, texts: string[]) =>
    (r.account_id == null || accounts.has(r.account_id)) && texts.some((x) => ruleMatches(r, x));
  const winners = new Map<number, Ranked>();
  for (const t of txns) {
    const ps = byTxn.get(t.id) ?? [];
    const accounts = new Set(ps.map((p) => p.account_id));
    const texts = textsOf(t, ps);
    if (!hits(draft, accounts, texts)) continue;
    // The first rule that matches and does something wins; one that only renames lets the next one decide.
    const winner = ordered.find((r) => (r.category_id || r.transfer_account_id) && hits(r, accounts, texts));
    matching.push({ t, ps });
    if (winner) winners.set(t.id, winner);
  }
  const backs = moneyBackFor(db, matching.map((m) => m.t.id));
  const paybackCount = new Map<number, number>();
  if (matching.length) {
    const rows = db.prepare(`SELECT for_transaction_id AS id, COUNT(*) AS n FROM money_back WHERE for_transaction_id IS NOT NULL GROUP BY for_transaction_id`).all() as { id: number; n: number }[];
    for (const r of rows) paybackCount.set(r.id, r.n);
  }
  const ruleCat = draft.category_id == null ? null : (db.prepare('SELECT name FROM categories WHERE id = ?').get(draft.category_id) as { name: string } | undefined)?.name ?? null;
  const catName = (id: number | null) => (id == null ? null : (db.prepare('SELECT name FROM categories WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? null);

  const items: PastItem[] = [];
  for (const { t, ps } of matching) {
    const p = (draft.account_id != null ? ps.find((x) => x.account_id === draft.account_id) : null) ?? ps[0];
    const base = {
      transactionId: t.id, postingId: p?.id ?? 0, date: t.date, description: t.description, amount: ps.length > 1 && t.kind !== 'transfer' ? ps.reduce((s, x) => s + x.amount, 0) : p?.amount ?? 0,
      accountName: p?.account_name ?? '', categoryId: ps.length > 1 ? null : p?.category_id ?? null, categoryName: ps.length > 1 ? null : p?.category_name ?? null,
      paybacks: paybackCount.get(t.id) ?? 0, selected: false,
    };
    const winner = winners.get(t.id);
    const item = (group: PastGroup, reason?: KeptReason | NeverReason, extra: Partial<PastItem> = {}): PastItem => ({ ...base, group, ...(reason ? { reason } : {}), ...extra });
    if (winner && winner.id !== draft.id) {
      const why = winner.priority > draft.priority ? 'priority' : winner.pattern.length > draft.pattern.length ? 'longer' : 'newer';
      items.push(item('other', undefined, { otherRule: { id: winner.id, pattern: winner.pattern, why, categoryName: catName(winner.category_id) } }));
      continue;
    }
    if (t.kind === 'transfer') { items.push(item('never', 'transfer')); continue; }
    if (t.paid_outside) { items.push(item('never', 'outside')); continue; }
    if (backs.has(t.id)) { items.push(item('never', 'money_back')); continue; }
    if (draft.cat_kind !== t.kind) { items.push(item('never', 'kind')); continue; }
    if (ps.length > 1) { items.push(item('kept', 'split')); continue; }
    if (p.category_id === draft.category_id) { items.push(item('right')); continue; }
    if (t.kind === 'expense' && p.amount > 0) { items.push(item('kept', 'refund')); continue; }
    if (p.category_id == null && t.category_skipped) { items.push(item('kept', 'skipped')); continue; }
    const source = p.category_source as CategorySource | null;
    if (source === 'you') { items.push(item('kept', 'you')); continue; }
    if (source === 'bill') { items.push(item('kept', 'bill')); continue; }
    if (source == null && p.category_id != null) { items.push(item('kept', 'unrecorded')); continue; }
    const o = originOf(p);
    const takesOverFrom = o?.source === 'rule' && o.ruleId !== draft.id ? { ruleId: o.ruleId ?? null, pattern: String(o.basis?.pattern ?? '') } : undefined;
    items.push(item('change', undefined, takesOverFrom ? { takesOverFrom } : {}));
  }
  for (const i of items) {
    i.selected = (i.group === 'change' && !scope.exclude.has(i.transactionId)) || (i.group === 'kept' && scope.include.has(i.transactionId));
  }
  return { items, ruleCat };
}

/** Postings this rule set before (in the range) that it no longer matches; they're left as they are. */
function noLongerMatching(db: DB, ruleId: number | null, items: PastItem[], scope: ReturnType<typeof cleanScope>) {
  if (ruleId == null || ruleId === NEW_RULE) return 0;
  const still = new Set(items.map((i) => i.transactionId));
  const set = db.prepare(
    `SELECT DISTINCT p.transaction_id AS id FROM postings p JOIN transactions t ON t.id = p.transaction_id
     WHERE p.category_source = 'rule' AND p.category_rule_id = ? AND (? IS NULL OR t.date >= ?) AND (? IS NULL OR t.date <= ?)`,
  ).all(ruleId, scope.from, scope.from, scope.to, scope.to) as { id: number }[];
  return set.filter((r) => !still.has(r.id)).length;
}

/** Change the selected transactions' categories as one run, remembering what each was. Returns the run, or null if nothing changed. */
function applyRun(db: DB, rule: Ranked & { id: number }, scope: ReturnType<typeof cleanScope>, postingIds: number[]): number | null {
  if (!postingIds.length || rule.category_id == null) return null;
  const runId = Number(db.prepare('INSERT INTO rule_runs (rule_id, pattern, match_type, category_id, from_date, to_date) VALUES (?, ?, ?, ?, ?, ?)')
    .run(rule.id === NEW_RULE ? null : rule.id, rule.pattern, rule.match_type, rule.category_id, scope.from, scope.to).lastInsertRowid);
  const before = db.prepare('SELECT id, transaction_id, category_id, category_source, category_rule_id, category_basis, category_run_id FROM postings WHERE id = ?');
  const keep = db.prepare(`INSERT INTO rule_run_changes (run_id, posting_id, transaction_id, before_category_id, before_source, before_rule_id, before_basis, before_run_id, after_category_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const origin: CategoryOrigin = { ...ruleOrigin(rule), runId };
  for (const pid of postingIds) {
    const b = before.get(pid) as any;
    if (!b) continue;
    keep.run(runId, b.id, b.transaction_id, b.category_id, b.category_source, b.category_rule_id, b.category_basis, b.category_run_id, rule.category_id);
    recategorise(db, { postingId: pid }, rule.category_id, origin);
  }
  db.prepare('UPDATE rule_runs SET changed = ? WHERE id = ?').run(postingIds.length, runId);
  return runId;
}

class Rollback extends Error { value: unknown; constructor(value: unknown) { super('preview'); this.value = value; } }

function monthlyRemaining(db: DB, month: string, today: string) {
  const all = listBudgets(db, month, today).budgets as BudgetView[];
  return new Map(all.filter((b) => b.period === 'monthly').map((b) => [b.id, { name: b.name, remaining: b.remaining }]));
}

/**
 * What saving this rule would do to past transactions, without saving it. The effect on budgets is worked out by
 * applying the run and rolling it back, so it's exactly what saving does.
 */
export function previewPast(db: DB, input: RuleInput & { id?: number | null }, scopeIn?: PastScope | null, today = todayIso()): PastPreview {
  const id = input.id == null ? null : Number(input.id);
  if (id != null && !db.prepare('SELECT 1 FROM rules WHERE id = ?').get(id)) throw new ValidationError('Rule not found');
  const draft = draftRule(db, input, id);
  const scope = cleanScope(scopeIn);
  const { items } = classify(db, draft, loadRules(db) as Ranked[], scope);
  const counts = { change: 0, right: 0, kept: 0, other: 0, never: 0, matched: items.length, selected: 0 };
  for (const i of items) { counts[i.group]++; if (i.selected) counts.selected++; }
  const selected = items.filter((i) => i.selected);
  const takes = new Map<string, number>();
  for (const i of selected) if (i.takesOverFrom) takes.set(i.takesOverFrom.pattern, (takes.get(i.takesOverFrom.pattern) ?? 0) + 1);

  let budgets: PastPreview['budgets'] = [];
  const allowed = draft.category_id != null;
  if (allowed && selected.length) {
    const months = [...new Set((selected.map((i) => db.prepare('SELECT period FROM transactions WHERE id = ?').get(i.transactionId) as { period: string }).map((r) => r.period)))].sort();
    try {
      tx(db, () => {
        const before = new Map(months.map((m) => [m, monthlyRemaining(db, m, today)]));
        applyRun(db, draft, scope, selected.map((i) => i.postingId));
        const out: PastPreview['budgets'] = [];
        for (const m of months) {
          const after = monthlyRemaining(db, m, today);
          for (const [bid, b] of before.get(m)!) {
            const a = after.get(bid);
            if (!a) continue;
            if (b.remaining >= 0 && a.remaining < 0) out.push({ month: m, budgetId: bid, name: b.name, before: b.remaining, after: a.remaining, change: 'over' });
            else if (b.remaining < 0 && a.remaining >= 0) out.push({ month: m, budgetId: bid, name: b.name, before: b.remaining, after: a.remaining, change: 'under' });
          }
        }
        throw new Rollback(out);
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      budgets = e.value as PastPreview['budgets'];
    }
  }
  return {
    allowed,
    counts,
    items: items.filter((i) => i.group === 'change' || i.group === 'kept' || i.group === 'other'),
    noLongerMatch: noLongerMatching(db, id, items, scope),
    takesOver: [...takes].map(([pattern, count]) => ({ pattern, count })),
    paybacks: selected.reduce((s, i) => s + i.paybacks, 0),
    budgets,
  };
}

/**
 * Create a rule (id null) or save changes to one, and with `past`, apply it to the transactions you ticked, as one run.
 * Without `past` it's exactly what creating or editing a rule always did.
 */
export function saveRule(db: DB, id: number | null, body: RuleInput & { past?: PastScope | null }) {
  return tx(db, () => {
    if (body.past && (!body.categoryId || body.transferAccountId)) throw new ValidationError('Only a rule that sets a category can change past transactions');
    let ruleId: number;
    if (id == null) ruleId = createRule(db, body);
    else { updateRule(db, id, body); ruleId = id; }
    if (!body.past) return { id: ruleId, run: null };
    const scope = cleanScope(body.past);
    const rules = loadRules(db) as Ranked[];
    const rule = rules.find((r) => r.id === ruleId)!;
    const { items } = classify(db, rule, rules, scope);
    const selected = items.filter((i) => i.selected);
    const runId = applyRun(db, rule, scope, selected.map((i) => i.postingId));
    return { id: ruleId, run: runId == null ? null : { id: runId, changed: selected.length } };
  });
}

/**
 * Suggested rules' "fill in": the transactions with no category yet that a new rule catches get it, as one run per
 * rule, so it can be undone like any other.
 */
export function recordFillIn(db: DB, ruleId: number, postingIds: number[]): number | null {
  const rule = (loadRules(db) as Ranked[]).find((r) => r.id === ruleId);
  if (!rule) return null;
  return applyRun(db, rule, { from: null, to: null, exclude: new Set(), include: new Set() }, postingIds);
}

/** Put back everything a run changed, except what you've changed since. Kept as history, marked undone. */
export function undoRun(db: DB, runId: number) {
  return tx(db, () => {
    const run = db.prepare('SELECT id, rule_id, pattern, undone_at FROM rule_runs WHERE id = ?').get(runId) as { id: number; rule_id: number | null; pattern: string; undone_at: string | null } | undefined;
    if (!run) throw new ValidationError('That change was not found');
    if (run.undone_at) throw new ValidationError('That change was already undone');
    const changes = db.prepare('SELECT * FROM rule_run_changes WHERE run_id = ? ORDER BY id DESC').all(runId) as any[];
    let restored = 0, skipped = 0;
    for (const c of changes) {
      const p = db.prepare('SELECT p.id, p.category_id, p.category_run_id, t.kind FROM postings p JOIN transactions t ON t.id = p.transaction_id WHERE p.id = ?')
        .get(c.posting_id) as { id: number; category_id: number | null; category_run_id: number | null; kind: string } | undefined;
      // Changed since (by you, another rule or another run): that's newer than this run, so it stays.
      if (!p || p.category_id !== c.after_category_id || p.category_run_id !== runId) { skipped++; continue; }
      if (c.before_category_id != null) {
        const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(c.before_category_id) as { kind: string } | undefined;
        if (!cat || cat.kind !== p.kind) { skipped++; continue; }
      }
      try {
        recategorise(db, { postingId: p.id }, c.before_category_id,
          originOf({ category_source: c.before_source, category_rule_id: c.before_rule_id, category_basis: c.before_basis, category_run_id: c.before_run_id }));
        restored++;
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        skipped++;
      }
    }
    db.prepare("UPDATE rule_runs SET undone_at = datetime('now') WHERE id = ?").run(runId);
    return { id: runId, ruleId: run.rule_id, pattern: run.pattern, restored, skipped };
  });
}

/** A rule's past changes, newest first. */
export function ruleRuns(db: DB, ruleId: number) {
  return (db.prepare(
    `SELECT r.id, r.created_at, r.from_date, r.to_date, r.changed, r.undone_at, c.name AS category_name
     FROM rule_runs r LEFT JOIN categories c ON c.id = r.category_id WHERE r.rule_id = ? ORDER BY r.id DESC`,
  ).all(ruleId) as any[]).map((r) => ({
    id: r.id, createdAt: r.created_at, from: r.from_date, to: r.to_date, changed: r.changed, undone: !!r.undone_at, categoryName: r.category_name,
  }));
}

export interface CategoryWhy {
  postingId: number;
  categoryName: string;
  /** null: Coil didn't record how it got its category. */
  source: CategorySource | null;
  rule?: { id: number | null; pattern: string; matchType: string; exists: boolean };
  run?: { id: number; createdAt: string; changed: number; undone: boolean };
  history?: { transactionId: number; date: string; description: string };
  smart?: { matched: string };
  bill?: { name: string };
  movedFrom?: string;
  payback?: { forDescription: string };
}

/** "Why this category?": only what's stored, for each posting that has a category. */
export function whyCategory(db: DB, transactionId: number): CategoryWhy[] {
  const ps = db.prepare(
    `SELECT p.id, p.category_id, c.name AS category_name, p.category_source, p.category_rule_id, p.category_basis, p.category_run_id
     FROM postings p JOIN categories c ON c.id = p.category_id WHERE p.transaction_id = ? ORDER BY p.id`,
  ).all(transactionId) as any[];
  const back = moneyBackFor(db, [transactionId]).get(transactionId);
  return ps.map((p) => {
    const o = originOf(p);
    const why: CategoryWhy = { postingId: p.id, categoryName: p.category_name, source: o?.source ?? null };
    const b = o?.basis ?? {};
    if (o?.source === 'rule') {
      const exists = o.ruleId != null && !!db.prepare('SELECT 1 FROM rules WHERE id = ?').get(o.ruleId);
      why.rule = { id: exists ? o.ruleId! : null, pattern: String(b.pattern ?? ''), matchType: String(b.matchType ?? 'contains'), exists };
      if (o.runId != null) {
        const r = db.prepare('SELECT id, created_at, changed, undone_at FROM rule_runs WHERE id = ?').get(o.runId) as any;
        if (r) why.run = { id: r.id, createdAt: r.created_at, changed: r.changed, undone: !!r.undone_at };
      }
    } else if (o?.source === 'history' && b.transactionId != null) {
      why.history = { transactionId: Number(b.transactionId), date: String(b.date ?? ''), description: String(b.description ?? '') };
    } else if (o?.source === 'smart' && b.matched) {
      why.smart = { matched: String(b.matched) };
    } else if (o?.source === 'bill' && b.name) {
      why.bill = { name: String(b.name) };
    } else if (o?.source === 'you' && b.movedFrom) {
      why.movedFrom = String(b.movedFrom);
    }
    if (o?.source === 'payback' || back) {
      why.source = 'payback';
      if (back) why.payback = { forDescription: back.forDescription };
    }
    return why;
  });
}
