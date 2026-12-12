/**
 * A receipt, a bank screenshot or a PDF statement, read on the Mac (server/reader). A receipt opens here,
 * with the original beside what was read and anything uncertain highlighted, to keep with its purchase.
 * A statement goes back to Import as rows, through the same matching as a CSV.
 */
import React, { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { AccountSelect, Badge, Card, Field, useApp } from './ui.tsx';
import { Icon } from './Icon.tsx';
import { money, parseAmount, shortDate, dayShort } from '../format.ts';
import { shrink, type PendingPicture } from './Pictures.tsx';

export interface Receipt {
  merchant: string | null; date: string | null; dateText: string | null; dateOther: string | null; dateYearGuessed: boolean;
  total: number | null; totalText: string | null; totalFrom: 'read' | 'guessed' | 'none'; amounts: number[];
}
export interface ReadResult {
  documentId: number; name: string; mime: string; method: 'pdf-text' | 'ocr' | 'none'; pages: number; why?: string;
  kind: 'receipt' | 'statement'; text: string[]; receipt: Receipt;
  statement: { rows: { date: string; description: string; amount: number; signFrom: 'balance' | 'marked' | 'assumed'; dateOther: string | null }[]; csv: string; mapping: any; yearFrom: 'document' | 'today'; ambiguousDates: number };
}
export interface ReadFile { result: ReadResult; picture: PendingPicture | null; preview: string }
interface Match { transactionId: number; date: string; description: string; amount: number; accountName: string; capture: boolean; hasPictures: number }

/** True for the files Import reads here rather than as a CSV. */
export function isDocument(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf.slice(0, 12));
  const s = String.fromCharCode(...b);
  return s.startsWith('%PDF-') || (b[0] === 0xff && b[1] === 0xd8) || s.slice(1, 4) === 'PNG' || (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') || /^....ftyp(heic|heix|mif1)/.test(s);
}

/** Sends a file to be read: a photo shrunk on this device first (as it would be kept), a PDF as it is. */
export async function readFile(f: File, buf: ArrayBuffer): Promise<ReadFile> {
  const pdf = String.fromCharCode(...new Uint8Array(buf.slice(0, 5))) === '%PDF-';
  let picture: PendingPicture | null = null;
  let data: string;
  if (pdf) {
    data = await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => fail(r.error); r.readAsDataURL(f); });
  } else {
    picture = await shrink(f);
    data = picture.data;
  }
  const result = await api.post<ReadResult>('/api/read', { name: f.name, data });
  return { result, picture, preview: picture?.data ?? `/api/documents/${result.documentId}` };
}

/** The original, to compare against: the picture, or the PDF in the browser's own viewer. */
export function Original({ file, className = '' }: { file: ReadFile; className?: string }) {
  const pdf = file.result.mime === 'application/pdf';
  return (
    <figure className={`doc-original ${className}`}>
      {pdf
        ? <iframe src={`/api/documents/${file.result.documentId}#view=FitH`} title={`Original: ${file.result.name}`} />
        : <img src={file.preview} alt={`Original: ${file.result.name}`} />}
      <figcaption className="small muted"><a href={`/api/documents/${file.result.documentId}`} target="_blank" rel="noreferrer">{file.result.name}</a> · original</figcaption>
    </figure>
  );
}

/** What was read, and how: said once, so you know what to check. */
function HowRead({ r }: { r: ReadResult }) {
  if (r.method === 'none') return <p className="hint-box hint-warn"><Icon name="info" size={16} /> {r.why}</p>;
  return <p className="small muted">{r.method === 'pdf-text' ? 'Read from the PDF’s text' : 'Read from the picture'} on this Mac. Nothing was sent anywhere.</p>;
}

