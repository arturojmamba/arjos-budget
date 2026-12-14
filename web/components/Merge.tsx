/**
 * One subscription under several bank descriptions (docs/specs/subscriptions.md): the sheet that shows what merging
 * would do, then merges; and a subscription's merges in its History, with Undo. Nothing in Transactions changes:
 * every payment keeps its description, category and account.
 */
import React, { useEffect, useState } from 'react';
import { api, type MergePreview, type MergeRecord, type MergeRequest, type Recurring } from '../api.ts';
import { money, shortDate, timeAgo } from '../format.ts';
import { Badge, Modal, Money, useApp, useConfirm, usePaged } from './ui.tsx';
import { Icon } from './Icon.tsx';
import {
  categoryNote, figureNote, figureRows, marks, mergedToast, mergeRecordLine, nextLine, previewLead, priceChangesLine, span, summaryLine, undoneToast,
} from '../mergeWords.ts';

/** Undo a merge, with the toast that says what happened. */
export async function undoMergeNow(id: number, toast: (m: string, k?: 'ok' | 'error') => void, refresh: () => void) {
  try {
    const r = await api.post<{ name: string; merged: string | null; unlinked: number; kept: number }>(`/api/recurring/merges/${id}/undo`, {});
    toast(undoneToast(r));
    refresh();
  } catch (e: any) { toast(e.message, 'error'); }
}

/**
 * What merging would do, worked out by the server exactly as saving would: the descriptions it groups, its payments
 * with what changed along the way, what it comes to, and the figures it changes. `dismiss` adds "Not the same
 * subscription" (from a suggestion).
 */
