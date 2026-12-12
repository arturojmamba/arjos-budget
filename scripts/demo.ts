/**
 * Builds a demo database full of made-up data (server/demo.ts), for screenshots and trying the app out.
 *
 *   npm run demo                      # writes data/demo.db
 *   FINANCE_DB=data/demo.db npm start # browse it
 *
 * The app can also show it without a file: Settings › Try with demo data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../server/db.ts';
import { buildDemo } from '../server/demo.ts';

const file = path.resolve(process.argv[2] ?? 'data/demo.db');
for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
const db = openDb(file);
await buildDemo(db);
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
console.log(`Demo database written to ${file}`);
