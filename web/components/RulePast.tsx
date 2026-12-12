/**
 * Sprint 4 (docs/specs/rules.md): a rule's past transactions, its past changes with Undo, and "Why this category?".
 * Everything here is worked out by the server (server/rulepast.ts); the preview is exactly what saving does.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { money, shortDate, timeAgo } from '../format.ts';
import { KEPT_WORDS, WHY_FIRST, left, monthName, newPastChoice, pastScope, pastSummary, plural, undoneMessage, whyWords,
  type CategoryWhy, type PastChoice, type PastItem, type PastPreview, type RangeChoice } from '../ruleWords.ts';
export { newPastChoice, pastScope, type PastChoice };
import { navigate } from '../router.ts';
import { Segmented, useApp, usePaged, type ToastAction } from './ui.tsx';
import { Icon } from './Icon.tsx';

/** Fetches the preview as you edit the rule (a short pause after typing). */
export function usePastPreview(body: Record<string, unknown> | null, choice: PastChoice, today: string) {
  const [preview, setPreview] = useState<PastPreview | null>(null);
  const key = JSON.stringify([body, choice.range, choice.from, choice.to, [...choice.exclude], [...choice.include]]);
  useEffect(() => {
    if (!body) { setPreview(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api.post<PastPreview>('/api/rules/preview', { ...body, past: pastScope(choice, today) }).then((p) => live && setPreview(p), () => live && setPreview(null));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return preview;
}

/** The rule dialog's Past transactions section. */
export function PastTransactions({ preview, choice, setChoice, ruleCategory }: {
  preview: PastPreview | null; choice: PastChoice; setChoice: (c: PastChoice) => void; ruleCategory: string | null;
}) {
  const [tab, setTab] = useState<'change' | 'kept' | 'other'>('change');
  const items = preview?.items ?? [];
  const groups = useMemo(() => ({
    change: items.filter((i) => i.group === 'change'), kept: items.filter((i) => i.group === 'kept'), other: items.filter((i) => i.group === 'other'),
  }), [items]);
  const tabs = (['change', 'kept', 'other'] as const).filter((g) => groups[g].length);
  const shownTab = tabs.includes(tab) ? tab : tabs[0] ?? 'change';
  const { rows, pager } = usePaged(groups[shownTab], 6, `${shownTab}:${choice.range}:${choice.from}:${choice.to}`);
  if (!preview) return null;
  if (!preview.allowed) {
    return (
      <div className="past">
        <span className="field-label">Past transactions</span>
        <p className="muted small past-summary">A rule that makes a transfer or only renames applies to new transactions only.</p>
      </div>
    );
  }
  const toggle = (i: PastItem) => {
    const set = new Set(i.group === 'kept' ? choice.include : choice.exclude);
    set.has(i.transactionId) ? set.delete(i.transactionId) : set.add(i.transactionId);
    setChoice(i.group === 'kept' ? { ...choice, include: set } : { ...choice, exclude: set });
  };
  const allKept = groups.kept.every((i) => choice.include.has(i.transactionId));
  const tabLabel = { change: 'Would change', kept: 'Kept', other: 'Another rule' };
  return (
    <div className="past">
      <span className="field-label" id="past-label">Past transactions</span>
      <p className="past-summary">{pastSummary(preview, choice.range)}</p>
      <div className="past-controls">
        <Segmented value={choice.on ? 'past' : 'new'} onChange={(v) => setChoice({ ...choice, on: v === 'past' })}
          options={[{ value: 'new', label: 'New ones only' }, { value: 'past', label: 'Past ones too' }]} />
        <select value={choice.range} onChange={(e) => setChoice({ ...choice, range: e.target.value as RangeChoice })} aria-label="Which past transactions">
          <option value="12m">Last 12 months</option><option value="all">All time</option><option value="custom">Choose dates…</option>
        </select>
      </div>
      {choice.range === 'custom' && (
        <div className="grid-2">
          <label className="field"><span className="field-label">From</span><input type="date" value={choice.from} onChange={(e) => setChoice({ ...choice, from: e.target.value })} /></label>
          <label className="field"><span className="field-label">To</span><input type="date" value={choice.to} onChange={(e) => setChoice({ ...choice, to: e.target.value })} /></label>
        </div>
      )}
      {choice.on && tabs.length > 0 && (
        <>
          {tabs.length > 1 && (
            <Segmented value={shownTab} onChange={setTab} options={tabs.map((g) => ({ value: g, label: `${tabLabel[g]} · ${groups[g].length}` }))} />
          )}
          <div className="past-list" role="group" aria-label={tabLabel[shownTab]}>
            <ul>
              {rows.map((i) => {
                const name = <span className="past-name" title={i.description}>{i.description}</span>;
                const amount = <span className={i.amount > 0 ? 'tone-good' : ''}>{money(Math.abs(i.amount), {})}{i.amount > 0 ? ' in' : ''}</span>;
                const when = shortDate(i.date);
                if (i.group === 'other') {
                  return (
                    <li key={i.transactionId} className="past-row no-check">
                      {name}{amount}
                      <span className="past-what">{when} · {i.otherRule!.categoryName ?? 'a transfer'}, by “{i.otherRule!.pattern}”: {WHY_FIRST[i.otherRule!.why]}</span>
                    </li>
                  );
                }
                const id = `past-${i.transactionId}`;
                const from = i.categoryName ?? 'No category';
                const what = i.group === 'kept'
                  ? (i.selected ? <>{from} › <strong>{ruleCategory}</strong> · {KEPT_WORDS[i.reason ?? ''] ?? ''}</> : <>{from} · {KEPT_WORDS[i.reason ?? ''] ?? ''}</>)
                  : i.selected
                    ? <>{from} › <strong>{ruleCategory}</strong>{i.paybacks ? ` · ${plural(i.paybacks, 'pay-back')} ${i.paybacks === 1 ? 'moves' : 'move'} with it` : ''}{i.takesOverFrom ? ` · set by “${i.takesOverFrom.pattern}” now, which this takes over` : ''}</>
                    : <>{from}, stays · you unticked it</>;
                return (
                  <li key={i.transactionId} className="past-row">
                    <input type="checkbox" id={id} checked={i.selected} onChange={() => toggle(i)} aria-label={`${i.selected ? 'Change' : 'Leave'} ${i.description}, ${when}`} />
                    <label htmlFor={id} className="past-name" title={i.description}>{i.description}</label>{amount}
                    <span className="past-what">{when} · {what}</span>
                  </li>
                );
              })}
            </ul>
            {(pager || shownTab === 'kept') && (
              <div className="past-pager">
                {shownTab === 'kept'
                  ? <button type="button" className="link-btn" onClick={() => setChoice({ ...choice, include: allKept ? new Set() : new Set(groups.kept.map((i) => i.transactionId)) })}>
                      {allKept ? 'Untick all' : `Tick all ${groups.kept.length}`}</button>
                  : <span />}
                {pager}
              </div>
            )}
          </div>
          {preview.counts.selected > 0 && <PastImpact preview={preview} />}
        </>
      )}
      {preview.noLongerMatch > 0 && (
        <p className="muted small past-summary">{plural(preview.noLongerMatch, 'transaction')} this rule set before no longer {preview.noLongerMatch === 1 ? 'matches' : 'match'}: {preview.noLongerMatch === 1 ? 'it stays as it is' : 'they stay as they are'}.</p>
      )}
    </div>
  );
}

function PastImpact({ preview }: { preview: PastPreview }) {
  return (
    <div className="cover-impact" aria-live="polite">
      <span className="field-label">Before and after</span>
      {preview.budgets.length > 0 && (
        <ul>
          {preview.budgets.map((b) => (
            <li key={`${b.month}:${b.budgetId}`} className="cover-row">
              <span className="grow">{b.name} · {monthName(b.month)}</span>
              <span className={b.before < 0 ? 'tone-bad' : 'muted'}>{left(b.before)}</span>
              <Icon name="chevron-right" size={14} className="muted" />
              <span className={`cover-after ${b.after < 0 ? 'tone-bad' : ''}`}>{left(b.after)}</span>
            </li>
          ))}
        </ul>
      )}
      {preview.budgets.length === 0 && <p className="small">No budget goes over or back under.</p>}
      {preview.paybacks > 0 && <p className="small">{plural(preview.paybacks, 'pay-back')} {preview.paybacks === 1 ? 'moves' : 'move'} with {preview.paybacks === 1 ? 'its purchase' : 'their purchases'}.</p>}
      <p className="muted small">Only categories change, so Free to spend and your balances stay the same. Covers you made stay as they are.</p>
    </div>
  );
}

/** Undo a run, saying what happened. */
export function useUndoRun() {
  const { toast, refresh } = useApp();
  return async (runId: number, after?: () => void) => {
    try {
      const r = await api.post<{ restored: number; skipped: number }>(`/api/rules/runs/${runId}/undo`, {});
      toast(undoneMessage(r));
      refresh();
      after?.();
    } catch (e: any) { toast(e.message, 'error'); }
  };
}

/** The toast after saving a rule that changed past transactions. */
export function savedToast(changed: number, undo: () => void): [string, 'ok', ToastAction] {
  return [`Rule saved · ${plural(changed, 'past transaction')} changed`, 'ok', { label: 'Undo', run: undo }];
}

interface Run { id: number; createdAt: string; from: string | null; to: string | null; changed: number; undone: boolean; categoryName: string | null }

/** A rule's past changes, newest first, with Undo for each. */
export function PastChanges({ ruleId, version }: { ruleId: number; version: number }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [tick, setTick] = useState(0);
  const undo = useUndoRun();
  useEffect(() => { api.get<Run[]>(`/api/rules/${ruleId}/runs`).then(setRuns, () => setRuns([])); }, [ruleId, version, tick]);
  if (!runs?.length) return null;
  const span = (r: Run) => (!r.from && !r.to ? 'all time' : `${r.from ? shortDate(r.from) : 'the start'} to ${r.to ? shortDate(r.to) : 'today'}`);
  return (
    <div className="cover-history">
      <span className="field-label">Past changes</span>
      <ul>
        {runs.map((r) => (
          <li key={r.id} className={`cover-row ${r.undone ? 'cover-undone' : ''}`}>
            <span className="grow">{r.changed} to {r.categoryName ?? 'a category since deleted'}<span className="muted small"> · {span(r)} · {timeAgo(r.createdAt)}{r.undone ? ' · undone' : ''}</span></span>
            {!r.undone && <button type="button" className="btn btn-sm" onClick={() => undo(r.id, () => setTick((t) => t + 1))} aria-label={`Undo the change of ${plural(r.changed, 'transaction')}`}>Undo</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Under a transaction's category: "Why this category?", closed until you ask. */
export function WhyCategory({ transactionId, onClose }: { transactionId: number; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<CategoryWhy[] | null>(null);
  const undo = useUndoRun();
  useEffect(() => { if (open && !why) api.get<CategoryWhy[]>(`/api/transactions/${transactionId}/why`).then(setWhy, () => setWhy([])); }, [open, why, transactionId]);
  return (
    <>
      <button type="button" className="more-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron-right" size={14} />Why this category?
      </button>
      {open && why && (
        <div className="why reveal" aria-live="polite">
          {why.length === 0 && <p>It has no category.</p>}
          {why.map((w) => (
            <React.Fragment key={w.postingId}>
              <p>{why.length > 1 ? <strong>{w.categoryName}: </strong> : null}{whyWords(w)}</p>
              {(w.rule?.exists || (w.run && !w.run.undone)) && (
                <p className="why-actions">
                  {w.rule?.exists && <button type="button" className="link-btn" onClick={() => { onClose(); navigate(`/categories?tab=rules&rule=${w.rule!.id}`); }}>Open rule</button>}
                  {w.rule?.exists && w.run && !w.run.undone && ' · '}
                  {w.run && !w.run.undone && <button type="button" className="link-btn" onClick={() => undo(w.run!.id, onClose)}>Undo {w.run.changed === 1 ? 'that change' : `those ${w.run.changed}`}</button>}
                </p>
              )}
            </React.Fragment>
          ))}
        </div>
      )}
    </>
  );
}
