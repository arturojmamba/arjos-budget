/**
 * Running the preview again (Flip signs, a new column mapping) gives fresh rows. The choices you
 * made on the old ones (Skip, Spending/Income/Transfer, the category, the other account, Remember)
 * carry over to the same row, so flipping the signs doesn't throw away your categorising.
 * A link to an existing entry or a paired transfer depends on what the new preview found, so
 * those come from the new preview; so does anything about the amount's sign (paying back).
 */
export interface ChoiceRow {
  index: number; status: string; action: string; kind: string;
  categoryId: number | null; transferAccountId: number | null; suggestionSource: string;
  remember?: boolean; touched?: boolean; filledFrom?: number | null; paysBack?: unknown;
}

export function keepChoices<R extends ChoiceRow>(prev: R[], next: R[]): R[] {
  const before = new Map(prev.filter((r) => r.touched).map((r) => [r.index, r]));
  return next.map((n) => {
    const p = before.get(n.index);
    if (!p || n.status === 'duplicate' || n.status === 'error') return n;
    if (p.action === 'skip') return { ...n, action: 'skip', touched: true };
    if (p.action !== 'create') return n;
    return {
      ...n, action: 'create', kind: p.kind, categoryId: p.categoryId, transferAccountId: p.transferAccountId,
      suggestionSource: p.suggestionSource, remember: p.remember, filledFrom: p.filledFrom, paysBack: undefined, touched: true,
    };
  });
}
