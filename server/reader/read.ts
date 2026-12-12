/**
 * Reading a receipt, a bank screenshot or a PDF statement, on this Mac only (docs/specs/reading.md).
 *
 * extract() gets the text: a digital PDF's own text through PDFKit, a picture or a scanned page through Vision.
 * The rest is plain text work, so it runs (and is tested) anywhere: lines → a receipt (merchant, date, total)
 * or statement rows (date, description, signed amount). Anything Coil isn't sure of is said, never guessed
 * silently: an ambiguous date, a total it had to infer or couldn't read.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type DB } from '../db.ts';
import { ValidationError } from '../money.ts';
import { OCR_SCRIPT, PDF_SCRIPT } from './scripts.ts';

/** One line of text as read, top to bottom. conf is Vision's confidence (1 for a PDF's own text). */
export interface Line { text: string; conf: number }
export type Method = 'pdf-text' | 'ocr' | 'none';
export interface Extracted { lines: Line[]; method: Method; pages: number; why?: string }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const real = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

// ── Getting the text ──────────────────────────────────────────────────────────────────────────────

function osascript(script: string, args: string[], timeoutMs = 90_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('osascript', ['-', ...args], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
    child.stdin!.end(script);
  });
}

/**
 * Vision gives pieces of text with where they sit; a receipt's "TOTAL" and "£24.00" are two pieces on one
 * line. Pieces whose middles are within half a line's height of each other become one line, left to right.
 */
export function linesFromPieces(pieces: { text: string; conf: number; x: number; y: number; h: number }[]): Line[] {
  const sorted = [...pieces].sort((a, b) => (b.y + b.h / 2) - (a.y + a.h / 2));
  const rows: { mid: number; h: number; items: typeof pieces }[] = [];
  for (const p of sorted) {
    const mid = p.y + p.h / 2;
    const row = rows.find((r) => Math.abs(r.mid - mid) < Math.min(r.h, p.h) * 0.5);
    if (row) row.items.push(p); else rows.push({ mid, h: p.h, items: [p] });
  }
  return rows.map((r) => {
    const items = r.items.sort((a, b) => a.x - b.x);
    return { text: items.map((i) => i.text.trim()).join('  '), conf: Math.min(...items.map((i) => i.conf)) };
  });
}

function parseOcr(out: string): Line[][] {
  return out.split('\f').map((page) => linesFromPieces(page.split('\n').filter((l) => l.includes('\t')).map((l) => {
    const [text, conf, x, y, , h] = l.split('\t');
    return { text, conf: Number(conf), x: Number(x), y: Number(y), h: Number(h) };
  }))).filter((p) => p.length);
}

export type FileKind = 'pdf' | 'image';
/** What a file is from its first bytes, not its name. */
export function sniffKind(data: Buffer): FileKind | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (data[0] === 0xff && data[1] === 0xd8) return 'image';
  if (data.subarray(1, 4).toString('latin1') === 'PNG') return 'image';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image';
  if (data.subarray(4, 12).toString('latin1').startsWith('ftypheic') || data.subarray(4, 12).toString('latin1').startsWith('ftypmif1')) return 'image';
  return null;
}

/** Reads the text out of a file. Off a Mac there's nothing to read with, so it says so and you type it in. */
export async function extract(data: Buffer, kind: FileKind): Promise<Extracted> {
  if (process.platform !== 'darwin' || process.env.COIL_READER === 'off') return { lines: [], method: 'none', pages: 0, why: 'This computer can’t read documents on its own, so fill it in from the original.' };
  const dir = mkdtempSync(path.join(tmpdir(), 'coil-read-'));
  try {
    const file = path.join(dir, kind === 'pdf' ? 'in.pdf' : 'in.img');
    writeFileSync(file, data);
    if (kind === 'image') {
      const pages = parseOcr(await osascript(OCR_SCRIPT, [file]));
      return { lines: pages.flat(), method: 'ocr', pages: 1 };
    }
    const text = await osascript(PDF_SCRIPT, [file]);
    if (text.trim() === 'ERR') throw new ValidationError('That PDF couldn’t be opened. If it has a password, save a copy without one.');
    const pages = text.split('\f');
    const lines = pages.flatMap((p) => p.split(/\r?\n/)).map((t) => ({ text: t.trim(), conf: 1 })).filter((l) => l.text);
    // A digital PDF has its words in it; a scan is pictures, so read each page as one.
    if (lines.map((l) => l.text).join('').replace(/\s/g, '').length >= 20) return { lines, method: 'pdf-text', pages: pages.length };
    const out = path.join(dir, 'pages');
    mkdirSync(out);
    await osascript(PDF_SCRIPT, [file, out]);
    const pngs = readdirSync(out).filter((f) => f.endsWith('.png')).sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5))).map((f) => path.join(out, f));
    if (!pngs.length) return { lines: [], method: 'ocr', pages: 0 };
    return { lines: parseOcr(await osascript(OCR_SCRIPT, pngs, 180_000)).flat(), method: 'ocr', pages: pngs.length };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── Amounts and dates in text ─────────────────────────────────────────────────────────────────────

