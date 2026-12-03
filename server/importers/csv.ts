import { isOfx, isQif, parseOfx, parseQif } from './formats.ts';
/** Small RFC 4180 CSV parser: quoted fields, escaped quotes, CRLF, BOM, ; or , delimiters. */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.trim() === '') {
      inQuotes = true;
      field = '';
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  const tabs = (firstLine.match(/\t/g) || []).length;
  if (tabs > commas && tabs > semis) return '\t';
  return semis > commas ? ';' : ',';
}

/**
 * Rows from a bank export, whatever its shape: CSV, or an HTML table saved with an .xls
 * name (Santander's "Excel" download is one). Real Excel files are not read.
 */
export function parseStatement(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (isOfx(text)) return parseOfx(text);
  if (isQif(text)) return parseQif(text);
  return /^\s*</.test(text) && /<table/i.test(text) ? parseHtmlTable(text) : parseCsv(text);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Cells of every table row, in order. Every cell is kept, empty ones too, so columns line up
 * with the header; self-closing cells (<td />) count as empty. Rows with no text are dropped.
 */
export function parseHtmlTable(html: string): string[][] {
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, '');
  const rows: string[][] = [];
  for (const tr of body.match(/<tr\b[\s\S]*?(?=<tr\b|<\/table|$)/gi) ?? []) {
    const cells: string[] = [];
    // A cell runs from its opening tag to the next cell, the end of the row or its own closing tag.
    const re = /<t[dh]\b([^>]*?)(\/?)>([\s\S]*?)(?=<t[dh]\b|<\/tr|$)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tr))) {
      const inner = m[2] === '/' ? '' : m[3].replace(/<\/t[dh]\s*>[\s\S]*$/i, '');
      const text = decodeEntities(inner.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
      cells.push(text);
    }
    if (cells.some((c) => c !== '')) rows.push(cells);
  }
  return rows;
}
