/**
 * OFX (also sold as QFX, "Microsoft Money" or "Quicken" downloads) and QIF statement files.
 * Most UK banks offer one of these alongside CSV, and unlike CSV their layout is the same
 * everywhere. Each is turned into the same table a CSV gives, with column names that the
 * 'ofx' and 'qif' presets recognise, so duplicate checks, rules and balances work unchanged.
 */
import { ValidationError } from '../money.ts';

export const OFX_HEADERS = ['Date', 'Description', 'Memo', 'Amount', 'Transaction type', 'Bank reference', 'Balance'];
export const QIF_HEADERS = ['Date', 'Description', 'Memo', 'Amount', 'Cheque number', 'QIF category'];

export function isOfx(text: string): boolean {
  return /^\s*(OFXHEADER\s*:|<\?xml[^>]*\?>\s*(<\?OFX|<OFX>)|<OFX>)/i.test(text) || (/<OFX>/i.test(text) && /<STMTTRN>/i.test(text));
}

export function isQif(text: string): boolean {
  return /^\s*!(Type|Account|Option)/i.test(text);
}

const decode = (s: string) => s
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/gi, '&');

/** A tag's value inside a block: works for SGML (<NAME>Shop) and XML (<NAME>Shop</NAME>). */
function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  return m ? decode(m[1]).replace(/\s+/g, ' ').trim() : '';
}

/** 20261105, 20261105120000, 20261105120000.000[0:GMT] → 2026-11-05 */
function ofxDate(s: string): string {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

export function parseOfx(text: string): string[][] {
  // One statement per file is the norm; a file with several accounts in it takes the first.
  const statement = text.match(/<(STMTRS|CCSTMTRS)>[\s\S]*?(<\/\1>|(?=<(STMTRS|CCSTMTRS)>)|$)/i)?.[0] ?? text;
  const blocks = statement.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi) ?? [];
  if (!blocks.length) throw new ValidationError('That OFX file has no transactions in it');
  const rows = blocks.map((b) => {
    const name = tag(b, 'NAME') || tag(b, 'PAYEE');
    const memo = tag(b, 'MEMO');
    // Some banks leave NAME empty or cut it short and put the detail in MEMO.
    const description = name && !(memo && memo.startsWith(name) && memo.length > name.length) ? name : memo || name;
    return [ofxDate(tag(b, 'DTPOSTED')), description, description === memo ? '' : memo, tag(b, 'TRNAMT'), tag(b, 'TRNTYPE'), tag(b, 'FITID'), ''];
  });
  // The closing balance goes on the newest transaction (nothing happens between it and the
  // balance date), so it sets the account balance like a CSV's balance column does.
  const ledger = statement.match(/<LEDGERBAL>[\s\S]*?(?=<\/LEDGERBAL>|<AVAILBAL>|<\/(STMTRS|CCSTMTRS)>|$)/i)?.[0];
  const balance = ledger ? tag(ledger, 'BALAMT') : '';
  const asOf = ledger ? ofxDate(tag(ledger, 'DTASOF')) : '';
  if (balance) {
    // Only the date matters to the balance, so any transaction on the latest day will do.
    const newest = rows.reduce((best, r, i) => (r[0] > rows[best][0] ? i : best), 0);
    if (!asOf || asOf >= rows[newest][0]) rows[newest][6] = balance;
  }
  return [OFX_HEADERS, ...rows];
}

export function parseQif(text: string): string[][] {
  const type = text.match(/^\s*!Type:\s*(\w+)/im)?.[1]?.toLowerCase() ?? 'bank';
  if (['invst', 'memorized', 'cat', 'class', 'prices'].includes(type)) {
    throw new ValidationError(`That QIF file holds ${type === 'invst' ? 'investments' : 'a list, not transactions'}; Coil reads bank, cash and card QIF files`);
  }
  const records: Record<string, string>[] = [];
  let cur: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line || line.startsWith('!')) continue;
    if (line[0] === '^') { if (Object.keys(cur).length) records.push(cur); cur = {}; continue; }
    const code = line[0].toUpperCase();
    // S/E/$ are a split's own lines: the transaction's total (T) is what hits the account.
    if (!(code in cur) && 'DTUPMNL'.includes(code)) cur[code] = line.slice(1).trim();
  }
  if (Object.keys(cur).length) records.push(cur);
  const txns = records.filter((r) => r.D && (r.T || r.U));
  if (!txns.length) throw new ValidationError('That QIF file has no transactions in it');
  const order = qifDateOrder(txns.map((r) => r.D));
  return [QIF_HEADERS, ...txns.map((r) => [
    qifDate(r.D, order), r.P || r.M || '', r.P ? r.M ?? '' : '', r.T || r.U, r.N ?? '', (r.L ?? '').replace(/^\[|\]$/g, ''),
  ])];
}

/** QIF dates look like 05/11/2026, 5/11/26, 11/05'26 or 2026-11-05. */
function qifParts(d: string): [number, number, number] | null {
  const m = d.trim().replace(/'\s*/g, '/').match(/^(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  return m ? [+m[1], +m[2], +m[3]] : null;
}

/** Day first (UK, the default) or month first (US Quicken): whichever the file's dates allow. */
function qifDateOrder(dates: string[]): 'DMY' | 'MDY' | 'YMD' {
  let dayFirst = false, monthFirst = false;
  for (const d of dates) {
    const p = qifParts(d);
    if (!p) continue;
    if (p[0] > 31) return 'YMD';
    if (p[0] > 12) dayFirst = true;
    if (p[1] > 12) monthFirst = true;
  }
  return monthFirst && !dayFirst ? 'MDY' : 'DMY';
}

function qifDate(d: string, order: 'DMY' | 'MDY' | 'YMD'): string {
  const p = qifParts(d);
  if (!p) return d;
  let [y, mo, day] = order === 'YMD' ? p : order === 'MDY' ? [p[2], p[0], p[1]] : [p[2], p[1], p[0]];
  if (y < 100) y += 2000;
  return `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
