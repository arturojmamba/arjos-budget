import React, { useMemo, useRef, useState } from 'react';
import { api } from '../api.ts';
import { money, shortDate } from '../format.ts';
import { AccountSelect, Badge, Card, CategorySelect, Empty, Field, Modal, Money, NewCategoryModal, Segmented, useApp, useConfirm, useData, usePaged, usePageAdd } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { CaptureReview } from '../components/Captures.tsx';
import { isDocument, readFile, ReceiptPreview, StatementReadNote, type ReadFile } from '../components/Reader.tsx';
import { T212CsvPreview } from '../components/T212Csv.tsx';
import { navigate, useRoute } from '../router.ts';
import { keepChoices } from '../importChoices.ts';
import { ImportResult, UndoImportMessage, type ImportLine, type ImportOutcome } from './ImportResult.tsx';

type Kind = 'expense' | 'income' | 'transfer';
type Action = 'create' | 'skip' | 'link' | 'merge_transfer' | 'move';
interface Mapping { date: string; dateFormat?: 'DMY' | 'YMD' | 'MDY'; description: string[]; amount?: string; invert?: boolean; debit?: string; credit?: string; balance?: string }
interface Row {
  index: number; date: string | null; description: string; bankDescription: string; amount: number | null; balance: number | null; hash: string | null;
  status: 'new' | 'duplicate' | 'possible_duplicate' | 'transfer_match' | 'error'; error?: string;
  match?: { transactionId: number; postingId: number; date: string; description: string; accountName: string; fromAccountName?: string;
    /** An Apple Pay capture this row confirms, or might (review: why it needs checking). */
    capture?: { captureId: number; review?: 'tip' | 'several' | 'name'; tip?: number; others?: number; why?: string } };
  action: Action; kind: Kind; categoryId: number | null; transferAccountId: number | null; suggestionSource: string; smartMatch?: string; remember?: boolean;
  paysBack?: { owedId: number; name: string; forDescription: string; forDate: string };
  /** Category copied from the row with this index (same place). Changing that row again updates this one too. */
  filledFrom?: number | null;
  /** Edited during this import: stays in "Needs attention" so a misclick can still be put right. */
  touched?: boolean;
}
interface Preview {
  presetId: string | null; presetLabel: string; presetNote?: string; mapping: Mapping | null; headers: string[]; rows: Row[];
  anchor: { date: string; balance: number } | null; summary: Record<Row['status'], number>; dateRange: { from: string; to: string } | null;
}
interface ImportRecord { id: number; accountName: string; filename: string | null; importedAt: string; rowCount: number; created: number; matched: number; skipped: number }

type RecordedAs = 'spending' | 'refund' | 'income' | 'transfer' | 'link' | 'pair' | 'move' | 'already' | 'skip';
const RECORDED_AS: [RecordedAs, string][] = [
  ['spending', 'Spending'], ['refund', 'Refund'], ['income', 'Income'], ['transfer', 'Transfer'], ['link', 'Link to existing'],
  ['pair', 'Pair as one transfer'], ['move', 'Move to this card'], ['already', 'Already imported'], ['skip', 'Skip'],
];
/** What the "How to record it" column currently says for a row. */
function recordedAs(r: Row): RecordedAs | null {
  if (r.status === 'error') return null;
  if (r.status === 'duplicate') return 'already';
  if (r.action === 'skip') return 'skip';
  if (r.action === 'link') return 'link';
  if (r.action === 'merge_transfer') return 'pair';
  if (r.action === 'move') return 'move';
  if (r.kind === 'transfer') return 'transfer';
  if (r.kind === 'income') return 'income';
  return (r.amount ?? 0) > 0 ? 'refund' : 'spending';
}
/** A row whose Remember box is shown: it would make a new rule. */
const canRemember = (r: Row) => r.action === 'create' && r.suggestionSource !== 'rule' && !!(r.categoryId || r.transferAccountId);

const merchantKey = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

/** The format picker offers file types only; bank layouts are recognised on their own. */
const FORMAT_PRESETS = ['ofx', 'qif'];

/** "CSV file", "OFX file"…: what was read, without naming the bank. */
function fileKind(name: string, presetId: string | null): string {
  if (presetId === 'ofx') return 'OFX file';
  if (presetId === 'qif') return 'QIF file';
  const ext = name.split('.').pop()?.toLowerCase();
  const kind = ext === 'xls' || ext === 'xlsx' ? 'Excel file' : ext === 'ofx' || ext === 'qfx' ? 'OFX file' : ext === 'qif' ? 'QIF file' : 'CSV file';
  return presetId === 'custom' ? `${kind}, columns matched by you` : kind;
}

