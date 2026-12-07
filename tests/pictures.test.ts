import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './fixtures.ts';
import { createTransaction, deleteTransaction, mergeIntoTransfer, simpleToPostings } from '../server/ledger.ts';
import { getTransaction } from '../server/queries.ts';
import { addPicture, deletePicture, pictureData, MAX_PICTURES } from '../server/pictures.ts';

// The smallest valid PNG and a JPEG header: enough for Coil to tell what they are.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64');

function setup() {
  const db = testDb();
  const acc = (n: string) => (db.prepare('SELECT id FROM accounts WHERE name = ?').get(n) as { id: number }).id;
  const add = (x: Parameters<typeof simpleToPostings>[0]) => createTransaction(db, simpleToPostings(x));
  const id = add({ kind: 'expense', date: '2026-11-05', description: 'Basketco', accountId: acc('Northbank Current'), amount: 4250, categoryId: null });
  return { db, acc, add, id };
}

test('a transaction keeps its pictures, and Coil checks they are pictures', () => {
  const { db, id } = setup();
  const p = addPicture(db, id, { name: 'Receipt.png', data: `data:image/png;base64,${PNG}`, width: 1, height: 1 });
  addPicture(db, id, { name: 'Back.jpg', data: JPEG });
  const t = getTransaction(db, id)!;
  assert.deepEqual(t.pictures.map((x) => [x.name, x.width]), [['Receipt.png', 1], ['Back.jpg', null]]);
  assert.equal(pictureData(db, p.id).mime, 'image/png');
  assert.equal(pictureData(db, t.pictures[1].id).mime, 'image/jpeg');

  // What the upload claims doesn't matter: the bytes do.
  assert.throws(() => addPicture(db, id, { name: 'x.png', data: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}` }), /isn’t a picture/);
  assert.throws(() => addPicture(db, 99999, { data: PNG }), /Transaction not found/);

  deletePicture(db, p.id);
  assert.deepEqual(getTransaction(db, id)!.pictures.map((x) => x.name), ['Back.jpg']);
  assert.throws(() => deletePicture(db, p.id), /not found/);
});

test('up to ten pictures, and they go with their transaction', () => {
  const { db, id } = setup();
  for (let i = 0; i < MAX_PICTURES; i++) addPicture(db, id, { data: PNG });
  assert.throws(() => addPicture(db, id, { data: PNG }), /up to 10 pictures/);
  deleteTransaction(db, id);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM transaction_pictures').get() as { n: number }).n, 0);
});

test('merging two sides into a transfer keeps the pictures from both', () => {
  const { db, acc, add } = setup();
  const out = add({ kind: 'expense', date: '2026-11-06', description: 'CARD PAYMENT', accountId: acc('Northbank Current'), amount: 10000, categoryId: null });
  const inn = add({ kind: 'income', date: '2026-11-06', description: 'PAYMENT RECEIVED', accountId: acc('Crest Card 1'), amount: 10000, categoryId: null });
  addPicture(db, out, { name: 'a', data: PNG });
  addPicture(db, inn, { name: 'b', data: PNG });
  const merged = mergeIntoTransfer(db, out, inn);
  assert.deepEqual(getTransaction(db, merged)!.pictures.map((x) => x.name), ['a', 'b']);
});
