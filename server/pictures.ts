/**
 * Pictures kept with a transaction, such as a receipt. The app shrinks a photo before sending it, so each
 * is a few hundred KB; they're stored in the database (transaction_pictures) so backups carry them, and
 * they go when their transaction is deleted.
 */
import { type DB } from './db.ts';
import { ValidationError } from './money.ts';

export interface PictureView { id: number; name: string; width: number | null; height: number | null; size: number; createdAt: string }

/** Most pictures one transaction keeps. */
export const MAX_PICTURES = 10;
/** Largest picture accepted, after the app has shrunk it. */
export const MAX_BYTES = 6 * 1024 * 1024;

/** The kinds of picture accepted, told apart by their first bytes rather than what the upload says. */
function sniff(data: Buffer): string | null {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length > 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (data.length > 6 && ['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) return 'image/gif';
  return null;
}

const view = (r: any): PictureView => ({ id: r.id, name: r.name, width: r.width, height: r.height, size: r.size, createdAt: r.created_at });

/** Each transaction's pictures (not their bytes), oldest first. */
export function picturesFor(db: DB, ids: number[]): Map<number, PictureView[]> {
  const out = new Map<number, PictureView[]>();
  if (!ids.length) return out;
  const rows = db.prepare(
    `SELECT id, transaction_id, name, width, height, size, created_at FROM transaction_pictures
     WHERE transaction_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
  ).all(...ids) as any[];
  for (const r of rows) {
    if (!out.has(r.transaction_id)) out.set(r.transaction_id, []);
    out.get(r.transaction_id)!.push(view(r));
  }
  return out;
}

export function addPicture(db: DB, transactionId: number, input: { name?: unknown; data?: unknown; width?: unknown; height?: unknown }): PictureView {
  if (!db.prepare('SELECT 1 FROM transactions WHERE id = ?').get(transactionId)) throw new ValidationError('Transaction not found');
  if (typeof input.data !== 'string' || !input.data) throw new ValidationError('Choose a picture');
  const data = Buffer.from(input.data.replace(/^data:[^,]*,/, ''), 'base64');
  const mime = sniff(data);
  if (!mime) throw new ValidationError('That file isn’t a picture Coil can keep. Use a JPEG, PNG, WebP or GIF');
  if (data.length > MAX_BYTES) throw new ValidationError('That picture is too big. Pictures can be up to 6 MB');
  const n = (db.prepare('SELECT COUNT(*) AS n FROM transaction_pictures WHERE transaction_id = ?').get(transactionId) as { n: number }).n;
  if (n >= MAX_PICTURES) throw new ValidationError(`A transaction can keep up to ${MAX_PICTURES} pictures`);
  const name = (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'Picture').slice(0, 120);
  const dim = (x: unknown) => (Number.isInteger(x) && (x as number) > 0 && (x as number) < 100_000 ? (x as number) : null);
  const id = Number(db.prepare('INSERT INTO transaction_pictures (transaction_id, name, mime, width, height, size, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(transactionId, name, mime, dim(input.width), dim(input.height), data.length, data).lastInsertRowid);
  return view(db.prepare('SELECT * FROM transaction_pictures WHERE id = ?').get(id));
}

export function pictureData(db: DB, id: number): { mime: string; data: Buffer } {
  const r = db.prepare('SELECT mime, data FROM transaction_pictures WHERE id = ?').get(id) as { mime: string; data: Uint8Array } | undefined;
  if (!r) throw new ValidationError('Picture not found');
  return { mime: r.mime, data: Buffer.from(r.data) };
}

export function deletePicture(db: DB, id: number) {
  if (db.prepare('DELETE FROM transaction_pictures WHERE id = ?').run(id).changes === 0) throw new ValidationError('Picture not found');
}
