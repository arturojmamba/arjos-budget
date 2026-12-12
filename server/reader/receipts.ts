/**
 * Saving a receipt Coil read: onto the purchase it's for (an Apple Pay capture first), or as a new purchase.
 * The receipt picture becomes one of the transaction's pictures; a PDF receipt is kept as the original.
 */
import { type DB, tx } from '../db.ts';
import { ValidationError } from '../money.ts';
import { isIsoDate } from '../dates.ts';
import { createTransaction, BY_YOU, type CategoryOrigin } from '../ledger.ts';
import { addPicture } from '../pictures.ts';
import { loadRules, categorise } from '../importers/categorise.ts';
import { linkDocument } from './read.ts';

export interface ReceiptMatch {
  transactionId: number; date: string; description: string; amount: number; accountName: string;
  capture: boolean; hasPictures: number; days: number;
}

/** Purchases this receipt could be for: the same amount within 4 days, Apple Pay captures first, then nearest. */
export function receiptMatches(db: DB, amount: number, date: string): ReceiptMatch[] {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !isIsoDate(date)) return [];
  const rows = db.prepare(
    `SELECT t.id, t.date, t.description, a.name AS account_name, SUM(p.amount) AS amount,
       EXISTS (SELECT 1 FROM captures c WHERE c.transaction_id = t.id) AS capture,
       (SELECT COUNT(*) FROM transaction_pictures x WHERE x.transaction_id = t.id) AS pictures,
       ABS(julianday(t.date) - julianday(?)) AS days
     FROM transactions t JOIN postings p ON p.transaction_id = t.id JOIN accounts a ON a.id = p.account_id
     WHERE t.kind = 'expense' AND t.date BETWEEN date(?, '-4 days') AND date(?, '+4 days')
     GROUP BY t.id HAVING SUM(p.amount) = ?
     ORDER BY capture DESC, days, t.id DESC LIMIT 6`,
  ).all(date, date, date, -amount) as any[];
  return rows.map((r) => ({
    transactionId: r.id, date: r.date, description: r.description, amount: -r.amount, accountName: r.account_name,
    capture: !!r.capture, hasPictures: r.pictures, days: r.days,
  }));
}

export interface SaveReceipt {
  /** The purchase to keep it with, or a new purchase from what was read. */
  transactionId?: unknown;
  create?: { accountId?: unknown; date?: unknown; amount?: unknown; description?: unknown; categoryId?: unknown };
  /** The receipt as a picture (the app sends the photo it already shrank). Absent for a PDF. */
  picture?: { name?: unknown; data?: unknown; width?: unknown; height?: unknown };
}

export function saveReceipt(db: DB, documentId: number, input: SaveReceipt): { transactionId: number; created: boolean } {
  return tx(db, () => {
    const doc = db.prepare('SELECT id, mime, name FROM documents WHERE id = ?').get(documentId) as { id: number; mime: string; name: string } | undefined;
    if (!doc) throw new ValidationError('That receipt isn’t here any more. Choose it again');
    let transactionId: number;
    let created = false;
    if (input.transactionId !== undefined && input.transactionId !== null) {
      transactionId = Number(input.transactionId);
      if (!db.prepare("SELECT 1 FROM transactions WHERE id = ?").get(transactionId)) throw new ValidationError('That purchase isn’t there any more');
    } else {
      const c = input.create ?? {};
      const accountId = Number(c.accountId);
      const amount = Number(c.amount);
      const description = typeof c.description === 'string' ? c.description.trim() : '';
      if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) throw new ValidationError('Choose which account paid');
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new ValidationError('Fill in the total from the receipt');
      if (!isIsoDate(c.date)) throw new ValidationError('Fill in the date from the receipt');
      if (!description) throw new ValidationError('Fill in where it was from');
      let categoryId = c.categoryId === undefined || c.categoryId === null ? null : Number(c.categoryId);
      let origin: CategoryOrigin | null = categoryId === null ? null : BY_YOU;
      if (categoryId === null) {
        const s = categorise(db, loadRules(db), { accountId, description, amount: -amount, date: c.date as string }, { only: 'expense' });
        categoryId = s.categoryId; origin = s.origin;
      }
      transactionId = createTransaction(db, { date: c.date as string, description, kind: 'expense', postings: [{ accountId, amount: -amount, categoryId, origin }] });
      created = true;
    }
    if (input.picture?.data) {
      addPicture(db, transactionId, { name: input.picture.name ?? doc.name, data: input.picture.data, width: input.picture.width, height: input.picture.height });
      // The picture is the original now; no need to keep it twice.
      db.prepare('DELETE FROM documents WHERE id = ?').run(documentId);
    } else {
      linkDocument(db, documentId, { transactionId });
    }
    return { transactionId, created };
  });
}

/** PDF receipts kept with a transaction. */
export function documentsFor(db: DB, transactionId: number): { id: number; name: string; size: number }[] {
  return db.prepare('SELECT id, name, size FROM documents WHERE transaction_id = ? ORDER BY id').all(transactionId) as any[];
}