export function MergeSheet({ request, dismiss, onClose, onDone }: {
  request: MergeRequest; dismiss?: { a: string; b: string } | null; onClose: () => void; onDone?: () => void;
}) {
  const { toast, refresh, accounts } = useApp();
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.post<MergePreview>('/api/recurring/merges/preview', request)
      .then((p) => { if (live) { setPreview(p); setName(p.kept.name); } })
      .catch((e) => { if (live) setProblem(e.message); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(request)]);

  const pays = preview?.item.payments ?? [];
  const { rows, pager } = usePaged(pays, 6, String(pays.length));
  const accountName = (id: number) => accounts.find((a) => a.id === id)?.name ?? 'another account';

  async function merge(e?: React.FormEvent) {
    e?.preventDefault();
    if (!preview || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ id: number; name: string; merged: string | null; linked: number }>('/api/recurring/merges', { ...preview.request, name });
      onDone?.();
      onClose();
      toast(mergedToast(r), 'ok', { label: 'Undo', run: () => undoMergeNow(r.id, toast, refresh) });
      refresh();
    } catch (err: any) { setProblem(err.message); } finally { setBusy(false); }
  }

  async function notSame() {
    if (!dismiss) return;
    try {
      await api.post('/api/recurring/merges/dismiss', dismiss);
      toast("Kept apart. Coil won't suggest these together again");
      onClose();
      refresh();
    } catch (err: any) { toast(err.message, 'error'); }
  }

  const title = preview ? `Merge into ${preview.kept.name}` : 'Merge';
  const footer = <>
    {dismiss && <button type="button" className="btn" onClick={notSame} aria-label="Not the same subscription: keep them apart">Not the same</button>}
    <span className="spacer" />
    <button type="button" className="btn" onClick={onClose}>Cancel</button>
    <button type="submit" form="merge-form" className="btn btn-primary" disabled={!preview || busy}>Merge</button>
  </>;
  if (problem && !preview) return <Modal title={title} onClose={onClose}><p className="form-error" role="alert">{problem}</p></Modal>;
  if (!preview) return <Modal title={title} onClose={onClose}><div className="loading" /></Modal>;
  const s = preview.item.summary;
  const cats = categoryNote(preview);

  return (
    <Modal title={title} onClose={onClose} footer={footer}>
      <form id="merge-form" className="form merge" onSubmit={merge}>
        <p className="cover-lead">{previewLead(preview)}</p>
        {preview.warning && (
          <p className="merge-warn" role="note"><Icon name="alert" size={16} /> <span>Coil thinks these are two subscriptions: {preview.warning.charAt(0).toLowerCase() + preview.warning.slice(1)}. Merge only if you're sure.</span></p>
        )}

        <div className="merge-figures" aria-label="What it comes to">
          <div><span className="muted small">Price now</span><strong className="figure-sm">{s.current != null ? money(s.current) : '—'}</strong><span className="muted small">{summaryLine(preview).split(' · ')[0]}</span></div>
          <div><span className="muted small">Paid in total</span><strong className="figure-sm">{money(s.total)}</strong><span className="muted small">{s.count} payments · {span(s.first, s.last)}</span></div>
          <div><span className="muted small">Next payment</span><strong className="figure-sm">{s.next ? shortDate(s.next) : '—'}</strong><span className="muted small">{s.next ? 'Expected' : nextLine(preview)}</span></div>
        </div>
        {s.priceChanges.length > 0 && (
          <p className="muted small merge-changes">{priceChangesLine(s.priceChanges)}</p>
        )}

        <div className="cover-impact">
          <span className="field-label">Paid as</span>
          <ul>
            {preview.item.names.map((n) => (
              <li key={`${n.pattern}|${n.accountId}`} className="cover-row">
                <span className="grow merge-name" title={n.pattern.toUpperCase()}>{n.pattern.toUpperCase()}</span>
                <span className="muted">{n.accountName}</span>
                <span className="muted nowrap">{n.count ? `${n.count} · ${span(n.first, n.last)}` : 'none yet'}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <span className="field-label">Payments</span>
          <ul className="history-list merge-history">
            {rows.map((p) => {
              const m = marks(preview, p.transactionId, accountName);
              return (
                <li key={p.transactionId}>
                  <span className="nowrap">{shortDate(p.date)}</span>
                  <span className="grow merge-pay">
                    <span className="merge-name" title={p.description}>{p.description}</span>
                    <span className="muted small">{p.accountName}{m.length ? ' · ' : ''}{m.map((x) => <Badge key={x} tone="info">{x}</Badge>)}</span>
                  </span>
                  <Money value={p.amount} className="strong-sm" />
                </li>
              );
            })}
          </ul>
          {pager}
        </div>

        <div className="cover-impact" aria-live="polite">
          <span className="field-label">Before and after</span>
          <ul>
            {figureRows(preview).map((r) => (
              <li key={r.label} className="cover-row">
                <span className="grow">{r.label}</span>
                <Money value={r.before} className="muted" />
                <Icon name="chevron-right" size={14} className="muted" />
                <Money value={r.after} className="cover-after" />
              </li>
            ))}
          </ul>
          <p className="muted small">{figureNote(preview)} Every payment keeps its description, category and account; nothing in Transactions changes.</p>
        </div>
        {cats && <p className="muted small">{cats}</p>}

        {preview.nameChoices.length > 1 && (
          <fieldset className="merge-namechoice">
            <legend className="field-label">Name to keep</legend>
            {preview.nameChoices.map((n) => (
              <label key={n} className="check"><input type="radio" name="merge-name" checked={name === n} onChange={() => setName(n)} /><span>{n}</span></label>
            ))}
          </fieldset>
        )}
        {problem && <p className="form-error" role="alert">{problem}</p>}
      </form>
    </Modal>
  );
}

/** A subscription's merges, newest first, with Undo. Shown at the top of its History. */
export function MergeHistory({ item }: { item: Recurring }) {
  const { toast, refresh } = useApp();
  const [confirm, confirmEl] = useConfirm();
  if (!item.merges.length) return null;
  async function undo(m: MergeRecord) {
    const msg = m.fromName
      ? `${m.fromName} goes back to being tracked on its own, as it was before.`
      : `${m.names.map((n) => n.toUpperCase()).join(', ')} stop counting as ${item.name}, and the ${m.linked === 1 ? 'payment' : `${m.linked} payments`} it linked go back to everyday spending.`;
    if (!(await confirm(msg, { title: 'Undo this merge?', label: 'Undo merge' }))) return;
    await undoMergeNow(m.id, toast, refresh);
  }
  return (
    <div className="cover-history merge-records">
      <span className="field-label">Merged</span>
      <ul>
        {item.merges.map((m) => (
          <li key={m.id} className={`cover-row ${m.undoneAt ? 'cover-undone' : ''}`}>
            <span className="grow">{mergeRecordLine(m)} <span className="muted small">· {timeAgo(m.createdAt)}</span></span>
            {m.undoneAt ? <span className="muted small">Undone</span> : <button type="button" className="link-btn small" onClick={() => undo(m)}>Undo</button>}
          </li>
        ))}
      </ul>
      {confirmEl}
    </div>
  );
}
