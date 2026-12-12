/**
 * The words for Sprint 4's rule dialog and "Why this category?" (docs/specs/rules.md), kept apart from React so
 * tests/rule-words.test.ts can check them.
 */
import { money, shortDate } from './format.ts';

export type PastGroup = 'change' | 'right' | 'kept' | 'other' | 'never';
export interface PastItem {
  transactionId: number; postingId: number; date: string; description: string; amount: number; accountName: string;
  categoryId: number | null; categoryName: string | null; group: PastGroup; reason?: string;
  otherRule?: { id: number; pattern: string; why: 'priority' | 'longer' | 'newer'; categoryName: string | null };
  takesOverFrom?: { ruleId: number | null; pattern: string }; paybacks: number; selected: boolean;
}
export interface PastPreview {
  allowed: boolean;
  counts: Record<PastGroup, number> & { matched: number; selected: number };
  items: PastItem[]; noLongerMatch: number; takesOver: { pattern: string; count: number }[]; paybacks: number;
  budgets: { month: string; budgetId: number; name: string; before: number; after: number; change: 'over' | 'under' }[];
}
export type RangeChoice = '12m' | 'all' | 'custom';
export interface PastChoice { on: boolean; range: RangeChoice; from: string; to: string; exclude: Set<number>; include: Set<number> }

export const newPastChoice = (): PastChoice => ({ on: false, range: '12m', from: '', to: '', exclude: new Set(), include: new Set() });

/** The dates a choice covers, as the server takes them. */
export function pastScope(c: PastChoice, today: string) {
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const [from, to] = c.range === 'all' ? [null, null] : c.range === '12m' ? [yearAgo, today] : [c.from || null, c.to || null];
  return { from, to, exclude: [...c.exclude], include: [...c.include] };
}

export const RANGE_WORDS: Record<RangeChoice, string> = { '12m': 'in the last 12 months', all: 'in all your transactions', custom: 'in those dates' };
export const KEPT_WORDS: Record<string, string> = {
  you: 'you chose it', unrecorded: 'how it was set wasn’t recorded', split: 'split across categories', refund: 'a refund',
  skipped: 'you left it without one', bill: 'the category of its bill',
};
export const WHY_FIRST: Record<string, string> = { longer: 'it’s longer, so it’s checked first', newer: 'it’s newer, so it’s checked first', priority: 'it’s set to be checked first' };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const joinWords = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
export const left = (p: number) => (p < 0 ? `${money(-p)} over` : `${money(p)} left`);
export const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

/** The sentence above the choice: what the rule matches among the transactions you have. */
export function pastSummary(p: PastPreview, range: RangeChoice): string {
  const c = p.counts;
  if (!c.matched) return `Nothing you already have matches ${RANGE_WORDS[range]}.`;
  const parts = [
    c.change ? `${c.change} would change` : '',
    c.right ? `${c.right} ${c.right === 1 ? 'is' : 'are'} already right` : '',
    c.kept ? `${c.kept} ${c.kept === 1 ? 'is' : 'are'} kept as ${c.kept === 1 ? 'it is' : 'they are'}` : '',
    c.other ? `another rule handles ${c.other}` : '',
    c.never ? `${c.never} can’t be changed by a rule (transfers, money back, or the other kind of category)` : '',
  ].filter(Boolean);
  return `${c.matched} match ${RANGE_WORDS[range]}: ${joinWords(parts)}.`;
}

/** What Undo did, in words. */
export function undoneMessage(r: { restored: number; skipped: number }) {
  const back = `${r.restored} put back`;
  if (!r.skipped) return back;
  return `${back}. ${r.skipped} you’ve changed since ${r.skipped === 1 ? 'was' : 'were'} left as ${r.skipped === 1 ? 'it is' : 'they are'}`;
}

export interface CategoryWhy {
  postingId: number; categoryName: string; source: 'you' | 'rule' | 'history' | 'smart' | 'payback' | 'bill' | null;
  rule?: { id: number | null; pattern: string; matchType: string; exists: boolean };
  run?: { id: number; createdAt: string; changed: number; undone: boolean };
  history?: { transactionId: number; date: string; description: string };
  smart?: { matched: string }; bill?: { name: string }; movedFrom?: string; payback?: { forDescription: string };
}

const MATCH_WORDS: Record<string, string> = { contains: 'contains', starts_with: 'starts with', exact: 'is exactly', regex: 'matches' };

/** "Why this category?" in words: only what Coil stored. */
export function whyWords(w: CategoryWhy): string {
  switch (w.source) {
    case 'you': return w.movedFrom ? `You moved it here from ${w.movedFrom} when you deleted that category.` : 'You chose it.';
    case 'rule': {
      const r = w.rule!;
      const rule = `Your rule: the description ${MATCH_WORDS[r.matchType] ?? 'contains'} “${r.pattern}” › ${w.categoryName}${r.exists ? '' : ', a rule you’ve since deleted'}.`;
      if (!w.run) return rule;
      const others = w.run.changed - 1;
      return `${rule} It changed this past transaction ${shortDate(w.run.createdAt.slice(0, 10))}${others > 0 ? `, with ${plural(others, 'other')}` : ''}.`;
    }
    case 'history': return w.history ? `Filed like your last payment at ${w.history.description} (${shortDate(w.history.date)}).` : 'Filed like your last payment there.';
    case 'smart': return w.smart ? `Coil recognised “${w.smart.matched}” in its list of well-known places.` : 'Coil recognised the name in its list of well-known places.';
    case 'payback': return w.payback ? `It’s money back for ${w.payback.forDescription}, so it follows that payment.` : 'It’s money back, so it follows the payment it’s for.';
    case 'bill': return w.bill ? `It’s the category of your bill ${w.bill.name}.` : 'It’s the category of its bill.';
    default: return 'Coil didn’t record how this got its category.';
  }
}

