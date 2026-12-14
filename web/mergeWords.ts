/**
 * The words for merging subscriptions (docs/specs/subscriptions.md), kept apart from React so
 * tests/merge-words.test.ts can check them.
 */
import type { MergePreview, MergeSuggestion } from './api.ts';
import { FREQUENCY_LABELS, money, shortDate } from './format.ts';

/** "Jan–Jun 2026", "Mar 2026", "Nov 2025–Feb 2026". */
export function span(first: string | null, last: string | null): string {
  if (!first || !last) return '';
  const m = (iso: string, year: boolean) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { month: 'short', ...(year ? { year: 'numeric' } : {}) });
  if (first.slice(0, 7) === last.slice(0, 7)) return m(last, true);
  return first.slice(0, 4) === last.slice(0, 4) ? `${m(first, false)}–${m(last, true)}` : `${m(first, true)}–${m(last, true)}`;
}

const payments = (n: number) => (n === 1 ? '1 payment' : `${n} payments`);

/** The headline of a suggestion in Found in your transactions. */
export function suggestionTitle(s: MergeSuggestion): string {
  if (s.kind === 'items') {
    return s.resumed ? `${s.into.name} looks like ${s.from!.name} back again` : `${s.into.name} and ${s.from!.name} look like one subscription`;
  }
  const n = s.names[0];
  return `${s.into.name} is also paid as ${n.description}${s.otherAccount ? ` on ${n.accountName}` : ''}`;
}

/** The detail under it. */
export function suggestionDetail(s: MergeSuggestion): string {
  const bits = [payments(s.count), money(s.total), span(s.first, s.last)];
  if (s.kind === 'items') bits.unshift(`${s.from!.name}${s.from!.active ? '' : ' (ended)'}`);
  else bits.push('not counted as ' + s.into.name + ' yet');
  return bits.filter(Boolean).join(' · ');
}

/** One sentence on what merging does. */
export function previewLead(p: MergePreview): string {
  if (p.merged) {
    return `${p.kept.name} is kept: it was paid most recently. ${p.merged.name} stops, and its payments count as ${p.kept.name}'s from now on.`;
  }
  const names = p.request.names ?? [];
  return `${payments(p.linked)} ${p.linked === 1 ? 'becomes' : 'become'} ${p.kept.name}'s, and new ones under ${names.length === 1 ? 'that description' : 'these descriptions'} will too.`;
}

/** "Monthly · £12.99 now · £117.86 in total since Feb 2026". */
export function summaryLine(p: MergePreview): string {
  const s = p.item.summary;
  return [
    FREQUENCY_LABELS[s.frequency],
    s.current != null ? `${money(s.current)} now` : null,
    `${money(s.total)} paid${s.first ? ` since ${span(s.first, s.first)}` : ''}`,
  ].filter(Boolean).join(' · ');
}

export function nextLine(p: MergePreview): string {
  const s = p.item.summary;
  if (s.next) return `Next payment expected ${shortDate(s.next)}`;
  return s.last ? `No payment since ${shortDate(s.last)}` : 'No payments yet';
}

/** What the payment history marks on a payment: a new price, a new account, or the first after a gap. */
export function marks(p: MergePreview, transactionId: number, accountName: (id: number) => string): string[] {
  const s = p.item.summary;
  const pay = p.item.payments.find((x) => x.transactionId === transactionId);
  if (!pay) return [];
  const out: string[] = [];
  const change = s.priceChanges.find((c) => c.date === pay.date && c.to === pay.amount);
  if (change) out.push(`${change.to > change.from ? 'Up' : 'Down'} from ${money(change.from)}`);
  const move = s.moves.find((m) => m.date === pay.date && m.toAccountId === pay.accountId);
  if (move) out.push(`Moved from ${accountName(move.fromAccountId)}`);
  const gap = s.gaps.find((g) => g.to === pay.date);
  if (gap) out.push(`Back after a gap since ${shortDate(gap.from)}`);
  return out;
}

export interface FigureRow { label: string; before: number; after: number }

/** The before-and-after rows that change. Free to spend and still to pay only show when they move. */
export function figureRows(p: MergePreview): FigureRow[] {
  const rows: FigureRow[] = [
    { label: 'Regular costs a month', before: p.before.regular, after: p.after.regular },
    { label: 'Bills still to pay this month', before: p.before.billsRemaining, after: p.after.billsRemaining },
    { label: 'Everyday spending this month', before: p.before.everyday, after: p.after.everyday },
    { label: 'Free to spend', before: p.before.free, after: p.after.free },
  ];
  return rows.filter((r, i) => i === 0 || r.before !== r.after);
}

/** Why the figures change, in a sentence, or that they don't. */
export function figureNote(p: MergePreview): string {
  const rows = figureRows(p);
  const moved = rows.some((r) => r.before !== r.after);
  if (!moved) return 'Nothing you see this month changes: it just keeps the history together.';
  if (p.after.regular < p.before.regular) return 'It was counted twice: once for each.';
  return 'Payments Coil was waiting for have come in under the other description, so they stop counting twice.';
}

/** The categories its payments are in, when they differ. They stay as they are. */
export function categoryNote(p: MergePreview): string | null {
  const c = p.item.categories;
  if (c.length < 2) return null;
  return `Its payments are in ${c.map((x) => `${x.name} (${x.n})`).join(' and ')}. They stay as they are; a rule can put them together.`;
}

export function mergedToast(r: { name: string; merged: string | null; linked: number }): string {
  return r.merged ? `${r.merged} merged into ${r.name}` : `${r.name}: ${payments(r.linked)} added`;
}

export function undoneToast(r: { name: string; merged: string | null; unlinked: number; kept: number }): string {
  const head = r.merged ? `${r.merged} is back on its own` : `Merge undone`;
  const tail = r.kept ? ` · ${payments(r.kept)} changed since ${r.kept === 1 ? 'was' : 'were'} left as ${r.kept === 1 ? 'it was' : 'they were'}` : '';
  return head + tail;
}

/** A merge in an item's History. */
export function mergeRecordLine(m: { fromName: string | null; names: string[]; linked: number }): string {
  if (m.fromName) return `Merged ${m.fromName} into this`;
  return `Added ${m.names.map((n) => n.toUpperCase()).join(', ')}${m.linked ? ` · ${payments(m.linked)}` : ''}`;
}

/** "Price changes: £10.99 › £11.99 in Oct 2026", or a count when there are too many to read (two prices side by side). */
export function priceChangesLine(changes: { date: string; from: number; to: number }[]): string {
  if (changes.length > 3) return `The price changed ${changes.length} times`;
  return `Price changes: ${changes.map((c) => `${money(c.from)} › ${money(c.to)} in ${span(c.date, c.date)}`).join(' · ')}`;
}