export function ReceiptPreview({ file, onDone, onCancel }: { file: ReadFile; onDone: () => void; onCancel: () => void }) {
  const { toast, refresh } = useApp();
  const r = file.result.receipt;
  const [merchant, setMerchant] = useState(r.merchant ?? '');
  const [date, setDate] = useState(r.date ?? '');
  const [dateChecked, setDateChecked] = useState(!r.dateOther && !r.dateYearGuessed && !!r.date);
  const [amount, setAmount] = useState(r.total != null ? (r.total / 100).toFixed(2) : '');
  const [amountChecked, setAmountChecked] = useState(r.totalFrom === 'read');
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [target, setTarget] = useState<number | 'new' | null>(null);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const pence = parseAmount(amount);

  useEffect(() => {
    if (pence == null || !date) { setMatches([]); return; }
    let live = true;
    api.get<Match[]>(`/api/receipts/matches?amount=${pence}&date=${date}`).then((m) => {
      if (!live) return;
      setMatches(m);
      setTarget((t) => (t !== null && (t === 'new' || m.some((x) => x.transactionId === t)) ? t : m[0]?.transactionId ?? 'new'));
    });
    return () => { live = false; };
  }, [pence, date]);

  const ready = pence != null && pence > 0 && !!date && target !== null && (target !== 'new' || (!!accountId && !!merchant.trim()));
  async function save() {
    if (!ready) return;
    setBusy(true);
    try {
      const body: any = target === 'new'
        ? { create: { accountId, date, amount: pence, description: merchant.trim() } }
        : { transactionId: target };
      if (file.picture) body.picture = { name: file.picture.name, data: file.picture.data, width: file.picture.width, height: file.picture.height };
      await api.post(`/api/documents/${file.result.documentId}/receipt`, body);
      const m = matches?.find((x) => x.transactionId === target);
      toast(target === 'new' ? `${merchant.trim()} added, with its receipt` : `Receipt kept with ${m?.description ?? 'the purchase'}`);
      refresh();
      onDone();
    } catch (e: any) { toast(e.message, 'error'); setBusy(false); }
  }

  return (
    <Card className="reader">
      <div className="reader-grid">
        <Original file={file} />
        <div className="reader-fields">
          <h2 className="reader-title">Receipt</h2>
          <HowRead r={file.result} />
          <Field label="Where"><input value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="Shop or place" /></Field>
          <div className={`reader-field ${dateChecked ? '' : 'check'}`}>
            <Field label="Date"><input type="date" value={date} onChange={(e) => { setDate(e.target.value); setDateChecked(true); }} /></Field>
            {!r.date && <p className="reader-why"><Icon name="alert" size={14} /> Coil couldn’t find a date. Fill it in from the receipt.</p>}
            {r.dateOther && !dateChecked && (
              <div className="reader-why">
                <span><Icon name="alert" size={14} /> It says “{r.dateText}”. Which is it?</span>
                <span className="reader-choices">
                  <button type="button" className="btn btn-sm" onClick={() => { setDate(r.date!); setDateChecked(true); }}>{dayShort(r.date!)} {shortDate(r.date!).split(' ').slice(1).join(' ')}</button>
                  <button type="button" className="btn btn-sm" onClick={() => { setDate(r.dateOther!); setDateChecked(true); }}>{dayShort(r.dateOther!)} {shortDate(r.dateOther!).split(' ').slice(1).join(' ')}</button>
                </span>
              </div>
            )}
            {!r.dateOther && r.dateYearGuessed && !dateChecked && <p className="reader-why"><Icon name="info" size={14} /> No year on it, so Coil took {date.slice(0, 4)}. <button type="button" className="link-btn" onClick={() => setDateChecked(true)}>That’s right</button></p>}
          </div>
          <div className={`reader-field ${amountChecked ? '' : 'check'}`}>
            <Field label="Total"><input inputMode="decimal" className="num" value={amount} onChange={(e) => { setAmount(e.target.value); setAmountChecked(true); }} placeholder="£0.00" /></Field>
            {r.totalFrom === 'none' && <p className="reader-why"><Icon name="alert" size={14} /> Coil couldn’t read a total. Type it from the receipt.</p>}
            {r.totalFrom === 'guessed' && !amountChecked && (
              <div className="reader-why">
                <span><Icon name="alert" size={14} /> No clear TOTAL line, so this is the largest amount on it. Check it against the receipt.</span>
                {r.amounts.length > 1 && <span className="reader-choices">{r.amounts.slice(0, 4).map((a) => <button key={a} type="button" className="btn btn-sm num" onClick={() => { setAmount((a / 100).toFixed(2)); setAmountChecked(true); }}>{money(a)}</button>)}</span>}
              </div>
            )}
          </div>

          <fieldset className="reader-target">
            <legend>Keep it with</legend>
            {matches === null ? <p className="muted small">Looking for the purchase…</p> : (
              <ul>
                {matches.map((m) => (
                  <li key={m.transactionId}>
                    <label className={`reader-option ${target === m.transactionId ? 'on' : ''}`}>
                      <input type="radio" name="receipt-target" checked={target === m.transactionId} onChange={() => setTarget(m.transactionId)} />
                      <span className="grow"><strong>{m.description}</strong> <span className="muted small">· {m.accountName} · {dayShort(m.date)}{m.hasPictures ? ` · ${m.hasPictures} picture${m.hasPictures === 1 ? '' : 's'} already` : ''}</span></span>
                      {m.capture && <Badge tone="info">Apple Pay</Badge>}
                      <span className="num">{money(m.amount)}</span>
                    </label>
                  </li>
                ))}
                <li>
                  <label className={`reader-option ${target === 'new' ? 'on' : ''}`}>
                    <input type="radio" name="receipt-target" checked={target === 'new'} onChange={() => setTarget('new')} />
                    <span className="grow"><strong>A new purchase</strong>{!matches.length && pence != null && date ? <span className="muted small"> · nothing for {money(pence)} within 4 days</span> : null}</span>
                  </label>
                  {target === 'new' && <div className="reader-new"><Field label="Paid with"><AccountSelect value={accountId} onChange={setAccountId} /></Field></div>}
                </li>
              </ul>
            )}
          </fieldset>
          <div className="reader-acts">
            <button className="btn btn-primary" onClick={save} disabled={!ready || busy}>{busy ? 'Saving…' : target === 'new' ? 'Add purchase with receipt' : 'Keep receipt'}</button>
            <button className="btn" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      </div>
    </Card>
  );
}

/** Above the import preview of a statement Coil read: the original, and what to check. */
export function StatementReadNote({ file }: { file: ReadFile }) {
  const s = file.result.statement;
  const assumed = s.rows.filter((r) => r.signFrom === 'assumed').length;
  return (
    <div className="reader-statement">
      <Original file={file} className="small-original" />
      <div className="reader-notes small">
        <HowRead r={file.result} />
        <p>Coil found <strong>{s.rows.length} rows</strong>. Compare them with the original before importing.</p>
        {assumed > 0 && <p className="reader-why"><Icon name="alert" size={14} /> {assumed === s.rows.length ? 'There’s no running balance, so' : `For ${assumed} rows`} money in or out was taken from how they’re marked ({'+'} or CR is money in). Use Flip signs if spending shows as money in.</p>}
        {s.ambiguousDates > 0 && <p className="reader-why"><Icon name="alert" size={14} /> {s.ambiguousDates} date{s.ambiguousDates === 1 ? ' was' : 's were'} read day first (03/04 as 3 April), as UK statements are.</p>}
        {s.yearFrom === 'today' && <p className="reader-why"><Icon name="info" size={14} /> The statement doesn’t say the year, so each date is the latest one not in the future.</p>}
      </div>
    </div>
  );
}