/** Money in a line: £1,234.56, 24.00, -24.00, 24.00 CR, +£10.00. Needs pence, so 2026 or 12 aren't money. */
const MONEY = /(?<![\d.,])([+\-−]?)\s?[£€$]?\s?([+\-−]?)(\d{1,3}(?:,\d{3})+|\d+)[.,](\d{2})(?!\d)(\s?(?:CR|DR|cr|dr)\b|-(?!\d))?/g;

export interface Money { pence: number; sign: '+' | '-' | ''; cr: boolean; dr: boolean; index: number; end: number; raw: string }
export function moneyIn(text: string): Money[] {
  const out: Money[] = [];
  for (const m of text.matchAll(MONEY)) {
    const sign = (m[1] || m[2]).replace('−', '-') as Money['sign'];
    const suffix = (m[5] ?? '').trim().toUpperCase();
    out.push({
      pence: parseInt(m[3].replace(/[,\s]/g, ''), 10) * 100 + parseInt(m[4], 10),
      sign: suffix === '-' ? '-' : sign, cr: suffix === 'CR', dr: suffix === 'DR', index: m.index!, end: m.index! + m[0].length, raw: m[0].trim(),
    });
  }
  return out;
}

export interface FoundDate {
  date: string; text: string; index: number; end: number;
  /** Both numbers could be the month (03/04): the other reading, so you can choose. */
  other: string | null;
  /** No year was written: it was taken from the document or today. */
  yearGuessed: boolean;
}

const DATE_PATTERNS: { re: RegExp; read: (m: RegExpMatchArray) => { d: number; m: number; y: number | null } | null }[] = [
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, read: (m) => ({ y: +m[1], m: +m[2], d: +m[3] }) },
  { re: /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/, read: (m) => ({ d: +m[1], m: +m[2], y: m[3].length === 2 ? 2000 + +m[3] : +m[3] }) },
  // 29 Nov, 29 November 2026, 29-Nov-26, 29NOV26. A 2-digit year only when it's joined on (29 Nov 30 Nov is two dates).
  { re: /\b(\d{1,2})(?:st|nd|rd|th)?[\s-]?([A-Za-z]{3,9})\.?(?:,?\s(\d{4})|-(\d{2}|\d{4})|(\d{2}))?(?![\d:])/, read: (m) => {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mo < 0 || (m[2].length > 3 && !/^(january|february|march|april|may|june|july|august|september|sept|october|november|december)$/i.test(m[2]))) return null;
    const y = m[3] ?? m[4] ?? m[5];
    return { d: +m[1], m: mo + 1, y: y ? (y.length === 2 ? 2000 + +y : +y) : null };
  } },
  { re: /\b([A-Za-z]{3,9})\.?\s(\d{1,2})(?:st|nd|rd|th)?,?\s(\d{4})\b/, read: (m) => {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    return mo < 0 ? null : { d: +m[2], m: mo + 1, y: +m[3] };
  } },
];

/**
 * The first date in a line. UK order (day first) unless that can't be a date. With no year, the year is
 * `year` (from the document) or the one that puts it within the last year of `today`.
 */
