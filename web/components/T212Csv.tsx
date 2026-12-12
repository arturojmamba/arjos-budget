/**
 * Trading 212's CSV export, checked before it's imported (server/t212csv.ts): what's new, what Coil already
 * has from the sync or an earlier export, and what it doesn't import, each with its reason.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { AccountSelect, Badge, Card, Field, Segmented, useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { money, shortDate } from '../format.ts';

type Status = 'new' | 'already' | 'synced' | 'ignored' | 'unsupported' | 'error';
interface Row { index: number; action: string; kind: string; time: string | null; ticker: string | null; name: string | null; shares: number | null; amount: number | null; status: Status; note: string | null }
interface Preview {
  rows: Row[]; counts: Record<Status, number>; from: string | null; to: string | null; unsupportedActions: string[];
  effect: { putIn: number; dividends: number; interest: number; realised: number; bought: number; sold: number; fees: number };
}

const STATUS: Record<Status, { label: string; tone?: 'good' | 'info' | 'warn' | 'bad' }> = {
  new: { label: 'New', tone: 'good' },
  already: { label: 'Already imported' },
  synced: { label: 'From the sync', tone: 'info' },
  ignored: { label: 'No effect' },
  unsupported: { label: 'Not imported', tone: 'warn' },
  error: { label: 'Can’t read', tone: 'bad' },
};

export function T212CsvPreview({ file, onDone, onCancel }: { file: { name: string; text: string }; onDone: (msg: string) => void; onCancel: () => void }) {
  const { accounts, refresh, toast } = useApp();
  const investments = accounts.filter((a) => a.type === 'investment' && !a.archived);
  const [accountId, setAccountId] = useState<number | null>(() => (investments.find((a) => /trading ?212/i.test(`${a.institution ?? ''} ${a.name}`)) ?? investments[0])?.id ?? null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<'all' | 'new' | 'skipped'>('all');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    setError(null);
    api.post<Preview>('/api/t212/csv/preview', { accountId, csv: file.text }).then(setPreview, (e) => { setPreview(null); setError(e.message); });
  }, [accountId, file.text]);

  const rows = useMemo(() => (preview?.rows ?? []).filter((r) => show === 'all' || (show === 'new' ? r.status === 'new' : r.status !== 'new')), [preview, show]);

  async function commit() {
    if (!accountId || !preview) return;
    setBusy(true);
    try {
      const out = await api.post<{ added: number }>('/api/t212/csv/commit', { accountId, csv: file.text, filename: file.name });
      refresh();
      onDone(out.added ? `${out.added} Trading 212 row${out.added === 1 ? '' : 's'} imported` : 'Nothing new: Coil already had all of it');
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  }

  const e = preview?.effect;
  return (
    <Card className="t212-csv">
      <div className="import-head">
        <div>
          <h2 className="import-title"><Icon name="file" size={18} /> {file.name}</h2>
          <p className="muted small">Trading 212 export{preview?.from && preview.to ? <> · {shortDate(preview.from)} to {shortDate(preview.to)}</> : null}{preview ? ` · ${preview.rows.length} rows` : ''}</p>
        </div>
        <div className="row gap">
          <button className="btn" onClick={onCancel}>Cancel</button>
        </div>
      </div>
      <div className="t212-account"><Field label="Import into"><AccountSelect value={accountId} onChange={setAccountId} /></Field></div>
      {!investments.length && <p className="hint-box hint-warn"><Icon name="info" size={16} /> Add your Trading 212 account (an investment account) first.</p>}
      {error && <p className="form-error">{error}</p>}
      {preview && e && (
        <>
          <dl className="t212-effect">
            <div><dt>Money put in</dt><dd className="num">{money(e.putIn)}</dd><span className="small muted">Deposits, withdrawals and transfers in</span></div>
            <div><dt>Dividends</dt><dd className="num">{money(e.dividends)}</dd><span className="small muted">Returns, not money put in</span></div>
            <div><dt>Interest</dt><dd className="num">{money(e.interest)}</dd><span className="small muted">Returns</span></div>
            <div><dt>Gain on sales</dt><dd className="num">{money(e.realised)}</dd><span className="small muted">{money(e.sold)} sold, {money(e.bought)} bought</span></div>
          </dl>
          <div className="import-chips">
            {(Object.keys(STATUS) as Status[]).filter((s) => preview.counts[s]).map((s) => <Badge key={s} tone={STATUS[s].tone}>{preview.counts[s]} {STATUS[s].label.toLowerCase()}</Badge>)}
          </div>
          {preview.unsupportedActions.length > 0 && (
            <p className="hint-box hint-warn"><Icon name="info" size={16} /> Not imported: {preview.unsupportedActions.map((a) => `“${a}”`).join(', ')}. Each row says why.</p>
          )}
          <div className="t212-bar">
            <Segmented value={show} onChange={(v) => setShow(v as typeof show)} options={[{ value: 'all', label: 'All' }, { value: 'new', label: `New (${preview.counts.new})` }, { value: 'skipped', label: 'Not imported' }]} />
            <button className="btn btn-primary" onClick={commit} disabled={busy || !accountId}>
              <Icon name="check" size={16} /> {busy ? 'Importing…' : preview.counts.new ? `Import ${preview.counts.new} row${preview.counts.new === 1 ? '' : 's'}` : 'Nothing new to import'}
            </button>
          </div>
          <ul className="t212-rows">
            {rows.map((r) => (
              <li key={r.index} className={`t212-row ${r.status}`}>
                <span className="t212-date num">{r.time ? shortDate(r.time.slice(0, 10)) : '—'}</span>
                <span className="t212-what"><strong>{r.action}</strong>{r.ticker ? <span className="muted">{r.name ?? r.ticker}{r.shares ? `, ${r.shares} shares` : ''}</span> : null}
                  {r.note && <span className="t212-note small">{r.note}</span>}</span>
                {/* Rows that change nothing show their amount plainly, without a direction. */}
                {r.status === 'unsupported' || r.status === 'ignored' || r.amount == null
                  ? <span className="num t212-amount muted">{r.amount == null ? '' : money(Math.abs(r.amount))}</span>
                  : <span className={`num t212-amount ${r.amount > 0 ? 'pos' : ''}`}>{`${r.amount > 0 ? '+' : ''}${money(r.amount)}`}</span>}
                <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** Trading 212 exports imported into an account, each with Undo. */
export function T212CsvImports({ accountId }: { accountId: number }) {
  const { refresh, toast } = useApp();
  const [confirm, confirmUi] = useConfirm();
  const [list, setList] = useState<{ id: number; filename: string | null; added: number; createdAt: string }[]>([]);
  const load = () => api.get<typeof list>(`/api/t212/csv/imports?accountId=${accountId}`).then(setList);
  useEffect(() => { load(); }, [accountId]);
  if (!list.length) return null;
  return (
    <Card title="Imported Trading 212 exports">
      <ul className="capture-list">
        {list.map((i) => (
          <li key={i.id} className="row gap">
            <span className="grow">{i.filename ?? 'Export'} <span className="muted small">· {i.added} rows · {shortDate(i.createdAt.slice(0, 10))}</span></span>
            <button className="link-btn" onClick={async () => {
              if (!(await confirm(`Remove the ${i.added} rows ${i.filename ?? 'this export'} added? Rows the Trading 212 sync also has stay.`, { label: 'Undo import', danger: true }))) return;
              await api.del(`/api/t212/csv/imports/${i.id}`); toast('Import undone'); load(); refresh();
            }}>Undo</button>
          </li>
        ))}
      </ul>
      {confirmUi}
    </Card>
  );
}