export function Import() {
  const { meta, accounts, refresh, toast } = useApp();
  // Opened from "Import" beside an account (Overview's freshness, Needs you, Bills): that account is chosen.
  const { params } = useRoute();
  const [accountId, setAccountId] = useState<number | null>(() => { const id = Number(params.get('accountId')); return accounts.some((a) => a.id === id) ? id : null; });
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [presetId, setPresetId] = useState<string>('');
  const [flip, setFlip] = useState(false);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [useAnchor, setUseAnchor] = useState(true);
  const [filter, setFilter] = useState<'all' | 'attention' | 'new' | 'dupes'>('all');
  const [recordFilter, setRecordFilter] = useState<RecordedAs | ''>('');
  const [newCategoryFor, setNewCategoryFor] = useState<{ index: number; kind: 'expense' | 'income' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportOutcome | null>(null);
  const [dragging, setDragging] = useState(false);
  // A PDF, screenshot or receipt photo Coil read: a receipt opens on its own, a statement becomes rows.
  const [doc, setDoc] = useState<ReadFile | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  // Trading 212's own export: its own preview, into the investment account.
  const [t212, setT212] = useState<{ name: string; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // While a statement is being checked, the page's own Import button is the next step.
  usePageAdd(preview ? null : 'Choose a statement', () => inputRef.current?.click(), { icon: 'upload' });
  const account = accounts.find((a) => a.id === accountId);

  async function runPreview(opts: { file?: { name: string; text: string }; presetId?: string; flip?: boolean; mapping?: Mapping | null; accountId?: number | null } = {}) {
    const f = opts.file ?? file;
    const acc = opts.accountId !== undefined ? opts.accountId : accountId;
    if (!f || !acc) return;
    setError(null);
    setBusy(true);
    try {
      const p = await api.post<Preview>('/api/import/preview', {
        accountId: acc, csv: f.text,
        presetId: (opts.presetId ?? presetId) || null,
        flip: opts.flip ?? flip,
        mapping: opts.mapping !== undefined ? opts.mapping : null,
      });
      setPreview(p);
      // The same file again (Flip signs, another mapping): keep what you'd already chosen row by row.
      setRows((prev) => (opts.file ? p.rows : keepChoices(prev, p.rows)));
      if (!opts.mapping) setMapping(p.mapping);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function onFile(f: File | undefined) {
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const buf = reader.result as ArrayBuffer;
      if (isDocument(buf)) {
        setError(null); setPreview(null); setRows([]); setResult(null); setDoc(null);
        setReading(f.name);
        try {
          const read = await readFile(f, buf);
          setDoc(read);
          if (read.result.kind === 'statement') {
            const next = { name: f.name, text: read.result.statement.csv };
            setFile(next);
            const m = read.result.statement.mapping as Mapping;
            setMapping(m);
            runPreview({ file: next, accountId, mapping: m, presetId: 'custom' });
          }
        } catch (e: any) { setError(e.message); }
        finally { setReading(null); }
        return;
      }
      setDoc(null);
      if (isSpreadsheet(buf)) {
        setFile(null); setPreview(null); setRows([]);
        return setError(`${f.name} is an Excel workbook, which Coil can't read. Download the statement as CSV instead, or save it as CSV from Excel.`);
      }
      setError(null);
      const next = { name: f.name, text: decodeFile(buf) };
      if (isT212Export(next.text)) { setT212(next); setPreview(null); setFile(null); setResult(null); return; }
      setT212(null);
      setFile(next);
      setResult(null);
      // Guess the account from the filename if none chosen yet.
      let acc = accountId;
      if (!acc) {
        const n = f.name.toLowerCase();
        acc = accounts.find((a) => a.institution && n.includes(a.institution.toLowerCase().split(' ')[0]))?.id ?? null;
        if (acc) setAccountId(acc);
      }
      runPreview({ file: next, accountId: acc });
    };
    reader.readAsArrayBuffer(f);
  }

  function updateRow(index: number, patch: Partial<Row>, applyToSimilar = false) {
    setRows((prev) => {
      const target = prev.find((r) => r.index === index)!;
      const key = merchantKey(target.description);
      const setsCategory = 'categoryId' in patch;
      return prev.map((r) => {
        // A row you change yourself is yours: it no longer follows the row it was copied from.
        if (r.index === index) return { ...r, ...patch, touched: true, filledFrom: setsCategory ? null : r.filledFrom };
        if (!applyToSimilar || target.filledFrom != null) return r;
        // Categorising a row also fills in the other rows for the same place that have no category yet, and
        // re-applies to the rows it filled in earlier, so a misclick can be corrected by picking again.
        // Categories from your rules or history, and rows you changed yourself, are left alone.
        const copiedFromHere = r.filledFrom === index;
        const samePlace = r.status === 'new' && r.action === 'create' && r.kind === target.kind
          && merchantKey(r.description) === key && Math.sign(r.amount ?? 0) === Math.sign(target.amount ?? 0);
        // Rows with no category yet, or with the same smart guess you're correcting.
        const sameUncategorised = samePlace && ((r.suggestionSource === 'none' && !r.categoryId)
          || (r.suggestionSource === 'smart' && target.suggestionSource === 'smart' && r.categoryId === target.categoryId));
        if (copiedFromHere && r.action === 'create' && r.kind === target.kind) return { ...r, ...patch, remember: false, touched: true };
        if (sameUncategorised) return { ...r, ...patch, remember: false, touched: true, filledFrom: index };
        return r;
      });
    });
  }

  const toImport = rows.filter((r) => r.action !== 'skip' && r.status !== 'error');
  // Every row is already in Coil: importing it still records how far the statement goes, so it isn't asked for again.
  const nothingNew = toImport.length === 0 && rows.some((r) => r.status === 'duplicate') && rows.every((r) => r.status === 'duplicate');
  const problems = toImport.filter((r) => r.action === 'create' && r.kind === 'transfer' && !r.transferAccountId);
  const uncategorised = toImport.filter((r) => r.action === 'create' && r.kind !== 'transfer' && !r.categoryId);

  async function commit() {
    if (!preview || !accountId) return;
    if (problems.length) return setError(`Choose the other account for ${problems.length} transfer${problems.length === 1 ? '' : 's'}`);
    setBusy(true);
    setError(null);
    const sent = rows.filter((r) => r.status !== 'error' && r.date && r.amount !== null && r.hash);
    try {
      const res = await api.post<{ batchId: number; created: number; matched: number; skipped: number; rulesCreated: number; late?: number; accountName?: string; accountType?: string }>('/api/import/commit', {
        accountId, filename: file?.name, presetId: preview.presetId,
        documentId: doc?.result.kind === 'statement' ? doc.result.documentId : undefined,
        anchor: useAnchor ? preview.anchor : null,
        rows: sent.map((r) => ({
          index: r.index, date: r.date, description: r.description, bankDescription: r.bankDescription, amount: r.amount, hash: r.hash,
          action: r.action, kind: r.kind, categoryId: r.kind === 'transfer' ? null : r.categoryId, transferAccountId: r.kind === 'transfer' ? r.transferAccountId : null,
          matchTransactionId: r.match?.transactionId ?? null, matchPostingId: r.match?.postingId ?? null, remember: !!r.remember && !r.paysBack, status: r.status,
          owedId: r.paysBack && r.kind === 'expense' && r.action === 'create' ? r.paysBack.owedId : null,
        })),
      });
      const line = (r: Row, note?: string): ImportLine => ({ date: r.date!, description: r.description || r.bankDescription, amount: r.amount!, note });
      const created = sent.filter((r) => r.action === 'create');
      const matched = sent.filter((r) => r.action === 'link' || r.action === 'move' || r.action === 'merge_transfer');
      const skipped = sent.filter((r) => r.action === 'skip');
      const lines = created.length === res.created && matched.length === res.matched && skipped.length === res.skipped ? {
        created: created.map((r) => line(r)),
        matched: matched.map((r) => line(r, r.action === 'move' ? `moved from ${r.match?.accountName}` : r.action === 'merge_transfer' ? `paired with ${r.match?.accountName}` : r.match && r.match.description !== r.description ? `your entry "${r.match.description}"` : undefined)),
        skipped: skipped.map((r) => line(r, r.status === 'duplicate' ? 'already imported' : 'skipped by you')),
      } : null;
      setResult({
        batchId: res.batchId, accountId, accountName: res.accountName ?? account?.name ?? 'this account', accountType: res.accountType,
        filename: file?.name ?? null, from: preview.dateRange?.from ?? null, to: preview.dateRange?.to ?? null,
        created: res.created, matched: res.matched, skipped: res.skipped, rulesCreated: res.rulesCreated, late: res.late, lines,
        anchor: useAnchor ? preview.anchor : null,
        uncategorised: created.filter((r) => r.kind !== 'transfer' && !r.categoryId && !r.paysBack).length,
      });
      setPreview(null);
      setFile(null);
      setDoc(null);
      refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const byStatus = useMemo(() => rows.filter((r) => {
    if (filter === 'attention') return r.touched || r.status === 'error' || (r.action === 'create' && ((r.kind === 'transfer' && !r.transferAccountId) || (r.kind !== 'transfer' && !r.categoryId))) || r.status === 'possible_duplicate' || r.status === 'transfer_match';
    if (filter === 'new') return r.status === 'new';
    if (filter === 'dupes') return r.status === 'duplicate' || r.status === 'possible_duplicate';
    return true;
  }), [rows, filter]);
  const visible = useMemo(() => byStatus.filter((r) => !recordFilter || recordedAs(r) === recordFilter), [byStatus, recordFilter]);
  // Counts for the "Recorded as" filter, within the status filter, so each option says how many rows it would show.
  const recordCounts = useMemo(() => {
    const c = new Map<RecordedAs, number>();
    for (const r of byStatus) { const k = recordedAs(r); if (k) c.set(k, (c.get(k) ?? 0) + 1); }
    return c;
  }, [byStatus]);
  const rememberable = visible.filter(canRemember);
  const allRemembered = rememberable.length > 0 && rememberable.every((r) => r.remember);
  function rememberAll(on: boolean) {
    const ids = new Set(rememberable.map((r) => r.index));
    setRows((prev) => prev.map((r) => (ids.has(r.index) ? { ...r, remember: on } : r)));
  }

  return (
    <div className="page">
      {result && !preview && <ImportResult o={result} onUndone={() => setResult(null)} onDismiss={() => setResult(null)} />}
      {t212 && <T212CsvPreview file={t212} onCancel={() => setT212(null)} onDone={(msg) => { setT212(null); toast(msg); }} />}
      {!preview && !reading && doc?.result.kind === 'receipt' && <ReceiptPreview file={doc} onDone={() => setDoc(null)} onCancel={() => setDoc(null)} />}
      {reading && <Card><p className="reading" role="status"><span className="pulse-dot" aria-hidden="true" /> Reading {reading} on this Mac…</p></Card>}
      {!preview && <CaptureReview key={result ? 'after' : 'before'} />}
      {!preview && !reading && !t212 && doc?.result.kind !== 'receipt' && (
        <Card>
          <div className="import-start">
            <div className="grid-2">
              <Field label="Import into">
                <AccountSelect value={accountId} onChange={(v) => { setAccountId(v); if (file) runPreview({ accountId: v }); }} />
              </Field>
              <Field label="File format">
                <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                  <option value="">Detect automatically</option>
                  {meta.presets.filter((p) => FORMAT_PRESETS.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </Field>
            </div>
            <div
              className={`dropzone ${dragging ? 'on' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); onFile(e.dataTransfer.files[0]); }}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
              role="button" tabIndex={0} aria-label="Choose a statement file to import"
            >
              <Icon name="upload" size={28} />
              <p><strong>Drop a statement or receipt here</strong> or click to choose a file</p>
              <p className="muted small">CSV, OFX, QFX or QIF from your bank, or Trading 212’s CSV export. Or a PDF statement, a screenshot of your banking app or a receipt photo: Coil reads them on this Mac.</p>
              <input ref={inputRef} type="file" accept=".csv,.xls,.ofx,.qfx,.qif,.pdf,.png,.jpg,.jpeg,.heic,.webp,text/csv,application/vnd.ms-excel,application/x-ofx,application/qif,application/pdf,image/*" hidden onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
            {file && !accountId && <p className="form-error">Choose which account this file is for.</p>}
            {busy && <div className="loading" />}
            {error && <p className="form-error">{error}</p>}
          </div>
        </Card>
      )}

      {preview && (
        <>
          <Card>
            <div className="import-head">
              <div>
                <h2 className="import-title"><Icon name="file" size={18} /> {file?.name}</h2>
                <p className="muted small">
                  {doc ? (doc.result.mime === 'application/pdf' ? 'PDF statement' : 'Screenshot') : fileKind(file?.name ?? '', preview.presetId)} → {account?.name}
                  {preview.dateRange && <> · {shortDate(preview.dateRange.from)} to {shortDate(preview.dateRange.to)}</>}
                  {' · '}{rows.length} rows
                </p>
                {preview.presetNote && <p className="muted small">{preview.presetNote}</p>}
              </div>
              <div className="row gap">
                <label className="chip-toggle" title="Use this if spending shows as money in">
                  <input type="checkbox" checked={flip} onChange={(e) => { setFlip(e.target.checked); runPreview({ flip: e.target.checked, mapping: preview.presetId === 'custom' ? mapping : undefined }); }} />
                  Flip signs
                </label>
                <button className="btn" onClick={() => { setPreview(null); setFile(null); setDoc(null); }}>Cancel</button>
              </div>
            </div>

            {doc?.result.kind === 'statement' && <StatementReadNote file={doc} />}
            {!doc && (!preview.mapping || preview.presetId === 'custom' || preview.presetId === null) && (
              <MappingEditor headers={preview.headers} mapping={mapping} onApply={(m) => { setMapping(m); runPreview({ mapping: m, presetId: 'custom' }); }} />
            )}

            <div className="import-chips">
              <Badge tone="good">{preview.summary.new} new</Badge>
              {preview.summary.transfer_match > 0 && <Badge tone="info">{preview.summary.transfer_match} matched transfers</Badge>}
              {preview.summary.possible_duplicate > 0 && <Badge tone="info">{preview.summary.possible_duplicate} match existing entries</Badge>}
              {preview.summary.duplicate > 0 && <Badge>{preview.summary.duplicate} already imported</Badge>}
              {preview.summary.error > 0 && <Badge tone="bad">{preview.summary.error} unreadable</Badge>}
            </div>

            {preview.anchor && (
              <label className="check">
                <input type="checkbox" checked={useAnchor} onChange={(e) => setUseAnchor(e.target.checked)} />
                <span>Set {account?.name} balance to <strong>{money(preview.anchor.balance)}</strong> at the end of {shortDate(preview.anchor.date)} ({preview.presetId === 'ofx' ? "from the statement's closing balance" : "from the bank's balance column"})</span>
              </label>
            )}
          </Card>

          <div className="toolbar">
            <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'attention', label: 'Needs attention' }, { value: 'new', label: 'New' }, { value: 'dupes', label: 'Duplicates' }]} />
            <label className="inline-field">
              <span className="muted small">Recorded as</span>
              <select value={recordFilter} onChange={(e) => setRecordFilter(e.target.value as RecordedAs | '')} aria-label="Recorded as">
                <option value="">Anything</option>
                {RECORDED_AS.filter(([k]) => recordCounts.has(k) || recordFilter === k).map(([k, l]) => <option key={k} value={k}>{l} ({recordCounts.get(k) ?? 0})</option>)}
              </select>
            </label>
            <span className="spacer" />
            {uncategorised.length > 0 && <span className="muted small" title="You can categorise these later">{uncategorised.length} without a category</span>}
            <button className="btn btn-primary" disabled={busy || (toImport.length === 0 && !nothingNew)} onClick={commit}>
              <Icon name="check" size={16} /> {nothingNew ? 'Nothing new, mark as imported' : `Import ${toImport.length} row${toImport.length === 1 ? '' : 's'}`}
            </button>
          </div>
          {error && <p className="form-error">{error}</p>}

          <section className="card">
            {visible.length === 0 ? <Empty icon="check" title="Nothing here" /> : (
              <table className="import-table">
                <thead>
                  <tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>How to record it</th>
                    <th className="center">
                      <label className="remember-all" title={rememberable.length === 0 ? 'Nothing shown here can be remembered' : `Tick or untick Remember on all ${rememberable.length} row${rememberable.length === 1 ? '' : 's'} shown, including any marked Suggested. Each ticked row becomes a rule for next time.`}>
                        <span>Remember</span>
                        <input type="checkbox" checked={allRemembered} disabled={rememberable.length === 0} onChange={(e) => rememberAll(e.target.checked)} aria-label="Remember all shown" />
                      </label>
                    </th></tr>
                </thead>
                <tbody>
                  {visible.map((r) => <ImportRow key={r.index} r={r} accountId={accountId!} onChange={updateRow} onNewCategory={(kind) => setNewCategoryFor({ index: r.index, kind })} source={r.filledFrom != null ? rows.find((x) => x.index === r.filledFrom) : undefined} />)}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {newCategoryFor && (
        <NewCategoryModal kind={newCategoryFor.kind} onClose={() => setNewCategoryFor(null)}
          onCreated={(id) => {
            const row = rows.find((x) => x.index === newCategoryFor.index);
            updateRow(newCategoryFor.index, { categoryId: id, suggestionSource: row?.suggestionSource === 'smart' ? 'none' : row?.suggestionSource ?? 'none' }, true);
          }} />
      )}
      {!preview && <SkippedRows />}
      {!preview && <ImportHistory />}
    </div>
  );
}

function ImportRow({ r, accountId, onChange, onNewCategory, source }: { r: Row; accountId: number; onChange: (index: number, patch: Partial<Row>, similar?: boolean) => void; onNewCategory: (kind: 'expense' | 'income') => void; source?: Row }) {
  const skipped = r.action === 'skip';
  if (r.status === 'error') {
    return <tr className="row-error"><td colSpan={5}><Icon name="alert" size={14} /> Row {r.index + 1}: {r.error}</td></tr>;
  }
  return (
    <tr className={skipped ? 'row-skipped' : ''}>
      <td className="nowrap">{r.date ? shortDate(r.date) : '—'}</td>
      <td>
        <input className="cell-input" value={r.description} onChange={(e) => onChange(r.index, { description: e.target.value })} disabled={r.action !== 'create'} aria-label="Description" />
        {r.bankDescription !== r.description && <div className="muted tiny" title={r.bankDescription}>{r.bankDescription.slice(0, 60)}</div>}
      </td>
      <td className={`num nowrap ${r.amount! > 0 ? 'amt-in' : ''}`}>{r.amount! > 0 ? money(r.amount!, { sign: true }) : money(-r.amount!)}</td>
      <td>
        {r.status === 'duplicate' && (
          <span className="muted small"><Icon name="check" size={14} /> Already imported{r.match && r.match.description !== r.description ? ` as "${r.match.description}"` : ''}</span>
        )}
        {r.status === 'possible_duplicate' && r.match?.fromAccountName && (
          <div className="match">
            <select value={r.action} onChange={(e) => onChange(r.index, { action: e.target.value as Action })}>
              <option value="move">Same payment: move it to this card</option><option value="create">Import as new</option><option value="skip">Skip</option>
            </select>
            <span className="muted small"><Icon name="link" size={14} /> {r.match.fromAccountName} paid this on {shortDate(r.match.date)}, but it's filed to {r.match.accountName}</span>
          </div>
        )}
        {r.status === 'possible_duplicate' && r.match?.capture && (
          <div className="match">
            <select value={r.action} onChange={(e) => onChange(r.index, { action: e.target.value as Action })} aria-label="What this row is">
              {r.match.capture.review
                ? <><option value="skip">Check it after importing</option><option value="link">Same purchase{r.match.capture.tip ? ', with the tip' : ''}</option><option value="create">A different purchase</option></>
                : <><option value="link">Confirms Apple Pay</option><option value="create">A different purchase</option><option value="skip">Skip</option></>}
            </select>
            <span className="muted small"><Icon name="phone" size={14} /> Apple Pay: "{r.match.description}" on {shortDate(r.match.date)}
              {r.match.capture.review === 'tip' && <>, <strong>{money(r.match.capture.tip ?? 0)}</strong> less than the statement</>}
              {r.match.capture.review === 'several' && <>, or {r.match.capture.others} other{r.match.capture.others === 1 ? '' : 's'} as near</>}
              {r.match.capture.review === 'name' && <>. The names differ, so Coil asks</>}</span>
            {r.match.capture.why && <span className="muted small match-why">{r.match.capture.why}</span>}
          </div>
        )}
        {r.status === 'possible_duplicate' && !r.match?.fromAccountName && !r.match?.capture && (
          <div className="match">
            <select value={r.action} onChange={(e) => onChange(r.index, { action: e.target.value as Action })}>
              <option value="link">Link to existing</option><option value="create">Import as new</option><option value="skip">Skip</option>
            </select>
            <span className="muted small">"{r.match?.description}" on {r.match && shortDate(r.match.date)}</span>
          </div>
        )}
        {r.status === 'transfer_match' && (
          <div className="match">
            <select value={r.action} onChange={(e) => onChange(r.index, { action: e.target.value as Action, kind: e.target.value === 'create' ? (r.amount! < 0 ? 'expense' : 'income') : 'transfer' })}>
              <option value="merge_transfer">Pair as one transfer</option><option value="create">Import separately</option><option value="skip">Skip</option>
            </select>
            <span className="muted small"><Icon name="link" size={14} /> {r.match?.accountName}: "{r.match?.description}" {r.match && shortDate(r.match.date)}</span>
          </div>
        )}
        {(r.status === 'new' || (r.action === 'create' && r.status !== 'duplicate')) && (
          <div className="treat">
            <select value={r.action === 'skip' ? 'skip' : r.kind} onChange={(e) => {
              const v = e.target.value;
              if (v === 'skip') onChange(r.index, { action: 'skip' });
              else onChange(r.index, { action: 'create', kind: v as Kind, categoryId: null, transferAccountId: null });
            }}>
              <option value="expense">{r.amount! < 0 ? 'Spending' : 'Refund'}</option>
              <option value="income">Income</option>
              <option value="transfer">Transfer</option>
              <option value="skip">Skip</option>
            </select>
            {!skipped && (r.kind === 'transfer' ? (
              <span className={!r.transferAccountId ? 'needs' : ''}>
                <AccountSelect value={r.transferAccountId} exclude={accountId} onChange={(v) => onChange(r.index, { transferAccountId: v })} />
              </span>
            ) : (
              <span className={!r.categoryId ? 'needs-soft' : ''}>
                <CategorySelect kind={r.kind as 'expense' | 'income'} value={r.categoryId} onCreate={() => onNewCategory(r.kind as 'expense' | 'income')} onChange={(v) => onChange(r.index, { categoryId: v, paysBack: undefined, suggestionSource: r.suggestionSource === 'smart' ? 'none' : r.suggestionSource }, true)} />
              </span>
            ))}
            {r.paysBack && r.kind === 'expense' && <span title={`Counts as ${r.paysBack.name} paying you back for ${r.paysBack.forDescription}. Change the category to import it as plain money in.`}><Badge tone="info">{r.paysBack.name} paying back</Badge></span>}
            {r.suggestionSource === 'rule' && <Badge tone="info">Rule</Badge>}
            {r.suggestionSource === 'history' && <Badge>Like last time</Badge>}
            {r.suggestionSource === 'smart' && r.filledFrom == null && <span title={`Recognised "${r.smartMatch ?? r.description}". Change it if it's wrong; tick Remember to make it a rule.`}><Badge>Suggested</Badge></span>}
            {source && r.categoryId ? <span className="muted tiny" title="Copied from another row for the same place. Change that row to change them all, or this one to change only this row.">same as {source.date ? shortDate(source.date) : 'another row'}</span> : null}
          </div>
        )}
      </td>
      <td className="center">
        {canRemember(r) ? (
          <label className="remember-row" title="Create a rule for this merchant">
            <input type="checkbox" checked={!!r.remember} onChange={(e) => onChange(r.index, { remember: e.target.checked })} aria-label="Remember for next time" />
            <span className="remember-row-label muted small">Remember for next time</span>
          </label>
        ) : null}
      </td>
    </tr>
  );
}

function MappingEditor({ headers, mapping, onApply }: { headers: string[]; mapping: Mapping | null; onApply: (m: Mapping) => void }) {
  const [m, setM] = useState<Mapping>(mapping ?? { date: headers[0] ?? '', description: [headers[1] ?? ''], amount: headers[2] ?? '', dateFormat: 'DMY' });
  const [mode, setMode] = useState<'single' | 'split'>(mapping?.debit ? 'split' : 'single');
  const col = (value: string | undefined, set: (v: string) => void, label: string) => (
    <Field label={label}>
      <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
        <option value="">—</option>
        {headers.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
    </Field>
  );
  return (
    <div className="mapping">
      <p className="small"><Icon name="info" size={14} /> This layout wasn't recognised. Tell me which columns to use:</p>
      <div className="grid-4">
        {col(m.date, (v) => setM({ ...m, date: v }), 'Date')}
        <Field label="Date format">
          <select value={m.dateFormat ?? 'DMY'} onChange={(e) => setM({ ...m, dateFormat: e.target.value as Mapping['dateFormat'] })}>
            <option value="DMY">31/12/2026</option><option value="YMD">2026-12-31</option><option value="MDY">12/31/2026</option>
          </select>
        </Field>
        {col(m.description[0], (v) => setM({ ...m, description: [v] }), 'Description')}
        <Field label="Amounts">
          <select value={mode} onChange={(e) => setMode(e.target.value as 'single' | 'split')}>
            <option value="single">One amount column</option><option value="split">Money out / money in columns</option>
          </select>
        </Field>
        {mode === 'single' ? (
          <>
            {col(m.amount, (v) => setM({ ...m, amount: v, debit: undefined, credit: undefined }), 'Amount')}
            <label className="check"><input type="checkbox" checked={!!m.invert} onChange={(e) => setM({ ...m, invert: e.target.checked })} /><span>Spending is shown as positive</span></label>
          </>
        ) : (
          <>
            {col(m.debit, (v) => setM({ ...m, debit: v, amount: undefined }), 'Money out')}
            {col(m.credit, (v) => setM({ ...m, credit: v, amount: undefined }), 'Money in')}
          </>
        )}
        {col(m.balance, (v) => setM({ ...m, balance: v || undefined }), 'Balance (optional)')}
      </div>
      <button className="btn" onClick={() => onApply(m)}>Apply columns</button>
    </div>
  );
}

function ImportHistory() {
  const { refresh, toast } = useApp();
  const { data } = useData<ImportRecord[]>(() => api.get('/api/imports'), []);
  const [confirm, confirmNode] = useConfirm();
  const [open, setOpen] = useState(false);
  const { rows, pager } = usePaged(data ?? [], 8, String(data?.length ?? 0));
  if (!data || data.length === 0) return null;
  async function undo(b: ImportRecord) {
    if (!(await confirm(<UndoImportMessage created={b.created} matched={b.matched} accountName={b.accountName} />,
      { label: 'Undo import', danger: true, title: `Undo this import of ${b.filename ?? 'the statement'}?` }))) return;
    await api.del(`/api/imports/${b.id}`);
    toast('Import undone');
    refresh();
  }
  return (
    <Card title={`Recent imports (${data.length})`} pad={false}
      action={<button className="link-btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide recent imports' : 'Show recent imports'}</button>}>
      {open && <><ul className="cat-manage reveal">
        {rows.map((b) => (
          <li key={b.id}>
            <Icon name="file" size={16} />
            <span className="grow">{b.filename ?? 'Import'} <span className="muted small">→ {b.accountName}</span></span>
            <span className="muted small">{b.created} new · {b.matched} linked · {b.skipped} skipped · {new Date(b.importedAt + 'Z').toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>
            {(b.created > 0 || b.matched > 0) && <button className="btn btn-sm" onClick={() => undo(b)}><Icon name="undo" size={14} /> Undo</button>}
          </li>
        ))}
      </ul>
      {pager}</>}
      {confirmNode}
    </Card>
  );
}

interface SkippedRow { id: number; batchId: number; accountId: number; accountName: string; filename: string | null; date: string; description: string; bankDescription: string; amount: number; reason: 'skipped' | 'possible_duplicate' }

/** Rows skipped during imports, with a way to bring them back. */
function SkippedRows() {
  const { refresh, toast } = useApp();
  const { data } = useData<SkippedRow[]>(() => api.get('/api/skipped'), []);
  const [restoring, setRestoring] = useState<SkippedRow | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (!data || data.length === 0) return null;
  async function dismiss(s: SkippedRow) {
    await api.del(`/api/skipped/${s.id}`);
    toast('Removed from the list');
    refresh();
  }
  const shown = showAll ? data : data.slice(0, 8);
  return (
    <Card title={`Skipped rows (${data.length})`} pad={false} action={<span className="muted small">Not in your transactions. Bring one back if you skipped it by mistake.</span>}>
      <ul className="cat-manage skipped-list">
        {shown.map((s) => (
          <li key={s.id}>
            <span className="muted small" style={{ minWidth: 86 }}>{shortDate(s.date)}</span>
            <span className="grow">
              {s.description}
              <span className="muted small"> · {s.accountName}{s.filename ? ` · ${s.filename}` : ''}</span>
              {s.reason === 'possible_duplicate' && <> <Badge tone="warn">Looked like a duplicate</Badge></>}
            </span>
            <Money value={s.amount} className={s.amount > 0 ? 'amt-in' : ''} />
            <button className="btn btn-sm" onClick={() => setRestoring(s)}><Icon name="undo" size={14} /> Restore</button>
            <button className="icon-btn" onClick={() => dismiss(s)} aria-label={`Remove ${s.description} from this list`} title="Remove from this list"><Icon name="x" size={16} /></button>
          </li>
        ))}
      </ul>
      {data.length > 8 && <div style={{ padding: '0 20px 14px' }}><button className="link-btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${data.length}`}</button></div>}
      {restoring && <RestoreModal row={restoring} onClose={() => setRestoring(null)} />}
    </Card>
  );
}

function RestoreModal({ row, onClose }: { row: SkippedRow; onClose: () => void }) {
  const { refresh, toast } = useApp();
  const [kind, setKind] = useState<Kind>(row.amount < 0 ? 'expense' : 'income');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [transferAccountId, setTransfer] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    try {
      await api.post(`/api/skipped/${row.id}/restore`, { kind, categoryId: kind === 'transfer' ? null : categoryId, transferAccountId: kind === 'transfer' ? transferAccountId : null });
      toast('Added to your transactions');
      refresh();
      onClose();
    } catch (e: any) { setError(e.message); }
  }
  return (
    <Modal title="Restore skipped row" onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Add to transactions</button></>}>
      <div className="form">
        <p><strong>{row.description}</strong> <span className="muted">· {shortDate(row.date)} · {row.accountName}</span> · <Money value={row.amount} /></p>
        <Field label="Type">
          <Segmented<Kind> value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Spending' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer or repayment' }]} />
        </Field>
        {kind === 'transfer'
          ? <Field label="Other account"><AccountSelect value={transferAccountId} onChange={setTransfer} filter={(a) => a.id !== row.accountId} /></Field>
          : <Field label="Category"><CategorySelect kind={kind} value={categoryId} onChange={setCategoryId} onCreate={() => setAddingCategory(true)} noneLabel="Leave uncategorised" /></Field>}
        {addingCategory && kind !== 'transfer' && <NewCategoryModal kind={kind} onClose={() => setAddingCategory(false)} onCreated={(id) => setCategoryId(id)} />}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}

/**
 * Most banks export UTF-8, but some (Santander) still use Windows-1252, where £ is a
 * single byte that UTF-8 can't read. Try UTF-8 strictly and fall back.
 */
/** Trading 212's History › Export (server/t212csv.ts isT212Csv). */
function isT212Export(text: string): boolean {
  const head = text.slice(0, 600).toLowerCase();
  return head.includes('action') && head.includes('time') && (head.includes('no. of shares') || head.includes('isin')) && head.includes('total');
}

/** A real Excel workbook: .xlsx is a zip (PK), old .xls is an OLE file (D0 CF 11 E0). */
function isSpreadsheet(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf.slice(0, 4));
  return (b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0);
}

function decodeFile(buf: ArrayBuffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