export function dateIn(text: string, today: string, year: number | null = null): FoundDate | null {
  let best: FoundDate | null = null;
  for (const p of DATE_PATTERNS) {
    const m = text.match(p.re);
    if (!m) continue;
    const r = p.read(m);
    if (!r) continue;
    let { d, m: mo } = r;
    let swapped = false;
    let y = r.y;
    const guessed = y === null;
    if (y === null) {
      y = year ?? Number(today.slice(0, 4));
      if (year === null && iso(y, mo, d) > addDays(today, 7)) y -= 1;
    }
    if (!real(y, mo, d)) {
      if (p.re.source.includes('[/.-]') && real(y, d, mo)) { [d, mo] = [mo, d]; swapped = true; } else continue;
    }
    const other = !swapped && p.re.source.startsWith('\\b(\\d{1,2})[/.-]') && d !== mo && d <= 12 && real(y, d, mo) ? iso(y, d, mo) : null;
    const found: FoundDate = { date: iso(y, mo, d), text: m[0], index: m.index!, end: m.index! + m[0].length, other, yearGuessed: guessed };
    if (!best || found.index < best.index) best = found;
  }
  return best;
}

function addDays(date: string, n: number): string {
  const t = new Date(date + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** A year the document names ("Statement period 1 November 2026 to 30 November 2026"). */
export function documentYear(lines: Line[]): number | null {
  const years = new Map<number, number>();
  for (const l of lines) for (const m of l.text.matchAll(/\b(20\d{2})\b/g)) years.set(+m[1], (years.get(+m[1]) ?? 0) + 1);
  return [...years.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// ── Receipts ──────────────────────────────────────────────────────────────────────────────────────

export interface Receipt {
  merchant: string | null;
  date: string | null; dateText: string | null; dateOther: string | null; dateYearGuessed: boolean;
  total: number | null; totalText: string | null;
  /** How sure Coil is of the total: 'read' (a TOTAL line), 'guessed' (the largest amount), 'none'. */
  totalFrom: 'read' | 'guessed' | 'none';
  /** Other amounts it saw, largest first, to choose from if the total is wrong. */
  amounts: number[];
}

const TOTAL_WORDS = /\b(grand\s+total|total\s+due|amount\s+due|balance\s+due|to\s+pay|total|amount|card\s+sale|sale|contactless|apple\s+pay|visa|mastercard|amex|debit)\b/i;
const NOT_TOTAL = /\b(sub\s?-?total|vat|tax|change|saving|savings|discount|points|cashback|tip\s+suggest|suggested|net)\b/i;
const NOT_MERCHANT = /\b(receipt|welcome|tax\s+invoice|vat\s+(no|reg)|invoice|order|table|server|cashier|tel|phone|www\.|\.com|\.co\.uk|thank)\b/i;

export function parseReceipt(lines: Line[], today: string): Receipt {
  const year = documentYear(lines);
  let date: FoundDate | null = null;
  for (const l of lines) { date = dateIn(l.text, today, year); if (date) break; }

  // The total: the last line that says it is (a tip makes a second, larger TOTAL), with its amount on that
  // line or, when the receipt is read in columns, the next one.
  let total: { pence: number; text: string; sure: boolean } | null = null;
  lines.forEach((l, i) => {
    if (!TOTAL_WORDS.test(l.text) || NOT_TOTAL.test(l.text)) return;
    const own = moneyIn(l.text);
    const m = own.at(-1) ?? (i + 1 < lines.length && !TOTAL_WORDS.test(lines[i + 1].text) ? moneyIn(lines[i + 1].text)[0] : undefined);
    if (!m) return;
    const strong = /\b(grand\s+total|total\s+due|amount\s+due|balance\s+due|to\s+pay|total)\b/i.test(l.text);
    if (!total || strong || !total.sure) total = { pence: m.pence, text: l.text, sure: strong && l.conf >= 0.5 };
  });
  const all = [...new Set(lines.flatMap((l) => moneyIn(l.text).map((m) => m.pence)))].filter((p) => p > 0).sort((a, b) => b - a);
  const t = total as { pence: number; text: string; sure: boolean } | null;
  const merchant = lines.slice(0, 6).map((l) => l.text.replace(/\s{2,}.*/, '').trim())
    .find((s) => /[A-Za-z]{2}/.test(s) && !NOT_MERCHANT.test(s) && !dateIn(s, today) && !moneyIn(s).length && (s.replace(/[^\d]/g, '').length < s.length / 3)) ?? null;

  return {
    merchant: merchant ? tidyName(merchant) : null,
    date: date?.date ?? null, dateText: date?.text ?? null, dateOther: date?.other ?? null, dateYearGuessed: date?.yearGuessed ?? false,
    total: t ? t.pence : all[0] ?? null,
    totalText: t?.text ?? null,
    totalFrom: t?.sure ? 'read' : t || all.length ? 'guessed' : 'none',
    amounts: all.slice(0, 6),
  };
}

/** NANDO'S LONDON → Nando's London. Leaves mixed case alone. */
export function tidyName(s: string): string {
  const t = s.replace(/\s+/g, ' ').replace(/\s+(['’]s)\b/gi, '$1').trim().slice(0, 80);
  if (t !== t.toUpperCase()) return t;
  return t.toLowerCase().replace(/(^|[\s(&/-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

// ── Statements ────────────────────────────────────────────────────────────────────────────────────

export interface StatementRow { date: string; description: string; amount: number; balance: number | null; line: string; dateOther: string | null; signFrom: 'balance' | 'marked' | 'assumed' }
export interface ReadStatement { rows: StatementRow[]; skipped: string[]; yearFrom: 'document' | 'today'; ambiguousDates: number }

const NOT_A_ROW = /\b(balance\s+(brought|carried)\s+forward|opening\s+balance|closing\s+balance|previous\s+balance|new\s+balance|statement\s+(date|period)|payment\s+due|minimum\s+payment|credit\s+limit|total\s+(paid|money|payments|in|out)|page\s+\d)/i;
const MONEY_IN_WORDS = /\b(payment\s+(received|thank)|thank\s+you|refund|salary|wages|interest\s+paid|transfer\s+from|faster\s+payment\s+received|credit\b|from\s+savings|cashback)/i;

/**
 * Rows of a statement: a line that starts with a date (or follows one, when a bank prints each day's date
 * once) and ends in an amount. With a running balance the balance says which way the money went; otherwise
 * + or CR means money in and everything else money out (a card statement's purchases).
 */
export function parseStatementLines(lines: Line[], today: string): ReadStatement {
  const year = documentYear(lines);
  const rows: StatementRow[] = [];
  const skipped: string[] = [];
  let lastDate: FoundDate | null = null;
  let balance: number | null = null;
  for (const l of lines) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    const money = moneyIn(text);
    if (NOT_A_ROW.test(text)) {
      if (/brought\s+forward|opening\s+balance|previous\s+balance/i.test(text) && money.length) balance = signed(money.at(-1)!);
      continue;
    }
    const d = dateIn(text, today, year);
    const startsWithDate = d && d.index <= 3;
    // A line with no date belongs to the last dated row only when that was a row (a day's later rows).
    if (!money.length) { if (startsWithDate) lastDate = null; continue; }
    if (startsWithDate) lastDate = d;
    const date = startsWithDate ? d : lastDate;
    if (!date) continue;
    // Description: after the date, before the first amount at the end of the line.
    const from = startsWithDate ? d!.end : 0;
    let tail = money.filter((m) => m.index >= from);
    // Some banks print a second date (the posting date) before the description.
    let descStart = from;
    const second = startsWithDate ? dateIn(text.slice(from), today, year) : null;
    if (second && second.index <= 2) descStart = from + second.end;
    tail = tail.filter((m) => m.index >= descStart);
    if (!tail.length) continue;
    const description = text.slice(descStart, tail[0].index).replace(/^[\s,.:-]+|[\s,.:-]+$/g, '').replace(/\s{2,}/g, ' ');
    if (!/[A-Za-z]/.test(description)) { skipped.push(text); continue; }
    const amountM = tail.length >= 2 ? tail[tail.length - 2] : tail[0];
    const balM = tail.length >= 2 ? tail[tail.length - 1] : null;
    let amount: number;
    let signFrom: StatementRow['signFrom'];
    const newBalance = balM ? signed(balM) : null;
    if (balM && balance !== null && Math.abs(Math.abs(newBalance! - balance) - amountM.pence) <= 1) {
      amount = newBalance! > balance ? amountM.pence : -amountM.pence;
      signFrom = 'balance';
    } else if (amountM.sign === '+' || amountM.cr) {
      amount = amountM.pence; signFrom = 'marked';
    } else if (amountM.sign === '-' || amountM.dr) {
      amount = -amountM.pence; signFrom = 'marked';
    } else {
      amount = MONEY_IN_WORDS.test(description) ? amountM.pence : -amountM.pence; signFrom = 'assumed';
    }
    if (newBalance !== null) balance = newBalance;
    rows.push({ date: date.date, description, amount, balance: newBalance, line: text, dateOther: date.other, signFrom });
  }
  return { rows, skipped, yearFrom: year ? 'document' : 'today', ambiguousDates: rows.filter((r) => r.dateOther).length };
}

const signed = (m: Money) => (m.sign === '-' || m.dr ? -m.pence : m.pence);

/** The rows as a CSV the ordinary import reads, so a PDF statement goes through the same matching. */
export function statementCsv(rows: StatementRow[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return ['Date,Description,Amount', ...rows.map((r) => `${r.date},${q(r.description)},${(r.amount / 100).toFixed(2)}`)].join('\n');
}
export const STATEMENT_MAPPING = { date: 'Date', dateFormat: 'YMD' as const, description: ['Description'], amount: 'Amount' };

/** A statement has several dated rows with amounts; a receipt has one date and a total. */
export function looksLikeStatement(lines: Line[], today: string): boolean {
  return parseStatementLines(lines, today).rows.length >= 3;
}

// ── Kept originals ────────────────────────────────────────────────────────────────────────────────

export const MAX_DOCUMENT = 15 * 1024 * 1024;

export function keepDocument(db: DB, name: string, mime: string, data: Buffer, kind: 'receipt' | 'statement'): number {
  return Number(db.prepare('INSERT INTO documents (name, mime, size, data, kind) VALUES (?, ?, ?, ?, ?)').run(name.slice(0, 160), mime, data.length, data, kind).lastInsertRowid);
}
export function documentData(db: DB, id: number): { name: string; mime: string; data: Buffer } {
  const r = db.prepare('SELECT name, mime, data FROM documents WHERE id = ?').get(id) as { name: string; mime: string; data: Uint8Array } | undefined;
  if (!r) throw new ValidationError('That original isn’t kept any more');
  return { name: r.name, mime: r.mime, data: Buffer.from(r.data) };
}
export function linkDocument(db: DB, id: number, link: { transactionId?: number; importId?: number }) {
  db.prepare('UPDATE documents SET transaction_id = COALESCE(?, transaction_id), import_id = COALESCE(?, import_id) WHERE id = ?').run(link.transactionId ?? null, link.importId ?? null, id);
}
/** Originals nothing was saved from, after a day. */
export function dropUnusedDocuments(db: DB) {
  db.prepare("DELETE FROM documents WHERE transaction_id IS NULL AND import_id IS NULL AND created_at < datetime('now', '-1 day')").run();
}

const MIME: Record<string, string> = { pdf: 'application/pdf' };
function imageMime(data: Buffer): string {
  if (data[0] === 0xff) return 'image/jpeg';
  if (data.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF') return 'image/webp';
  return 'image/heic';
}

export interface ReadResult {
  documentId: number; name: string; mime: string; method: Method; pages: number; why?: string;
  kind: 'receipt' | 'statement';
  text: string[];
  receipt: Receipt;
  statement: ReadStatement & { csv: string; mapping: typeof STATEMENT_MAPPING };
}

/** Reads an uploaded file and keeps the original beside what was read, so you can compare. */
export async function readDocument(db: DB, input: { name?: unknown; data?: unknown; kind?: unknown }, today: string, extractor = extract): Promise<ReadResult> {
  if (typeof input.data !== 'string' || !input.data) throw new ValidationError('Choose a file');
  const data = Buffer.from(input.data.replace(/^data:[^,]*,/, ''), 'base64');
  if (data.length > MAX_DOCUMENT) throw new ValidationError('That file is too big. Files can be up to 15 MB');
  const fk = sniffKind(data);
  if (!fk) throw new ValidationError('Coil reads PDFs and pictures (JPEG, PNG, HEIC). For a CSV or OFX, import it as a statement.');
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : fk === 'pdf' ? 'Statement.pdf' : 'Receipt.jpg';
  const ex = await extractor(data, fk);
  const statement = parseStatementLines(ex.lines, today);
  const kind = input.kind === 'receipt' || input.kind === 'statement' ? input.kind : statement.rows.length >= 3 ? 'statement' : 'receipt';
  const mime = fk === 'pdf' ? MIME.pdf : imageMime(data);
  dropUnusedDocuments(db);
  const documentId = keepDocument(db, name, mime, data, kind);
  return {
    documentId, name, mime, method: ex.method, pages: ex.pages, why: ex.why, kind,
    text: ex.lines.map((l) => l.text),
    receipt: parseReceipt(ex.lines, today),
    statement: { ...statement, csv: statementCsv(statement.rows), mapping: STATEMENT_MAPPING },
  };
}
