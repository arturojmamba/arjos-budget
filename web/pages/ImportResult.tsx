import React from 'react';
import { api } from '../api.ts';
import { dayMonth, monthLabel, shortDate } from '../format.ts';
import { checkTarget } from '../importCheck.ts';
import { Money, useApp, useConfirm } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { navigate } from '../router.ts';

export interface ImportLine { date: string; description: string; amount: number; note?: string }

/** What one import did, as the page shows it once it's done. */
export interface ImportOutcome {
  batchId: number; accountId: number; accountName: string; accountType?: string;
  filename: string | null; from: string | null; to: string | null;
  created: number; matched: number; skipped: number; rulesCreated: number; late?: number;
  /** The rows behind each count, from what was sent. Left out if the server's counts differ (its safety net skipped something). */
  lines: { created: ImportLine[]; matched: ImportLine[]; skipped: ImportLine[] } | null;
  anchor: { date: string; balance: number } | null;
  uncategorised: number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What Undo does, as undoImportBatch and its tests say: it deletes what the import created, puts back
 * the existing transactions it linked, moved or paired, and drops its skipped rows. It leaves the
 * balance it set and any rules it made.
 */
export function UndoImportMessage({ created, matched, accountName, balance, rulesCreated }: {
  created: number; matched: number; accountName: string;
  /** The balance this import set, when known. Undefined: it may or may not have set one. */
  balance?: { date: string; balance: number } | null; rulesCreated?: number;
}) {
  return (
    <ul className="confirm-list">
      {created > 0 && <li><strong>{created === 1 ? 'The transaction it created is' : `The ${created} transactions it created are`} deleted</strong>, with anything you've changed on {created === 1 ? 'it' : 'them'} since.</li>}
      {matched > 0 && <li><strong>{matched === 1 ? 'The existing transaction it matched stays' : `The ${matched} existing transactions it matched stay`}</strong>, put back as {matched === 1 ? 'it was' : 'they were'} before the import and no longer marked as imported. Import the file again and {matched === 1 ? 'it matches' : 'they match'} again.</li>}
      <li><strong>Not undone:</strong>{' '}
        {balance === undefined ? <>the balance it set for {accountName}, if it set one, and any rules it made.</>
          : <>{balance ? <>the balance of <Money value={balance.balance} /> for {accountName} on {shortDate(balance.date)}</> : <>{accountName}'s balance</>}
            {rulesCreated ? <> and the {rulesCreated === 1 ? 'rule' : `${rulesCreated} rules`} it made</> : null}.</>}
      </li>
    </ul>
  );
}

export function ImportResult({ o, onUndone, onDismiss }: { o: ImportOutcome; onUndone: () => void; onDismiss: () => void }) {
  const { refresh, toast } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const target = checkTarget(o);
  const month = o.from && o.to && o.from.slice(0, 7) === o.to.slice(0, 7) ? monthLabel(o.from.slice(0, 7)) : null;
  const debtPage = o.accountType === 'credit_card' || o.accountType === 'loan';

  async function undo() {
    const ok = await confirm(
      <UndoImportMessage created={o.created} matched={o.matched} accountName={o.accountName} balance={o.anchor} rulesCreated={o.rulesCreated} />,
      { label: 'Undo import', danger: true, title: `Undo this import of ${o.filename ?? 'the statement'}?` },
    );
    if (!ok) return;
    await api.del(`/api/imports/${o.batchId}`);
    toast('Import undone');
    refresh();
    onUndone();
  }

  const column = (n: number, title: string, lines: ImportLine[] | undefined, note?: string) => (
    <div className="import-outcome-col">
      <p className="import-outcome-n">{n}</p>
      <p className="import-outcome-t">{title}</p>
      {lines && lines.length > 0 && (
        <ul>
          {[...lines].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8).map((l, i) => (
            <li key={i}>
              <span className="import-outcome-date">{dayMonth(l.date).day} {dayMonth(l.date).month}</span>
              <span className="import-outcome-what">{l.description}{l.note && <span className="muted"> · {l.note}</span>}</span>
              <Money value={l.amount} abs={l.amount < 0} sign={l.amount > 0} className={l.amount > 0 ? 'amt-in' : ''} />
            </li>
          ))}
          {lines.length > 8 && <li className="import-outcome-more muted">and {lines.length - 8} more</li>}
        </ul>
      )}
      {note && <p className="muted small">{note}</p>}
    </div>
  );

  return (
    <section className="card import-result" aria-labelledby="import-result-title">
      <header className="import-result-head">
        <span className="import-result-ok" aria-hidden="true"><Icon name="check" size={18} /></span>
        <div className="grow">
          <h2 id="import-result-title">{month ? `${month} imported into ${o.accountName}` : `Imported into ${o.accountName}`}</h2>
          <p className="muted small">{o.filename ?? 'Statement'}{o.from && o.to ? ` · ${shortDate(o.from)} to ${shortDate(o.to)}` : ''}</p>
        </div>
        <button className="icon-btn" onClick={onDismiss} aria-label="Close this summary" title="Close"><Icon name="x" size={16} /></button>
      </header>

      <div className="import-outcome">
        {column(o.created, 'Created', o.lines?.created)}
        {column(o.matched, o.matched === 1 ? 'Matched to an existing entry' : 'Matched to existing entries', o.lines?.matched,
          o.matched ? 'Already in Coil, now marked as on this statement. Nothing new was added for these.' : undefined)}
        {column(o.skipped, 'Left out', o.lines?.skipped)}
      </div>

      {(o.anchor || o.rulesCreated > 0 || o.uncategorised > 0 || !!o.late) && (
        <ul className="import-result-also">
          {o.anchor && <li><Icon name="check" size={14} /><span>{o.accountName} balance set to <strong><Money value={o.anchor.balance} /></strong> at the end of {shortDate(o.anchor.date)}, from the statement.</span></li>}
          {o.rulesCreated > 0 && <li><Icon name="check" size={14} /><span>{plural(o.rulesCreated, 'new rule')} for future imports.</span></li>}
          {o.uncategorised > 0 && <li><Icon name="info" size={14} /><span>{plural(o.uncategorised, 'entry', 'entries')} came in without a category. Overview lists them under Needs you.</span></li>}
          {!!o.late && <li className="tone-warn"><Icon name="alert" size={14} /><span>{o.late} {o.late === 1 ? 'is' : 'are'} dated before the balance you confirmed for {o.accountName}: <a href={debtPage ? '#/debts' : '#/accounts'}>check whether {o.late === 1 ? 'it was' : 'they were'} included</a>.</span></li>}
        </ul>
      )}

      <div className="import-result-actions">
        <button className="btn btn-primary" onClick={() => navigate(target.path)}><Icon name="list" size={16} /> {target.label} in {o.accountName}</button>
        {(o.created > 0 || o.matched > 0) && <button className="btn" onClick={undo}><Icon name="undo" size={16} /> Undo this import…</button>}
      </div>
      {confirmNode}
    </section>
  );
}
